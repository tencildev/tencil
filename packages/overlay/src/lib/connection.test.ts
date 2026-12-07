import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pinBlocked, relaySetup, viewer } from './cloud-auth.ts';
import {
    bridgeState,
    connect,
    disconnect,
    images,
    isCloud,
    isRelay,
    lastError,
    project,
    providerMachines,
    reconnect,
    refreshProviderMachines,
    refreshProviderModels,
    refreshProviderThreads,
    requestImage,
    settings,
    siteLink,
    update,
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
