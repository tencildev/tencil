import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pinBlocked, relaySetup, viewer } from './cloud-auth.ts';
import {
    bridgeState,
    connect,
    disconnect,
    isCloud,
    isRelay,
    project,
    reconnect,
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
        relaySetup.value = null;
        siteLink.value = null;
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

    it('blocks pinning while the panel needs the user', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.down({ kind: 'setup', step: 'repository' });

        expect(relaySetup.value).toBe('repository');
        expect(pinBlocked.value).toBe('Set up Tencil Cloud to pin');
        // Tencil Cloud answered: the toolbar says to finish in the panel, not that it's unreachable.
        expect(bridgeState.value).toBe('open');

        site.down({ kind: 'setup', step: null });
        expect(relaySetup.value).toBeNull();
        expect(pinBlocked.value).toBeNull();
    });

    it('is done setting up once the site is ready', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.down({ kind: 'setup', step: 'branch' });
        site.server(ready);

        expect(relaySetup.value).toBeNull();
        expect(pinBlocked.value).toBeNull();
    });

    it('shows nobody as signed in while the panel asks to sign in', () => {
        connect('http://localhost:4747');
        site.down({ kind: 'open' });
        site.server(ready);
        site.down({ kind: 'setup', step: 'sign-in' });

        expect(viewer.value).toBeNull();
        expect(pinBlocked.value).toBe('Set up Tencil Cloud to pin');
    });

    it("leaves a closed socket closed when the relay's panel shows an error", () => {
        connect('http://localhost:4747');
        site.down({ kind: 'close', code: 1006 });
        site.down({
            kind: 'setup',
            step: 'error',
            text: "Can't reach Tencil Cloud from this page.",
        });

        expect(relaySetup.value).toBe('error');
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
