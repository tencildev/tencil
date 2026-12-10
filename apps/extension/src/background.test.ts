import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLOUD = 'https://cloud.tencil.dev';
const ID = 'abcdefghijklmnopabcdefghijklmnop';
const LOCAL = 'http://localhost:5173';
const DEPLOYED = 'https://shop.example';
const SETUP = `chrome-extension://${ID}/setup.html`;
/** The document the relay was put into. */
const DOCUMENT = 'document-1';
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

interface MadeWindow {
    url: string;
    type: string;
    width: number;
    height: number;
    left?: number;
    top?: number;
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
        /** The page has an overlay of its own (`hasOverlay`), as a Tencil Cloud preview does. */
        own: false,
        /** The document the tab shows. Another one once it went to another page. */
        document: DOCUMENT,
        /** Origins the extension may load into on its own. */
        granted: new Set([`${LOCAL}/*`]),
        /**
         * The tab's site, when nobody clicked the toolbar button in it (no `activeTab`):
         * a script only goes in while the extension has access to that site.
         */
        needsAccess: undefined as string | undefined,
        injected: [] as string[],
        badge: {} as { text?: string; color?: string; title?: string },
        opened: [] as string[],
        removed: [] as string[],
        requested: [] as Array<{ tabId: number; pattern: string }>,
        /** Who may read `storage.local`, as the service worker set it. */
        accessLevel: undefined as string | undefined,
        /** The browser window hangs over the edge of the screen: Chrome places nothing next to it. */
        offScreen: false,
        /** The setup windows that are open, and every one that ever was. */
        windows: new Map<number, MadeWindow>(),
        made: [] as MadeWindow[],
        focused: [] as number[],
        /** What the service worker told the relay in a tab, and what that answers. */
        toRelay: [] as Array<{
            tabId: number;
            request: { type: string; action?: unknown; known?: boolean };
        }>,
        // It takes its place beside a daemon when told (`relay.side`), and says so.
        relay: (request: { type: string }): unknown =>
            request.type === 'relay.side' ? true : undefined,
        /** What the page was told when the relay went in beside a daemon (`markCloud`). */
        marked: [] as unknown[],
        /** The overlay that loads offers the switch (`tookCloud`). Not one from an older daemon. */
        took: true,
        /** What it told its setup windows. */
        toWindow: [] as unknown[],
        tabRemoved: event(),
        windowRemoved: event(),
        local: area(),
        session: area(),
        clicked: event(),
        updated: event(),
        message: event(),
        added: event(),
    };
    vi.stubGlobal('chrome', {
        runtime: {
            id: ID,
            onMessage: world.message,
            getURL: (path: string) => `chrome-extension://${ID}/${path}`,
            sendMessage: async (message: unknown) => void world.toWindow.push(message),
        },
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
            onRemoved: world.tabRemoved,
            create: async ({ url }: { url: string }) => void world.opened.push(url),
            get: async (tabId: number) => ({ id: tabId, windowId: 1 }),
            sendMessage: async (tabId: number, request: { type: string }) => {
                world.toRelay.push({ tabId, request });
                return world.relay(request);
            },
        },
        windows: {
            onRemoved: world.windowRemoved,
            get: async () => ({ left: 100, top: 50, width: 1200, height: 800 }),
            create: async (details: MadeWindow) => {
                if (world.offScreen && details.left !== undefined) {
                    throw new Error(
                        'Invalid value for bounds. Bounds must be at least 50% within visible screen space.',
                    );
                }
                const id = 100 + world.made.push(details);
                world.windows.set(id, details);
                return { id };
            },
            update: async (id: number) => {
                if (!world.windows.has(id)) throw new Error(`No window with id: ${id}.`);
                world.focused.push(id);
            },
            remove: async (id: number) => {
                if (!world.windows.delete(id)) throw new Error(`No window with id: ${id}.`);
                // As Chrome does: whoever closes it, the event follows.
                for (const listener of world.windowRemoved.listeners) {
                    void (listener as (id: number) => unknown)(id);
                }
            },
        },
        storage: {
            local: {
                ...world.local,
                setAccessLevel: async ({ accessLevel }: { accessLevel: string }) => {
                    world.accessLevel = accessLevel;
                },
            },
            session: world.session,
        },
        scripting: {
            executeScript: async (details: {
                target: { documentIds?: string[] };
                world: string;
                files?: string[];
                func?: { name: string };
                args?: unknown[];
            }) => {
                const what = details.files?.[0] ?? details.func?.name ?? '';
                if (world.needsAccess && !world.granted.has(world.needsAccess)) {
                    throw new Error('Cannot access contents of the page.');
                }
                if (what === 'isLoaded') return [{ result: world.loaded }];
                if (what === 'hasOverlay') return [{ result: world.own }];
                if (what === 'tookCloud') return [{ result: world.took }];
                if (what === 'isThere') {
                    // A script goes only into a document that is still there.
                    if (details.target.documentIds?.[0] !== world.document) {
                        throw new Error('No document with that id.');
                    }
                    return [{ result: true }];
                }
                world.injected.push(`${details.world} ${what}`);
                if (what === 'markCloud') world.marked.push(details.args?.[0]);
                return [
                    {
                        // `present`: the page has an overlay already, so no tag is added.
                        result:
                            what === 'loadScript' ? (world.own ? 'present' : 'loaded') : undefined,
                        documentId: world.document,
                    },
                ];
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
        identity: {
            getRedirectURL: () => `https://${ID}.chromiumapp.org/`,
            // The user closes the sign-in window.
            launchWebAuthFlow: async () => {
                throw new Error('The user did not approve access.');
            },
        },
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
/** With a daemon: the relay first, then the page is told, then the daemon's own overlay. */
const BOTH = ['ISOLATED relay.js', 'MAIN markCloud', 'MAIN loadScript'];

let chromeWorld: ReturnType<typeof fakeChrome>;

async function boot(): Promise<void> {
    vi.resetModules();
    await import('./background.ts');
}

async function click(url: string, tabId = 7): Promise<void> {
    await (chromeWorld.clicked.listeners[0] as (tab: unknown) => Promise<void>)({ id: tabId, url });
}

async function tabChanged(status: 'loading' | 'complete', url: string, tabId = 7): Promise<void> {
    await (
        chromeWorld.updated.listeners[0] as (
            tabId: number,
            change: unknown,
            tab: unknown,
        ) => Promise<void>
    )(tabId, { status }, { id: tabId, url });
}

function pageLoaded(url: string, tabId = 7): Promise<void> {
    return tabChanged('complete', url, tabId);
}

/** A message as the relay in a tab on `url` sends it. `sender` overrides who it comes from. */
function ask(message: unknown, url = `${DEPLOYED}/cart`, sender: object = {}): Promise<unknown> {
    return new Promise(resolve => {
        const listener = chromeWorld.message.listeners[0] as (
            message: unknown,
            sender: unknown,
            respond: (answer: unknown) => void,
        ) => boolean | undefined;
        const from = {
            id: ID,
            tab: { id: 7 },
            frameId: 0,
            documentId: chromeWorld.document,
            url,
            ...sender,
        };
        const kept = listener(message, from, resolve);
        // Not ours to answer: the channel closes without one.
        if (!kept) resolve('unanswered');
    });
}

/** A message as the setup window `windowId` sends it, about tab 7. */
function fromWindow(
    message: object,
    windowId: number | undefined = openWindow(),
): Promise<unknown> {
    return ask({ tabId: 7, ...message }, `${SETUP}?tab=7`, {
        tab: { id: 99, windowId },
        documentId: 'document-of-the-window',
    });
}

/** The one setup window that is open. */
function openWindow(): number | undefined {
    return [...chromeWorld.windows.keys()].at(-1);
}

/** The relay shows something: `setup` when Tencil Cloud waits for the user. */
function shows(view: object | null, setup: boolean, seq = 1): Promise<unknown> {
    return ask({ type: 'cloud.view', view, seq, setup });
}

/** The user closes a setup window with its own close button. */
async function closedByUser(windowId: number | undefined): Promise<void> {
    chromeWorld.windows.delete(windowId as number);
    await (chromeWorld.windowRemoved.listeners[0] as (id: unknown) => Promise<void>)(windowId);
}

function tabs(): Record<
    string,
    { mode: string; origin: string; setup?: boolean; documentId?: string; side?: boolean }
> {
    return (chromeWorld.session.stored.tencilTabs ?? {}) as never;
}

const SETUP_BADGE = {
    text: '...',
    color: '#3b8dff',
    title: 'Tencil Cloud needs you to set up this site. Click to continue.',
};
const picker = { step: 'repository', choices: [{ root: 'acme/shop', title: 'acme/shop' }] };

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
    it('turns the relay off again under an overlay from before the switch', async () => {
        const fetched = network(true);
        chromeWorld.took = false;
        await boot();
        await click(`${LOCAL}/`);

        // The daemon alone, as before: the relay is closed, and no window opens for the page.
        expect(chromeWorld.injected).toEqual(BOTH);
        expect(chromeWorld.toRelay.map(({ request }) => request.type)).toEqual([
            'relay.side',
            'relay.close',
        ]);
        expect(chromeWorld.badge.title).toBe('Tencil is on for this site. Click to turn it off.');
        expect(fetched).not.toHaveBeenCalledWith(`${CLOUD}/api/extension`, expect.anything());
        expect(chromeWorld.session.stored.tencilTabs).toEqual({
            7: { mode: 'local', origin: LOCAL },
        });
    });

    it("loads the daemon's overlay with the relay beside it, and never asks Tencil Cloud", async () => {
        const fetched = network(true);
        await boot();
        await click(`${LOCAL}/settings`);

        // The relay hears which mode this is before the page is told it is there.
        expect(chromeWorld.injected).toEqual(BOTH);
        expect(chromeWorld.toRelay).toEqual([
            { tabId: 7, request: { type: 'relay.side', known: false } },
        ]);
        expect(chromeWorld.marked).toEqual([false]);
        expect(tabs()).toEqual({
            7: { mode: 'local', origin: LOCAL, documentId: DOCUMENT, side: true },
        });
        expect(chromeWorld.badge).toEqual({
            text: 'ON',
            color: '#1a1a1a',
            title: 'Tencil is on for this site. Click to turn it off.',
        });
        expect(chromeWorld.local.stored).toEqual({ enabledOrigins: [LOCAL] });
        expect(fetched).not.toHaveBeenCalledWith(`${CLOUD}/api/extension`, expect.anything());
    });

    it("never takes an overlay of the page's own off: that one was there before the click", async () => {
        network(true);
        chromeWorld.own = true;
        await boot();
        await click(`${DEPLOYED}/`);

        // As before: the badge says Tencil is on, which it is. Nothing goes in, the relay
        // included: that overlay is not ours to put Tencil Cloud beside.
        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.toRelay).toEqual([]);
        expect(chromeWorld.badge.title).toBe('Tencil is on for this site. Click to turn it off.');
        expect(tabs()).toEqual({});

        await click(`${DEPLOYED}/`);
        expect(chromeWorld.injected).toEqual([]);
    });

    it('takes the relay back when an overlay of the page comes up while it loads', async () => {
        network(true);
        await boot();
        // Not there when asked, there when the tag would be added.
        const execute = chrome.scripting.executeScript;
        chrome.scripting.executeScript = (async (details: { func?: { name: string } }) => {
            if (details.func?.name === 'loadScript') chromeWorld.own = true;
            return execute(details as never);
        }) as never;
        await click(`${DEPLOYED}/`);

        expect(chromeWorld.toRelay.map(({ request }) => request.type)).toEqual([
            'relay.side',
            'relay.close',
        ]);
        expect(tabs()).toEqual({});
        expect(chromeWorld.badge.text).toBe('ON');
    });

    it('loads into a deployed site for this page only', async () => {
        network(true);
        await boot();
        await click(`${DEPLOYED}/`);

        expect(chromeWorld.injected).toEqual(BOTH);
        expect(chromeWorld.local.stored).toEqual({});
    });

    it('loads the daemon alone on plain http that is not on this computer', async () => {
        network(true);
        await boot();
        await click('http://shop.example/');

        // Tencil Cloud takes no such page, so its relay has no place there either.
        expect(chromeWorld.injected).toEqual(['MAIN loadScript']);
        expect(chromeWorld.toRelay).toEqual([]);
        expect(tabs()).toEqual({ 7: { mode: 'local', origin: 'http://shop.example' } });
    });

    it('loads the daemon alone, as before, when the relay cannot go in or does not answer', async () => {
        network(true);
        chromeWorld.relay = () => undefined;
        await boot();
        await click(`${LOCAL}/`);

        // An unmarked page: the overlay never asks that relay for anything.
        expect(chromeWorld.injected).toEqual(['ISOLATED relay.js', 'MAIN loadScript']);
        expect(chromeWorld.marked).toEqual([]);
        expect(chromeWorld.toRelay.map(({ request }) => request.type)).toEqual([
            'relay.side',
            'relay.close',
        ]);
        expect(tabs()).toEqual({ 7: { mode: 'local', origin: LOCAL } });
        expect(chromeWorld.badge.text).toBe('ON');
    });

    it('tells the page a site is known once it was linked here, from either list', async () => {
        for (const stored of [{ cloudOrigins: [DEPLOYED] }, { cloudSideOrigins: [DEPLOYED] }]) {
            chromeWorld = fakeChrome();
            network(true);
            Object.assign(chromeWorld.local.stored, stored);
            await boot();
            await click(`${DEPLOYED}/`);

            expect(chromeWorld.toRelay).toEqual([
                { tabId: 7, request: { type: 'relay.side', known: true } },
            ]);
            expect(chromeWorld.marked).toEqual([true]);
        }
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

    it('says to start the daemon on this computer, whatever keeps Tencil Cloud away', async () => {
        for (const cloud of [
            () => {
                throw new TypeError('Failed to fetch');
            },
            () => json(200, { ...discovery, protocol: 2 }),
            () => json(200, { ...discovery, runnerUrl: 'http://runner.tencil.dev' }),
        ]) {
            chromeWorld = fakeChrome();
            network(false, cloud);
            await boot();
            await click(`${LOCAL}/`);

            expect(chromeWorld.injected).toEqual([]);
            expect(chromeWorld.badge).toEqual({
                text: '!',
                color: '#d93025',
                title: "Tencil isn't running. Start it with `tencil start`, then click again.",
            });
            // Remembered, so it loads once the daemon runs: as before there was a cloud.
            expect(chromeWorld.local.stored).toEqual({ enabledOrigins: [LOCAL] });
        }
    });

    it('asks for an update when Tencil Cloud speaks another protocol or lacks sites', async () => {
        for (const answer of [
            { ...discovery, protocol: 2 },
            { ...discovery, features: ['previews'] },
        ]) {
            chromeWorld = fakeChrome();
            network(false, () => json(200, answer));
            await boot();
            await click(`${DEPLOYED}/`);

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

    it('takes no answer that signs in somewhere else, or sends anything in the clear', async () => {
        for (const answer of [
            { ...discovery, authorizeUrl: 'https://cloud.tencil.dev.evil.example/oauth/authorize' },
            { ...discovery, authorizeUrl: 'https://evil.example/oauth/authorize' },
            { ...discovery, tokenUrl: 'https://evil.example/oauth/token' },
            { ...discovery, tokenUrl: 'http://cloud.tencil.dev/oauth/token' },
            { ...discovery, tokenUrl: `${CLOUD}:8443/oauth/token` },
            { ...discovery, runnerUrl: 'http://runner.tencil.dev' },
            { ...discovery, runnerUrl: 'ws://runner.tencil.dev' },
            { ...discovery, runnerUrl: 'not a url' },
            { ...discovery, runnerUrl: undefined },
        ]) {
            chromeWorld = fakeChrome();
            network(false, () => json(200, answer));
            await boot();
            await click(`${DEPLOYED}/`);

            expect(chromeWorld.badge.title).toBe("Can't reach Tencil Cloud. Click to try again.");
            expect(chromeWorld.injected).toEqual([]);
            expect(await ask({ type: 'cloud.config' })).toEqual({ error: expect.any(String) });
        }
    });

    it('takes a runner on a host of its own, and over http on this computer', async () => {
        for (const runnerUrl of ['https://runner.example', 'http://localhost:4040']) {
            chromeWorld = fakeChrome();
            network(false, () => json(200, { ...discovery, runnerUrl }));
            await boot();
            await click(`${DEPLOYED}/`);

            expect(chromeWorld.injected).toEqual(CLOUD_MODE);
            expect(await ask({ type: 'cloud.config' })).toEqual({ runnerUrl });
        }
    });

    it('keeps Tencil Cloud off a page on plain http that is not on this computer', async () => {
        const fetched = network(false);
        await boot();
        await click('http://shop.example/');

        // Today's "no daemon": whoever sits on the network could be that page.
        expect(chromeWorld.badge.title).toContain("Tencil isn't running.");
        expect(chromeWorld.injected).toEqual([]);
        expect(fetched).not.toHaveBeenCalledWith(`${CLOUD}/api/extension`, expect.anything());

        // Nor on a page load, for a site an older build remembered.
        chromeWorld.local.stored.cloudOrigins = ['http://shop.example'];
        chromeWorld.granted.add('http://shop.example/*');
        await pageLoaded('http://shop.example/');
        expect(chromeWorld.injected).toEqual([]);
    });

    it("leaves a page with an overlay of its own alone: that one is not the extension's", async () => {
        const fetched = network(false);
        chromeWorld.own = true;
        await boot();
        await click(`${DEPLOYED}/`);

        // As before there was a cloud: no relay, no mark, nothing kept about the tab.
        expect(chromeWorld.injected).toEqual([]);
        expect(tabs()).toEqual({});
        expect(chromeWorld.badge.title).toContain("Tencil isn't running.");
        expect(fetched).not.toHaveBeenCalledWith(`${CLOUD}/api/extension`, expect.anything());

        // And the next click takes nothing off the page.
        await click(`${DEPLOYED}/`);
        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.toRelay).toEqual([]);

        // Nor does a page load of a site that was linked before it got its own overlay.
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await pageLoaded(`${DEPLOYED}/`);
        expect(chromeWorld.injected).toEqual([]);
        expect(tabs()).toEqual({});
    });

    it('asks for what the README says is new, and for no access to http sites', () => {
        const manifest = JSON.parse(
            readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8'),
        ) as {
            permissions: string[];
            host_permissions: string[];
            optional_host_permissions: string[];
        };
        /** The published extension: what it had before Tencil Cloud. */
        const published = {
            permissions: ['activeTab', 'scripting', 'storage'],
            hosts: [
                'http://localhost/*',
                'http://127.0.0.1/*',
                'http://*.localhost/*',
                'https://localhost/*',
                'https://*.localhost/*',
            ],
        };

        expect(manifest.permissions).toEqual([...published.permissions, 'identity']);
        // A new site in here makes Chrome ask everyone who has the extension to accept it.
        expect(manifest.host_permissions).toEqual([...published.hosts, `${CLOUD}/*`]);
        expect(manifest.optional_host_permissions).toEqual(['https://*/*']);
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

    it('turns Tencil Cloud off whatever the page says about itself', async () => {
        network(false);
        await boot();
        await click(`${DEPLOYED}/`);
        expect(tabs()).toEqual({ 7: expect.objectContaining({ mode: 'cloud', origin: DEPLOYED }) });

        // The page cleared the flag the overlay keeps (`isLoaded`): it is on all the same,
        // and the relay is told from here, not through the page.
        chromeWorld.loaded = false;
        chromeWorld.injected.length = 0;
        await click(`${DEPLOYED}/`);

        expect(chromeWorld.toRelay).toEqual([{ tabId: 7, request: { type: 'relay.close' } }]);
        expect(chromeWorld.injected).toEqual(['MAIN unload']);
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        expect(tabs()).toEqual({});

        // And the next click turns it on again.
        chromeWorld.injected.length = 0;
        await click(`${DEPLOYED}/`);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
    });

    it('turns the daemon off and takes the relay beside it along', async () => {
        network(true);
        chromeWorld.local.stored.cloudSideOrigins = [LOCAL, 'https://other.example'];
        await boot();
        await click(`${LOCAL}/`);
        chromeWorld.toRelay.length = 0;
        await click(`${LOCAL}/`);

        expect(chromeWorld.toRelay).toEqual([{ tabId: 7, request: { type: 'relay.close' } }]);
        expect(chromeWorld.injected).toEqual([...BOTH, 'MAIN unload']);
        expect(tabs()).toEqual({});
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        // Turned off, the site is forgotten: the next time Tencil Cloud waits for a press.
        expect(chromeWorld.local.stored.cloudSideOrigins).toEqual(['https://other.example']);
    });

    it('leaves the relay alone when the daemon was on alone: there is none', async () => {
        network(true);
        await boot();
        await click('http://shop.example/');
        await click('http://shop.example/');

        expect(chromeWorld.toRelay).toEqual([]);
        expect(chromeWorld.injected).toEqual(['MAIN loadScript', 'MAIN unload']);
    });

    it('forgets a remembered deployed site and hands back the access to it', async () => {
        network(false);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED, 'https://other.example'];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await pageLoaded(`${DEPLOYED}/`);
        chromeWorld.injected.length = 0;
        await click(`${DEPLOYED}/`);

        expect(chromeWorld.injected).toEqual(['MAIN unload']);
        expect(chromeWorld.local.stored.cloudOrigins).toEqual(['https://other.example']);
        expect(chromeWorld.removed).toEqual([`${DEPLOYED}/*`]);
    });
});

describe('a click while Tencil is not on, on a remembered site', () => {
    const RETRY = "Can't reach Tencil Cloud. Click to try again.";

    it('tries Tencil Cloud again, as the badge says: the site stays remembered', async () => {
        let down = true;
        network(false, () => {
            if (down) throw new TypeError('Failed to fetch');
            return json(200, discovery);
        });
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await pageLoaded(`${DEPLOYED}/cart`);
        expect(chromeWorld.badge.title).toBe(RETRY);
        expect(tabs()).toEqual({});

        // Still down: the click tried, and turned nothing off.
        await click(`${DEPLOYED}/cart`);
        expect(chromeWorld.badge.title).toBe(RETRY);
        expect(chromeWorld.injected).toEqual([]);

        down = false;
        await click(`${DEPLOYED}/cart`);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        expect(chromeWorld.badge.title).toBe(
            'Tencil Cloud is on for this site. Click to turn it off.',
        );
        expect(chromeWorld.local.stored.cloudOrigins).toEqual([DEPLOYED]);
        expect(chromeWorld.removed).toEqual([]);
    });

    it('asks Tencil Cloud again after "update the extension" too', async () => {
        let answer: object = { ...discovery, protocol: 2 };
        network(false, () => json(200, answer));
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await pageLoaded(`${DEPLOYED}/`);
        expect(chromeWorld.badge.title).toBe('Update the Tencil extension to use Tencil Cloud.');

        answer = discovery;
        await click(`${DEPLOYED}/`);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        expect(chromeWorld.local.stored.cloudOrigins).toEqual([DEPLOYED]);
    });

    it("stays Tencil Cloud's with a daemon running, which takes the click with the relay beside it", async () => {
        const daemon = { running: false };
        const fetched = vi.fn(async (input: string) => {
            if (input === 'http://localhost:4747/tencil.js' && daemon.running) {
                return new Response(null, { status: 200 });
            }
            // Tencil Cloud is away all along.
            throw new TypeError('Failed to fetch');
        });
        vi.stubGlobal('fetch', fetched);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await pageLoaded(`${DEPLOYED}/`);

        expect(chromeWorld.badge.title).toBe(RETRY);

        // The daemon runs now: the click is its, whatever Tencil Cloud does, which is not
        // asked. The relay goes in beside it, and the site is known there.
        daemon.running = true;
        fetched.mockClear();
        await click(`${DEPLOYED}/`);
        expect(chromeWorld.injected).toEqual(BOTH);
        expect(chromeWorld.marked).toEqual([true]);
        expect(chromeWorld.badge.title).toBe('Tencil is on for this site. Click to turn it off.');
        expect(fetched).not.toHaveBeenCalledWith(`${CLOUD}/api/extension`, expect.anything());
        // Never a daemon's site from here on: its page loads would wait for the daemon.
        expect(chromeWorld.local.stored).toEqual({ cloudOrigins: [DEPLOYED] });
    });

    it("is Tencil Cloud's alone under a daemon whose overlay is from before the switch", async () => {
        network(true);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        // An older daemon serves an overlay that leaves the mark as it found it.
        chromeWorld.took = false;
        await boot();
        await click(`${DEPLOYED}/`);

        // The daemon's overlay comes off again, and Tencil Cloud goes in as before the switch.
        expect(chromeWorld.injected).toEqual([...BOTH, 'MAIN unload', ...CLOUD_MODE]);
        expect(chromeWorld.badge.title).toBe(
            'Tencil Cloud is on for this site. Click to turn it off.',
        );
        expect(chromeWorld.local.stored).toEqual({ cloudOrigins: [DEPLOYED] });
    });

    it('falls back to that daemon alone while Tencil Cloud is away', async () => {
        network(true, () => {
            throw new TypeError('Failed to fetch');
        });
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        chromeWorld.took = false;
        await boot();
        await click(`${DEPLOYED}/`);

        // No relay the second time: that overlay has no use for it.
        expect(chromeWorld.injected).toEqual([...BOTH, 'MAIN unload', 'MAIN loadScript']);
        expect(chromeWorld.badge.title).toBe('Tencil is on for this site. Click to turn it off.');
    });

    it('stays remembered while Tencil Cloud is switched off, and not as a site of the daemon', async () => {
        network(false, () => json(503, { message: 'Not yet.' }));
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await pageLoaded(`${DEPLOYED}/`);
        await click(`${DEPLOYED}/`);

        expect(chromeWorld.badge.title).toContain("Tencil isn't running.");
        expect(chromeWorld.local.stored).toEqual({ cloudOrigins: [DEPLOYED] });
        expect(chromeWorld.removed).toEqual([]);
    });

    it('loads from the daemon once it runs, as the badge of a local site says', async () => {
        const daemon = { running: false };
        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: string) => {
                if (input === 'http://localhost:4747/tencil.js' && daemon.running) {
                    return new Response(null, { status: 200 });
                }
                throw new TypeError('Failed to fetch');
            }),
        );
        chromeWorld.local.stored.enabledOrigins = [LOCAL];
        await boot();
        await pageLoaded(`${LOCAL}/`);
        expect(chromeWorld.badge.title).toBe(
            "Tencil isn't running. Start it with `tencil start`, then click again.",
        );

        daemon.running = true;
        await click(`${LOCAL}/`);
        expect(chromeWorld.injected).toEqual(BOTH);
        expect(chromeWorld.badge.title).toBe('Tencil is on for this site. Click to turn it off.');
        expect(chromeWorld.local.stored.enabledOrigins).toEqual([LOCAL]);
    });
});

describe('a page load', () => {
    it('loads a remembered deployed site from Tencil Cloud alone without a daemon', async () => {
        network(false);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await pageLoaded(`${DEPLOYED}/cart`);

        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        expect(chromeWorld.badge.color).toBe('#3b8dff');
    });

    it('loads a remembered deployed site from the daemon with a daemon, the relay beside it', async () => {
        const fetched = network(true);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await pageLoaded(`${DEPLOYED}/cart`);

        // Both: the daemon's overlay, and Tencil Cloud a switch away in its comment box.
        expect(chromeWorld.injected).toEqual(BOTH);
        expect(chromeWorld.marked).toEqual([true]);
        expect(chromeWorld.badge).toEqual({
            text: 'ON',
            color: '#1a1a1a',
            title: 'Tencil is on for this site. Click to turn it off.',
        });
        expect(tabs()).toEqual({
            7: { mode: 'local', origin: DEPLOYED, documentId: DOCUMENT, side: true },
        });
        // Nothing is asked of Tencil Cloud to get there, and the site stays its own.
        expect(fetched).not.toHaveBeenCalledWith(`${CLOUD}/api/extension`, expect.anything());
        expect(chromeWorld.local.stored).toEqual({ cloudOrigins: [DEPLOYED] });
    });

    it('loads a remembered local site with the relay beside the daemon, known or not', async () => {
        network(true);
        chromeWorld.local.stored.enabledOrigins = [LOCAL];
        chromeWorld.local.stored.cloudSideOrigins = [LOCAL];
        await boot();
        await pageLoaded(`${LOCAL}/`);

        expect(chromeWorld.injected).toEqual(BOTH);
        expect(chromeWorld.marked).toEqual([true]);
    });

    it('leaves a deployed site alone once Chrome took the access away', async () => {
        network(false);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        await boot();
        await pageLoaded(`${DEPLOYED}/cart`);

        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.badge).toEqual({});
    });

    it('loads Tencil Cloud on a remembered local site linked from here while no daemon runs', async () => {
        network(false);
        chromeWorld.local.stored.enabledOrigins = [LOCAL];
        chromeWorld.local.stored.cloudSideOrigins = [LOCAL];
        await boot();
        await pageLoaded(`${LOCAL}/`);

        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        expect(chromeWorld.badge.color).toBe('#3b8dff');
    });

    it('says to start the daemon on a linked local site while Tencil Cloud is away too', async () => {
        network(false, () => json(503, { message: 'off' }));
        chromeWorld.local.stored.cloudSideOrigins = [LOCAL];
        await boot();
        await pageLoaded(`${LOCAL}/`);

        expect(chromeWorld.badge.title).toContain("Tencil isn't running.");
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

    it('turns the badge off when a load starts with the daemon on, as before', async () => {
        network(true);
        await boot();
        await click(`${DEPLOYED}/`);
        expect(chromeWorld.badge.text).toBe('ON');

        chromeWorld.document = 'document-2';
        await tabChanged('loading', `${DEPLOYED}/next`);
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        expect(tabs()).toEqual({});
    });

    it('stays on, with the relay beside the daemon, when a single-page app changes its address', async () => {
        network(true);
        await boot();
        await click(`${DEPLOYED}/`);
        chromeWorld.injected.length = 0;

        // The same document: the relay's socket and the window it may have are still good.
        await tabChanged('loading', `${DEPLOYED}/next`);
        await pageLoaded(`${DEPLOYED}/next`);
        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.badge.text).toBe('ON');
        expect(tabs()).toEqual({ 7: expect.objectContaining({ mode: 'local', side: true }) });
    });

    it('takes the relay beside the daemon away with the page it was in', async () => {
        network(true);
        await boot();
        await click(`${DEPLOYED}/`);
        await ask({ type: 'cloud.view', view: picker, seq: 1, setup: true }, `${DEPLOYED}/`);
        await ask({ type: 'cloud.window' }, `${DEPLOYED}/`);
        expect(chromeWorld.windows.size).toBe(1);

        // A load that began in the old page ends in the new one.
        await tabChanged('loading', `${DEPLOYED}/next`);
        chromeWorld.document = 'document-2';
        await pageLoaded(`${DEPLOYED}/next`);
        expect(chromeWorld.windows.size).toBe(0);
        expect(tabs()).toEqual({});
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
    });

    it('keeps what a click turned on when a load from before it is heard late', async () => {
        network(false);
        await boot();
        // The load's own look at the tab finds nothing, and is held up right there.
        const get = chromeWorld.session.get;
        let release = () => {};
        const held = new Promise<void>(resolve => {
            release = resolve;
        });
        let first = true;
        chromeWorld.session.get = async key => {
            const answer = await get(key);
            if (first) {
                first = false;
                await held;
            }
            return answer;
        };
        const loading = tabChanged('loading', `${DEPLOYED}/`);
        await click(`${DEPLOYED}/`);
        release();
        await loading;

        // The click's record and badge are about the new page: not this event's to undo.
        expect(tabs()).toEqual({ 7: expect.objectContaining({ mode: 'cloud', origin: DEPLOYED }) });
        expect(chromeWorld.badge.title).toBe(
            'Tencil Cloud is on for this site. Click to turn it off.',
        );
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

    it('knows a site on this computer once it was linked beside a daemon, and loads nothing by it', async () => {
        network(true);
        await boot();
        await click(`${LOCAL}/`);

        expect(await ask({ type: 'cloud.linked', origin: LOCAL }, `${LOCAL}/`)).toEqual({
            ok: true,
        });
        // Never Tencil Cloud's to load into: the site stays the daemon's.
        expect(chromeWorld.local.stored).toEqual({
            enabledOrigins: [LOCAL],
            cloudSideOrigins: [LOCAL],
        });
        expect(chromeWorld.requested).toEqual([]);

        // The next page there: the overlay may ask for Tencil Cloud at once.
        chromeWorld.document = 'document-2';
        chromeWorld.marked.length = 0;
        await pageLoaded(`${LOCAL}/next`);
        expect(chromeWorld.marked).toEqual([true]);
    });

    it("knows a deployed site linked beside a daemon, and keeps it out of the daemon's sites", async () => {
        network(true);
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await click(`${DEPLOYED}/`);
        // The extension had access, so the click remembered it for the daemon.
        expect(chromeWorld.local.stored).toEqual({ enabledOrigins: [DEPLOYED] });

        await ask({ type: 'cloud.linked', origin: DEPLOYED }, `${DEPLOYED}/`);
        // Tencil Cloud's now: as the daemon's too, its page loads would wait for the daemon.
        expect(chromeWorld.local.stored).toEqual({
            enabledOrigins: [],
            cloudSideOrigins: [DEPLOYED],
            cloudOrigins: [DEPLOYED],
        });
    });

    it('knows a site on this computer linked with Tencil Cloud alone, and loads it again without a daemon', async () => {
        network(false);
        await boot();
        await click(`${LOCAL}/`);
        await ask({ type: 'cloud.linked', origin: LOCAL }, `${LOCAL}/`);

        // Known, never Tencil Cloud's to load into on its own: a daemon still comes first.
        expect(chromeWorld.local.stored).toEqual({ cloudSideOrigins: [LOCAL] });
        expect(chromeWorld.requested).toEqual([]);

        // The next page there, still without a daemon: Tencil Cloud, not "start the daemon".
        chromeWorld.document = 'document-2';
        chromeWorld.injected.length = 0;
        await pageLoaded(`${LOCAL}/next`);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        expect(chromeWorld.badge.color).toBe('#3b8dff');
    });

    it('knows nothing by a relay that is not the current one in that tab', async () => {
        chromeWorld = fakeChrome();
        network(true);
        await boot();
        await click(`${LOCAL}/`);
        await ask({ type: 'cloud.linked', origin: LOCAL }, `${LOCAL}/`, {
            documentId: 'document-0',
        });
        expect(chromeWorld.local.stored).toEqual({ enabledOrigins: [LOCAL] });
    });
});

describe('what the relay asks', () => {
    it('answers only its own relay, in the page of a tab', async () => {
        network(false);
        await boot();
        const config = { type: 'cloud.config' };

        expect(await ask(config, undefined, { id: 'another-extension-id' })).toBe('unanswered');
        expect(await ask(config, undefined, { tab: undefined })).toBe('unanswered');
        // A frame inside the page is not the page.
        expect(await ask(config, undefined, { frameId: 3 })).toBe('unanswered');
        expect(await ask(config)).toEqual({ runnerUrl: 'https://runner.tencil.dev' });
    });

    it('has no runner to give while Tencil Cloud does not take the extension', async () => {
        network(false, () => json(503, {}));
        await boot();

        expect(await ask({ type: 'cloud.config' })).toEqual({ error: expect.any(String) });
    });

    it('closes its storage to content scripts when it starts', async () => {
        network(false);
        await boot();

        expect(chromeWorld.accessLevel).toBe('TRUSTED_CONTEXTS');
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

    it("signs nobody in or out for a relay: that is the setup window's", async () => {
        network(false);
        chromeWorld.local.stored.tencilCloud = tokens;
        await boot();
        await click(`${DEPLOYED}/`);

        expect(await ask({ type: 'cloud.sign-out' })).toBeUndefined();
        expect(await ask({ type: 'cloud.sign-in' })).toBeUndefined();
        // Nor when it dresses up as a window.
        const act = { type: 'setup.act', tabId: 7, action: { kind: 'sign-out' } };
        expect(await ask(act)).toBeUndefined();
        expect(chromeWorld.local.stored.tencilCloud).toEqual(tokens);
    });

    it('asks for a new token when Tencil Cloud refused the old one', async () => {
        const fetched = network(false);
        chromeWorld.local.stored.tencilCloud = tokens;
        await boot();

        // Tencil Cloud can't be asked here: the refused token does not go out again.
        expect(await ask({ type: 'cloud.token', force: true })).toEqual({
            token: null,
            unreachable: true,
        });
        expect(fetched).toHaveBeenCalledWith(`${CLOUD}/api/extension`, expect.anything());
        expect(chromeWorld.local.stored.tencilCloud).toEqual(tokens);
    });

    it('says where Tencil Cloud has to send the sign-in back', async () => {
        network(false);
        await boot();

        expect(console.info).toHaveBeenCalledWith(
            `Tencil Cloud signs in through https://${ID}.chromiumapp.org/`,
        );
    });
});

describe('the setup window', () => {
    /** Tencil Cloud was turned on with a click, and the relay says setup waits. */
    const setUp = async () => {
        network(false);
        await boot();
        await click(`${DEPLOYED}/cart`);
        await shows(picker, true);
    };

    it('opens after the click that turned Tencil Cloud on, as a page of the extension', async () => {
        await setUp();

        expect(chromeWorld.made).toEqual([
            {
                url: `${SETUP}?tab=7`,
                type: 'popup',
                focused: true,
                width: 400,
                height: 600,
                // Next to the page it is about.
                left: 876,
                top: 122,
            },
        ]);
        expect(chromeWorld.badge).toEqual(SETUP_BADGE);
    });

    it('opens where Chrome puts it when the place next to the page is off the screen', async () => {
        network(false);
        await boot();
        chromeWorld.offScreen = true;
        await click(`${DEPLOYED}/cart`);
        await shows(picker, true);

        expect(chromeWorld.made).toEqual([
            { url: `${SETUP}?tab=7`, type: 'popup', focused: true, width: 400, height: 600 },
        ]);
        expect(openWindow()).toBeDefined();
    });

    it('is one per tab: what the relay shows next goes to the one that is open', async () => {
        await setUp();
        const next = { step: 'branch', repo: 'acme/shop' };
        await shows(next, true, 2);

        expect(chromeWorld.made).toHaveLength(1);
        expect(chromeWorld.toWindow).toEqual([
            { type: 'setup.view', tabId: 7, view: next, seq: 2, setup: true },
        ]);
    });

    it('comes forward on a click while setup waits: the click turns nothing off', async () => {
        await setUp();
        await click(`${DEPLOYED}/cart`);

        expect(chromeWorld.made).toHaveLength(1);
        expect(chromeWorld.focused).toEqual([openWindow()]);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);

        // Closed by the user meanwhile: the click opens it again.
        await closedByUser(openWindow());
        await click(`${DEPLOYED}/cart`);
        expect(chromeWorld.made).toHaveLength(2);
    });

    it('never opens by itself after a page load: the badge says so and waits', async () => {
        network(false);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await pageLoaded(`${DEPLOYED}/cart`);
        await shows({ step: 'sign-in' }, true);

        expect(chromeWorld.made).toEqual([]);
        expect(chromeWorld.badge).toEqual(SETUP_BADGE);

        await click(`${DEPLOYED}/cart`);
        expect(chromeWorld.made).toHaveLength(1);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
    });

    it('does not open for a setup that shows up long after the click, or after another view', async () => {
        vi.useFakeTimers({ now: new Date('2026-12-07T12:00:00Z') });
        network(false);
        await boot();
        await click(`${DEPLOYED}/cart`);
        vi.advanceTimersByTime(30_000);
        await shows(picker, true);
        expect(chromeWorld.made).toEqual([]);

        // The click was for the first thing shown, whatever that was.
        await click(`${DEPLOYED}/cart`);
        await closedByUser(openWindow());
        await shows(null, false, 2);
        await shows(picker, true, 3);
        expect(chromeWorld.made).toHaveLength(1);
        vi.useRealTimers();
    });

    it('opens for a page now and then, never in a stream, and never a second one', async () => {
        vi.useFakeTimers({ now: new Date('2026-12-07T12:00:00Z') });
        network(false);
        await boot();
        await click(`${DEPLOYED}/cart`);
        await shows(null, false);

        await Promise.all(Array.from({ length: 20 }, () => ask({ type: 'cloud.window' })));
        expect(chromeWorld.made).toHaveLength(1);

        // Closed, and asked for again at once: not yet.
        await closedByUser(openWindow());
        await ask({ type: 'cloud.window' });
        vi.advanceTimersByTime(4999);
        await ask({ type: 'cloud.window' });
        expect(chromeWorld.made).toHaveLength(1);

        vi.advanceTimersByTime(1);
        await ask({ type: 'cloud.window' });
        expect(chromeWorld.made).toHaveLength(2);

        // While one is open a page can only bring it forward, as rarely.
        await ask({ type: 'cloud.window' });
        vi.advanceTimersByTime(5000);
        await ask({ type: 'cloud.window' });
        expect(chromeWorld.made).toHaveLength(2);
        expect(chromeWorld.focused).toEqual([openWindow()]);
        vi.useRealTimers();
    });

    it('opens for no page Tencil Cloud is not on in', async () => {
        network(true);
        await boot();
        await ask({ type: 'cloud.window' });
        await shows(picker, true);
        expect(chromeWorld.made).toEqual([]);
        expect(chromeWorld.badge).toEqual({});

        // Nor for one the daemon serves alone.
        await click('http://shop.example/');
        await ask({ type: 'cloud.window' }, 'http://shop.example/');
        await ask(
            { type: 'cloud.view', view: picker, seq: 1, setup: true },
            'http://shop.example/',
        );
        expect(chromeWorld.made).toEqual([]);
        expect(chromeWorld.badge.text).toBe('ON');
    });

    it("opens beside a daemon only when the overlay asks, and the badge stays the daemon's", async () => {
        network(true);
        await boot();
        await click(`${LOCAL}/`);
        const ON = {
            text: 'ON',
            color: '#1a1a1a',
            title: 'Tencil is on for this site. Click to turn it off.',
        };

        // The click was for the daemon: a setup that shows up right after opens nothing.
        await ask({ type: 'cloud.view', view: picker, seq: 1, setup: true }, `${LOCAL}/`);
        expect(chromeWorld.made).toEqual([]);
        expect(chromeWorld.badge).toEqual(ON);
        expect(tabs()[7]?.setup).toBeUndefined();

        // The overlay's "Open": the window, as a page of the extension, for that tab.
        await ask({ type: 'cloud.window' }, `${LOCAL}/`);
        expect(chromeWorld.made).toEqual([
            expect.objectContaining({ url: `${SETUP}?tab=7`, type: 'popup' }),
        ]);
        // What the relay shows next goes to it, and the badge still says nothing of it.
        await ask({ type: 'cloud.view', view: picker, seq: 2, setup: true }, `${LOCAL}/`);
        expect(chromeWorld.toWindow).toEqual([
            { type: 'setup.view', tabId: 7, view: picker, seq: 2, setup: true },
        ]);
        expect(chromeWorld.badge).toEqual(ON);

        // The window is that tab's to talk to: what to draw, and the site it is for.
        chromeWorld.relay = () => ({ view: picker, seq: 2, setup: true });
        expect(await fromWindow({ type: 'setup.hello' })).toEqual({
            origin: LOCAL,
            view: picker,
            seq: 2,
            setup: true,
        });

        // Setup is over: the window closes, the daemon's badge stays.
        await ask({ type: 'cloud.view', view: null, seq: 3, setup: false }, `${LOCAL}/`);
        expect(chromeWorld.windows.size).toBe(0);
        expect(chromeWorld.badge).toEqual(ON);
    });

    it('turns Tencil off on a click beside a daemon, also while setup waits', async () => {
        network(true);
        await boot();
        await click(`${LOCAL}/`);
        await ask({ type: 'cloud.view', view: picker, seq: 1, setup: true }, `${LOCAL}/`);
        await ask({ type: 'cloud.window' }, `${LOCAL}/`);
        expect(chromeWorld.windows.size).toBe(1);
        chromeWorld.toRelay.length = 0;

        // Not the window coming forward, as where Tencil Cloud is on alone.
        chromeWorld.loaded = true;
        await click(`${LOCAL}/`);
        expect(chromeWorld.focused).toEqual([]);
        expect(chromeWorld.windows.size).toBe(0);
        expect(chromeWorld.toRelay).toContainEqual({ tabId: 7, request: { type: 'relay.close' } });
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        expect(tabs()).toEqual({});
    });

    it('hears only the page Tencil Cloud went into: not another site, not an older page', async () => {
        network(false);
        await boot();
        await click(`${DEPLOYED}/cart`);
        const view = { type: 'cloud.view', view: picker, seq: 1, setup: true };

        await ask(view, 'https://other.example/');
        await ask(view, undefined, { documentId: 'the-page-before-this-one' });
        await ask({ type: 'cloud.window' }, undefined, { documentId: 'the-page-before-this-one' });

        expect(chromeWorld.made).toEqual([]);
        expect(chromeWorld.badge.text).toBe('ON');
    });

    it('closes when setup ends, and the badge says Tencil Cloud is on', async () => {
        await setUp();
        const window = openWindow();
        await shows({ step: 'linked', repo: 'acme/shop', branch: 'main' }, false, 2);

        expect(chromeWorld.windows.has(window as number)).toBe(true);
        expect(chromeWorld.badge.text).toBe('ON');

        await shows(null, false, 3);
        expect(chromeWorld.windows.size).toBe(0);
        // We closed it: the relay is not told the user did.
        expect(chromeWorld.toRelay).toEqual([]);
    });

    it('closes with its tab', async () => {
        await setUp();
        await (chromeWorld.tabRemoved.listeners[0] as (tabId: number) => void)(7);

        await vi.waitFor(() => expect(chromeWorld.windows.size).toBe(0));
        expect(tabs()).toEqual({});
    });

    it('closes when the tab goes to another page, on that site or another', async () => {
        for (const next of [`${DEPLOYED}/checkout`, 'https://other.example/']) {
            chromeWorld = fakeChrome();
            await setUp();

            // The load starts in the old page: that one is still there.
            await tabChanged('loading', next);
            expect(chromeWorld.windows.size).toBe(1);

            chromeWorld.document = 'document-2';
            await tabChanged('complete', next);
            expect(chromeWorld.windows.size).toBe(0);
            expect(tabs()).toEqual({});
            expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
            // Nothing is on in the new page: the next click turns Tencil on there.
            chromeWorld.injected.length = 0;
            await click(next);
            expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        }
    });

    it('stays, with Tencil Cloud on, when a single-page app changes its address', async () => {
        await setUp();
        chromeWorld.injected.length = 0;

        // `history.pushState`: Chrome says "loading" and "complete", in the same document.
        await tabChanged('loading', `${DEPLOYED}/cart/step-2`);
        await tabChanged('complete', `${DEPLOYED}/cart/step-2`);

        expect(chromeWorld.windows.size).toBe(1);
        expect(chromeWorld.badge).toEqual(SETUP_BADGE);
        expect(tabs()[7]).toMatchObject({ mode: 'cloud', setup: true });
        expect(chromeWorld.injected).toEqual([]);
        // And the relay is still heard.
        await shows({ step: 'branch', repo: 'acme/shop' }, true, 2);
        expect(chromeWorld.toWindow).toHaveLength(1);
    });

    it('takes a click on a page the tab has left for a click on the new page', async () => {
        await setUp();
        // The new page is there before Chrome said its load was done.
        chromeWorld.document = 'document-2';
        chromeWorld.injected.length = 0;
        await click(`${DEPLOYED}/checkout`);

        expect(chromeWorld.windows.size).toBe(0);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        // The old page's load ending now takes nothing from the new one.
        await tabChanged('complete', `${DEPLOYED}/checkout`);
        expect(tabs()[7]).toMatchObject({ mode: 'cloud', documentId: 'document-2' });
    });

    it('tells the relay when the user closed it', async () => {
        await setUp();
        await closedByUser(openWindow());

        expect(chromeWorld.toRelay).toEqual([
            { tabId: 7, request: { type: 'relay.act', action: { kind: 'close' } } },
        ]);
        // Setup still waits: the badge keeps saying so.
        expect(tabs()[7]).toMatchObject({ setup: true });
    });
});

describe('what a setup window asks', () => {
    const tokens = {
        cloudUrl: CLOUD,
        accessToken: 'access-0',
        accessTokenExpiresAt: Date.now() + 3600_000,
        refreshToken: 'refresh-0',
    };
    const setUp = async () => {
        network(false);
        chromeWorld.local.stored.tencilCloud = tokens;
        await boot();
        await click(`${DEPLOYED}/cart?step=2`);
        await shows(picker, true, 4);
    };
    const told = () => chromeWorld.toRelay.map(({ request }) => request);

    it('gets what to draw, and the site as the browser named it', async () => {
        await setUp();
        chromeWorld.relay = () => ({ view: picker, seq: 4, setup: true });

        expect(await fromWindow({ type: 'setup.hello' })).toEqual({
            origin: DEPLOYED,
            view: picker,
            seq: 4,
            setup: true,
        });
        expect(told()).toEqual([{ type: 'relay.view' }]);
    });

    it('is told to close when there is nothing to draw', async () => {
        await setUp();

        expect(await fromWindow({ type: 'setup.hello' })).toEqual({ closed: true });
    });

    it('answers only the window of that tab', async () => {
        await setUp();
        chromeWorld.relay = () => ({ view: picker, seq: 4, setup: true });
        const closed = { closed: true };

        // Another window of the extension's, or a tab that has none.
        expect(await fromWindow({ type: 'setup.hello' }, 555)).toEqual(closed);
        expect(await fromWindow({ type: 'setup.hello', tabId: 8 })).toEqual(closed);
        expect(await fromWindow({ type: 'setup.act', action: { kind: 'sign-out' } }, 555)).toEqual(
            closed,
        );
        expect(await fromWindow({ type: 'setup.hello', tabId: 'seven' })).toBeUndefined();
        expect(chromeWorld.local.stored.tencilCloud).toEqual(tokens);
        expect(told()).toEqual([]);
    });

    it('passes on what the user picked', async () => {
        await setUp();
        const actions = [
            { kind: 'repository', root: 'acme/shop' },
            { kind: 'branch', name: 'main' },
            { kind: 'confirm' },
        ];
        for (const action of actions) {
            expect(await fromWindow({ type: 'setup.act', action })).toEqual({ ok: true });
        }

        expect(told()).toEqual(actions.map(action => ({ type: 'relay.act', action })));
        expect(await fromWindow({ type: 'setup.act' })).toBeUndefined();
        expect(await fromWindow({ type: 'setup.everything' })).toBeUndefined();
    });

    it('signs in from here, and tells the relay how it went', async () => {
        await setUp();
        await fromWindow({ type: 'setup.act', action: { kind: 'sign-in' } });

        expect(told()).toEqual([
            { type: 'relay.act', action: { kind: 'sign-in' } },
            {
                type: 'relay.act',
                action: {
                    kind: 'signed-in',
                    ok: false,
                    error: 'Sign-in did not finish. Try again.',
                },
            },
        ]);
    });

    it('tells the relay when the worker that held a sign-in is gone', async () => {
        await setUp();
        // The window's request for the sign-in got no answer: it says so to the next worker.
        expect(await fromWindow({ type: 'setup.act', action: { kind: 'sign-in-lost' } })).toEqual({
            ok: true,
        });

        expect(told()).toEqual([{ type: 'relay.act', action: { kind: 'signed-in', ok: false } }]);
    });

    it('signs out from here: the tokens are gone before the relay hears of it', async () => {
        await setUp();
        chromeWorld.relay = () => {
            expect(chromeWorld.local.stored.tencilCloud).toBeUndefined();
        };
        await fromWindow({ type: 'setup.act', action: { kind: 'sign-out' } });

        expect(chromeWorld.local.stored).toEqual({});
        expect(told()).toEqual([{ type: 'relay.act', action: { kind: 'signed-out' } }]);
    });

    it('signs every tab out: their relays hold sockets opened with the old token', async () => {
        await setUp();
        await click('https://blog.example/', 8);
        // With a daemon the relay is beside its overlay, and hears it too.
        network(true);
        await click(`${LOCAL}/`, 9);
        // With a daemon alone there is no relay, and nobody to tell.
        await click('http://shop.example/', 10);
        chromeWorld.toRelay.length = 0;

        await fromWindow({ type: 'setup.act', action: { kind: 'sign-out' } });

        const signedOut = { type: 'relay.act', action: { kind: 'signed-out' } };
        expect(chromeWorld.toRelay).toEqual([
            { tabId: 7, request: signedOut },
            { tabId: 8, request: signedOut },
            { tabId: 9, request: signedOut },
        ]);
    });

    it('turns Tencil off for the site: the relay, the overlay and the window go', async () => {
        await setUp();
        chromeWorld.injected.length = 0;
        await fromWindow({ type: 'setup.act', action: { kind: 'off' } });

        expect(told()).toEqual([{ type: 'relay.close' }]);
        expect(chromeWorld.injected).toEqual(['MAIN unload']);
        expect(chromeWorld.windows.size).toBe(0);
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        expect(tabs()).toEqual({});
    });

    it('takes the overlay off a remembered site before it hands the access back', async () => {
        network(false);
        chromeWorld.local.stored.tencilCloud = tokens;
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        // The page loaded by itself and nobody clicked the toolbar button in this tab: the
        // access to the site is all that lets a script into it.
        chromeWorld.needsAccess = `${DEPLOYED}/*`;
        await boot();
        await pageLoaded(`${DEPLOYED}/cart`);
        // "Sign out…" in the overlay's settings opened the window.
        await shows({ step: 'account', repo: 'acme/shop', branch: 'main' }, false);
        await ask({ type: 'cloud.window' });
        chromeWorld.injected.length = 0;

        await fromWindow({ type: 'setup.act', action: { kind: 'off' } });

        expect(chromeWorld.injected).toEqual(['MAIN unload']);
        expect(told()).toEqual([{ type: 'relay.close' }]);
        expect(chromeWorld.removed).toEqual([`${DEPLOYED}/*`]);
        expect(chromeWorld.local.stored.cloudOrigins).toEqual([]);
        expect(chromeWorld.windows.size).toBe(0);
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        expect(tabs()).toEqual({});
    });

    it('still turns Tencil off when the overlay cannot be taken off the page', async () => {
        await setUp();
        // Chrome took the access away meanwhile: no script goes into the page anymore.
        chromeWorld.needsAccess = `${DEPLOYED}/*`;
        chromeWorld.injected.length = 0;
        await fromWindow({ type: 'setup.act', action: { kind: 'off' } });

        // The relay is told all the same, and tells the overlay that is left behind.
        expect(told()).toEqual([{ type: 'relay.close' }]);
        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.windows.size).toBe(0);
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        expect(tabs()).toEqual({});
    });
});
