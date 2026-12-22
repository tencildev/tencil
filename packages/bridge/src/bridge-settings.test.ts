import { AUTO_MACHINE, type ServerMessage } from '@tencildev/protocol';
import { FakeAgentProvider, type FakeAgentProviderOptions } from '@tencildev/testing';
import { describe, expect, it, vi } from 'vitest';
import { Bridge, type BridgeClient } from './bridge.ts';
import { type GlobalContextStore, MemoryGlobalContext } from './global-context.ts';
import { ProjectProviders } from './project-providers.ts';
import { MemoryThreadStore } from './thread-store.ts';

const LABELS: Record<string, string> = { t3code: 'T3 Code', 'claude-code': 'Claude Code' };

const pin = (id: string) => ({
    type: 'thread.create',
    id,
    pageUrl: 'http://localhost:3000/',
    prompt: 'Make it blue',
    anchor: { selector: 'h1', offsetX: 0.5, offsetY: 0.5 },
    context: {
        tagName: 'h1',
        selector: 'h1',
        html: '<h1>Hi</h1>',
        components: [],
        rect: { x: 0, y: 0, width: 10, height: 10 },
        viewport: { width: 100, height: 100, dpr: 1 },
    },
});

function setup(
    globalContext?: GlobalContextStore,
    worktrees: Record<string, FakeAgentProviderOptions['worktree']> = {},
) {
    const fakes = new Map<string, FakeAgentProvider>();
    const providers = new ProjectProviders({
        choices: [
            { id: 't3code', label: 'T3 Code' },
            { id: 'claude-code', label: 'Claude Code' },
        ],
        fallback: 't3code',
        create: id => {
            const fake = new FakeAgentProvider({
                id,
                label: LABELS[id],
                worktree: worktrees[id],
            });
            fakes.set(id, fake);
            return fake;
        },
    });
    const store = new MemoryThreadStore();
    const bridge = new Bridge({
        providers,
        store,
        project: { name: 'acme', root: '/x' },
        version: '0',
        globalContext,
    });
    const received: ServerMessage[] = [];
    const client: BridgeClient = { send: message => received.push(message) };
    bridge.connect(client);
    return { bridge, client, received, store, fakes };
}

describe('project settings', () => {
    it('reports the settings when a page connects', async () => {
        const { bridge, client, received } = setup();
        await bridge.handle(client, { type: 'hello', protocol: 1, pageUrl: 'http://x/' });
        expect(received.at(-1)).toMatchObject({
            type: 'ready',
            provider: { id: 't3code' },
            settings: {
                provider: 't3code',
                providers: [{ id: 't3code' }, { id: 'claude-code' }],
            },
        });
    });

    it('sends new pins to the chosen provider and keeps old pins on theirs', async () => {
        const { bridge, client, received, store, fakes } = setup();
        await bridge.handle(client, pin('old'));
        expect(store.get('old')?.provider).toMatchObject({ id: 't3code', threadId: 't3code-1' });

        await bridge.handle(client, { type: 'settings.update', provider: 'claude-code' });
        expect(received).toContainEqual({
            type: 'settings',
            settings: expect.objectContaining({ provider: 'claude-code' }),
        });
        expect(received.at(-1)).toMatchObject({
            type: 'provider.status',
            provider: { id: 'claude-code' },
        });

        await bridge.handle(client, pin('new'));
        expect(store.get('new')?.provider).toMatchObject({
            id: 'claude-code',
            threadId: 'claude-code-1',
        });

        // A follow-up on the old pin still goes to T3 Code, and its updates still arrive.
        await bridge.handle(client, { type: 'thread.reply', threadId: 'old', text: 'More' });
        expect(fakes.get('t3code')?.sent.map(m => m.text)).toEqual(['More']);
        expect(fakes.get('claude-code')?.sent).toEqual([]);
        fakes.get('t3code')?.sinks.get('t3code-1')?.status('idle');
        expect(store.get('old')?.status).toBe('idle');
    });

    it('lists the threads of the chosen provider', async () => {
        const { bridge, client, received } = setup();
        await bridge.handle(client, { type: 'settings.update', provider: 'claude-code' });
        await bridge.handle(client, { type: 'provider.threads' });
        expect(received.at(-1)).toMatchObject({
            type: 'provider.threads',
            project: { name: 'Claude Code' },
        });
    });

    it("starts new threads on the model picked for the project's provider", async () => {
        const { bridge, client, received, fakes } = setup();
        await bridge.handle(client, { type: 'provider.models' });
        await vi.waitFor(() =>
            expect(received.at(-1)).toEqual({
                type: 'provider.models',
                provider: 't3code',
                models: [{ id: 't3code/fast', label: 'Fast', group: 'T3 Code' }],
                defaultModel: 't3code/fast',
            }),
        );

        await bridge.handle(client, { type: 'model.select', model: 't3code/fast' });
        expect(received.at(-1)).toEqual({
            type: 'settings',
            settings: expect.objectContaining({ provider: 't3code', model: 't3code/fast' }),
        });
        await bridge.handle(client, pin('a'));
        expect(fakes.get('t3code')?.created.at(-1)?.model).toBe('t3code/fast');

        // The pick belongs to T3 Code; Claude Code starts on its own default.
        await bridge.handle(client, { type: 'settings.update', provider: 'claude-code' });
        expect(received.findLast(m => m.type === 'settings')).toEqual({
            type: 'settings',
            settings: expect.not.objectContaining({ model: expect.anything() }),
        });
        await bridge.handle(client, pin('b'));
        expect(fakes.get('claude-code')?.created.at(-1)?.model).toBeUndefined();

        await bridge.handle(client, { type: 'settings.update', provider: 't3code' });
        await bridge.handle(client, { type: 'model.select', model: null });
        await bridge.handle(client, pin('c'));
        expect(fakes.get('t3code')?.created.at(-1)?.model).toBeUndefined();
    });

    it("starts new threads on the machine picked for the project's provider", async () => {
        const { bridge, client, received, fakes } = setup();
        await bridge.handle(client, { type: 'provider.machines' });
        // Providers without machines answer with none, so the overlay shows no picker.
        expect(received.at(-1)).toEqual({
            type: 'provider.machines',
            provider: 't3code',
            machines: [],
        });

        await bridge.handle(client, { type: 'machine.select', machine: 'env-mac' });
        expect(received.at(-1)).toEqual({
            type: 'settings',
            settings: expect.objectContaining({ provider: 't3code', machine: 'env-mac' }),
        });
        await bridge.handle(client, pin('a'));
        expect(fakes.get('t3code')?.created.at(-1)?.machine).toBe('env-mac');
        // New threads there offer that machine's models, marked as its.
        await bridge.handle(client, { type: 'provider.models' });
        await vi.waitFor(() =>
            expect(received.at(-1)).toEqual({
                type: 'provider.models',
                provider: 't3code',
                machine: 'env-mac',
                models: [{ id: 't3code/on-env-mac', label: 'env-mac', group: 'T3 Code' }],
            }),
        );

        // The saved pick goes along: that machine can have it without listing it.
        const listModels = vi.spyOn(fakes.get('t3code')!, 'listModels');
        await bridge.handle(client, { type: 'model.select', model: 't3code/fast' });
        await bridge.handle(client, { type: 'provider.models' });
        expect(listModels).toHaveBeenLastCalledWith('env-mac', 't3code/fast');

        await bridge.handle(client, { type: 'settings.update', provider: 'claude-code' });
        await bridge.handle(client, pin('b'));
        expect(fakes.get('claude-code')?.created.at(-1)?.machine).toBeUndefined();

        await bridge.handle(client, { type: 'settings.update', provider: 't3code' });
        await bridge.handle(client, { type: 'machine.select', machine: null });
        await bridge.handle(client, pin('c'));
        expect(fakes.get('t3code')?.created.at(-1)?.machine).toBeUndefined();
    });

    it('starts new threads in a new worktree once the project picks one', async () => {
        const { bridge, client, received, fakes } = setup(undefined, {
            t3code: { available: true },
        });
        await bridge.handle(client, pin('a'));
        expect(fakes.get('t3code')?.created.at(-1)?.workspace).toBe('checkout');

        await bridge.handle(client, { type: 'settings.update', workspace: 'worktree' });
        expect(received.at(-1)).toEqual({
            type: 'settings',
            settings: expect.objectContaining({ provider: 't3code', workspace: 'worktree' }),
        });
        await bridge.handle(client, pin('b'));
        expect(fakes.get('t3code')?.created.at(-1)?.workspace).toBe('worktree');
        // Paths in the context are the checkout's: the agent hears where it really works.
        expect(fakes.get('t3code')?.created.at(-1)?.text).toContain(
            'You work in a new Git worktree, on a branch of its own. The page is served from the checkout at /x,',
        );
        expect(fakes.get('t3code')?.created[0]?.text).not.toContain('worktree');

        // On another machine the checkout here means nothing to the agent.
        await bridge.handle(client, { type: 'machine.select', machine: 'env-mac' });
        await bridge.handle(client, pin('remote'));
        expect(fakes.get('t3code')?.created.at(-1)).toMatchObject({ workspace: 'worktree' });
        expect(fakes.get('t3code')?.created.at(-1)?.text).not.toContain('/x');
        await bridge.handle(client, { type: 'machine.select', machine: null });

        // A batch is a new thread too.
        await bridge.handle(client, { ...pin('c'), draft: true });
        await bridge.handle(client, {
            type: 'drafts.send',
            drafts: [{ threadId: 'c', number: 1 }],
        });
        expect(fakes.get('t3code')?.created.at(-1)?.workspace).toBe('worktree');

        // Continuing a thread keeps the folder it works in.
        await bridge.handle(client, { ...pin('d'), providerThreadId: 't3code-1' });
        expect(fakes.get('t3code')?.created).toHaveLength(4);
    });

    it('keeps new threads in the checkout for a provider that has no worktrees', async () => {
        const { bridge, client, fakes } = setup(undefined, {
            t3code: { available: false, detail: 'Update T3 Code' },
        });
        await bridge.handle(client, { type: 'settings.update', workspace: 'worktree' });
        await bridge.handle(client, pin('a'));
        expect(fakes.get('t3code')?.created.at(-1)?.workspace).toBe('checkout');

        await bridge.handle(client, { type: 'settings.update', provider: 'claude-code' });
        await bridge.handle(client, pin('b'));
        expect(fakes.get('claude-code')?.created.at(-1)?.workspace).toBe('checkout');
    });

    it('keeps new threads on this machine while other machines are off', async () => {
        const { bridge, client, received, fakes } = setup();
        await bridge.handle(client, { type: 'provider.machines' });
        const listMachines = vi.fn(async () => ({
            machines: [
                { id: 'local', label: 'This machine', reachable: true },
                { id: 'env-mac', label: 'MacBook Pro', reachable: true },
            ],
            defaultMachine: 'local',
        }));
        Object.assign(fakes.get('t3code') ?? {}, { listMachines });
        await bridge.handle(client, { type: 'machine.select', machine: 'env-mac' });

        await bridge.handle(client, { type: 'settings.update', otherMachines: false });
        expect(received.at(-1)).toEqual({
            type: 'settings',
            settings: expect.objectContaining({ otherMachines: false }),
        });
        expect((received.at(-1) as { settings: object }).settings).not.toHaveProperty('machine');
        await bridge.handle(client, { type: 'provider.machines' });
        // Off: the provider isn't asked, so the overlay shows no picker.
        expect(listMachines).not.toHaveBeenCalled();
        expect(received.at(-1)).toEqual({
            type: 'provider.machines',
            provider: 't3code',
            machines: [],
        });
        await bridge.handle(client, pin('a'));
        expect(fakes.get('t3code')?.created.at(-1)?.machine).toBeUndefined();

        // Back on, the earlier pick still holds.
        await bridge.handle(client, { type: 'settings.update', otherMachines: true });
        await bridge.handle(client, { type: 'provider.machines' });
        expect(listMachines).toHaveBeenCalledOnce();
        await bridge.handle(client, pin('b'));
        expect(fakes.get('t3code')?.created.at(-1)?.machine).toBe('env-mac');
    });

    it('answers other messages while the provider lists its machines', async () => {
        const { bridge, client, received, fakes } = setup();
        const machines = { machines: [{ id: 'local', label: 'This machine', reachable: true }] };
        let finish = (_: typeof machines) => {};
        let fail = (_: Error) => {};
        const listMachines = vi
            .fn()
            .mockReturnValueOnce(new Promise<typeof machines>(resolve => (finish = resolve)))
            .mockReturnValueOnce(new Promise<never>((_, reject) => (fail = reject)));
        Object.assign(fakes.get('t3code') ?? {}, { listMachines });

        // T3 Code signs in for its machines; a comment sent meanwhile doesn't wait for that.
        await bridge.handle(client, { type: 'provider.machines' });
        await bridge.handle(client, pin('a'));
        expect(fakes.get('t3code')?.created).toHaveLength(1);
        expect(received.some(message => message.type === 'provider.machines')).toBe(false);
        finish(machines);
        await vi.waitFor(() =>
            expect(received).toContainEqual({
                type: 'provider.machines',
                provider: 't3code',
                ...machines,
            }),
        );

        await bridge.handle(client, { type: 'provider.machines' });
        fail(new Error('T3 Code is not connected yet'));
        await vi.waitFor(() =>
            expect(received).toContainEqual({
                type: 'error',
                message: 'T3 Code is not connected yet',
            }),
        );
    });

    it('lets the provider pick the machine, and keeps where the pin runs', async () => {
        const { bridge, client, store, fakes } = setup();
        await bridge.handle(client, { type: 'machine.select', machine: AUTO_MACHINE });
        await bridge.handle(client, pin('a'));
        expect(fakes.get('t3code')?.created.at(-1)?.machine).toBe(AUTO_MACHINE);
        // Here: nothing to say.
        expect(store.get('a')?.provider.machine).toBeUndefined();

        fakes.get('t3code')!.machine = 'MacBook';
        await bridge.handle(client, pin('b'));
        expect(store.get('b')?.provider).toMatchObject({ id: 't3code', machine: 'MacBook' });
        // A pin added to that thread runs there too.
        const threadId = store.get('b')!.provider.threadId!;
        await bridge.handle(client, { ...pin('c'), providerThreadId: threadId });
        expect(store.get('c')?.provider).toMatchObject({ threadId, machine: 'MacBook' });
    });

    it('turns batching on and off for the project', async () => {
        const { bridge, client, received } = setup();
        await bridge.handle(client, { type: 'hello', protocol: 1, pageUrl: 'http://x/' });
        // On by default.
        expect(received.at(-1)).toMatchObject({ settings: { batch: true } });
        await bridge.handle(client, { type: 'settings.update', batch: false });
        expect(received.at(-1)).toEqual({
            type: 'settings',
            settings: expect.objectContaining({ provider: 't3code', batch: false }),
        });
        await bridge.handle(client, { type: 'settings.update', batch: true });
        expect(received.at(-1)).toMatchObject({ settings: { batch: true } });
    });

    it('offers the ruler unless the project hides it', async () => {
        const { bridge, client, received } = setup();
        await bridge.handle(client, { type: 'hello', protocol: 1, pageUrl: 'http://x/' });
        expect(received.at(-1)).toMatchObject({ settings: { ruler: true } });
        await bridge.handle(client, { type: 'settings.update', ruler: false });
        expect(received.at(-1)).toMatchObject({ settings: { ruler: false, batch: true } });
    });

    it('offers the screenshot only once the project turns it on', async () => {
        const { bridge, client, received } = setup();
        await bridge.handle(client, { type: 'hello', protocol: 1, pageUrl: 'http://x/' });
        expect(received.at(-1)).toMatchObject({ settings: { screenshot: false } });
        await bridge.handle(client, { type: 'settings.update', screenshot: true });
        expect(received.at(-1)).toMatchObject({ settings: { screenshot: true, ruler: true } });
    });

    it('refuses an unknown provider', async () => {
        const { bridge, client, received } = setup();
        await bridge.handle(client, { type: 'settings.update', provider: 'nope' });
        expect(received.at(-1)).toMatchObject({
            type: 'error',
            message: 'Unknown provider "nope"',
        });
    });
});

describe('pin instructions', () => {
    it('offers global instructions only where the host keeps them', async () => {
        const without = setup();
        await without.bridge.handle(without.client, { type: 'hello', protocol: 1, pageUrl: 'x' });
        expect(without.received.at(-1)).toMatchObject({ settings: { context: '' } });
        expect(without.received.at(-1)).not.toHaveProperty('settings.globalContext');
        await without.bridge.handle(without.client, {
            type: 'settings.update',
            globalContext: 'Hi',
        });
        expect(without.received.at(-1)).toMatchObject({ type: 'error' });

        const withStore = setup(new MemoryGlobalContext('Be brief'));
        await withStore.bridge.handle(withStore.client, {
            type: 'hello',
            protocol: 1,
            pageUrl: 'x',
        });
        expect(withStore.received.at(-1)).toMatchObject({
            settings: { context: '', globalContext: 'Be brief' },
        });
    });

    it('sends both with new pins and queued batches', async () => {
        const { bridge, client, received, fakes } = setup(new MemoryGlobalContext());
        await bridge.handle(client, {
            type: 'settings.update',
            context: 'Use Tailwind',
            globalContext: 'Run the skill',
        });
        expect(received.at(-1)).toMatchObject({
            type: 'settings',
            settings: { context: 'Use Tailwind', globalContext: 'Run the skill' },
        });

        await bridge.handle(client, pin('a'));
        const single = fakes.get('t3code')!.created[0]!.text;
        expect(single.indexOf('Run the skill')).toBeLessThan(single.indexOf('Use Tailwind'));
        expect(single.indexOf('Use Tailwind')).toBeLessThan(single.indexOf('</tencil-context>'));

        await bridge.handle(client, { ...pin('b'), draft: true });
        await bridge.handle(client, { ...pin('c'), draft: true });
        await bridge.handle(client, {
            type: 'drafts.send',
            drafts: [
                { threadId: 'b', number: 1 },
                { threadId: 'c', number: 2 },
            ],
        });
        const batch = fakes.get('t3code')!.created[1]!.text;
        expect(batch).toContain('pinned 2 comments');
        expect(batch).toContain('Run the skill');
        expect(batch).toContain('Use Tailwind');
    });

    it('tells every project when the global instructions change', async () => {
        const shared = new MemoryGlobalContext();
        const one = setup(shared);
        const two = setup(shared);
        await one.bridge.handle(one.client, { type: 'settings.update', globalContext: 'Hi' });
        expect(two.received.at(-1)).toMatchObject({
            type: 'settings',
            settings: { globalContext: 'Hi' },
        });
    });
});
