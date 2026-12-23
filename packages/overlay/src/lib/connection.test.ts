import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handOffBlocked, pinBlocked, relaySetup, signInRequired, viewer } from './cloud-auth.ts';
import {
    bridgeState,
    canRetry,
    cloudBlocked,
    cloudSide,
    commentScope,
    connect,
    disconnect,
    images,
    isCloud,
    isCloudThread,
    isRelay,
    lastError,
    leaveCloudSide,
    openCloudSide,
    project,
    provider,
    providerMachines,
    providerModels,
    reconnect,
    refreshProviderMachines,
    refreshProviderModels,
    refreshProviderThreads,
    refreshThreadModels,
    requestImage,
    runOn,
    send,
    setRunOn,
    settings,
    siteLink,
    threads,
    update,
    upsertLocal,
} from './connection.ts';
import type { RelayDown, RelayUp } from './relay.ts';

/** A socket that never connects: every attempt closes on the next tick. */
class RefusedSocket extends EventTarget {
    static readonly OPEN = 1;
    static attempts = 0;
    readyState = 0;

    constructor() {
        super();
        RefusedSocket.attempts++;
        setTimeout(() => this.dispatchEvent(new Event('close')), 0);
    }

    close(): void {}
}

let page: EventTarget;

beforeEach(() => {
    vi.useFakeTimers();
    RefusedSocket.attempts = 0;
    page = new EventTarget();
    vi.stubGlobal('WebSocket', RefusedSocket);
    vi.stubGlobal('location', { href: 'http://localhost:3000/' });
    vi.stubGlobal('window', page);
    vi.stubGlobal(
        'document',
        Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState }),
    );
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    update.value = null;
});

describe('connection', () => {
    it('stays offline while it retries a daemon that is down', async () => {
        const states: string[] = [];
        const stop = bridgeState.subscribe(state => states.push(state));
        connect('http://localhost:4747');

        await vi.advanceTimersByTimeAsync(20_000);
        stop();

        expect(RefusedSocket.attempts).toBeGreaterThan(3);
        // Connecting once at the start, then offline without blinking back.
        expect(states.slice(states.indexOf('closed'))).not.toContain('connecting');
    });

    it('retries the daemon at least every 2 seconds', async () => {
        connect('http://localhost:4747');
        await vi.advanceTimersByTimeAsync(30_000);

        const before = RefusedSocket.attempts;
        await vi.advanceTimersByTimeAsync(2_001);
        expect(RefusedSocket.attempts).toBeGreaterThan(before);
    });

    it('tries again right away when the developer comes back to the page', async () => {
        connect('http://localhost:4747');
        await vi.advanceTimersByTimeAsync(30_000);

        const before = RefusedSocket.attempts;
        page.dispatchEvent(new Event('focus'));
        expect(RefusedSocket.attempts).toBe(before + 1);
    });

    it('shows a daemon restarting on a new version as connecting', async () => {
        connect('http://localhost:4747');
        await vi.advanceTimersByTimeAsync(0);
        expect(bridgeState.value).toBe('closed');

        const states: string[] = [];
        const stop = bridgeState.subscribe(state => states.push(state));
        update.value = { state: 'restarting' } as typeof update.value;
        await vi.advanceTimersByTimeAsync(10_000);
        stop();

        expect(states).toContain('connecting');
    });
});

/** The daemon's socket, with the daemon's side played by the test. */
class DaemonSocket extends EventTarget {
    static readonly OPEN = 1;
    static last: DaemonSocket;
    readyState = 0;
    /** The `ClientMessage`s the overlay sent after its `hello`, parsed. */
    sent: Array<{ type: string }> = [];

    constructor() {
        super();
        DaemonSocket.last = this;
    }

    send(data: string): void {
        if (this.readyState !== DaemonSocket.OPEN) throw new Error('The socket is not open');
        const message = JSON.parse(data) as { type: string };
        if (message.type !== 'hello') this.sent.push(message);
    }

    close(): void {
        this.readyState = 3;
    }

    open(): void {
        this.readyState = DaemonSocket.OPEN;
        this.dispatchEvent(new Event('open'));
    }

    drop(): void {
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
    }

    server(message: object): void {
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
    }
}

const SHOT = 'a'.repeat(32);
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('images on a page with a daemon', () => {
    beforeEach(() => {
        vi.stubGlobal('WebSocket', DaemonSocket);
    });

    afterEach(() => {
        disconnect();
        images.value = new Map();
        lastError.value = null;
        bridgeState.value = 'connecting';
        project.value = null;
    });

    it('asks the daemon for an image once, and keeps what it answers', () => {
        connect('http://localhost:4747');
        const socket = DaemonSocket.last;
        socket.open();
        socket.server(ready);

        requestImage(SHOT);
        requestImage(SHOT);
        expect(socket.sent).toEqual([{ type: 'image.get', id: SHOT }]);
        expect(images.value.get(SHOT)).toBeNull();

        socket.server({ type: 'image', id: SHOT, dataUrl: PNG });
        expect(images.value.get(SHOT)).toBe(PNG);
    });

    it('asks again for an image that was on its way when the daemon went away', async () => {
        connect('http://localhost:4747');
        DaemonSocket.last.open();
        DaemonSocket.last.server(ready);
        requestImage(SHOT);
        DaemonSocket.last.drop();

        // Not connected: nothing is sent, nothing is thrown, and no error is shown.
        requestImage('b'.repeat(32));
        expect(lastError.value).toBeNull();

        await vi.advanceTimersByTimeAsync(500);
        const socket = DaemonSocket.last;
        socket.open();
        expect(socket.sent).toEqual([]);
        socket.server(ready);
        expect(socket.sent).toEqual([
            { type: 'image.get', id: SHOT },
            { type: 'image.get', id: 'b'.repeat(32) },
        ]);
    });
});

const MACHINES = {
    type: 'provider.machines',
    provider: 't3code',
    machines: [
        { id: 'local', label: 'This machine', reachable: true },
        { id: 'env-1', label: 'Studio', reachable: true },
    ],
    defaultMachine: 'local',
};

describe('lists of the provider on a page with a daemon', () => {
    beforeEach(() => {
        vi.stubGlobal('WebSocket', DaemonSocket);
    });

    afterEach(() => {
        disconnect();
        providerMachines.value = null;
        providerModels.value = null;
        settings.value = null;
        lastError.value = null;
        bridgeState.value = 'connecting';
        project.value = null;
    });

    it('asks the daemon for threads, models and machines, and keeps the machines', () => {
        connect('http://localhost:4747');
        const socket = DaemonSocket.last;
        socket.open();
        socket.server(ready);

        refreshProviderThreads();
        refreshProviderModels();
        refreshProviderMachines();
        expect(socket.sent).toEqual([
            { type: 'provider.threads' },
            { type: 'provider.models' },
            { type: 'provider.machines' },
        ]);

        socket.server(MACHINES);
        expect(providerMachines.value).toEqual({
            provider: 't3code',
            machines: MACHINES.machines,
            defaultMachine: 'local',
        });
    });

    it('keeps the models of the machine picked now, not a late answer for the one before', () => {
        connect('http://localhost:4747');
        const socket = DaemonSocket.last;
        socket.open();
        socket.server(ready);
        const models = (machine?: string) => ({
            type: 'provider.models',
            provider: 'claude-code',
            ...(machine ? { machine } : {}),
            models: [{ id: `claude/${machine ?? 'here'}`, label: 'Model', group: 'Claude' }],
        });

        socket.server(models());
        expect(providerModels.value?.models[0]?.id).toBe('claude/here');
        // Studio picked, then this machine again before Studio answered.
        socket.server({ type: 'settings', settings: { ...ready.settings, machine: 'env-1' } });
        socket.server({ type: 'settings', settings: ready.settings });
        socket.server(models());
        socket.server(models('env-1'));
        expect(providerModels.value?.models[0]?.id).toBe('claude/here');

        socket.server({ type: 'settings', settings: { ...ready.settings, machine: 'env-1' } });
        socket.server(models('env-1'));
        expect(providerModels.value).toMatchObject({
            machine: 'env-1',
            models: [{ id: 'claude/env-1' }],
        });

        // Nor a late list of the provider picked before.
        socket.server({ type: 'settings', settings: { ...ready.settings, provider: 't3code' } });
        socket.server(models('env-1'));
        expect(providerModels.value).toBeNull();
    });

    it('asks for nothing, and says nothing, while the daemon is away', () => {
        connect('http://localhost:4747');
        const socket = DaemonSocket.last;
        // Before the socket opened, and after it dropped.
        expect(() => refreshProviderMachines()).not.toThrow();
        socket.open();
        socket.server(ready);
        socket.drop();
        expect(() => {
            refreshProviderThreads();
            refreshProviderModels();
            refreshProviderMachines();
        }).not.toThrow();

        expect(socket.sent).toEqual([]);
        expect(lastError.value).toBeNull();
    });
});

/** A page the extension loaded the overlay into, with the relay's side played by the test. */
class RelayPage extends EventTarget {
    __TENCIL_RELAY__ = { version: 1 };
    /** What the overlay posted, oldest first. */
    posted: Array<RelayUp & { tencilRelay: number; dir: string }> = [];

    postMessage(data: RelayUp & { tencilRelay: number; dir: string }, origin: string): void {
        expect(origin).toBe('https://acme.dev');
        this.posted.push(data);
        // A window hears its own messages too.
        this.deliver(data);
    }

    down(message: RelayDown): void {
        this.deliver({ tencilRelay: 1, dir: 'down', ...message });
    }

    server(message: object): void {
        this.down({ kind: 'message', data: JSON.stringify(message) });
    }

    deliver(data: unknown, source: unknown = this): void {
        this.dispatchEvent(Object.assign(new Event('message'), { data, source }));
    }

    kinds(): string[] {
        return this.posted.map(message => message.kind);
    }

    /** The `ClientMessage`s the overlay sent, parsed. */
    sent(): unknown[] {
        return this.posted.flatMap(message =>
            message.kind === 'send' ? [JSON.parse(message.data)] : [],
        );
    }
}

const ready = {
    type: 'ready',
    protocol: 1,
    version: '1.0.0',
    project: { name: 'acme/site', root: 'acme/site@main' },
    provider: { id: 'claude-code', label: 'Claude Code', state: 'ready' },
    settings: {
        provider: 'claude-code',
        providers: [{ id: 'claude-code', label: 'Claude Code' }],
        batch: false,
        ruler: true,
        context: '',
    },
    threads: [],
    viewer: { name: 'Ada', login: 'ada', access: 'write' },
};

describe('connection through the extension relay', () => {
    let site: RelayPage;

    beforeEach(() => {
        site = new RelayPage();
        vi.stubGlobal('window', site);
        vi.stubGlobal('location', {
            href: 'https://acme.dev/pricing',
            origin: 'https://acme.dev',
        });
        // A token an earlier Tencil Cloud build left in this page's storage.
        const token = JSON.stringify({ token: 'page-token', expiresAt: Date.now() + 3_600_000 });
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => (key === 'tencil-cloud-token:localhost:4747' ? token : null),
            setItem: () => {},
            removeItem: () => {},
        });
    });

    afterEach(() => {
        disconnect();
        bridgeState.value = 'connecting';
        project.value = null;
        viewer.value = null;
        relaySetup.value = false;
        siteLink.value = null;
        images.value = new Map();
        lastError.value = null;
        providerMachines.value = null;
        settings.value = null;
    });

    it('asks the relay for a socket instead of opening one', () => {
        connect('http://localhost:4747');

        expect(site.posted).toEqual([{ tencilRelay: 1, dir: 'up', kind: 'open' }]);
        expect(RefusedSocket.attempts).toBe(0);
        expect(isRelay()).toBe(true);
        expect(isCloud()).toBe(true);
    });

    it('opens its own socket when the page has a build', () => {
        connect('https://cloud.tencil.dev', {
            projectKey: 'key',
            repo: 'acme/site',
            branch: 'main',
            sha: '0123456',
        });

        expect(RefusedSocket.attempts).toBe(1);
        expect(site.posted).toEqual([]);
        expect(isRelay()).toBe(false);
    });

    it('sends a hello without a token, a build or a root, every time the relay connects', () => {
        connect('http://localhost:4747', undefined, '/projects/acme');
        expect(site.sent()).toEqual([]);

        site.down({ kind: 'open' });
        const hello = { type: 'hello', protocol: 1, pageUrl: 'https://acme.dev/pricing' };
        expect(site.sent()).toEqual([hello]);

        // The relay connected again on its own, e.g. after the sign-in.
        site.down({ kind: 'open' });
        expect(site.sent()).toEqual([hello, hello]);
        expect(site.kinds()).toEqual(['open', 'send', 'send']);
    });

    it("takes the server's messages from the relay", () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.server(ready);

        expect(bridgeState.value).toBe('open');
        expect(project.value).toEqual({ name: 'acme/site', root: 'acme/site@main' });
        expect(viewer.value?.login).toBe('ada');
    });

    it('keeps the repository and branch the site is linked to, for settings', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.server(ready);
        expect(siteLink.value).toBeNull();

        const linked = { origin: 'https://acme.dev', repo: 'acme/site', branch: 'main' };
        site.server({ type: 'site.linked', ...linked });
        expect(siteLink.value).toEqual(linked);

        // Linked to another branch: a new `ready`, then its own `site.linked`.
        site.server(ready);
        expect(siteLink.value).toBeNull();
        site.server({ type: 'site.linked', ...linked, branch: 'next' });
        expect(siteLink.value?.branch).toBe('next');
    });

    it('asks for an image through the relay, never over a socket of its own', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.server(ready);
        requestImage(SHOT);

        expect(site.sent().at(-1)).toEqual({ type: 'image.get', id: SHOT });
        expect(RefusedSocket.attempts).toBe(0);

        site.server({ type: 'image', id: SHOT, dataUrl: PNG });
        expect(images.value.get(SHOT)).toBe(PNG);
    });

    it('shows an image as missing when the relay says there is none', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.server(ready);
        requestImage(SHOT);
        site.server({ type: 'image', id: SHOT });

        expect(images.value.get(SHOT)).toBe(false);
        // Answered: a later `ready` doesn't ask for it again.
        const before = site.sent().length;
        site.server(ready);
        expect(site.sent()).toHaveLength(before);
    });

    it('waits with an image while the relay has no socket, and asks on the next `ready`', () => {
        connect('http://localhost:4747');
        // Before the relay's socket opened, and after it closed.
        expect(() => requestImage(SHOT)).not.toThrow();
        site.down({ kind: 'open' });
        site.down({ kind: 'close', code: 1006 });
        expect(() => requestImage('b'.repeat(32))).not.toThrow();
        expect(
            site.sent().filter(message => (message as { type: string }).type !== 'hello'),
        ).toEqual([]);
        expect(lastError.value).toBeNull();

        // The relay is back by itself.
        site.down({ kind: 'open' });
        site.server(ready);
        expect(site.sent().slice(-2)).toEqual([
            { type: 'image.get', id: SHOT },
            { type: 'image.get', id: 'b'.repeat(32) },
        ]);
    });

    it('asks for threads and models through the relay, and never for machines', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.server(ready);
        const before = site.sent().length;

        refreshProviderThreads();
        refreshProviderModels();
        // Tencil Cloud has no machines for a site, and may not know the question.
        refreshProviderMachines();

        expect(site.sent().slice(before)).toEqual([
            { type: 'provider.threads' },
            { type: 'provider.models' },
        ]);
        expect(providerMachines.value).toBeNull();
        expect(RefusedSocket.attempts).toBe(0);
    });

    it('takes settings a newer Tencil Cloud sends, and still asks for no machines', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.server({
            ...ready,
            settings: { ...ready.settings, machine: 'env-1', otherMachines: true },
        });
        const before = site.sent().length;
        refreshProviderMachines();

        expect(settings.value?.otherMachines).toBe(true);
        expect(site.sent()).toHaveLength(before);
    });

    it('ignores messages that are not the relay talking to it', () => {
        connect('http://localhost:4747');
        const message = { tencilRelay: 1, dir: 'down', kind: 'open' };

        site.deliver(message, new EventTarget());
        site.deliver({ ...message, tencilRelay: 2 });
        site.deliver({ ...message, dir: 'up' });
        site.deliver('open');
        site.deliver(null);

        expect(site.kinds()).toEqual(['open']);
    });

    it('asks for a new socket after a close, waiting longer each time, up to 10 seconds', async () => {
        connect('http://localhost:4747');
        const opens = () => site.kinds().filter(kind => kind === 'open').length;

        site.down({ kind: 'close', code: 1006 });
        expect(bridgeState.value).toBe('closed');
        await vi.advanceTimersByTimeAsync(499);
        expect(opens()).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(opens()).toBe(2);

        for (let attempt = 0; attempt < 8; attempt++) {
            site.down({ kind: 'close', code: 1006 });
            await vi.advanceTimersByTimeAsync(10_000);
        }
        const before = opens();
        site.down({ kind: 'close', code: 1006 });
        await vi.advanceTimersByTimeAsync(9_999);
        expect(opens()).toBe(before);
        await vi.advanceTimersByTimeAsync(1);
        expect(opens()).toBe(before + 1);
        expect(site.kinds()).not.toContain('close');
    });

    it('hears the relay once after a retry', async () => {
        connect('http://localhost:4747');
        site.down({ kind: 'close', code: 1006 });
        await vi.advanceTimersByTimeAsync(500);
        site.down({ kind: 'open' });

        expect(site.kinds()).toEqual(['open', 'open', 'send']);
    });

    it('drops its own retry when the relay is back first', async () => {
        connect('http://localhost:4747');
        site.down({ kind: 'close', code: 4401 });
        site.down({ kind: 'open' });
        await vi.advanceTimersByTimeAsync(20_000);

        expect(site.kinds()).toEqual(['open', 'send']);
    });

    it('starts over with an open, never a close, which would take the panel away', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        reconnect();
        site.down({ kind: 'open' });

        // One hello per open: the socket before it stopped listening.
        expect(site.kinds()).toEqual(['open', 'send', 'open', 'send']);
    });

    it("blocks pinning while the extension's window needs the user", () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.down({ kind: 'setup', pending: true });

        expect(relaySetup.value).toBe(true);
        expect(pinBlocked.value).toBe('Set up Tencil Cloud to pin');
        // Tencil Cloud answered: the toolbar says to finish in the window, not that it's unreachable.
        expect(bridgeState.value).toBe('open');

        site.down({ kind: 'setup', pending: false });
        expect(relaySetup.value).toBe(false);
        expect(pinBlocked.value).toBeNull();
    });

    it('is done setting up once the site is ready', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.down({ kind: 'setup', pending: true });
        site.server(ready);

        expect(relaySetup.value).toBe(false);
        expect(pinBlocked.value).toBeNull();
    });

    it('shows nobody as signed in while the window needs the user', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.server(ready);
        site.down({ kind: 'setup', pending: true });

        expect(viewer.value).toBeNull();
        expect(pinBlocked.value).toBe('Set up Tencil Cloud to pin');
    });

    it('leaves a closed socket closed: the relay says nothing about setup then', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'close', code: 1006 });

        expect(relaySetup.value).toBe(false);
        expect(bridgeState.value).toBe('closed');
    });

    it('stops for good when the overlay leaves the page', async () => {
        connect('http://localhost:4747');
        site.down({ kind: 'close', code: 1006 });
        disconnect();

        await vi.advanceTimersByTimeAsync(20_000);
        site.dispatchEvent(new Event('focus'));
        site.down({ kind: 'open' });

        expect(site.kinds()).toEqual(['open']);
    });
});

/**
 * A page with a daemon that the extension put its relay on too: Tencil Cloud is a second
 * place to run a comment. The relay's side is played by the test, the daemon's by `DaemonSocket`.
 */
class BothPage extends RelayPage {
    __TENCIL_CLOUD__: {
        version: number;
        known?: boolean;
        taken?: boolean;
        retry?: boolean;
        agentUnavailable?: boolean;
    };

    constructor(known = false) {
        super();
        // That marker is for a page without a daemon, where the relay is all there is.
        Reflect.deleteProperty(this, '__TENCIL_RELAY__');
        this.__TENCIL_CLOUD__ = { version: 1, known };
    }
}

const daemonReady = {
    ...ready,
    project: { name: 'site', root: '/code/site' },
    provider: { id: 't3code', label: 'T3 Code', state: 'ready' },
    viewer: undefined,
};

function pin(id: string) {
    const now = new Date(0).toISOString();
    return {
        id,
        title: id,
        status: 'idle',
        resolved: false,
        messages: [],
        provider: { id: 'claude-code', threadId: `provider-${id}` },
        createdAt: now,
        updatedAt: now,
    };
}

/** A pin whose agent never started, with all it takes to start it again. */
function failed(id: string, fields = {}) {
    return {
        ...pin(id),
        status: 'error',
        pageUrl: 'https://acme.dev/pricing',
        context: { tagName: 'h1' },
        messages: [{ id: `ask-${id}`, role: 'user', text: 'Make it red' }],
        provider: { id: 'claude-code' },
        ...fields,
    } as never;
}

describe('Tencil Cloud next to the daemon', () => {
    let site: BothPage;
    let stored: Map<string, string>;

    function visit(next: BothPage): void {
        site = next;
        vi.stubGlobal('window', site);
    }

    /** Both sides serve the page: the daemon, and Tencil Cloud on a site it knows. */
    function both(): DaemonSocket {
        visit(new BothPage(true));
        connect('http://localhost:4747');
        const daemon = DaemonSocket.last;
        daemon.open();
        daemon.server({ ...daemonReady, threads: [pin('local-1')] });
        site.down({ kind: 'open' });
        site.server({ ...ready, threads: [pin('cloud-1')] });
        return daemon;
    }

    beforeEach(() => {
        stored = new Map();
        vi.stubGlobal('WebSocket', DaemonSocket);
        vi.stubGlobal('location', {
            href: 'https://acme.dev/pricing',
            origin: 'https://acme.dev',
        });
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => void stored.set(key, value),
            removeItem: (key: string) => void stored.delete(key),
        });
        visit(new BothPage());
    });

    afterEach(() => {
        disconnect();
        bridgeState.value = 'connecting';
        project.value = null;
        provider.value = null;
        settings.value = null;
        viewer.value = null;
        relaySetup.value = false;
        siteLink.value = null;
        threads.value = new Map();
        images.value = new Map();
        lastError.value = null;
    });

    it('is not offered without the marker, on a page with a build, or without a daemon', () => {
        Reflect.deleteProperty(site, '__TENCIL_CLOUD__');
        connect('http://localhost:4747');
        expect(cloudSide.value).toBeNull();
        disconnect();

        visit(new BothPage(true));
        connect('https://cloud.tencil.dev', {
            projectKey: 'key',
            repo: 'acme/site',
            branch: 'main',
            sha: 'abc',
        });
        expect(cloudSide.value).toBeNull();
        disconnect();

        // No daemon: the relay is the whole connection, as it was.
        visit(Object.assign(new BothPage(true), { __TENCIL_RELAY__: { version: 1 } }));
        connect('http://localhost:4747');
        expect(isRelay()).toBe(true);
        expect(cloudSide.value).toBeNull();
        expect(site.kinds()).toEqual(['open']);
    });

    it('ignores a marker of a version it does not know', () => {
        site.__TENCIL_CLOUD__ = { version: 2, known: true };
        connect('http://localhost:4747');

        expect(cloudSide.value).toBeNull();
        expect(site.posted).toEqual([]);
    });

    it('stays a page with a daemon: neither Tencil Cloud nor the relay alone', () => {
        both();

        expect(isCloud()).toBe(false);
        expect(isRelay()).toBe(false);
    });

    it('asks the relay for nothing until Tencil Cloud is picked on a site it does not know', () => {
        // Picked on this site before, in this browser: the extension still has to know it.
        stored.set('tencil:run-on', 'cloud');
        connect('http://localhost:4747');

        expect(cloudSide.value?.state).toBe('idle');
        expect(runOn.value).toBe('local');
        expect(site.posted).toEqual([]);

        setRunOn('cloud');
        expect(site.kinds()).toEqual(['open']);
        expect(cloudSide.value?.state).toBe('connecting');
        expect(runOn.value).toBe('cloud');
    });

    it('asks at once on a site that used Tencil Cloud before, and says no `hello` itself', () => {
        visit(new BothPage(true));
        connect('http://localhost:4747');

        expect(site.kinds()).toEqual(['open']);
        expect(cloudSide.value?.state).toBe('connecting');
        // The switch was never touched here: the site was linked while no daemon ran, so
        // it starts on Tencil Cloud.
        expect(runOn.value).toBe('cloud');

        site.down({ kind: 'open' });
        expect(site.sent()).toEqual([]);
    });

    it('starts on this computer on a known site where the switch was left there', () => {
        stored.set('tencil:run-on', 'local');
        visit(new BothPage(true));
        connect('http://localhost:4747');

        expect(runOn.value).toBe('local');
        // Its pins are asked for all the same.
        expect(site.kinds()).toEqual(['open']);
    });

    it('tells the extension that it offers the switch, and only when it does', () => {
        connect('http://localhost:4747');
        expect(site.__TENCIL_CLOUD__).toMatchObject({ taken: true });
        disconnect();

        // A page built for Tencil Cloud has the whole of it already.
        const preview = new BothPage();
        visit(preview);
        connect('https://cloud.test', {
            projectKey: 'key',
            repo: 'acme/storefront',
            branch: 'main',
            sha: 'abc',
        });
        expect(preview.__TENCIL_CLOUD__).not.toHaveProperty('taken');
    });

    it('offers the switch when the mark comes after the overlay, on a site with Tencil built in', () => {
        Reflect.deleteProperty(site, '__TENCIL_CLOUD__');
        connect('http://localhost:4747');
        expect(cloudSide.value).toBeNull();

        site.__TENCIL_CLOUD__ = { version: 1, known: true };
        site.dispatchEvent(new Event('tencil:cloud'));

        expect(site.__TENCIL_CLOUD__).toMatchObject({ taken: true });
        expect(cloudSide.value?.state).toBe('connecting');
        expect(site.kinds()).toEqual(['open']);
    });

    it('takes the switch away, with the pins of Tencil Cloud, when the mark goes', () => {
        both();
        setRunOn('cloud');

        Reflect.deleteProperty(site, '__TENCIL_CLOUD__');
        site.dispatchEvent(new Event('tencil:cloud'));

        expect(cloudSide.value).toBeNull();
        expect(runOn.value).toBe('local');
        expect([...threads.value.keys()]).toEqual(['local-1']);
    });

    it('starts over on a new mark: the relay beside it is a new one too', () => {
        both();
        const asked = site.kinds().length;

        // Said again about the mark it took: nothing is new.
        site.dispatchEvent(new Event('tencil:cloud'));
        expect(cloudSide.value?.state).toBe('open');
        expect(site.kinds()).toHaveLength(asked);

        // As after the extension was updated under the page: a new mark, from a new relay.
        site.down({ kind: 'gone' });
        expect(cloudSide.value?.state).toBe('gone');
        site.__TENCIL_CLOUD__ = { version: 1, known: true };
        site.dispatchEvent(new Event('tencil:cloud'));

        expect(site.__TENCIL_CLOUD__).toMatchObject({ taken: true });
        expect(cloudSide.value?.state).toBe('connecting');
        expect(site.kinds().slice(asked)).toEqual(['open']);
        // The pins of Tencil Cloud come again with its `ready`.
        expect([...threads.value.keys()]).toEqual(['local-1']);
    });

    it('hears no mark anymore once it was taken off a page with a daemon', () => {
        Reflect.deleteProperty(site, '__TENCIL_CLOUD__');
        connect('http://localhost:4747');
        // As `destroy` does there: the daemon's socket is left as it is.
        leaveCloudSide();

        site.__TENCIL_CLOUD__ = { version: 1, known: true };
        site.dispatchEvent(new Event('tencil:cloud'));

        expect(cloudSide.value).toBeNull();
        expect(site.__TENCIL_CLOUD__).not.toHaveProperty('taken');
        expect(site.posted).toEqual([]);
    });

    it('never takes a late mark on a page with a build, or once the overlay left', () => {
        Reflect.deleteProperty(site, '__TENCIL_CLOUD__');
        connect('https://cloud.test', {
            projectKey: 'key',
            repo: 'acme/storefront',
            branch: 'main',
            sha: 'abc',
        });
        site.__TENCIL_CLOUD__ = { version: 1, known: true };
        site.dispatchEvent(new Event('tencil:cloud'));
        expect(cloudSide.value).toBeNull();
        expect(site.__TENCIL_CLOUD__).not.toHaveProperty('taken');
        disconnect();

        visit(new BothPage());
        Reflect.deleteProperty(site, '__TENCIL_CLOUD__');
        connect('http://localhost:4747');
        disconnect();
        site.__TENCIL_CLOUD__ = { version: 1, known: true };
        site.dispatchEvent(new Event('tencil:cloud'));
        expect(cloudSide.value).toBeNull();
        expect(site.__TENCIL_CLOUD__).not.toHaveProperty('taken');
    });

    it('remembers where the switch was left, per site', () => {
        visit(new BothPage(true));
        connect('http://localhost:4747');
        setRunOn('cloud');
        expect(stored.get('tencil:run-on')).toBe('cloud');
        disconnect();
        expect(runOn.value).toBe('local');

        visit(new BothPage(true));
        connect('http://localhost:4747');
        expect(runOn.value).toBe('cloud');

        setRunOn('local');
        expect(stored.get('tencil:run-on')).toBe('local');
    });

    it('never switches to Tencil Cloud where it is not offered', () => {
        Reflect.deleteProperty(site, '__TENCIL_CLOUD__');
        connect('http://localhost:4747');
        setRunOn('cloud');

        expect(runOn.value).toBe('local');
        expect(stored.has('tencil:run-on')).toBe(false);
    });

    it('keeps the pins of both in one list, and tells them apart', () => {
        both();

        expect([...threads.value.keys()].sort()).toEqual(['cloud-1', 'local-1']);
        expect(isCloudThread('cloud-1')).toBe(true);
        expect(isCloudThread('local-1')).toBe(false);
    });

    it("replaces only a side's own pins when it says `ready` again", () => {
        const daemon = both();

        daemon.server({ ...daemonReady, threads: [pin('local-2')] });
        expect([...threads.value.keys()].sort()).toEqual(['cloud-1', 'local-2']);

        site.server({ ...ready, threads: [pin('cloud-2'), pin('cloud-3')] });
        expect([...threads.value.keys()].sort()).toEqual(['cloud-2', 'cloud-3', 'local-2']);
        expect(isCloudThread('cloud-1')).toBe(false);
        expect(isCloudThread('cloud-3')).toBe(true);
    });

    it('takes new and removed pins from either side', () => {
        const daemon = both();

        site.server({ type: 'thread.upsert', thread: pin('cloud-2') });
        daemon.server({ type: 'thread.upsert', thread: pin('local-2') });
        expect(isCloudThread('cloud-2')).toBe(true);
        expect(isCloudThread('local-2')).toBe(false);

        site.server({ type: 'thread.removed', threadId: 'cloud-1' });
        daemon.server({ type: 'thread.removed', threadId: 'local-1' });
        expect([...threads.value.keys()].sort()).toEqual(['cloud-2', 'local-2']);
        expect(isCloudThread('cloud-1')).toBe(false);
    });

    it('sends a message about a pin to the side that pin is on', () => {
        const daemon = both();

        send({ type: 'thread.reply', threadId: 'cloud-1', text: 'Smaller' });
        send({ type: 'thread.reply', threadId: 'local-1', text: 'Bigger' });
        send({ type: 'thread.resolve', threadId: 'cloud-1', resolved: true });
        send({ type: 'thread.delete', threadId: 'local-1' });

        expect(site.sent()).toEqual([
            { type: 'thread.reply', threadId: 'cloud-1', text: 'Smaller' },
            { type: 'thread.resolve', threadId: 'cloud-1', resolved: true },
        ]);
        expect(daemon.sent).toEqual([
            { type: 'thread.reply', threadId: 'local-1', text: 'Bigger' },
            { type: 'thread.delete', threadId: 'local-1' },
        ]);
    });

    it('sends a new pin where the comment box says, and keeps it on that side', () => {
        const daemon = both();
        const create = (id: string) =>
            ({
                type: 'thread.create',
                id,
                prompt: 'Make it blue',
                anchor: { selector: 'h1', offsetX: 0, offsetY: 0 },
                attachments: [],
            }) as unknown as Parameters<typeof send>[0];

        expect(send(create('new-cloud'), 'cloud')).toBe(true);
        upsertLocal(pin('new-cloud') as never, 'cloud');
        expect(send(create('new-local'), 'local')).toBe(true);
        upsertLocal(pin('new-local') as never, 'local');

        expect(site.sent()).toEqual([create('new-cloud')]);
        expect(daemon.sent).toEqual([create('new-local')]);
        expect(isCloudThread('new-cloud')).toBe(true);
        expect(isCloudThread('new-local')).toBe(false);

        // What follows about it goes to Tencil Cloud too, before Tencil Cloud said a word.
        send({ type: 'thread.interrupt', threadId: 'new-cloud' });
        expect(site.sent().at(-1)).toEqual({ type: 'thread.interrupt', threadId: 'new-cloud' });
    });

    it('sends everything that is not about a pin to the daemon', () => {
        const daemon = both();
        setRunOn('cloud');

        send({ type: 'settings.update', batch: true });
        send({ type: 'model.select', model: 'opus' });
        send({ type: 'machine.select', machine: null });
        send({ type: 'project.choices' });
        send({ type: 'drafts.send', drafts: [{ threadId: 'local-1', number: 1 }] });
        send({ type: 'preferences.update', preferences: {} });
        refreshProviderThreads();
        refreshProviderModels();
        refreshProviderMachines();

        expect(daemon.sent.map(message => message.type)).toEqual([
            'settings.update',
            'model.select',
            'machine.select',
            'project.choices',
            'drafts.send',
            'preferences.update',
            'provider.threads',
            'provider.models',
            'provider.machines',
        ]);
        expect(site.sent()).toEqual([]);
    });

    it("asks the daemon for a pin's models, and nobody for those of a pin of Tencil Cloud's", () => {
        const daemon = both();

        refreshThreadModels({ threadId: 'cloud-1' });
        refreshThreadModels({ threadId: 'local-1' });

        expect(daemon.sent).toEqual([{ type: 'provider.models', threadId: 'local-1' }]);
        expect(site.sent()).toEqual([]);
    });

    it('offers to try a pin again only when its agent never started', () => {
        const daemon = both();
        daemon.server({ ...daemonReady, retry: true, threads: [] });

        expect(canRetry(failed('local-1'))).toBe(true);
        for (const fields of [
            { status: 'starting' },
            { provider: { id: 'claude-code', threadId: 'started' } },
            { resolved: true },
            { context: undefined },
            { messages: [] },
        ]) {
            expect(canRetry(failed('local-1', fields))).toBe(false);
        }
    });

    it('offers it only on a side that can, for who can write', () => {
        const daemon = both();
        // Both are from before trying again.
        expect(canRetry(failed('local-1'))).toBe(false);
        expect(canRetry(failed('cloud-1'))).toBe(false);

        daemon.server({ ...daemonReady, retry: true, threads: [] });
        expect(canRetry(failed('local-1'))).toBe(true);
        expect(canRetry(failed('cloud-1'))).toBe(false);

        // Tencil Cloud can, but the extension's relay would drop the message.
        site.server({ ...ready, retry: true, threads: [pin('cloud-1')] });
        expect(canRetry(failed('cloud-1'))).toBe(false);

        site.__TENCIL_CLOUD__.retry = true;
        site.server({ ...ready, retry: true, threads: [pin('cloud-1')] });
        expect(canRetry(failed('cloud-1'))).toBe(true);

        const reader = { ...ready.viewer, access: 'read' };
        site.server({ ...ready, viewer: reader, comments: true, retry: true, threads: [] });
        upsertLocal(failed('cloud-1'), 'cloud');
        expect(canRetry(failed('cloud-1'))).toBe(false);
    });

    it('asks for an image on the side its pin is on', () => {
        const daemon = both();
        const OTHER = 'b'.repeat(32);

        requestImage(SHOT, 'cloud-1');
        requestImage(OTHER, 'local-1');

        expect(site.sent()).toEqual([{ type: 'image.get', id: SHOT }]);
        expect(daemon.sent).toEqual([{ type: 'image.get', id: OTHER }]);

        site.server({ type: 'image', id: SHOT, dataUrl: PNG });
        daemon.server({ type: 'image', id: OTHER });
        expect(images.value.get(SHOT)).toBe(PNG);
        expect(images.value.get(OTHER)).toBe(false);
    });

    it('asks again for an image on the side that came back, and not on the other', () => {
        const daemon = both();
        const OTHER = 'b'.repeat(32);
        requestImage(SHOT, 'cloud-1');
        requestImage(OTHER, 'local-1');

        site.server({ ...ready, threads: [pin('cloud-1')] });
        expect(site.sent()).toEqual([
            { type: 'image.get', id: SHOT },
            { type: 'image.get', id: SHOT },
        ]);
        expect(daemon.sent).toEqual([{ type: 'image.get', id: OTHER }]);

        daemon.server({ ...daemonReady, threads: [pin('local-1')] });
        expect(daemon.sent).toEqual([
            { type: 'image.get', id: OTHER },
            { type: 'image.get', id: OTHER },
        ]);
        expect(site.sent()).toHaveLength(2);
    });

    it("leaves the daemon's side of the page alone", () => {
        both();
        const before = {
            provider: provider.value,
            settings: settings.value,
            project: project.value,
        };

        site.server({
            type: 'site.linked',
            origin: 'https://acme.dev',
            repo: 'acme/site',
            branch: 'main',
        });
        site.server({
            type: 'provider.status',
            provider: { id: 'claude-code', label: 'Claude Code', state: 'unavailable' },
        });
        site.server({ type: 'settings', settings: { ...ready.settings, batch: true } });
        site.down({ kind: 'setup', pending: true });
        site.down({ kind: 'close', code: 1006 });

        expect(provider.value).toBe(before.provider);
        expect(settings.value).toBe(before.settings);
        expect(project.value).toBe(before.project);
        expect(viewer.value).toBeNull();
        expect(siteLink.value).toBeNull();
        expect(relaySetup.value).toBe(false);
        expect(pinBlocked.value).toBeNull();
        expect(bridgeState.value).toBe('open');
    });

    it('keeps what Tencil Cloud says about itself on its own side', () => {
        both();
        expect(cloudSide.value).toEqual({
            state: 'open',
            link: null,
            provider: ready.provider,
            viewer: ready.viewer,
            comments: false,
            members: [],
            retry: false,
            agentUnavailable: null,
        });

        site.server({
            type: 'site.linked',
            origin: 'https://acme.dev',
            repo: 'acme/site',
            branch: 'main',
        });
        expect(cloudSide.value?.link).toEqual({ repo: 'acme/site', branch: 'main' });
        expect(cloudBlocked.value).toBeNull();

        // A socket that came back: the link stays up until its own word follows.
        site.server({ ...ready, threads: [] });
        expect(cloudSide.value?.link).toEqual({ repo: 'acme/site', branch: 'main' });
    });

    it("tells each side's own comments why its agent can't start, until it can", () => {
        const daemon = both();
        const reason = (side: 'local' | 'cloud') => commentScope(side).agentUnavailable;
        expect(reason('local')).toBeNull();
        expect(reason('cloud')).toBeNull();

        // The extension's relay is from before this: it would never say that it's over.
        site.server({ ...ready, agentUnavailable: 'The agent is paused.', threads: [] });
        expect(reason('cloud')).toBeNull();

        site.__TENCIL_CLOUD__.agentUnavailable = true;
        site.server({ ...ready, agentUnavailable: 'The agent is paused.', threads: [] });
        expect(reason('cloud')).toBe('The agent is paused.');
        expect(reason('local')).toBeNull();
        site.server({ type: 'agent.unavailable', reason: 'The agent is being updated.' });
        expect(reason('cloud')).toBe('The agent is being updated.');

        daemon.server({ type: 'agent.unavailable', reason: 'The agent is paused.' });
        site.server({ type: 'agent.unavailable' });
        expect(reason('cloud')).toBeNull();
        expect(reason('local')).toBe('The agent is paused.');

        // A `ready` without it, such as an older bridge's: nothing is known to be in the way.
        daemon.server({ ...daemonReady, threads: [] });
        expect(reason('local')).toBeNull();
    });

    it('forgets why the agent could not start with who that was for', () => {
        const daemon = both();
        daemon.server({ ...daemonReady, agentUnavailable: 'The agent is paused.', threads: [] });
        site.__TENCIL_CLOUD__.agentUnavailable = true;
        site.server({ ...ready, agentUnavailable: 'The agent is paused.', threads: [] });

        expect(commentScope('cloud').agentUnavailable).toBe('The agent is paused.');

        daemon.server({ type: 'auth.required', signIn: {} });
        site.down({ kind: 'setup', pending: true });

        expect(commentScope('local').agentUnavailable).toBeNull();
        expect(commentScope('cloud').agentUnavailable).toBeNull();
        signInRequired.value = null;
    });

    it('asks for a refresh, and nothing else, once the extension was updated', () => {
        vi.useFakeTimers();
        connect('http://localhost:4747');
        setRunOn('cloud');
        site.down({ kind: 'open' });
        site.server({ ...ready, threads: [] });
        site.down({ kind: 'close', code: 1000 });
        site.down({ kind: 'gone' });
        expect(cloudSide.value?.state).toBe('gone');
        expect(cloudBlocked.value).toContain('Refresh this page');

        const asked = site.kinds().length;
        vi.advanceTimersByTime(60_000);
        expect(site.kinds()).toHaveLength(asked);

        // The toolbar button brought the new relay.
        site.down({ kind: 'open' });
        site.server({ ...ready, threads: [] });
        expect(cloudSide.value?.state).toBe('open');
    });

    it('says why a comment can not go to Tencil Cloud', () => {
        connect('http://localhost:4747');
        setRunOn('cloud');
        expect(cloudBlocked.value).toBe('Connecting to Tencil Cloud…');

        site.down({ kind: 'open' });
        site.down({ kind: 'setup', pending: true });
        expect(cloudBlocked.value).toBe('Set up Tencil Cloud to comment from here');

        site.server({ ...ready, viewer: { ...ready.viewer, access: 'read' } });
        expect(cloudBlocked.value).toBe(
            'View only: you need write access to the repository to pin',
        );

        site.down({ kind: 'close', code: 1006 });
        expect(cloudBlocked.value).toBe("Can't reach Tencil Cloud");
    });

    it("takes Tencil Cloud's pins for conversations, and the daemon's not", () => {
        both();
        const members = [{ handle: 'bob', name: 'Bob' }];
        const reader = { ...ready.viewer, access: 'read' };
        site.server({ ...ready, viewer: reader, comments: true, members });

        expect(commentScope('cloud')).toMatchObject({ on: true, members, viewer: reader });
        expect(commentScope('local')).toMatchObject({ on: false, members: [], viewer: null });
        // Read access is enough to talk; handing the pin to the agent isn't.
        expect(cloudBlocked.value).toBeNull();
        expect(handOffBlocked('@tencil fix it', commentScope('cloud'))).toMatch(/write access/);
        expect(handOffBlocked('@tencil fix it', commentScope('local'))).toBeNull();
    });

    it("opens the extension's window when setup follows the pick, once", () => {
        connect('http://localhost:4747');
        setRunOn('cloud');
        site.down({ kind: 'open' });
        site.down({ kind: 'setup', pending: true });

        expect(cloudSide.value?.state).toBe('setup');
        expect(site.kinds()).toEqual(['open', 'window']);

        site.down({ kind: 'setup', pending: true });
        expect(site.kinds()).toEqual(['open', 'window']);
    });

    it('opens no window for a setup nobody asked for just now', async () => {
        visit(new BothPage(true));
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.down({ kind: 'setup', pending: true });
        expect(site.kinds()).toEqual(['open']);

        // Picked a while before Tencil Cloud asked: the click is long over.
        setRunOn('cloud');
        await vi.advanceTimersByTimeAsync(5000);
        site.down({ kind: 'setup', pending: true });
        expect(site.kinds()).toEqual(['open']);
    });

    it('serves the site once it is linked, whatever the relay says about setup after', () => {
        connect('http://localhost:4747');
        setRunOn('cloud');
        site.down({ kind: 'open' });
        site.down({ kind: 'setup', pending: true });
        site.server(ready);
        site.down({ kind: 'setup', pending: false });

        expect(cloudSide.value?.state).toBe('open');
    });

    it('sends nothing to Tencil Cloud before it serves the page, and says so', () => {
        const daemon = both();
        site.down({ kind: 'close', code: 1006 });

        expect(send({ type: 'thread.reply', threadId: 'cloud-1', text: 'Hi' })).toBe(false);
        expect(lastError.value?.message).toBe('Not connected to Tencil Cloud');
        expect(site.sent()).toEqual([]);
        expect(daemon.sent).toEqual([]);
    });

    it('shows an error from Tencil Cloud like any other', () => {
        both();
        site.server({ type: 'error', message: 'Send it again.', threadId: 'cloud-1' });

        expect(lastError.value).toMatchObject({ message: 'Send it again.', threadId: 'cloud-1' });
    });

    it('asks for a new socket after a close, waiting longer each time, and on "Retry"', async () => {
        visit(new BothPage(true));
        connect('http://localhost:4747');
        site.down({ kind: 'close', code: 1006 });
        expect(cloudSide.value?.state).toBe('closed');

        await vi.advanceTimersByTimeAsync(500);
        expect(site.kinds()).toEqual(['open', 'open']);
        expect(cloudSide.value?.state).toBe('connecting');

        site.down({ kind: 'close', code: 1006 });
        await vi.advanceTimersByTimeAsync(999);
        expect(site.kinds()).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(site.kinds()).toHaveLength(3);

        site.down({ kind: 'close', code: 1006 });
        openCloudSide();
        expect(site.kinds()).toHaveLength(4);
        // The retry that was waiting is not needed anymore.
        await vi.advanceTimersByTimeAsync(2000);
        expect(site.kinds()).toHaveLength(4);
    });

    it('tries Tencil Cloud again when the user comes back to the page', () => {
        visit(new BothPage(true));
        connect('http://localhost:4747');
        DaemonSocket.last.open();
        DaemonSocket.last.server(daemonReady);
        site.down({ kind: 'close', code: 1006 });

        site.dispatchEvent(new Event('focus'));
        expect(site.kinds()).toEqual(['open', 'open']);
    });

    it('counts a relay that says nothing as out of reach, so there is a "Retry"', async () => {
        connect('http://localhost:4747');
        setRunOn('cloud');

        await vi.advanceTimersByTimeAsync(11_999);
        expect(cloudSide.value?.state).toBe('connecting');
        await vi.advanceTimersByTimeAsync(1);
        expect(cloudSide.value?.state).toBe('closed');
    });

    it('keeps its pins while it is away, and takes them along when the overlay leaves', async () => {
        both();
        site.down({ kind: 'close', code: 1006 });
        expect(threads.value.has('cloud-1')).toBe(true);

        disconnect();
        expect(cloudSide.value).toBeNull();
        expect(runOn.value).toBe('local');
        expect(isCloudThread('cloud-1')).toBe(false);
        expect([...threads.value.keys()]).toEqual(['local-1']);

        const posted = site.kinds().length;
        await vi.advanceTimersByTimeAsync(30_000);
        site.down({ kind: 'open' });
        site.server({ ...ready, threads: [pin('cloud-9')] });
        expect(site.kinds()).toHaveLength(posted);
        expect(threads.value.has('cloud-9')).toBe(false);
    });
});
