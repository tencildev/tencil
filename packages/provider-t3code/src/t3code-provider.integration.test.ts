import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    AUTO_MACHINE,
    type ProviderMessage,
    type ThreadSink,
    type ThreadStatus,
} from '@tencildev/protocol';
import {
    CODEX_PROVIDER,
    type FakeProject,
    type FakeProvider,
    FakeT3Server,
    waitFor,
} from '@tencildev/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CredentialStore } from './auth.ts';
import { suggestFolder, T3CodeProvider, type T3CodeProviderOptions } from './t3code-provider.ts';

const FAST = {
    httpMs: 300,
    rpcMs: 1_000,
    retryMinMs: 20,
    retryMaxMs: 100,
    remoteBusyMs: 50,
    remoteIdleMs: 200,
    cloneMs: 2_000,
};
const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
    while (cleanup.length) await cleanup.pop()?.();
});

function projectDir(): string {
    // Native realpath like the provider: on Windows it expands 8.3 short names.
    return realpathSync.native(mkdtempSync(join(tmpdir(), 'tencil-project-')));
}

async function setup(
    protocol: 1 | 2,
    options: Partial<T3CodeProviderOptions> & {
        seedProject?: boolean;
        paired?: boolean;
        chunkDelayMs?: number;
    } = {},
) {
    const root = projectDir();
    const server = await FakeT3Server.start({
        protocol,
        ...(options.chunkDelayMs ? { chunkDelayMs: options.chunkDelayMs } : {}),
        projects:
            options.seedProject === false
                ? []
                : [{ id: 'proj-1', title: 'acme', workspaceRoot: root }],
    });
    const credentials = new CredentialStore(join(projectDir(), 'credentials.json'));
    if (options.paired !== false) {
        await credentials.set(server.url, {
            token: server.token,
            scope: 'orchestration:read orchestration:operate',
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
    }
    const provider = new T3CodeProvider({
        projectRoot: root,
        baseUrl: server.url,
        credentials,
        createProjectIfMissing: true,
        timeouts: FAST,
        ...options,
    });
    cleanup.push(async () => {
        await provider.dispose();
        await server.close();
    });
    return { root, server, provider, credentials };
}

function recordingSink() {
    const messages = new Map<string, ProviderMessage>();
    const statuses: ThreadStatus[] = [];
    let gone = false;
    const sink: ThreadSink = {
        message: message => messages.set(message.id, message),
        status: status => statuses.push(status),
        gone: () => {
            gone = true;
        },
    };
    return { sink, messages, statuses, isGone: () => gone };
}

const CLAUDE_PROVIDER = {
    ...CODEX_PROVIDER,
    instanceId: 'claudeAgent',
    driver: 'claudeAgent',
    displayName: 'Claude',
    models: [
        { slug: 'claude-test', name: 'Claude Test', isDefault: true },
        { slug: 'claude-test-mini', name: 'Claude Test Mini' },
    ],
};

const ready = (provider: T3CodeProvider) =>
    waitFor(() => provider.info().state === 'ready', { message: 'provider ready' });

describe.each([1, 2] as const)('T3 Code provider, protocol v%i', protocol => {
    it('connects and maps the folder to the existing project', async () => {
        const { provider } = await setup(protocol);
        await provider.start();
        await ready(provider);
        expect(provider.info()).toMatchObject({ state: 'ready', target: 'acme' });
    });

    it("creates the project when the folder isn't one yet", async () => {
        const { provider, server, root } = await setup(protocol, { seedProject: false });
        await provider.start();
        await ready(provider);
        expect(server.projects).toEqual([expect.objectContaining({ workspaceRoot: root })]);
    });

    it('starts a thread and streams the reply back', async () => {
        const { provider } = await setup(protocol);
        await provider.start();
        await ready(provider);

        const created = await provider.createThread({
            title: 'Make it blue',
            text: 'Make the button blue',
            attachments: [],
        });
        expect(created.url).toBe(`t3code://threads/env-test/${created.providerThreadId}`);

        const { sink, messages, statuses } = recordingSink();
        provider.watch(created.providerThreadId, sink);
        const reply = await waitFor(
            () =>
                [...messages.values()].find(m => m.role === 'assistant' && !m.streaming && m.text),
            { message: 'final assistant message' },
        );
        expect(reply.text).toBe('Done: Make the button blue');
        await waitFor(() => statuses.at(-1) === 'idle', { message: 'idle status' });
        expect([...messages.values()].find(m => m.role === 'user')?.text).toBe(
            'Make the button blue',
        );
    });

    it('sends follow-ups and interrupts a running turn', async () => {
        const { provider, server } = await setup(protocol);
        await provider.start();
        await ready(provider);
        const { providerThreadId } = await provider.createThread({
            title: 't',
            text: 'first',
            attachments: [],
        });
        const { sink, statuses } = recordingSink();
        provider.watch(providerThreadId, sink);
        await waitFor(() => statuses.at(-1) === 'idle', { message: 'first turn done' });

        await provider.sendMessage({ providerThreadId, text: 'second', attachments: [] });
        await waitFor(() => statuses.at(-1) === 'working', { message: 'second turn running' });
        await provider.interrupt(providerThreadId);
        await waitFor(() => statuses.at(-1) === 'idle', { message: 'interrupted' });
        expect(server.threads.get(providerThreadId)?.sessionStatus).toBe('interrupted');
    });

    it('uploads screenshots with exact byte sizes', async () => {
        const { provider, server } = await setup(protocol);
        await provider.start();
        await ready(provider);
        const { providerThreadId } = await provider.createThread({
            title: 't',
            text: 'with screenshot',
            attachments: [{ name: 'shot.png', mimeType: 'image/png', dataUrl: PNG }],
        });
        const user = server.threads.get(providerThreadId)?.messages.find(m => m.role === 'user');
        expect(user?.attachments).toHaveLength(1);
    });

    it('shows the screenshots the agent takes, where the protocol has them', async () => {
        const { provider } = await setup(protocol);
        await provider.start();
        await ready(provider);
        const { providerThreadId } = await provider.createThread({
            title: 't',
            text: 'Take a screenshot of the hero',
            attachments: [],
        });
        const { sink, messages, statuses } = recordingSink();
        provider.watch(providerThreadId, sink);
        await waitFor(() => statuses.at(-1) === 'idle', { message: 'turn done' });
        const shots = () => [...messages.values()].filter(m => m.images?.length);
        if (protocol === 1) {
            expect(shots()).toEqual([]);
            return;
        }
        const [shot] = await waitFor(() => (shots().length ? shots() : undefined), {
            message: 'screenshot message',
        });
        expect(shot).toMatchObject({
            id: expect.stringMatching(/^tool:/),
            role: 'assistant',
            text: '',
        });
        expect(shot?.images?.[0]?.dataUrl).toMatch(/^data:image\/png;base64,iVBOR/);

        // A new watcher gets it again from the snapshot.
        const replay = recordingSink();
        provider.watch(providerThreadId, replay.sink);
        await waitFor(() => replay.messages.get(shot!.id), { message: 'replayed screenshot' });
    });

    it("lists the project's threads with metadata", async () => {
        const { provider, server } = await setup(protocol);
        server.addThread({ projectId: 'proj-1', title: 'Existing work', branch: 'feature/x' });
        server.addThread({ projectId: 'other', title: 'Other project' });
        await provider.start();
        await ready(provider);
        const { project, threads } = await provider.listThreads();
        expect(project.name).toBe('acme');
        expect(threads).toEqual([
            expect.objectContaining({
                title: 'Existing work',
                branch: 'feature/x',
                agent: 'codex',
            }),
        ]);
    });

    it("starts threads on T3 Code's default model, read when the thread starts", async () => {
        const { provider, server } = await setup(protocol);
        server.providers = [CODEX_PROVIDER, CLAUDE_PROVIDER];
        await provider.start();
        await ready(provider);
        // Changed after connecting: the next thread still picks it up.
        server.settings = {
            projectSettingsFolded: true,
            defaultModelSelection: { instanceId: 'claudeAgent', model: 'claude-test-mini' },
        };
        const { providerThreadId } = await provider.createThread({
            title: 't',
            text: 'hi',
            attachments: [],
        });
        expect(server.threads.get(providerThreadId)?.modelSelection).toEqual({
            instanceId: 'claudeAgent',
            model: 'claude-test-mini',
        });
    });

    it("reuses the model of the user's latest thread, not of pinned ones", async () => {
        const { provider, server } = await setup(protocol);
        server.providers = [CODEX_PROVIDER, CLAUDE_PROVIDER];
        server.addThread({
            projectId: 'proj-1',
            title: 'Mine',
            updatedAt: '2026-10-01T10:00:00.000Z',
            modelSelection: { instanceId: 'claudeAgent', model: 'claude-test' },
        });
        const pinned = server.addThread({
            projectId: 'proj-1',
            title: 'Pinned',
            updatedAt: '2026-10-02T10:00:00.000Z',
            modelSelection: { instanceId: 'codex', model: 'gpt-test' },
        });
        await provider.start();
        await ready(provider);
        provider.watch(pinned.id, recordingSink().sink);

        const { providerThreadId } = await provider.createThread({
            title: 't',
            text: 'hi',
            attachments: [],
        });
        expect(server.threads.get(providerThreadId)?.modelSelection).toEqual({
            instanceId: 'claudeAgent',
            model: 'claude-test',
        });
    });

    it('offers no models of a signed-out agent until it is signed in again', async () => {
        const { provider, server } = await setup(protocol);
        const signedOut: FakeProvider = {
            ...CLAUDE_PROVIDER,
            status: 'warning',
            auth: { status: 'unauthenticated' },
        };
        const input = {
            title: 't',
            text: 'hi',
            attachments: [],
            model: 'claudeAgent/claude-test-mini',
        };
        const ids = async () => (await provider.listModels()).models.map(model => model.id);
        const ranOn = async () => {
            const { providerThreadId } = await provider.createThread(input);
            return server.threads.get(providerThreadId)?.modelSelection;
        };
        server.providers = [CODEX_PROVIDER, signedOut];
        await provider.start();
        await ready(provider);
        expect(await ids()).toEqual(['codex/gpt-test']);
        // A model picked before it signed out: the default runs.
        expect(await ranOn()).toEqual({ instanceId: 'codex', model: 'gpt-test' });

        // With every agent signed out, starting a thread says what to do.
        server.providers = [signedOut];
        expect(await provider.listModels()).toEqual({ models: [] });
        await expect(provider.createThread(input)).rejects.toThrow(/sign in to one, in T3 Code/);

        // Signed in again: no restart needed.
        server.providers = [CODEX_PROVIDER, CLAUDE_PROVIDER];
        expect(await ids()).toContain(input.model);
        expect(await ranOn()).toEqual({ instanceId: 'claudeAgent', model: 'claude-test-mini' });
    });

    it('lists models and starts threads on the one picked', async () => {
        const { provider, server } = await setup(protocol);
        server.providers = [CODEX_PROVIDER, CLAUDE_PROVIDER];
        await provider.start();
        await ready(provider);
        const { models, defaultModel } = await provider.listModels();
        expect(models.map(model => model.id)).toEqual([
            'codex/gpt-test',
            'claudeAgent/claude-test',
            'claudeAgent/claude-test-mini',
        ]);
        expect(defaultModel).toBe('codex/gpt-test');

        const { providerThreadId } = await provider.createThread({
            title: 't',
            text: 'hi',
            attachments: [],
            model: 'claudeAgent/claude-test-mini',
        });
        expect(server.threads.get(providerThreadId)?.modelSelection).toEqual({
            instanceId: 'claudeAgent',
            model: 'claude-test-mini',
        });

        // A pick only a linked machine has, of an agent this one has too: the default runs,
        // here the model of the newest thread.
        const elsewhere = await provider.createThread({
            title: 't',
            text: 'hi',
            attachments: [],
            model: 'claudeAgent/claude-on-the-mac',
        });
        expect(server.threads.get(elsewhere.providerThreadId)?.modelSelection).toEqual({
            instanceId: 'claudeAgent',
            model: 'claude-test-mini',
        });
    });

    it('switches a thread to another model from its next message on', async () => {
        const { provider, server } = await setup(protocol);
        server.providers = [CODEX_PROVIDER, CLAUDE_PROVIDER];
        await provider.start();
        await ready(provider);
        const { providerThreadId } = await provider.createThread({
            title: 't',
            text: 'hi',
            attachments: [],
            model: 'claudeAgent/claude-test',
        });
        const { models, defaultModel } = await provider.threadModels(providerThreadId);
        expect(defaultModel).toBe('claudeAgent/claude-test');
        // A V1 session stays on the agent it started on; V2 can move to another.
        expect(models.map(model => model.id)).toEqual([
            ...(protocol === 2 ? ['codex/gpt-test'] : []),
            'claudeAgent/claude-test',
            'claudeAgent/claude-test-mini',
        ]);

        await provider.sendMessage({
            providerThreadId,
            text: 'again',
            attachments: [],
            model: 'claudeAgent/claude-test-mini',
        });
        expect(server.threads.get(providerThreadId)?.modelSelection).toEqual({
            instanceId: 'claudeAgent',
            model: 'claude-test-mini',
        });
        expect((await provider.threadModels(providerThreadId)).defaultModel).toBe(
            'claudeAgent/claude-test-mini',
        );

        // Without a model, the thread keeps the one it has.
        await provider.sendMessage({ providerThreadId, text: 'more', attachments: [] });
        expect(server.threads.get(providerThreadId)?.modelSelection.model).toBe('claude-test-mini');
    });

    it('resubscribes watched threads after T3 Code drops the connection', async () => {
        const { provider, server } = await setup(protocol);
        await provider.start();
        await ready(provider);
        const { providerThreadId } = await provider.createThread({
            title: 't',
            text: 'one',
            attachments: [],
        });
        const { sink, messages } = recordingSink();
        provider.watch(providerThreadId, sink);
        await waitFor(() => [...messages.values()].some(m => m.text === 'Done: one'));

        server.disconnectAll();
        await waitFor(() => provider.info().state !== 'ready', { message: 'noticed disconnect' });
        await ready(provider);
        await provider.sendMessage({ providerThreadId, text: 'two', attachments: [] });
        await waitFor(() => [...messages.values()].some(m => m.text === 'Done: two'), {
            message: 'reply after reconnect',
        });
    });
});

/** Makes `dir` a Git repository with one commit, on `branch`. */
function gitRepo(dir: string, branch = 'main'): void {
    const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim();
    git('init', '-q', '-b', branch);
    writeFileSync(join(dir, 'index.html'), '<h1>Hi</h1>\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init');
}

describe('T3 Code provider, worktrees', () => {
    it('needs a T3 Code that speaks protocol v2', async () => {
        const { provider, root } = await setup(1);
        gitRepo(root);
        await provider.start();
        await ready(provider);
        expect(provider.info().worktree).toEqual({
            available: false,
            detail: 'Update T3 Code to start threads in a new worktree.',
        });
        // Never quietly works in the checkout instead.
        await expect(
            provider.createThread({
                title: 'x',
                text: 'x',
                attachments: [],
                workspace: 'worktree',
            }),
        ).rejects.toThrow('Update T3 Code');
    });

    it('needs a Git repository with a commit, and sees one made after connecting', async () => {
        const { provider, root } = await setup(2);
        await provider.start();
        await ready(provider);
        expect(provider.info().worktree).toEqual({
            available: false,
            detail: "This project isn't a Git repository.",
        });

        execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
        await provider.listThreads();
        await waitFor(() => provider.info().worktree?.detail?.startsWith('Commit something'), {
            message: 'no commit yet',
        });

        execFileSync(
            'git',
            [
                '-c',
                'user.name=Test',
                '-c',
                'user.email=test@example.com',
                'commit',
                '-q',
                '--allow-empty',
                '-m',
                'init',
            ],
            { cwd: root },
        );
        await provider.listThreads();
        await waitFor(() => provider.info().worktree?.available === true, {
            message: 'worktrees available',
        });
    });

    it('starts a thread in a new worktree from the branch the page is served from', async () => {
        const { provider, root, server } = await setup(2);
        gitRepo(root, 'feature/pricing');
        await provider.start();
        await ready(provider);
        expect(provider.info().worktree).toEqual({ available: true });

        await provider.createThread({ title: 'a', text: 'a', attachments: [] });
        await provider.createThread({
            title: 'b',
            text: 'b',
            attachments: [],
            workspace: 'worktree',
        });
        const launches = server.callsOf('orchestration.launchThread');
        expect(launches.map(launch => launch.workspaceStrategy)).toEqual([
            { type: 'root' },
            { type: 'worktree', baseRef: 'feature/pricing', startFromOrigin: false },
        ]);
    });

    it('starts from the commit when no branch is checked out', async () => {
        const { provider, root, server } = await setup(2);
        gitRepo(root);
        const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root }).toString().trim();
        execFileSync('git', ['checkout', '-q', '--detach'], { cwd: root });
        await provider.start();
        await ready(provider);
        await provider.createThread({
            title: 'a',
            text: 'a',
            attachments: [],
            workspace: 'worktree',
        });
        expect(server.callsOf('orchestration.launchThread')[0]?.workspaceStrategy).toEqual({
            type: 'worktree',
            baseRef: sha,
            startFromOrigin: false,
        });
    });
});

describe('pairing and recovery', () => {
    it('pairs automatically when no token is stored', async () => {
        let server: FakeT3Server | undefined;
        const {
            provider,
            credentials,
            server: started,
        } = await setup(1, {
            paired: false,
            createPairingCode: async () => server?.issuePairingCode(),
        });
        server = started;
        await provider.start();
        await ready(provider);
        expect((await credentials.get(started.url))?.token).toBe(started.token);
    });

    it('finds and pairs with the T3 Code running for this user when no URL is set', async () => {
        let server: FakeT3Server | undefined;
        const home = projectDir();
        const {
            provider,
            credentials,
            server: started,
        } = await setup(1, {
            paired: false,
            baseUrl: undefined,
            createPairingCode: async () => server?.issuePairingCode(),
        });
        server = started;
        mkdirSync(join(home, 'userdata'));
        writeFileSync(
            join(home, 'userdata', 'server-runtime.json'),
            JSON.stringify({ version: 1, pid: process.pid, origin: started.url }),
        );
        vi.stubEnv('T3CODE_HOME', home);
        try {
            await provider.start();
            await ready(provider);
        } finally {
            vi.unstubAllEnvs();
        }
        expect((await credentials.get(started.url))?.token).toBe(started.token);
    });

    it("reports unauthorized when pairing isn't possible", async () => {
        const { provider } = await setup(1, {
            paired: false,
            createPairingCode: async () => undefined,
        });
        await provider.start();
        await waitFor(() => provider.info().state === 'unauthorized');
        expect(provider.info().detail).toMatch(/tencil connect/);
    });

    it('picks up a token paired elsewhere after its own pairing failed', async () => {
        const { provider, server, credentials } = await setup(1, {
            paired: false,
            createPairingCode: async () => undefined,
        });
        await provider.start();
        await waitFor(() => provider.info().state === 'unauthorized');
        // `tencil setup` or `tencil connect` pairs in another process.
        await credentials.set(server.url, {
            token: server.token,
            scope: 'orchestration:read orchestration:operate',
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
        await ready(provider);
    });

    it('recovers once a stalled T3 Code starts answering', async () => {
        const { provider, server } = await setup(1);
        server.stall = true;
        void provider.start();
        await waitFor(() => provider.info().state === 'unavailable', { message: 'stall detected' });
        expect(provider.info().detail).toMatch(/isn't running/);
        server.stall = false;
        await ready(provider);
    });
});

describe('isInside', () => {
    it('matches the folder itself and nested folders only', async () => {
        const { isInside } = await import('./t3code-provider.ts');
        expect(isInside('/a/b', '/a/b')).toBe(true);
        expect(isInside('/a/b/c', '/a/b')).toBe(true);
        expect(isInside('/a/bc', '/a/b')).toBe(false);
        expect(isInside('/a', '/a/b')).toBe(false);
    });
});

describe('project lifecycle', () => {
    it('ignores projects above the repository and adds the repository instead', async () => {
        const outer = projectDir();
        const repo = join(outer, 'site');
        const web = join(repo, 'apps', 'web');
        mkdirSync(join(repo, '.git'), { recursive: true });
        mkdirSync(web, { recursive: true });
        const { provider, server } = await setup(1, { seedProject: false, projectRoot: web });
        server.projects.push({ id: 'everything', title: 'Code', workspaceRoot: outer });
        await provider.start();
        await ready(provider);
        expect(provider.info()).toMatchObject({ target: 'site' });
        expect(server.projects).toEqual([
            expect.objectContaining({ id: 'everything' }),
            expect.objectContaining({ title: 'site', workspaceRoot: repo }),
        ]);
    });

    it("doesn't re-create a project deleted while the bridge runs", async () => {
        const { provider, server } = await setup(1, { seedProject: false });
        await provider.start();
        await ready(provider);
        expect(server.projects).toHaveLength(1);

        server.projects.splice(0);
        server.disconnectAll();
        await waitFor(() => provider.info().state === 'unavailable', { message: 'no project' });
        expect(provider.info().detail).toMatch(/No T3 Code project/);
        expect(server.projects).toHaveLength(0);
    });
});

describe('T3 Code provider, linked machines', () => {
    const REPO = 'github.com/acme/site';

    /** T3 Code's own settings: Auto balance on, with these machine weights. */
    function balancing(t3Home: string, settings: Record<string, unknown>) {
        mkdirSync(join(t3Home, 'userdata'), { recursive: true });
        writeFileSync(join(t3Home, 'userdata', 'client-settings.json'), JSON.stringify(settings));
    }

    async function linked(
        options: {
            status?: 'reachable' | 'expired';
            repository?: FakeProject['repositoryIdentity'];
            chunkDelayMs?: number;
            timeouts?: T3CodeProviderOptions['timeouts'];
        } = {},
    ) {
        let server: FakeT3Server | undefined;
        const t3Home = projectDir();
        balancing(t3Home, { loadBalancingEnabled: true, loadBalancingWeights: {} });
        const context = await setup(2, {
            createPairingCode: async () => server?.issuePairingCode(),
            t3Home,
            ...(options.chunkDelayMs ? { chunkDelayMs: options.chunkDelayMs } : {}),
            ...(options.timeouts ? { timeouts: options.timeouts } : {}),
        });
        server = context.server;
        server.projects[0]!.repositoryIdentity = options.repository ?? { canonicalKey: REPO };
        server.linkedMachines.push({
            environmentId: 'env/mac',
            label: 'MacBook',
            ...(options.status ? { status: options.status } : {}),
            projects: [
                { id: 'other', title: 'other', workspaceRoot: '/Users/me/other' },
                {
                    id: 'mac-site',
                    title: 'site',
                    workspaceRoot: '/Users/me/site',
                    repositoryIdentity: { canonicalKey: REPO },
                },
            ],
        });
        await context.provider.start();
        await ready(context.provider);
        return { ...context, t3Home };
    }

    it('lists this machine first, then the linked ones, signing in to MCP on its own', async () => {
        const { provider, credentials, server } = await linked();
        await expect(provider.listMachines()).resolves.toEqual({
            machines: [
                { id: 'env-test', label: 'This machine', reachable: true },
                { id: 'env/mac', label: 'MacBook', reachable: true },
            ],
            defaultMachine: 'env-test',
            auto: true,
        });
        // The MCP token is kept apart; the WebSocket's pairing stays the last one.
        await expect(credentials.getMcp(server.url)).resolves.toMatchObject({
            token: server.mcpToken,
        });
        await expect(credentials.get(server.url)).resolves.toMatchObject({ token: server.token });
    });

    it('starts, follows, answers and stops a thread on a linked machine', async () => {
        const { provider, server } = await linked();
        const created = await provider.createThread({
            title: 'Make it blue',
            text: 'Make the button blue',
            attachments: [{ name: 'shot.png', mimeType: 'image/png', dataUrl: PNG }],
            machine: 'env/mac',
        });
        const [remote] = server.remoteThreads.values();
        expect(remote).toMatchObject({ environmentId: 'env/mac', projectId: 'mac-site' });
        expect(created.providerThreadId).toBe(`env%2Fmac/${remote!.id}`);
        expect(created.machine).toBe('MacBook');
        expect(created.url).toBe(`t3code://threads/env%2Fmac/${remote!.id}`);
        expect(provider.threadUrl(created.providerThreadId)).toBe(created.url);
        expect(server.callsOf('mcp:t3_thread_launch')[0]).toMatchObject({
            environmentId: 'env/mac',
            projectId: 'mac-site',
            message: expect.stringContaining("Screenshots can't be sent"),
            // Said, so a project there that defaults to worktrees doesn't make one.
            workspaceStrategy: { type: 'root' },
        });
        // Nothing went to this machine's T3 Code.
        expect(server.threads.size).toBe(0);

        const { sink, messages, statuses } = recordingSink();
        provider.watch(created.providerThreadId, sink);
        await waitFor(() => statuses.at(-1) === 'idle' && messages.size === 2, {
            message: 'remote reply',
        });
        expect([...messages.values()].map(m => [m.role, m.text, m.streaming])).toEqual([
            ['user', expect.stringContaining('Make the button blue'), false],
            ['assistant', 'Done: Make the button blue', false],
        ]);

        await provider.sendMessage({
            providerThreadId: created.providerThreadId,
            text: 'Darker please',
            attachments: [],
        });
        await waitFor(() => messages.size === 4 && statuses.at(-1) === 'idle', {
            message: 'second reply',
        });
        expect(server.callsOf('mcp:t3_thread_send')[0]).toMatchObject({
            environmentId: 'env/mac',
            threadId: remote!.id,
            message: 'Darker please',
        });

        await provider.interrupt(created.providerThreadId);
        expect(server.callsOf('mcp:t3_thread_interrupt')[0]).toMatchObject({
            environmentId: 'env/mac',
            threadId: remote!.id,
        });
    });

    it("starts a new worktree from what that machine's checkout has", async () => {
        const { provider, server } = await linked();
        await provider.createThread({
            title: 'Make it blue',
            text: 'Make the button blue',
            attachments: [],
            machine: 'env/mac',
            workspace: 'worktree',
        });
        expect(server.callsOf('mcp:t3_thread_launch')[0]?.workspaceStrategy).toEqual({
            type: 'worktree',
            baseRef: 'HEAD',
            startFromOrigin: false,
        });
    });

    it('says where the thread is after a reply sent while it was being read', async () => {
        const { provider, server } = await linked();
        const created = await provider.createThread({
            title: 't',
            text: 'one',
            attachments: [],
            machine: 'env/mac',
        });
        const { sink, messages, statuses } = recordingSink();
        provider.watch(created.providerThreadId, sink);
        await waitFor(() => statuses.at(-1) === 'idle' && messages.size === 2, {
            message: 'first reply',
        });

        // The next read is answered late: it saw the thread before the reply below.
        let held = false;
        let release = () => {};
        server.holdMcpReply = tool => {
            if (tool !== 't3_thread_read' || held) return undefined;
            held = true;
            return new Promise<void>(resolve => {
                release = resolve;
            });
        };
        await waitFor(() => held, { message: 'a read under way' });
        const before = statuses.length;
        await provider.sendMessage({
            providerThreadId: created.providerThreadId,
            text: 'two',
            attachments: [],
        });
        const [remote] = server.remoteThreads.values();
        await waitFor(() => remote?.activeRunId === null, { message: 'second turn done' });
        release();
        // The bridge shows a pin as working once it's answered, so it has to hear idle again.
        await waitFor(() => statuses.length > before && messages.size === 4, {
            message: 'status after the reply',
        });
        expect(statuses.slice(before)).toEqual(['idle']);
    });

    it('finds the repository of a project it just added to T3 Code', async () => {
        let server: FakeT3Server | undefined;
        const context = await setup(2, {
            seedProject: false,
            createPairingCode: async () => server?.issuePairingCode(),
        });
        server = context.server;
        server.linkedMachines.push({
            environmentId: 'env/mac',
            label: 'MacBook',
            projects: [
                {
                    id: 'mac-site',
                    title: 'site',
                    workspaceRoot: '/Users/me/site',
                    repositoryIdentity: { canonicalKey: REPO },
                },
            ],
        });
        await context.provider.start();
        await ready(context.provider);
        const input = { title: 't', text: 'x', attachments: [], machine: 'env/mac' };
        await expect(context.provider.createThread(input)).rejects.toThrow(/no git remote/);

        // T3 Code reads the git remote itself; the project Tencil added doesn't carry it.
        server.projects[0]!.repositoryIdentity = { canonicalKey: REPO };
        await context.provider.createThread(input);
        expect([...server.remoteThreads.values()]).toMatchObject([{ projectId: 'mac-site' }]);
    });

    it('re-opens a lost MCP session and signs in again when the token is refused', async () => {
        const { provider, server, credentials } = await linked();
        await provider.listMachines();
        server.dropMcpSessions();
        await expect(provider.listMachines()).resolves.toMatchObject({
            machines: [expect.anything(), expect.objectContaining({ id: 'env/mac' })],
        });
        await credentials.setMcp(server.url, {
            token: 'stale',
            scope: '',
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
        const fresh = new T3CodeProvider({
            projectRoot: server.projects[0]!.workspaceRoot,
            baseUrl: server.url,
            credentials,
            timeouts: FAST,
            createPairingCode: async () => server.issuePairingCode(),
        });
        cleanup.push(() => fresh.dispose());
        await fresh.start();
        await ready(fresh);
        await expect(fresh.listMachines()).resolves.toMatchObject({
            machines: [expect.anything(), expect.objectContaining({ id: 'env/mac' })],
        });
        await expect(credentials.getMcp(server.url)).resolves.toMatchObject({
            token: server.mcpToken,
        });
    });

    it('offers only this machine when it cannot sign in to MCP', async () => {
        const { provider } = await setup(2, { createPairingCode: async () => undefined });
        await provider.start();
        await ready(provider);
        await expect(provider.listMachines()).resolves.toEqual({
            machines: [{ id: 'env-test', label: 'This machine', reachable: true }],
            defaultMachine: 'env-test',
        });
    });

    it("says so when the machine isn't reachable or lacks the repository", async () => {
        const { provider, server } = await linked({ status: 'expired' });
        const machines = await provider.listMachines();
        expect(machines.machines[1]).toMatchObject({
            reachable: false,
            detail: expect.stringMatching(/expired/),
        });
        const input = { title: 't', text: 'x', attachments: [], machine: 'env/mac' };
        await expect(provider.createThread(input)).rejects.toThrow(/can't be reached/);

        server.linkedMachines[0]!.status = 'reachable';
        server.linkedMachines[0]!.projects.pop();
        await expect(provider.createThread(input)).rejects.toThrow(/no T3 Code project/);
    });

    describe('cloning the project onto a machine that lacks it', () => {
        const input = { title: 't', text: 'x', attachments: [], machine: 'env/mac' };
        const remoteUrl = 'git@github.com:acme/site.git';

        async function lacking(origin?: { canonicalKey: string; remoteUrl: string }) {
            const context = await linked({
                repository: {
                    canonicalKey: REPO,
                    locator: { remoteUrl },
                    ...(origin && { origin }),
                },
            });
            const mac = context.server.linkedMachines[0]!;
            mac.projects = ['blog', 'shop'].map(name => ({
                id: name,
                title: name,
                workspaceRoot: `/Users/me/Code/${name}`,
                repositoryIdentity: { canonicalKey: `github.com/acme/${name}` },
            }));
            const calls = (tool: string) =>
                context.server.calls.filter(call => call.tag === `mcp:${tool}`);
            return { ...context, mac, calls };
        }

        it('says what is missing, then clones it, adds it and starts there', async () => {
            const { provider, server, mac, calls } = await lacking();
            await expect(provider.createThread(input)).rejects.toMatchObject({
                name: 'MissingProjectError',
                missing: {
                    machine: { id: 'env/mac', label: 'MacBook' },
                    repository: REPO,
                    folder: '/Users/me/Code/site',
                },
            });

            // Two pins waiting for the same clone share it.
            const folder = '/Users/me/Code/site';
            await Promise.all([
                provider.cloneProject({ machine: 'env/mac', folder }),
                provider.cloneProject({ machine: 'env/mac', folder }),
            ]);
            expect(calls('t3_project_clone').map(call => call.payload)).toEqual([
                { environmentId: 'env/mac', remoteUrl, destinationPath: folder },
            ]);
            expect(mac.projects.at(-1)).toMatchObject({ workspaceRoot: folder });

            // T3 Code hasn't read the new project's remote yet, and it starts there anyway.
            await provider.createThread(input);
            expect([...server.remoteThreads.values()][0]?.projectId).toBe(mac.projects.at(-1)?.id);
        });

        it("clones the user's fork, not the repository it came from", async () => {
            const { provider, calls } = await lacking({
                canonicalKey: 'github.com/me/site',
                remoteUrl: 'git@github.com:me/site.git',
            });
            await provider.cloneProject({ machine: 'env/mac', folder: '/Users/me/site' });
            expect(calls('t3_project_clone')[0]?.payload).toMatchObject({
                remoteUrl: 'git@github.com:me/site.git',
            });
        });

        it('uses the clone it made when only adding it failed', async () => {
            const { provider, mac } = await lacking();
            mac.createError = 'orchestration_error: Busy.';
            const clone = { machine: 'env/mac', folder: '/Users/me/Code/site' };
            await expect(provider.cloneProject(clone)).rejects.toThrow('Busy.');
            mac.createError = undefined;
            await provider.cloneProject(clone);
            expect(mac.projects.at(-1)?.workspaceRoot).toBe(clone.folder);
        });

        it('clones to the folder asked for now, and again once the first is gone', async () => {
            const { provider, mac } = await lacking();
            mac.createError = 'orchestration_error: Busy.';
            const clone = (folder: string) => provider.cloneProject({ machine: 'env/mac', folder });
            await expect(clone('/Users/me/a')).rejects.toThrow('Busy.');
            await expect(clone('/Users/me/b')).rejects.toThrow('Busy.');
            // Not the one of an earlier try: that's in use like any other.
            await expect(clone('/Users/me/a')).rejects.toThrow(/is not empty/);

            mac.createError = undefined;
            mac.folders = [];
            await clone('/Users/me/b');
            expect(mac.folders).toEqual(['/Users/me/b']);
            expect(mac.projects.at(-1)?.workspaceRoot).toBe('/Users/me/b');
        });

        it('refuses another folder while a clone is under way', async () => {
            const { provider, calls } = await lacking();
            const clone = (folder: string) => provider.cloneProject({ machine: 'env/mac', folder });
            const first = clone('/Users/me/a');
            await expect(clone('/Users/me/b')).rejects.toThrow('being cloned to /Users/me/a');
            await first;
            expect(calls('t3_project_clone')).toHaveLength(1);
        });

        it('offers it again for a project removed there since', async () => {
            const { provider, mac, server } = await lacking();
            const clone = { machine: 'env/mac', folder: '/Users/me/Code/site' };
            await provider.cloneProject(clone);
            await provider.createThread(input);
            mac.projects.pop();
            await expect(provider.createThread(input)).rejects.toMatchObject({
                name: 'MissingProjectError',
            });

            // Added again by hand: found, and started at the first try.
            await provider.createThread(input).catch(() => {});
            mac.projects.push({
                id: 'again',
                title: 'site',
                workspaceRoot: '/Users/me/again',
                repositoryIdentity: { canonicalKey: REPO },
            });
            await provider.createThread(input);
            expect([...server.remoteThreads.values()].at(-1)?.projectId).toBe('again');
        });

        it('clones nothing when the project was added there meanwhile', async () => {
            const { provider, mac, calls } = await lacking();
            mac.projects.push({
                id: 'mac-site',
                title: 'site',
                workspaceRoot: '/Users/me/elsewhere',
                repositoryIdentity: { canonicalKey: REPO },
            });
            await provider.cloneProject({ machine: 'env/mac', folder: '/Users/me/Code/site' });
            expect(calls('t3_project_clone')).toHaveLength(0);
        });

        it('waits longer for a clone than for other calls, but not forever', async () => {
            const { provider, server } = await lacking();
            server.holdMcpReply = tool =>
                tool === 't3_project_clone'
                    ? new Promise(resolve => setTimeout(resolve, FAST.rpcMs + 300))
                    : undefined;
            await provider.cloneProject({ machine: 'env/mac', folder: '/Users/me/Code/site' });

            const slow = await lacking();
            slow.server.holdMcpReply = tool =>
                tool === 't3_project_clone'
                    ? new Promise(resolve => setTimeout(resolve, FAST.cloneMs + 300))
                    : undefined;
            await expect(
                slow.provider.cloneProject({ machine: 'env/mac', folder: '/Users/me/Code/site' }),
            ).rejects.toThrow(/took too long/);
        });

        it('says why it could not clone', async () => {
            const { provider, mac } = await lacking();
            const clone = (folder: string) => provider.cloneProject({ machine: 'env/mac', folder });
            await expect(clone('Code/site')).rejects.toThrow(/whole path/);
            await expect(clone('/Users/me/Code/blog')).rejects.toThrow(
                "Couldn't clone onto MacBook: Destination path already exists and is not empty.",
            );
            mac.cloneError =
                'invalid_request: Invalid parameters for tool \'t3_project_clone\': Unknown argument "environmentId". Accepted arguments: remoteUrl.';
            await expect(clone('/Users/me/Code/site')).rejects.toThrow(/too old to clone/);
            mac.status = 'unreachable';
            await expect(clone('/Users/me/Code/site')).rejects.toThrow(/can't be reached/);
        });

        it('suggests a folder next to most repositories there', () => {
            expect(suggestFolder(['/home/a/x', '/home/a/Code/y', '/home/a/Code/z'], 'site')).toBe(
                '/home/a/Code/site',
            );
            expect(suggestFolder(['C:\\code\\x'], 'site')).toBe('C:\\code\\site');
            expect(suggestFolder([], 'site')).toBe('~/site');
        });
    });

    it("lists a linked machine's models and starts its thread on the picked one", async () => {
        const { provider, server } = await linked();
        server.linkedMachines[0]!.agents = [
            {
                providerInstanceId: 'claudeAgent',
                driverKind: 'claudeAgent',
                displayName: 'Claude',
                models: [
                    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
                    { id: 'claude-haiku-5-5' },
                ],
                constraints: [],
            },
            {
                providerInstanceId: 'opencode',
                driverKind: 'opencode',
                displayName: 'OpenCode',
                models: [{ id: 'big' }],
                constraints: ['Provider instance is disabled.'],
            },
        ];
        await expect(provider.listModels('env/mac')).resolves.toEqual({
            models: [
                {
                    id: 'claudeAgent/claude-opus-5-5',
                    label: 'Claude Opus 5.5',
                    group: 'Claude',
                    agent: 'claudeAgent',
                },
                {
                    id: 'claudeAgent/claude-haiku-5-5',
                    label: 'claude-haiku-5-5',
                    group: 'Claude',
                    agent: 'claudeAgent',
                },
            ],
            // It has none of its own, and this machine's isn't there: the first one listed.
            defaultModel: 'claudeAgent/claude-opus-5-5',
        });
        // This machine's id is this machine's list, and so is Auto's: it may pick this one.
        expect((await provider.listModels('env-test')).defaultModel).toBeDefined();
        expect((await provider.listModels(AUTO_MACHINE)).defaultModel).toBeDefined();

        const input = { title: 't', text: 'x', attachments: [], machine: 'env/mac' };
        await provider.createThread({ ...input, model: 'claudeAgent/claude-haiku-5-5' });
        // A pick only this machine has runs the linked machine's default.
        await provider.createThread({ ...input, model: 'codex/gpt-5' });
        expect([...server.remoteThreads.values()].map(remote => remote.modelSelection)).toEqual([
            { instanceId: 'claudeAgent', model: 'claude-haiku-5-5' },
            { instanceId: 'claudeAgent', model: 'claude-opus-5-5' },
        ]);
    });

    describe('default model of a linked machine', () => {
        const input = { title: 't', text: 'x', attachments: [], machine: 'env/mac' };
        const agents = () => [
            {
                providerInstanceId: 'claudeAgent',
                driverKind: 'claudeAgent',
                displayName: 'Claude',
                models: [{ id: 'claude-haiku-5-5' }],
                unlisted: [{ id: 'claude-old', label: 'Claude Old' }],
                constraints: [],
            },
            {
                providerInstanceId: 'codex',
                driverKind: 'codex',
                displayName: 'Codex',
                models: [{ id: 'gpt-test', label: 'GPT Test' }],
                constraints: [] as string[],
            },
        ];
        const launched = (server: FakeT3Server) =>
            [...server.remoteThreads.values()].map(remote => remote.modelSelection);

        it("is this machine's, when the linked one has it", async () => {
            const { provider, server } = await linked();
            server.linkedMachines[0]!.agents = agents();
            const here = (await provider.listModels()).defaultModel;
            expect(here).toBe('codex/gpt-test');
            expect((await provider.listModels('env/mac')).defaultModel).toBe(here);
            await provider.createThread(input);
            expect(launched(server)).toEqual([{ instanceId: 'codex', model: 'gpt-test' }]);
        });

        it('skips an agent that cannot run there', async () => {
            const { provider, server } = await linked();
            server.linkedMachines[0]!.agents = agents();
            server.linkedMachines[0]!.agents[1]!.constraints = ['Provider is not authenticated.'];
            expect((await provider.listModels('env/mac')).defaultModel).toBe(
                'claudeAgent/claude-haiku-5-5',
            );
        });

        it("is the project's own there, which T3 Code applies itself", async () => {
            const { provider, server } = await linked();
            server.linkedMachines[0]!.agents = agents();
            const project = server.linkedMachines[0]!.projects[1]!;
            project.defaultModelSelection = { instanceId: 'claudeAgent', model: 'claude-old' };
            // Not on T3 Code's short list, so it's added: the composer shows it by name.
            const { models, defaultModel } = await provider.listModels('env/mac');
            expect(defaultModel).toBe('claudeAgent/claude-old');
            expect(models.at(-1)).toMatchObject({ id: defaultModel, label: 'Claude Old' });
            await provider.createThread(input);
            expect(launched(server)).toEqual([undefined]);

            // Changed there since: read again with the next list.
            project.defaultModelSelection = null;
            expect((await provider.listModels('env/mac')).defaultModel).toBe('codex/gpt-test');
        });

        it("stays unknown when the project's is gone or cannot be read", async () => {
            const { provider, server } = await linked();
            server.linkedMachines[0]!.agents = agents();
            const project = server.linkedMachines[0]!.projects[1]!;
            project.defaultModelSelection = { instanceId: 'claudeAgent', model: 'claude-gone' };
            const list = await provider.listModels('env/mac');
            expect(list.models).toHaveLength(2);
            expect(list.defaultModel).toBeUndefined();

            server.linkedMachines[0]!.readError = 'orchestration_error: Try again later.';
            const failed = await provider.listModels('env/mac');
            expect(failed.models).toHaveLength(2);
            expect(failed.defaultModel).toBeUndefined();

            // A failure isn't kept: the launch reads it again.
            delete server.linkedMachines[0]!.readError;
            project.defaultModelSelection = null;
            await provider.createThread(input);
            expect(launched(server)).toEqual([{ instanceId: 'codex', model: 'gpt-test' }]);
        });

        it("takes along this machine's options that the model has there", async () => {
            const { provider, server } = await linked();
            server.settings = {
                defaultModelSelection: {
                    instanceId: 'codex',
                    model: 'gpt-test',
                    options: [
                        { id: 'effort', value: 'high' },
                        { id: 'speed', value: 'warp' },
                        { id: 'unknown', value: true },
                    ],
                },
            };
            server.linkedMachines[0]!.agents = agents();
            server.linkedMachines[0]!.agents[1]!.models = [
                {
                    id: 'gpt-test',
                    options: [
                        { id: 'effort', values: ['low', 'high'] },
                        { id: 'speed', values: ['normal'] },
                    ],
                },
            ];
            await provider.createThread(input);
            expect(launched(server)).toEqual([
                {
                    instanceId: 'codex',
                    model: 'gpt-test',
                    options: [{ id: 'effort', value: 'high' }],
                },
            ]);
        });

        it('runs what the composer showed, however long the comment took', async () => {
            const { provider, server } = await linked();
            server.linkedMachines[0]!.agents = agents();
            expect((await provider.listModels('env/mac')).defaultModel).toBe('codex/gpt-test');
            server.settings = {
                defaultModelSelection: { instanceId: 'claudeAgent', model: 'claude-haiku-5-5' },
            };
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                vi.setSystemTime(Date.now() + 5 * 60_000);
                await provider.createThread(input);
            } finally {
                vi.useRealTimers();
            }
            expect(launched(server)).toEqual([{ instanceId: 'codex', model: 'gpt-test' }]);
        });

        it('finds a project that was removed and added again', async () => {
            const { provider, server } = await linked();
            server.linkedMachines[0]!.agents = agents();
            await provider.listModels('env/mac');
            const project = server.linkedMachines[0]!.projects[1]!;
            project.id = 'mac-site-again';
            project.defaultModelSelection = {
                instanceId: 'claudeAgent',
                model: 'claude-haiku-5-5',
            };
            expect((await provider.listModels('env/mac')).defaultModel).toBe(
                'claudeAgent/claude-haiku-5-5',
            );
        });

        it('is known before the project is there', async () => {
            const { provider, server } = await linked({
                repository: {
                    canonicalKey: REPO,
                    locator: { remoteUrl: `https://${REPO}.git` },
                },
            });
            server.linkedMachines[0]!.agents = agents();
            server.linkedMachines[0]!.projects.pop();
            expect((await provider.listModels('env/mac')).defaultModel).toBe('codex/gpt-test');
        });
    });

    it('offers no models for a linked machine whose T3 Code cannot list them', async () => {
        const { provider, server } = await linked();
        await expect(provider.listModels('env/mac')).resolves.toEqual({ models: [] });
        // The composer offered no pick there, so a saved one runs that machine's default.
        await provider.createThread({
            title: 't',
            text: 'x',
            attachments: [],
            machine: 'env/mac',
            model: 'claudeAgent/claude-opus-5-5',
        });
        expect([...server.remoteThreads.values()][0]?.modelSelection).toBeUndefined();
    });

    it('reuses the model list the composer just read, for a while', async () => {
        const { provider, server } = await linked();
        server.linkedMachines[0]!.agents = [
            {
                providerInstanceId: 'claudeAgent',
                driverKind: 'claudeAgent',
                displayName: 'Claude',
                models: [{ id: 'claude-haiku-5-5' }],
                constraints: [],
            },
        ];
        const asked = () =>
            server.calls.filter(call => call.tag === 'mcp:orchestrator_capabilities').length;
        const input = {
            title: 't',
            text: 'x',
            attachments: [],
            machine: 'env/mac',
            model: 'claudeAgent/claude-haiku-5-5',
        };
        await provider.listModels('env/mac');
        await provider.createThread(input);
        expect(asked()).toBe(1);
        // The composer asks again each time it opens.
        await provider.listModels('env/mac');
        expect(asked()).toBe(2);

        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(Date.now() + 61_000);
            await provider.createThread(input);
        } finally {
            vi.useRealTimers();
        }
        expect(asked()).toBe(3);
        expect([...server.remoteThreads.values()].map(remote => remote.modelSelection)).toEqual([
            { instanceId: 'claudeAgent', model: 'claude-haiku-5-5' },
            { instanceId: 'claudeAgent', model: 'claude-haiku-5-5' },
        ]);
    });

    it("fails a picked model when the linked machine's models can't be read now", async () => {
        const { provider, server } = await linked();
        server.linkedMachines[0]!.agentsError = 'orchestration_error: MacBook did not answer.';
        await expect(provider.listModels('env/mac')).resolves.toEqual({ models: [] });
        const input = { title: 't', text: 'x', attachments: [], machine: 'env/mac' };
        await expect(
            provider.createThread({ ...input, model: 'claudeAgent/claude-haiku-5-5' }),
        ).rejects.toThrow(
            "Couldn't check that MacBook has the picked model, so no thread was started: MacBook did not answer.",
        );
        expect(server.remoteThreads.size).toBe(0);
        // Without a pick there is nothing to check.
        await provider.createThread(input);
        expect(server.remoteThreads.size).toBe(1);

        // A failure isn't kept: the next launch asks again.
        delete server.linkedMachines[0]!.agentsError;
        server.linkedMachines[0]!.agents = [
            {
                providerInstanceId: 'claudeAgent',
                driverKind: 'claudeAgent',
                displayName: 'Claude',
                models: [{ id: 'claude-haiku-5-5' }],
                constraints: [],
            },
        ];
        await provider.createThread({ ...input, model: 'claudeAgent/claude-haiku-5-5' });
        expect([...server.remoteThreads.values()].at(-1)?.modelSelection).toEqual({
            instanceId: 'claudeAgent',
            model: 'claude-haiku-5-5',
        });
    });

    describe("a pick T3 Code left off a linked machine's short list", () => {
        const input = { title: 't', text: 'x', attachments: [], machine: 'env/mac' };
        const old = 'claudeAgent/claude-old';
        const linkedWithAgents = async (constraints: string[] = []) => {
            const context = await linked();
            context.server.linkedMachines[0]!.agents = [
                {
                    providerInstanceId: 'codex',
                    driverKind: 'codex',
                    displayName: 'Codex',
                    models: [{ id: 'gpt-test', label: 'GPT Test' }],
                    constraints: [],
                },
                {
                    providerInstanceId: 'claudeAgent',
                    driverKind: 'claudeAgent',
                    displayName: 'Claude',
                    models: [{ id: 'claude-haiku-5-5' }],
                    unlisted: [
                        { id: 'claude-old-mini', label: 'Claude Old Mini' },
                        { id: 'claude-old', label: 'Claude Old' },
                    ],
                    constraints,
                },
            ];
            const { server } = context;
            return {
                ...context,
                launched: () =>
                    [...server.remoteThreads.values()].map(remote => remote.modelSelection),
                /** What each `orchestrator_capabilities` searched for; undefined for the list. */
                asked: () =>
                    server.calls
                        .filter(call => call.tag === 'mcp:orchestrator_capabilities')
                        .map(call => (call.payload as { search?: string }).search),
            };
        };

        it('runs when the machine has it', async () => {
            const { provider, launched, asked } = await linkedWithAgents();
            await provider.createThread({ ...input, model: old });
            await provider.createThread({ ...input, model: old });
            expect(launched()).toEqual([
                { instanceId: 'claudeAgent', model: 'claude-old' },
                { instanceId: 'claudeAgent', model: 'claude-old' },
            ]);
            expect(asked()).toEqual([undefined, 'claude-old']);
        });

        it('is found for an agent with nothing on that list', async () => {
            const { provider, server, launched } = await linkedWithAgents();
            server.linkedMachines[0]!.agents![1]!.models = [];
            await provider.createThread({ ...input, model: old });
            expect(launched()).toEqual([{ instanceId: 'claudeAgent', model: 'claude-old' }]);
        });

        it("runs the machine's default when it isn't there either", async () => {
            const { provider, launched, asked } = await linkedWithAgents();
            // Only part of a model's name: the search finds others, not this one.
            const missing = 'claudeAgent/claude';
            expect((await provider.listModels('env/mac', missing)).models).toHaveLength(2);
            await provider.createThread({ ...input, model: missing });
            expect(launched()).toEqual([{ instanceId: 'codex', model: 'gpt-test' }]);
            // The launch goes by what the composer found.
            expect(asked()).toEqual([undefined, 'claude']);
        });

        it("starts nothing when the search fails or doesn't answer", async () => {
            const { provider, server, launched } = await linkedWithAgents();
            await provider.listModels('env/mac');
            server.linkedMachines[0]!.agentsError = 'orchestration_error: MacBook did not answer.';
            await expect(provider.createThread({ ...input, model: old })).rejects.toThrow(
                "Couldn't check that MacBook has the picked model, so no thread was started: MacBook did not answer.",
            );
            delete server.linkedMachines[0]!.agentsError;
            server.holdMcpReply = tool =>
                tool === 'orchestrator_capabilities'
                    ? new Promise(resolve => setTimeout(resolve, FAST.rpcMs + 300))
                    : undefined;
            await expect(provider.createThread({ ...input, model: old })).rejects.toThrow(
                "Couldn't check that MacBook has the picked model, so no thread was started: ",
            );
            expect(launched()).toEqual([]);
        });

        it('is not searched for when its agent is missing or cannot run there', async () => {
            const { provider, launched, asked } = await linkedWithAgents(['Not signed in.']);
            await provider.createThread({ ...input, model: old });
            await provider.createThread({ ...input, model: 'opencode/big' });
            expect(launched()).toEqual([
                { instanceId: 'codex', model: 'gpt-test' },
                { instanceId: 'codex', model: 'gpt-test' },
            ]);
            expect(asked()).toEqual([undefined]);
        });

        it('costs no search for a listed pick, or without one', async () => {
            const { provider, asked } = await linkedWithAgents();
            await provider.createThread(input);
            await provider.createThread({ ...input, model: 'claudeAgent/claude-haiku-5-5' });
            expect(asked()).toEqual([undefined]);
        });

        it('costs no search on a T3 Code too old to list models', async () => {
            const { provider, server, launched, asked } = await linkedWithAgents();
            delete server.linkedMachines[0]!.agents;
            await provider.createThread({ ...input, model: old });
            expect(launched()).toEqual([undefined]);
            expect(asked()).toEqual([undefined]);
        });

        it('is on the list the composer gets, for the launch to use', async () => {
            const { provider, server, launched, asked } = await linkedWithAgents();
            const listed = await provider.listModels('env/mac', old);
            expect(listed.models.map(model => model.id)).toEqual([
                'codex/gpt-test',
                'claudeAgent/claude-haiku-5-5',
                old,
            ]);
            expect(listed.defaultModel).toBe('codex/gpt-test');
            await provider.createThread({ ...input, model: old });
            expect(launched()).toEqual([{ instanceId: 'claudeAgent', model: 'claude-old' }]);
            expect(asked()).toEqual([undefined, 'claude-old']);

            // Only the search fails: the rest of the list is still good.
            server.holdMcpReply = tool =>
                tool === 'orchestrator_capabilities' && asked().at(-1) === 'claude-old'
                    ? new Promise(resolve => setTimeout(resolve, FAST.rpcMs + 300))
                    : undefined;
            expect((await provider.listModels('env/mac', old)).models).toHaveLength(2);
        });
    });

    it('never falls back to this machine when the picked one is gone', async () => {
        const { provider, server } = await linked();
        const input = { title: 't', text: 'x', attachments: [], machine: 'env-gone' };
        await expect(provider.createThread(input)).rejects.toThrow(/no longer linked/);
        expect(server.threads.size).toBe(0);
        expect(server.remoteThreads.size).toBe(0);
    });

    it('fails a saved pick when T3 Code cannot be signed in to', async () => {
        const { provider, server } = await setup(2, { createPairingCode: async () => undefined });
        await provider.start();
        await ready(provider);
        const input = { title: 't', text: 'x', attachments: [], machine: 'env/mac' };
        await expect(provider.createThread(input)).rejects.toThrow(/Couldn't reach the machine/);
        expect(server.threads.size).toBe(0);
    });

    it('says why it cannot sign in to reach other machines', async () => {
        const { provider, server } = await setup(2, {
            createPairingCode: async () => {
                throw new Error("The T3 Code at here isn't the one whose data is in there");
            },
        });
        await provider.start();
        await ready(provider);
        const input = { title: 't', text: 'x', attachments: [], machine: 'env/mac' };
        await expect(provider.createThread(input)).rejects.toThrow(
            /Couldn't sign in to T3 Code to reach other machines: The T3 Code at here isn't the one/,
        );
        expect(server.calls.some(call => call.tag.startsWith('mcp'))).toBe(false);
    });

    it('keeps following a long thread and stops when it is deleted there', async () => {
        const { provider, server } = await linked();
        const created = await provider.createThread({
            title: 't',
            text: 'one',
            attachments: [],
            machine: 'env/mac',
        });
        const { sink, messages, isGone } = recordingSink();
        provider.watch(created.providerThreadId, sink);
        const replied = (text: string) =>
            waitFor(() => [...messages.values()].some(m => m.text === `Done: ${text}`), {
                message: `reply to ${text}`,
            });
        await replied('one');
        for (const [text, previous] of [
            ['two', 'one'],
            ['three', 'two'],
        ] as const) {
            await replied(previous);
            await provider.sendMessage({
                providerThreadId: created.providerThreadId,
                text,
                attachments: [],
            });
        }
        // Six items read in pages of two; the newest still arrives.
        await waitFor(() => [...messages.values()].some(m => m.text === 'Done: three'), {
            message: 'third reply',
        });
        expect([...messages.values()].map(m => m.text)).toEqual([
            expect.stringContaining('one'),
            'Done: one',
            'two',
            'Done: two',
            'three',
            'Done: three',
        ]);
        const [remote] = server.remoteThreads.keys();
        server.remoteThreads.delete(remote!);
        await provider
            .sendMessage({
                providerThreadId: created.providerThreadId,
                text: 'four',
                attachments: [],
            })
            .catch(() => undefined);
        await waitFor(isGone, { message: 'gone' });
    });

    describe('Auto balance', { timeout: 30_000 }, () => {
        const auto = { title: 't', text: 'x', attachments: [], machine: AUTO_MACHINE };
        /** CPU cores, share of CPU in use, free memory in GB (of 16). */
        const load = (cpuCount: number, cpuUsedPercent: number, memoryAvailableGb: number) => ({
            cpuCount,
            cpuUsedPercent,
            memoryAvailableGb,
            memoryTotalGb: 16,
        });
        /** An agent at work in this machine's checkout of the project. */
        const busyHere = (server: FakeT3Server, worktreePath?: string) =>
            server.addThread({
                projectId: 'proj-1',
                title: 'busy',
                sessionStatus: 'running',
                ...(worktreePath ? { worktreePath } : {}),
            });
        /** A machine that doesn't answer in time isn't picked, so a busy one gets longer. */
        const PATIENT = { ...FAST, httpMs: 10_000, rpcMs: 10_000 };
        /** Turns that don't end during a test, for one that counts on agents still working. */
        const TURNS_STAY_OPEN = { chunkDelayMs: 60_000 };
        /** This machine at half load, the MacBook with more room to spare. */
        async function balanced(options: { chunkDelayMs?: number } = {}) {
            const context = await linked({ ...options, timeouts: PATIENT });
            context.server.load = load(8, 50, 8);
            context.server.linkedMachines[0]!.load = load(12, 10, 12);
            return context;
        }

        it('picks the machine with the most room, as T3 Code does', async () => {
            const { provider, server } = await balanced();
            const created = await provider.createThread(auto);
            const [remote] = server.remoteThreads.values();
            expect(remote).toMatchObject({ environmentId: 'env/mac', projectId: 'mac-site' });
            expect(created).toMatchObject({
                providerThreadId: `env%2Fmac/${remote!.id}`,
                machine: 'MacBook',
            });
            expect(server.callsOf('mcp:t3_environment_read')).toEqual(
                expect.arrayContaining([{}, { environmentId: 'env/mac' }]),
            );
        });

        it("weighs machines with the user's weights from T3 Code", async () => {
            const { provider, server, t3Home } = await balanced();
            balancing(t3Home, {
                loadBalancingEnabled: true,
                loadBalancingWeights: { 'env-test': 100, 'env/mac': 10 },
            });
            const created = await provider.createThread(auto);
            expect(created.machine).toBeUndefined();
            expect(server.threads.has(created.providerThreadId)).toBe(true);
        });

        it('leaves out a machine where an agent works in the checkout, not in a worktree', async () => {
            const { provider, server } = await balanced(TURNS_STAY_OPEN);
            server.load = load(16, 0, 16);
            // An agent in a worktree of its own doesn't touch these files.
            busyHere(server, '/worktrees/acme-other');
            const first = await provider.createThread(auto);
            expect(first.machine).toBeUndefined();
            // That agent works in the checkout now, so the next one goes elsewhere.
            const second = await provider.createThread(auto);
            expect(second.machine).toBe('MacBook');
            expect(server.callsOf('mcp:t3_thread_list')[0]).toMatchObject({
                environmentId: 'env/mac',
                projectId: 'mac-site',
            });
        });

        it('spreads comments sent together, roomiest first', async () => {
            const { provider, server } = await balanced(TURNS_STAY_OPEN);
            server.load = load(4, 50, 4);
            server.linkedMachines.push({
                environmentId: 'env/box',
                label: 'Box',
                load: load(32, 10, 16),
                projects: [
                    {
                        id: 'box-site',
                        title: 'site',
                        workspaceRoot: '/home/me/site',
                        repositoryIdentity: { canonicalKey: REPO },
                    },
                ],
            });
            const created = await Promise.all([
                provider.createThread(auto),
                provider.createThread(auto),
                provider.createThread(auto),
                provider.createThread(auto),
            ]);
            // Each takes the roomiest machine without an agent; then all have one.
            expect(created.map(thread => thread.machine)).toEqual([
                'Box',
                'MacBook',
                undefined,
                'Box',
            ]);
        });

        it('counts a thread just started on a picked machine as working there', async () => {
            const { provider, server } = await balanced(TURNS_STAY_OPEN);
            await provider.createThread({ ...auto, machine: 'env/mac' });
            busyHere(server);
            // Both have an agent now, so it picks among all: this one has more room.
            server.load = load(16, 0, 16);
            expect((await provider.createThread(auto)).machine).toBeUndefined();
            expect(server.remoteThreads.size).toBe(1);
        });

        it('stops counting a thread T3 Code lists as done', async () => {
            const { provider, server } = await balanced();
            await provider.createThread({ ...auto, machine: 'env/mac' });
            const [remote] = server.remoteThreads.values();
            await vi.waitFor(() => expect(remote?.activeRunId).toBeNull());
            busyHere(server);
            expect((await provider.createThread(auto)).machine).toBe('MacBook');
        });

        it('picks among all machines when T3 Code would pick none of the free ones', async () => {
            const { provider, server } = await balanced();
            busyHere(server);
            // The only free machine is nearly out of CPU, which T3 Code never picks.
            server.linkedMachines[0]!.load = load(12, 97, 12);
            expect((await provider.createThread(auto)).machine).toBeUndefined();
        });

        it('stays here when Auto balance is off in T3 Code, and offers it only when on', async () => {
            const { provider, server, t3Home } = await balanced();
            await expect(provider.listMachines()).resolves.toMatchObject({ auto: true });
            balancing(t3Home, { loadBalancingEnabled: false });
            await expect(provider.listMachines()).resolves.not.toHaveProperty('auto');
            const created = await provider.createThread(auto);
            expect(created.machine).toBeUndefined();
            expect(server.remoteThreads.size).toBe(0);
        });

        it('stays here when no machine reports its load, or the weights rule them all out', async () => {
            const { provider, server, t3Home } = await linked({ timeouts: PATIENT });
            expect((await provider.createThread(auto)).machine).toBeUndefined();

            server.linkedMachines[0]!.load = load(12, 10, 12);
            balancing(t3Home, {
                loadBalancingEnabled: true,
                loadBalancingWeights: { 'env/mac': 0 },
            });
            expect((await provider.createThread(auto)).machine).toBeUndefined();
            expect(server.remoteThreads.size).toBe(0);
        });

        it("skips a machine that's offline or lacks the repository", async () => {
            const { provider, server } = await linked({ status: 'expired', timeouts: PATIENT });
            server.load = load(8, 50, 8);
            server.linkedMachines[0]!.load = load(12, 10, 12);
            expect((await provider.createThread(auto)).machine).toBeUndefined();

            server.linkedMachines[0]!.status = 'reachable';
            server.linkedMachines[0]!.projects.pop();
            expect((await provider.createThread(auto)).machine).toBeUndefined();
            expect(server.remoteThreads.size).toBe(0);
        });

        it('never retries here a launch that failed there, as it may have started', async () => {
            const { provider, server } = await balanced();
            await provider.createThread(auto);
            // The project goes away after Tencil found it: the launch itself fails.
            server.linkedMachines[0]!.projects.pop();
            busyHere(server);
            await expect(provider.createThread(auto)).rejects.toThrow(/no T3 Code project/);
            expect(server.threads.size).toBe(1);
            expect(server.remoteThreads.size).toBe(1);
        });
    });
});
