import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLOUD = 'https://cloud.tencil.dev';
const ID = 'abcdefghijklmnopabcdefghijklmnop';
const LOCAL = 'http://localhost:5173';
const DEPLOYED = 'https://shop.example';
const discovery = {
    clientId: 'client-1',
    authorizeUrl: `${CLOUD}/oauth/authorize`,
    tokenUrl: `${CLOUD}/oauth/token`,
    scope: 'extension',
    runnerUrl: 'https://runner.tencil.dev',
    protocol: 1,
    features: ['sites'],
};

type Listener = (...args: never[]) => unknown;

function event() {
    const listeners: Listener[] = [];
    return { listeners, addListener: (listener: Listener) => listeners.push(listener) };
}

function area() {
    const stored: Record<string, unknown> = {};
    return {
        stored,
        get: async (key: string) => (key in stored ? { [key]: stored[key] } : {}),
        set: async (items: Record<string, unknown>) => void Object.assign(stored, items),
        remove: async (key: string) => void delete stored[key],
    };
}

/** A Chrome small enough for the service worker: what it was asked, and what it answers. */
function fakeChrome() {
    const world = {
        /** Tencil is on the page already (`isLoaded`). */
        loaded: false,
        /** Origins the extension may load into on its own. */
        granted: new Set([`${LOCAL}/*`]),
        injected: [] as string[],
        badge: {} as { text?: string; color?: string; title?: string },
        opened: [] as string[],
        removed: [] as string[],
        requested: [] as Array<{ tabId: number; pattern: string }>,
        local: area(),
        session: area(),
        clicked: event(),
        updated: event(),
        message: event(),
        added: event(),
    };
    vi.stubGlobal('chrome', {
        runtime: { id: ID, onMessage: world.message },
        action: {
            onClicked: world.clicked,
            setBadgeText: async ({ text }: { text: string }) =>
                void Object.assign(world.badge, { text }),
            setBadgeBackgroundColor: async ({ color }: { color: string }) =>
                void Object.assign(world.badge, { color }),
            setTitle: async ({ title }: { title: string }) =>
                void Object.assign(world.badge, { title }),
        },
        tabs: {
            onUpdated: world.updated,
            create: async ({ url }: { url: string }) => void world.opened.push(url),
        },
        storage: { local: world.local, session: world.session },
        scripting: {
            executeScript: async (details: {
                world: string;
                files?: string[];
                func?: { name: string };
            }) => {
                const what = details.files?.[0] ?? details.func?.name ?? '';
                if (what === 'isLoaded') return [{ result: world.loaded }];
                world.injected.push(`${details.world} ${what}`);
                return [{ result: what === 'loadScript' ? 'loaded' : undefined }];
            },
        },
        permissions: {
            onAdded: world.added,
            contains: async ({ origins }: { origins: string[] }) =>
                origins.every(origin => world.granted.has(origin)),
            remove: async ({ origins }: { origins: string[] }) => {
                world.removed.push(...origins);
                for (const origin of origins) world.granted.delete(origin);
                return true;
            },
            addHostAccessRequest: async (request: { tabId: number; pattern: string }) =>
                void world.requested.push(request),
        },
        identity: { getRedirectURL: () => `https://${ID}.chromiumapp.org/` },
    });
    return world;
}

function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status });
}

/** What answers on the network: the daemon on this machine, and Tencil Cloud's discovery. */
function network(daemon: boolean, cloud: () => Response = () => json(200, discovery)) {
    const fetched = vi.fn(async (input: string) => {
        if (input === 'http://localhost:4747/tencil.js') {
            if (daemon) return new Response(null, { status: 200 });
            throw new TypeError('Failed to fetch');
        }
        if (input === `${CLOUD}/api/extension`) return cloud();
        throw new Error(`Unexpected request to ${input}`);
    });
    vi.stubGlobal('fetch', fetched);
    return fetched;
}

const CLOUD_MODE = ['ISOLATED relay.js', 'MAIN markRelay', 'MAIN overlay.js'];

let chromeWorld: ReturnType<typeof fakeChrome>;

async function boot(): Promise<void> {
    vi.resetModules();
    await import('./background.ts');
}

async function click(url: string, tabId = 7): Promise<void> {
    await (chromeWorld.clicked.listeners[0] as (tab: unknown) => Promise<void>)({ id: tabId, url });
}

async function pageLoaded(url: string, tabId = 7): Promise<void> {
    await (
        chromeWorld.updated.listeners[0] as (
            tabId: number,
            change: unknown,
            tab: unknown,
        ) => Promise<void>
    )(tabId, { status: 'complete' }, { id: tabId, url });
}

/** A message as the relay in a tab on `url` sends it. `sender` overrides who it comes from. */
function ask(message: unknown, url = `${DEPLOYED}/cart`, sender: object = {}): Promise<unknown> {
    return new Promise(resolve => {
        const listener = chromeWorld.message.listeners[0] as (
            message: unknown,
            sender: unknown,
            respond: (answer: unknown) => void,
        ) => boolean | undefined;
        const kept = listener(message, { id: ID, tab: { id: 7 }, url, ...sender }, resolve);
        // Not ours to answer: the channel closes without one.
        if (!kept) resolve('unanswered');
    });
}

beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    chromeWorld = fakeChrome();
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('a click with a daemon running', () => {
    it("loads the daemon's overlay, as before, and never asks Tencil Cloud", async () => {
        const fetched = network(true);
        await boot();
        await click(`${LOCAL}/settings`);

        expect(chromeWorld.injected).toEqual(['MAIN loadScript']);
        expect(chromeWorld.badge).toEqual({
            text: 'ON',
            color: '#1a1a1a',
            title: 'Tencil is on for this site. Click to turn it off.',
        });
        expect(chromeWorld.local.stored).toEqual({ enabledOrigins: [LOCAL] });
        expect(fetched).not.toHaveBeenCalledWith(`${CLOUD}/api/extension`, expect.anything());
    });

    it('loads into a deployed site for this page only', async () => {
        network(true);
        await boot();
        await click(`${DEPLOYED}/`);

        expect(chromeWorld.injected).toEqual(['MAIN loadScript']);
        expect(chromeWorld.local.stored).toEqual({});
    });
});

describe('a click without a daemon', () => {
    it('shows "no daemon", as before, while Tencil Cloud does not take the extension', async () => {
        network(false, () => json(503, { message: 'Not yet.' }));
        await boot();
        await click(`${LOCAL}/`);

        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.badge).toEqual({
            text: '!',
            color: '#d93025',
            title: "Tencil isn't running. Start it with `tencil start`, then click again.",
        });
        // Remembered, so it loads once the daemon runs: as before.
        expect(chromeWorld.local.stored).toEqual({ enabledOrigins: [LOCAL] });
    });

    it('shows "no daemon" for any other answer that is not a 200', async () => {
        network(false, () => json(404, {}));
        await boot();
        await click(`${LOCAL}/`);

        expect(chromeWorld.badge.title).toContain("Tencil isn't running.");
        expect(chromeWorld.injected).toEqual([]);
    });

    it('asks for an update when Tencil Cloud speaks another protocol or lacks sites', async () => {
        for (const answer of [
            { ...discovery, protocol: 2 },
            { ...discovery, features: ['previews'] },
        ]) {
            chromeWorld = fakeChrome();
            network(false, () => json(200, answer));
            await boot();
            await click(`${LOCAL}/`);

            expect(chromeWorld.badge).toEqual({
                text: '!',
                color: '#d93025',
                title: 'Update the Tencil extension to use Tencil Cloud.',
            });
            expect(chromeWorld.injected).toEqual([]);
            expect(chromeWorld.local.stored).toEqual({});
        }
    });

    it('says so when Tencil Cloud cannot be reached, and tries again on the next click', async () => {
        let down = true;
        network(false, () => {
            if (down) throw new TypeError('Failed to fetch');
            return json(200, discovery);
        });
        await boot();
        await click(`${DEPLOYED}/`);

        expect(chromeWorld.badge).toEqual({
            text: '!',
            color: '#d93025',
            title: "Can't reach Tencil Cloud. Click to try again.",
        });

        down = false;
        await click(`${DEPLOYED}/`);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
    });

    it('loads Tencil Cloud: the relay, the marker and the bundled overlay, in that order', async () => {
        network(false);
        await boot();
        await click(`${DEPLOYED}/pricing`);

        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        expect(chromeWorld.badge).toEqual({
            text: 'ON',
            color: '#3b8dff',
            title: 'Tencil Cloud is on for this site. Click to turn it off.',
        });
    });

    it('opens Tencil Cloud on this computer for the page only: nothing is remembered', async () => {
        network(false);
        await boot();
        await click(`${LOCAL}/`);
        await ask({ type: 'cloud.linked', origin: LOCAL }, `${LOCAL}/`);

        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        expect(chromeWorld.local.stored).toEqual({});
        expect(chromeWorld.requested).toEqual([]);
    });

    it('asks Tencil Cloud once in 5 minutes', async () => {
        vi.useFakeTimers({ now: new Date('2026-12-07T12:00:00Z') });
        const fetched = network(false);
        const asked = () => fetched.mock.calls.filter(([url]) => url.startsWith(CLOUD)).length;
        await boot();
        await ask({ type: 'cloud.config' });
        await ask({ type: 'cloud.config' });
        expect(asked()).toBe(1);

        vi.advanceTimersByTime(5 * 60_000);
        await ask({ type: 'cloud.config' });
        expect(asked()).toBe(2);
        vi.useRealTimers();
    });
});

describe('a click while Tencil is on', () => {
    it('turns Tencil Cloud off and takes the relay with it', async () => {
        network(false);
        await boot();
        chromeWorld.loaded = true;
        await click(`${LOCAL}/`);

        expect(chromeWorld.injected).toEqual(['MAIN unload']);
        expect(chromeWorld.badge).toEqual({
            text: '',
            color: '#1a1a1a',
            title: 'Turn on Tencil for this site',
        });
        // Access to this computer's sites is the manifest's: nothing to hand back.
        expect(chromeWorld.removed).toEqual([]);
    });

    it('forgets a remembered deployed site and hands back the access to it', async () => {
        network(false);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED, 'https://other.example'];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await click(`${DEPLOYED}/`);

        expect(chromeWorld.injected).toEqual(['MAIN unload']);
        expect(chromeWorld.local.stored.cloudOrigins).toEqual(['https://other.example']);
        expect(chromeWorld.removed).toEqual([`${DEPLOYED}/*`]);
    });
});

describe('a page load', () => {
    it('loads a remembered deployed site from Tencil Cloud, daemon or not', async () => {
        network(true);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await pageLoaded(`${DEPLOYED}/cart`);

        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        expect(chromeWorld.badge.color).toBe('#3b8dff');
    });

    it('leaves a deployed site alone once Chrome took the access away', async () => {
        network(false);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        await boot();
        await pageLoaded(`${DEPLOYED}/cart`);

        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.badge).toEqual({});
    });

    it('waits for the daemon on a remembered local site: no falling back to the cloud', async () => {
        const fetched = network(false);
        chromeWorld.local.stored.enabledOrigins = [LOCAL];
        await boot();
        await pageLoaded(`${LOCAL}/`);

        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.badge.title).toContain("Tencil isn't running.");
        expect(fetched).not.toHaveBeenCalledWith(`${CLOUD}/api/extension`, expect.anything());
    });

    it('does nothing on a site nobody turned Tencil on for', async () => {
        const fetched = network(false);
        await boot();
        await pageLoaded(`${DEPLOYED}/`);

        expect(chromeWorld.injected).toEqual([]);
        expect(fetched).not.toHaveBeenCalled();
    });
});

describe('remembering a linked site', () => {
    it('remembers it at once where the extension already has access', async () => {
        network(false);
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();

        expect(await ask({ type: 'cloud.linked', origin: DEPLOYED })).toEqual({ ok: true });
        expect(chromeWorld.local.stored).toEqual({ cloudOrigins: [DEPLOYED] });
        expect(chromeWorld.requested).toEqual([]);
    });

    it('asks Chrome for access otherwise, and remembers it once the user allows it', async () => {
        network(false);
        await boot();
        await ask({ type: 'cloud.linked', origin: DEPLOYED });

        expect(chromeWorld.requested).toEqual([{ tabId: 7, pattern: `${DEPLOYED}/*` }]);
        expect(chromeWorld.local.stored).toEqual({});

        const allowed = chromeWorld.added.listeners[0] as (added: unknown) => Promise<void>;
        // Access to some other site is not this one.
        await allowed({ origins: ['https://other.example/*'] });
        expect(chromeWorld.local.stored).toEqual({});

        await allowed({ origins: [`${DEPLOYED}/*`] });
        expect(chromeWorld.local.stored).toEqual({ cloudOrigins: [DEPLOYED] });
        expect(chromeWorld.session.stored).toEqual({ cloudPendingOrigins: [] });
    });

    it('takes the site from the tab, not from what the message names', async () => {
        network(false);
        chromeWorld.granted.add('https://bank.example/*');
        await boot();
        await ask({ type: 'cloud.linked', origin: 'https://bank.example' });

        expect(chromeWorld.local.stored).toEqual({});
        expect(chromeWorld.requested).toEqual([]);
    });

    it('stops asking when Tencil is turned off before the user allowed it', async () => {
        network(false);
        await boot();
        await ask({ type: 'cloud.linked', origin: DEPLOYED });
        chromeWorld.loaded = true;
        await click(`${DEPLOYED}/`);

        expect(chromeWorld.session.stored).toEqual({ cloudPendingOrigins: [] });
        expect(chromeWorld.removed).toEqual([`${DEPLOYED}/*`]);
    });
});

describe('what the relay asks', () => {
    it('answers only its own relay, in a tab', async () => {
        network(false);
        await boot();
        const config = { type: 'cloud.config' };

        expect(await ask(config, undefined, { id: 'another-extension-id' })).toBe('unanswered');
        expect(await ask(config, undefined, { tab: undefined })).toBe('unanswered');
        expect(await ask(config)).toEqual({ runnerUrl: 'https://runner.tencil.dev' });
    });

    it('has no runner to give while Tencil Cloud does not take the extension', async () => {
        network(false, () => json(503, {}));
        await boot();

        expect(await ask({ type: 'cloud.config' })).toEqual({ error: expect.any(String) });
    });

    it('opens GitHub and Tencil Cloud in a tab, and nothing else', async () => {
        network(false);
        await boot();
        const install = 'https://github.com/apps/tencil-cloud/installations/new';

        expect(await ask({ type: 'cloud.open', url: install })).toEqual({ ok: true });
        expect(await ask({ type: 'cloud.open', url: `${CLOUD}/settings/billing` })).toEqual({
            ok: true,
        });
        for (const url of [
            'https://github.com.evil.example/apps/tencil-cloud',
            `${CLOUD}.evil.example/`,
            'http://github.com/apps/tencil-cloud',
            'javascript:alert(1)',
            'chrome://settings',
            undefined,
        ]) {
            expect(await ask({ type: 'cloud.open', url })).toEqual({ ok: false });
        }
        expect(chromeWorld.opened).toEqual([install, `${CLOUD}/settings/billing`]);
    });

    it('answers nothing it does not know', async () => {
        network(false);
        await boot();

        expect(await ask({ type: 'cloud.everything' })).toBeUndefined();
        expect(await ask(null)).toBeUndefined();
    });
});

describe('signing in, for the relay', () => {
    const tokens = {
        cloudUrl: CLOUD,
        accessToken: 'access-0',
        accessTokenExpiresAt: Date.now() + 3600_000,
        refreshToken: 'refresh-0',
    };

    it('hands the relay the token, or null when signed out', async () => {
        network(false);
        await boot();
        expect(await ask({ type: 'cloud.token' })).toEqual({ token: null });

        chromeWorld.local.stored.tencilCloud = tokens;
        expect(await ask({ type: 'cloud.token' })).toEqual({ token: 'access-0' });
    });

    it('forgets the tokens on sign-out', async () => {
        network(false);
        chromeWorld.local.stored.tencilCloud = tokens;
        await boot();

        expect(await ask({ type: 'cloud.sign-out' })).toEqual({ ok: true });
        expect(chromeWorld.local.stored).toEqual({});
    });

    it('says where Tencil Cloud has to send the sign-in back', async () => {
        network(false);
        await boot();

        expect(console.info).toHaveBeenCalledWith(
            `Tencil Cloud signs in through https://${ID}.chromiumapp.org/`,
        );
    });
});
