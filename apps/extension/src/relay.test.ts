import type { RelayDown } from '@tencildev/overlay/relay';
import { LOOPBACK_NOTE } from '@tencildev/overlay/relay';
import type { ServerMessage } from '@tencildev/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    type CloudRequest,
    createRelay,
    type PanelView,
    type RelayHost,
    type WireEvents,
} from './relay.ts';

const TOKEN = 'token-of-the-extension';

interface FakeWire {
    url: string;
    events: WireEvents;
    sent: Array<Record<string, unknown>>;
    closed: boolean;
}

/** A relay with everything around it played by the test: runner, service worker, page, panel. */
function start(options: { loopback?: boolean } = {}) {
    const wires: FakeWire[] = [];
    const down: RelayDown[] = [];
    const asked: CloudRequest[] = [];
    const views: Array<PanelView | null> = [];
    const answers: Record<string, unknown> = {
        'cloud.config': { runnerUrl: 'https://runner.example' },
        'cloud.token': { token: TOKEN },
        'cloud.sign-in': { ok: true },
        'cloud.sign-out': { ok: true },
        'cloud.open': { ok: true },
        'cloud.linked': { ok: true },
    };
    const host: RelayHost = {
        connect(url, events) {
            const wire: FakeWire = { url, events, sent: [], closed: false };
            wires.push(wire);
            return {
                send: data => wire.sent.push(JSON.parse(data) as Record<string, unknown>),
                close: () => {
                    wire.closed = true;
                },
            };
        },
        ask: async request => {
            asked.push(request);
            return answers[request.type];
        },
        down: message => down.push(message),
        panel: view => views.push(view),
        page: {
            href: () => 'https://shop.example/cart?step=2',
            origin: options.loopback ? 'http://localhost:3000' : 'https://shop.example',
            host: options.loopback ? 'localhost:3000' : 'shop.example',
            loopback: options.loopback ?? false,
        },
    };
    const relay = createRelay(host);
    const settle = () => vi.advanceTimersByTimeAsync(0);
    const wire = () => wires.at(-1) as FakeWire;
    return {
        relay,
        wires,
        down,
        asked,
        answers,
        wire,
        settle,
        view: () => views.at(-1) ?? null,
        /** What the page could read: everything that went down, as text. */
        overheard: () => JSON.stringify(down),
        /** The page asks for a socket and it opens. */
        async open() {
            relay.up({ kind: 'open' });
            await settle();
            wire().events.open();
        },
        send(message: unknown) {
            relay.up({ kind: 'send', data: JSON.stringify(message) });
        },
        receive(message: ServerMessage) {
            wire().events.message(JSON.stringify(message));
        },
        types: () => wire().sent.map(message => message.type),
    };
}

const ready: ServerMessage = {
    type: 'ready',
    protocol: 1,
    version: '1.0.0',
    project: { name: 'acme/shop', root: 'acme/shop@main' },
    provider: { id: 'cloud', label: 'Tencil Cloud', state: 'ready' },
    settings: { provider: 'cloud', providers: [], batch: false, ruler: true, context: '' },
    threads: [],
};
const linked: ServerMessage = {
    type: 'site.linked',
    origin: 'https://shop.example',
    repo: 'acme/shop',
    branch: 'main',
};
const unknown: ServerMessage = {
    type: 'project.unknown',
    pageUrl: 'https://shop.example/cart',
    choices: [
        { root: 'acme/shop', title: 'acme/shop' },
        { root: 'acme/payroll', title: 'acme/payroll' },
    ],
    install: { url: 'https://github.com/apps/tencil-cloud/installations/new' },
};
const branches: ServerMessage = {
    type: 'branch.choices',
    repo: 'acme/shop',
    defaultBranch: 'main',
    branches: [
        { name: 'main', protected: true },
        { name: 'unannounced-launch', protected: false },
    ],
    truncated: false,
    selected: 'main',
};

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('the socket', () => {
    it('opens on the runner from discovery and tells the overlay', async () => {
        const { relay, wires, down, settle, asked } = start();
        relay.up({ kind: 'open' });
        await settle();

        expect(asked).toEqual([{ type: 'cloud.config' }]);
        expect(wires.map(wire => wire.url)).toEqual(['wss://runner.example/ws']);
        expect(down).toEqual([]);

        wires[0]?.events.open();
        expect(down).toEqual([{ kind: 'open' }]);
    });

    it('goes to ws for a runner on http', async () => {
        const { relay, wire, settle, answers } = start();
        answers['cloud.config'] = { runnerUrl: 'http://localhost:4040' };
        relay.up({ kind: 'open' });
        await settle();

        expect(wire().url).toBe('ws://localhost:4040/ws');
    });

    it('replaces its socket quietly: the overlay only hears the new one open', async () => {
        const site = start();
        await site.open();
        await site.open();

        expect(site.wires[0]?.closed).toBe(true);
        // The old socket closing is our own doing.
        site.wires[0]?.events.close(1000);
        site.wires[0]?.events.message(JSON.stringify(ready));
        expect(site.down).toEqual([{ kind: 'open' }, { kind: 'open' }]);
    });

    it('tells the overlay when the runner closes it, and shows why setup stopped', async () => {
        const site = start();
        await site.open();
        site.wire().events.close(1008);

        expect(site.down).toContainEqual({ kind: 'close', code: 1008 });
        expect(site.view()).toEqual({
            step: 'error',
            text: "Can't reach Tencil Cloud from this page.",
            action: 'reconnect',
        });
        expect(site.down.at(-1)).toEqual({ kind: 'setup', step: 'error' });

        // "Try again" opens a new one right away.
        site.relay.act({ kind: 'retry' });
        await site.settle();
        expect(site.wires).toHaveLength(2);
    });

    it('leaves a working site alone when its socket drops: the overlay says so', async () => {
        const site = start();
        await site.open();
        site.receive(ready);
        site.receive(linked);
        site.wire().events.close(1006);

        expect(site.down.at(-1)).toEqual({ kind: 'close', code: 1006 });
        expect(site.view()).toBeNull();
    });

    it('closes when discovery has no runner for it', async () => {
        const site = start();
        site.answers['cloud.config'] = { error: "Can't reach Tencil Cloud. Click to try again." };
        site.relay.up({ kind: 'open' });
        await site.settle();

        expect(site.wires).toHaveLength(0);
        expect(site.down).toContainEqual({ kind: 'close', code: 1006 });
    });

    it('closes and takes the panel away on `close`, and opens again later', async () => {
        const site = start();
        await site.open();
        site.receive(unknown);
        site.relay.up({ kind: 'close' });

        expect(site.wire().closed).toBe(true);
        expect(site.view()).toBeNull();
        const told = site.down.length;
        site.wire().events.close(1000);
        expect(site.down).toHaveLength(told);

        // Turning Tencil on again only posts `open`.
        await site.open();
        expect(site.wires).toHaveLength(2);
        expect(site.down.at(-1)).toEqual({ kind: 'open' });
    });
});

describe('what a page may send', () => {
    const passed = [
        'thread.create',
        'thread.edit',
        'drafts.send',
        'thread.open',
        'thread.reply',
        'thread.interrupt',
        'thread.resolve',
        'thread.delete',
        'thread.move',
        'provider.threads',
        'provider.models',
        'settings.update',
        'model.select',
    ];

    it('passes on only the listed types', async () => {
        const site = start();
        await site.open();
        for (const type of passed) site.send({ type, threadId: 't1' });

        expect(site.types()).toEqual(passed);
        expect(site.wire().sent[0]).toEqual({ type: 'thread.create', threadId: 't1' });
    });

    it('drops picking a repository or a branch, and everything else', async () => {
        const site = start();
        await site.open();
        site.send({ type: 'project.choices' });
        site.send({ type: 'project.select', root: 'acme/payroll' });
        site.send({ type: 'branch.select', repo: 'acme/payroll', branch: 'main' });
        site.send({ type: 'provider.pair' });
        site.send({ type: 'update.start' });
        site.send({ type: 'preferences.update', preferences: {} });
        site.send({ type: 'something.new' });
        site.send({ type: 42 });
        site.send(null);
        site.send(['thread.create']);
        site.relay.up({ kind: 'send', data: 'not json' });
        site.relay.up({ kind: 'send', data: { type: 'thread.create' } as unknown as string });
        site.relay.up({ kind: 'send' } as never);
        site.relay.up({ kind: 'nonsense' } as never);
        await site.settle();

        expect(site.wire().sent).toEqual([]);
    });

    it('sends nothing while there is no open socket', async () => {
        const site = start();
        site.relay.up({ kind: 'open' });
        await site.settle();
        site.send({ type: 'thread.delete', threadId: 't1' });

        expect(site.wire().sent).toEqual([]);
    });
});

describe('hello', () => {
    it('gets the token from the service worker, every time', async () => {
        const site = start();
        await site.open();
        site.send({ type: 'hello', protocol: 1, pageUrl: 'https://shop.example/cart?step=2' });
        await site.settle();

        expect(site.wire().sent).toEqual([
            {
                type: 'hello',
                protocol: 1,
                pageUrl: 'https://shop.example/cart?step=2',
                token: TOKEN,
            },
        ]);

        site.answers['cloud.token'] = { token: 'the-next-token' };
        site.send({ type: 'hello', protocol: 1, pageUrl: 'https://shop.example/cart?step=2' });
        await site.settle();
        expect(site.wire().sent[1]?.token).toBe('the-next-token');
        expect(site.asked.filter(request => request.type === 'cloud.token')).toHaveLength(2);
    });

    it("is the relay's own: nothing a page put in it rides along", async () => {
        const site = start();
        await site.open();
        site.send({
            type: 'hello',
            protocol: 7,
            pageUrl: 'https://bank.example/',
            token: 'a-token-of-the-page',
            root: '/etc',
            build: { projectKey: 'k', repo: 'acme/payroll', branch: 'main', sha: 'abcdef0' },
        });
        await site.settle();

        expect(site.wire().sent).toEqual([
            {
                type: 'hello',
                protocol: 1,
                pageUrl: 'https://shop.example/cart?step=2',
                token: TOKEN,
            },
        ]);
    });

    it('goes without a token when signed out, or when the service worker is silent', async () => {
        const site = start();
        await site.open();
        site.answers['cloud.token'] = { token: null };
        site.send({ type: 'hello' });
        await site.settle();
        site.answers['cloud.token'] = undefined;
        site.send({ type: 'hello' });
        await site.settle();

        const hello = { type: 'hello', protocol: 1, pageUrl: 'https://shop.example/cart?step=2' };
        expect(site.wire().sent).toEqual([hello, hello]);
    });

    it('never tells the page the token', async () => {
        const site = start();
        await site.open();
        site.send({ type: 'hello' });
        await site.settle();
        site.receive(ready);
        site.receive(linked);

        expect(site.overheard()).not.toContain(TOKEN);
    });
});

describe('what the page hears', () => {
    it('keeps signing in and picking to the panel, and says only that a step waits', async () => {
        const site = start();
        await site.open();
        site.down.length = 0;

        site.receive({
            type: 'auth.required',
            signIn: { authorizeUrl: '', tokenUrl: '', clientId: '', redirectUri: '' },
            reason: 'Connect your GitHub account to Tencil Cloud again.',
        });
        expect(site.view()).toEqual({
            step: 'sign-in',
            text: 'Connect your GitHub account to Tencil Cloud again.',
        });
        site.receive(unknown);
        expect(site.view()).toMatchObject({ step: 'repository', install: true });
        site.receive({ type: 'project.choices', choices: [] });
        expect(site.view()).toMatchObject({ step: 'repository', choices: [], install: false });
        site.receive(branches);
        expect(site.view()).toMatchObject({ step: 'branch', repo: 'acme/shop', selected: 'main' });

        expect(site.down).toEqual([
            { kind: 'setup', step: 'sign-in' },
            { kind: 'setup', step: 'repository' },
            { kind: 'setup', step: 'repository' },
            { kind: 'setup', step: 'branch' },
        ]);
    });

    it('passes on everything else as it came', async () => {
        const site = start();
        await site.open();
        site.down.length = 0;
        const messages: ServerMessage[] = [
            ready,
            linked,
            { type: 'thread.removed', threadId: 't1' },
            { type: 'error', message: 'Out of credits.', threadId: 't1' },
        ];
        for (const message of messages) site.receive(message);

        expect(site.down.filter(message => message.kind === 'message')).toEqual(
            messages.map(message => ({ kind: 'message', data: JSON.stringify(message) })),
        );
    });

    it('ignores what is not a message', async () => {
        const site = start();
        await site.open();
        site.down.length = 0;
        site.wire().events.message('not json');
        site.wire().events.message('null');
        site.wire().events.message('{"no":"type"}');

        expect(site.down).toEqual([]);
    });

    it('never learns the repositories and branches the user did not pick', async () => {
        const site = start();
        await site.open();
        site.send({ type: 'hello' });
        site.receive({
            ...unknown,
            reason: 'repo_unavailable',
            previous: { repo: 'acme/payroll', branch: 'main' },
        });
        site.relay.act({ kind: 'repository', root: 'acme/shop' });
        site.receive(branches);
        site.receive({
            type: 'error',
            code: 'app_not_installed',
            message: 'The Tencil Cloud GitHub App is not installed on acme/payroll.',
        });
        site.relay.act({ kind: 'back' });
        site.relay.act({ kind: 'repository', root: 'acme/shop' });
        site.receive(branches);
        site.relay.act({ kind: 'branch', name: 'main' });
        site.receive(ready);
        site.receive(linked);
        await site.settle();

        expect(site.overheard()).not.toContain('payroll');
        expect(site.overheard()).not.toContain('unannounced-launch');
    });

    it('says the step again after every reconnect, even the same one', async () => {
        const site = start();
        await site.open();
        site.receive(unknown);
        await site.open();
        site.down.length = 0;
        site.receive(unknown);

        expect(site.down).toEqual([{ kind: 'setup', step: 'repository' }]);
    });
});

describe('a token that ran out mid-session (4401)', () => {
    it('asks for a token and comes straight back, without the overlay waiting', async () => {
        const site = start();
        await site.open();
        site.receive(ready);
        site.down.length = 0;
        site.asked.length = 0;

        site.wire().events.close(4401);
        await site.settle();

        expect(site.asked).toEqual([{ type: 'cloud.token' }, { type: 'cloud.config' }]);
        expect(site.wires).toHaveLength(2);
        site.wire().events.open();
        // No `close`: the overlay just says hello again.
        expect(site.down).toEqual([{ kind: 'open' }]);
    });

    it('gives up after one: a second one in a row is a closed socket', async () => {
        const site = start();
        await site.open();
        site.wire().events.close(4401);
        await site.settle();
        site.wire().events.open();
        site.wire().events.close(4401);
        await site.settle();

        expect(site.wires).toHaveLength(2);
        expect(site.down).toContainEqual({ kind: 'close', code: 4401 });
    });
});

describe('signing in and out', () => {
    const required: ServerMessage = {
        type: 'auth.required',
        signIn: { authorizeUrl: '', tokenUrl: '', clientId: '', redirectUri: '' },
    };

    it('signs in through the service worker and connects again', async () => {
        const site = start();
        await site.open();
        site.receive(required);
        site.down.length = 0;

        site.relay.act({ kind: 'sign-in' });
        expect(site.view()).toEqual({ step: 'sign-in', text: undefined, state: 'waiting' });
        // A second click while the window is open does nothing.
        site.relay.act({ kind: 'sign-in' });
        await site.settle();

        expect(site.asked.filter(request => request.type === 'cloud.sign-in')).toHaveLength(1);
        expect(site.wires).toHaveLength(2);
        site.wire().events.open();
        expect(site.down).toEqual([{ kind: 'open' }]);
    });

    it('says so when the sign-in did not finish, and offers it again', async () => {
        const site = start();
        await site.open();
        site.receive(required);
        site.answers['cloud.sign-in'] = { ok: false, error: 'Sign-in did not finish. Try again.' };
        site.relay.act({ kind: 'sign-in' });
        await site.settle();

        expect(site.view()).toEqual({ step: 'sign-in', text: undefined, state: 'failed' });
        expect(site.wires).toHaveLength(1);

        // No answer at all (the service worker went away) is a failure too.
        site.answers['cloud.sign-in'] = undefined;
        site.relay.act({ kind: 'sign-in' });
        await site.settle();
        expect(site.view()).toMatchObject({ state: 'failed' });
    });

    it('forgets the tokens on `sign-out`, then connects again by itself', async () => {
        const site = start();
        await site.open();
        site.receive(ready);
        site.receive(linked);
        site.down.length = 0;
        site.asked.length = 0;

        site.relay.up({ kind: 'sign-out' });
        await site.settle();

        expect(site.asked).toEqual([{ type: 'cloud.sign-out' }, { type: 'cloud.config' }]);
        site.wire().events.open();
        expect(site.down).toEqual([{ kind: 'open' }]);
    });
});

describe('linking the site', () => {
    async function atRepositories(options?: { loopback?: boolean }) {
        const site = start(options);
        await site.open();
        site.receive(unknown);
        return site;
    }

    it('picks the repository, then the branch, then says it is linked', async () => {
        const site = await atRepositories();
        site.relay.act({ kind: 'repository', root: 'acme/shop' });
        expect(site.wire().sent).toEqual([{ type: 'project.select', root: 'acme/shop' }]);
        expect(site.view()).toMatchObject({ step: 'repository', busy: 'acme/shop' });

        site.receive(branches);
        site.relay.act({ kind: 'branch', name: 'main' });
        expect(site.wire().sent[1]).toEqual({
            type: 'branch.select',
            repo: 'acme/shop',
            branch: 'main',
        });
        expect(site.view()).toMatchObject({ step: 'branch', busy: 'main' });

        site.down.length = 0;
        site.receive(ready);
        site.receive(linked);
        expect(site.down.map(message => message.kind)).toEqual(['message', 'message', 'setup']);
        expect(site.down.at(-1)).toEqual({ kind: 'setup', step: null });
        expect(site.view()).toEqual({
            step: 'linked',
            text: 'Linked shop.example to acme/shop on main. Changes arrive as pull requests.',
            note: undefined,
        });

        // The note leaves by itself after 4 seconds.
        await vi.advanceTimersByTimeAsync(3999);
        expect(site.view()).not.toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        expect(site.view()).toBeNull();
    });

    it('takes a branch that was typed', async () => {
        const site = await atRepositories();
        site.relay.act({ kind: 'repository', root: 'acme/shop' });
        site.receive(branches);
        site.relay.act({ kind: 'branch', name: 'release/2027' });

        expect(site.wire().sent.at(-1)).toEqual({
            type: 'branch.select',
            repo: 'acme/shop',
            branch: 'release/2027',
        });
    });

    it('only picks a repository that was offered', async () => {
        const site = await atRepositories();
        site.relay.act({ kind: 'repository', root: 'someone/else' });
        site.relay.act({ kind: 'branch', name: 'main' });

        expect(site.wire().sent).toEqual([]);
    });

    it('says nothing in the panel for a site that was linked before', async () => {
        const site = start();
        await site.open();
        site.receive(ready);
        site.receive(linked);

        expect(site.view()).toBeNull();
        expect(site.down.some(message => message.kind === 'setup')).toBe(false);
    });

    it('asks to remember a deployed site, never one on this computer', async () => {
        const deployed = await atRepositories();
        deployed.receive(ready);
        deployed.receive(linked);
        expect(deployed.asked).toContainEqual({
            type: 'cloud.linked',
            origin: 'https://shop.example',
        });

        const local = await atRepositories({ loopback: true });
        expect(local.view()).toMatchObject({ step: 'repository', note: LOOPBACK_NOTE });
        local.relay.act({ kind: 'repository', root: 'acme/shop' });
        local.receive(branches);
        local.relay.act({ kind: 'branch', name: 'main' });
        local.receive(ready);
        local.receive(linked);
        expect(local.asked.some(request => request.type === 'cloud.linked')).toBe(false);
        expect(local.view()).toMatchObject({ step: 'linked', note: LOOPBACK_NOTE });
    });

    it('says why a site lost its link, and shows the repository it had first', async () => {
        const texts = {
            branch_gone: 'The branch staging is gone. Pick the branch again.',
            repo_unavailable:
                "Tencil Cloud can't reach acme/shop anymore. Pick the repository again.",
            no_write_access: 'You no longer have write access to acme/shop on GitHub.',
        } as const;
        for (const reason of ['branch_gone', 'repo_unavailable', 'no_write_access'] as const) {
            const site = start();
            await site.open();
            site.receive({
                ...unknown,
                reason,
                previous: { repo: 'acme/shop', branch: 'staging' },
            });

            expect(site.view()).toMatchObject({ notice: texts[reason], selected: 'acme/shop' });
        }
    });

    it('goes back to the repositories from the branches', async () => {
        const site = await atRepositories();
        site.relay.act({ kind: 'repository', root: 'acme/shop' });
        site.receive(branches);
        site.down.length = 0;
        site.relay.act({ kind: 'back' });

        expect(site.view()).toMatchObject({ step: 'repository' });
        expect(site.view()).not.toHaveProperty('busy');
        expect(site.down).toEqual([{ kind: 'setup', step: 'repository' }]);
    });

    it('opens the install link through the service worker, and looks again afterwards', async () => {
        const site = await atRepositories();
        site.relay.act({ kind: 'install' });
        expect(site.asked.at(-1)).toEqual({
            type: 'cloud.open',
            url: 'https://github.com/apps/tencil-cloud/installations/new',
        });
        expect(site.view()).toEqual({ step: 'install' });

        // Back from GitHub: once.
        site.relay.visible();
        site.relay.visible();
        expect(site.types()).toEqual(['project.choices']);

        site.relay.act({ kind: 'refresh' });
        expect(site.types()).toEqual(['project.choices', 'project.choices']);
    });

    it('hides when closed and comes back when the overlay asks', async () => {
        const site = await atRepositories();
        site.down.length = 0;
        site.relay.act({ kind: 'close' });
        expect(site.view()).toBeNull();
        // Still waiting for the user: pins stay blocked.
        expect(site.down).toEqual([]);

        // It stays away while the steps go on behind it.
        site.receive(unknown);
        expect(site.view()).toBeNull();

        site.relay.up({ kind: 'panel' });
        expect(site.view()).toMatchObject({ step: 'repository' });
    });
});

describe('changing the link', () => {
    async function linkedSite() {
        const site = start();
        await site.open();
        site.receive(ready);
        site.receive(linked);
        return site;
    }

    it('lists the repositories again, the current one first', async () => {
        const site = await linkedSite();
        site.relay.up({ kind: 'change-link' });
        expect(site.types()).toEqual(['project.choices']);

        site.receive({
            type: 'project.choices',
            choices: [{ root: 'acme/shop', title: 'acme/shop' }],
        });
        expect(site.view()).toMatchObject({ step: 'repository', selected: 'acme/shop' });
        expect(site.down.at(-1)).toEqual({ kind: 'setup', step: 'repository' });
    });

    it('is called off by closing the panel: setup ends and the link stays', async () => {
        const site = await linkedSite();
        site.relay.up({ kind: 'change-link' });
        site.receive({
            type: 'project.choices',
            choices: [{ root: 'acme/shop', title: 'acme/shop' }],
        });
        site.relay.act({ kind: 'repository', root: 'acme/shop' });
        site.receive(branches);
        site.relay.act({ kind: 'close' });

        expect(site.view()).toBeNull();
        expect(site.down.at(-1)).toEqual({ kind: 'setup', step: null });
        expect(site.types()).toEqual(['project.choices', 'project.select']);
    });
});

describe('what Tencil Cloud refuses', () => {
    async function atBranches() {
        const site = start();
        await site.open();
        site.receive(unknown);
        site.relay.act({ kind: 'repository', root: 'acme/shop' });
        site.receive(branches);
        site.relay.act({ kind: 'branch', name: 'gone' });
        site.down.length = 0;
        return site;
    }

    it('stays on the branches when there is no such branch', async () => {
        const site = await atBranches();
        site.receive({
            type: 'error',
            code: 'branch_not_found',
            message: 'There is no branch gone on acme/shop.',
        });

        expect(site.view()).toMatchObject({
            step: 'branch',
            error: 'There is no branch gone on acme/shop.',
            busy: undefined,
        });
        expect(site.down).toEqual([{ kind: 'setup', step: 'branch' }]);

        // Linking after all is a link the user made here.
        site.relay.act({ kind: 'branch', name: 'main' });
        site.receive(ready);
        site.receive(linked);
        expect(site.view()).toMatchObject({ step: 'linked' });
    });

    it('offers the install link when the app is not installed', async () => {
        const site = await atBranches();
        site.receive({
            type: 'error',
            code: 'app_not_installed',
            message: 'The Tencil Cloud GitHub App is not installed on acme/shop.',
        });

        expect(site.view()).toEqual({
            step: 'error',
            text: 'The Tencil Cloud GitHub App is not installed on acme/shop.',
            action: 'install',
            back: true,
        });
        expect(site.down).toEqual([{ kind: 'setup', step: 'error' }]);
    });

    it('goes back to the repositories without write access', async () => {
        const site = await atBranches();
        site.receive({
            type: 'error',
            code: 'no_write_access',
            message: 'You need write access to acme/shop on GitHub to change it.',
        });

        expect(site.view()).toMatchObject({
            step: 'repository',
            notice: 'You need write access to acme/shop on GitHub to change it.',
        });
        expect(site.down).toEqual([{ kind: 'setup', step: 'repository' }]);
    });

    it('repeats the last pick on "Try again" when GitHub did not answer', async () => {
        const site = await atBranches();
        site.receive({
            type: 'error',
            code: 'github_unavailable',
            message: 'GitHub did not answer. Try again in a minute.',
        });
        expect(site.view()).toMatchObject({ step: 'error', action: 'retry' });

        site.relay.act({ kind: 'retry' });
        expect(site.wire().sent.at(-1)).toEqual({
            type: 'branch.select',
            repo: 'acme/shop',
            branch: 'gone',
        });
    });

    it('keeps what Tencil Cloud said when it closes right after', async () => {
        const site = start();
        await site.open();
        site.receive({
            type: 'error',
            code: 'extension_disabled',
            message: 'Tencil Cloud does not take the extension yet.',
        });
        site.wire().events.close(1008);

        expect(site.view()).toEqual({
            step: 'error',
            text: 'Tencil Cloud does not take the extension yet.',
            back: false,
        });
        expect(site.down.filter(message => message.kind === 'message')).toEqual([]);
    });
});
