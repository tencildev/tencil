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

/** A popup that is open, as the service worker has it: the port it connected with. */
interface OpenPopup {
    name: string;
    sender: { id: string; url: string };
    onDisconnect: ReturnType<typeof event>;
    postMessage(message: unknown): void;
    disconnect(): void;
    /** The popup goes: the user closed it, or it closed itself. */
    close(): void;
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
        /** The address of a tab, where Chrome tells it: on a host the extension has access to. */
        pages: {} as Record<number, string>,
        /** The tabs the service worker closed. */
        closed: [] as number[],
        removed: [] as string[],
        requested: [] as Array<{ tabId: number; pattern: string }>,
        /** Who may read `storage.local`, as the service worker set it. */
        accessLevel: undefined as string | undefined,
        /** The popup under the toolbar button, per tab, as the service worker put it there. */
        under: {} as Record<number, string>,
        /** The tab in front, in the window that has the focus: Chrome opens a popup nowhere else. */
        front: 7 as number | undefined,
        /** The browser's window has the focus. Without it Chrome opens no popup either. */
        focused: true,
        /** The popups that are open, and how often Chrome was asked to open one. */
        open: [] as OpenPopup[],
        asked: 0,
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
        /** What it told its popups. */
        toPopup: [] as unknown[],
        tabRemoved: event(),
        connected: event(),
        /**
         * Chrome opens the popup that is under the toolbar button of `tabId`: on a click
         * there, or because the service worker asked. The popup connects, as `setup.ts` does.
         */
        popUp(tabId: number | undefined): void {
            const url = tabId === undefined ? undefined : world.under[tabId];
            if (!url) throw new Error('Extension does not have a popup on the active tab.');
            if (world.open.length > 0) throw new Error('Failed to open popup.');
            const port: OpenPopup = {
                name: 'setup',
                sender: { id: ID, url },
                onDisconnect: event(),
                postMessage(message) {
                    world.toPopup.push(message);
                    // As `setup.ts` does when it is told there is nothing left to show.
                    const update = message as { closed?: boolean; view?: unknown };
                    if (update.closed || update.view === null) port.close();
                },
                disconnect: () => port.close(),
                close() {
                    if (!world.open.includes(port)) return;
                    world.open.splice(world.open.indexOf(port), 1);
                    for (const listener of port.onDisconnect.listeners) {
                        (listener as () => void)();
                    }
                },
            };
            world.open.push(port);
            for (const listener of world.connected.listeners) {
                (listener as (port: OpenPopup) => void)(port);
            }
        },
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
            onConnect: world.connected,
            getURL: (path: string) => `chrome-extension://${ID}/${path}`,
        },
        action: {
            onClicked: world.clicked,
            setBadgeText: async ({ text }: { text: string }) =>
                void Object.assign(world.badge, { text }),
            setBadgeBackgroundColor: async ({ color }: { color: string }) =>
                void Object.assign(world.badge, { color }),
            setTitle: async ({ title }: { title: string }) =>
                void Object.assign(world.badge, { title }),
            setPopup: async ({ tabId, popup }: { tabId: number; popup: string }) => {
                world.under[tabId] = popup;
            },
            openPopup: async () => {
                world.asked++;
                if (!world.focused) throw new Error('Cannot show popup for an inactive window.');
                world.popUp(world.front);
            },
        },
        tabs: {
            onUpdated: world.updated,
            onRemoved: world.tabRemoved,
            // The first new tab is 41, the next 42.
            create: async ({ url }: { url: string }) => ({ id: 40 + world.opened.push(url) }),
            get: async (tabId: number) => {
                if (world.closed.includes(tabId)) throw new Error(`No tab with id: ${tabId}.`);
                return {
                    id: tabId,
                    windowId: 1,
                    active: world.front === tabId,
                    url: world.pages[tabId],
                };
            },
            update: async (tabId: number, { active }: { active?: boolean }) => {
                if (active) world.front = tabId;
                return { id: tabId, windowId: 1, active: world.front === tabId };
            },
            remove: async (tabId: number) => void world.closed.push(tabId),
            sendMessage: async (tabId: number, request: { type: string }) => {
                world.toRelay.push({ tabId, request });
                return world.relay(request);
            },
        },
        windows: {
            get: async (windowId: number) => ({ id: windowId, focused: world.focused }),
            update: async (_windowId: number, { focused }: { focused?: boolean }) => {
                if (focused) world.focused = true;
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

async function tabChanged(
    status: 'loading' | 'complete',
    url: string | undefined,
    tabId = 7,
): Promise<void> {
    await (
        chromeWorld.updated.listeners[0] as (
            tabId: number,
            change: unknown,
            tab: unknown,
        ) => Promise<void>
    )(tabId, { status }, { id: tabId, url });
}

function pageLoaded(url: string | undefined, tabId = 7): Promise<void> {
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

/** A message as the popup of tab `tabId` sends it: a page of the extension's, in no tab. */
function fromPopup(message: object, tabId: number | string = 7): Promise<unknown> {
    return ask(message, `${SETUP}?tab=${tabId}`, {
        tab: undefined,
        frameId: undefined,
        documentId: 'document-of-the-popup',
    });
}

/** The relay shows something: `setup` when Tencil Cloud waits for the user. */
function shows(view: object | null, setup: boolean, seq = 1): Promise<unknown> {
    return ask({ type: 'cloud.view', view, seq, setup });
}

/** The user closes the popup: a click anywhere else, or Escape. */
function closedByUser(): void {
    chromeWorld.open[0]?.close();
}

function tabs(): Record<
    string,
    {
        mode: string;
        origin: string;
        setup?: boolean;
        documentId?: string;
        side?: boolean;
        own?: boolean;
        installTab?: number;
    }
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

    it("puts Tencil Cloud in the switch of an overlay of the page's own, and never takes that overlay off", async () => {
        network(true);
        chromeWorld.own = true;
        await boot();
        await click(`${DEPLOYED}/`);

        // The relay and its mark, which the overlay that is there hears of. No overlay.
        expect(chromeWorld.injected).toEqual(['ISOLATED relay.js', 'MAIN markCloud']);
        expect(chromeWorld.toRelay.map(({ request }) => request.type)).toEqual(['relay.side']);
        expect(chromeWorld.badge.title).toBe('Tencil is on for this site. Click to turn it off.');
        expect(tabs()).toEqual({
            7: { mode: 'local', origin: DEPLOYED, documentId: DOCUMENT, side: true, own: true },
        });

        // The next click takes Tencil Cloud away again: the mark and the relay, nothing else.
        await click(`${DEPLOYED}/`);
        expect(chromeWorld.injected.slice(2)).toEqual(['MAIN unmarkCloud']);
        expect(chromeWorld.toRelay.map(({ request }) => request.type)).toEqual([
            'relay.side',
            'relay.close',
        ]);
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        expect(tabs()).toEqual({});
    });

    it("leaves an overlay of the page's own alone when it does not know the switch", async () => {
        network(true);
        chromeWorld.own = true;
        // An overlay from before the switch, or a preview built for Tencil Cloud.
        chromeWorld.took = false;
        await boot();
        await click(`${DEPLOYED}/`);

        // As before: the badge says Tencil is on, which it is, and the tab is not kept.
        // The relay and its mark are gone again.
        const tried = ['ISOLATED relay.js', 'MAIN markCloud', 'MAIN unmarkCloud'];
        expect(chromeWorld.injected).toEqual(tried);
        expect(chromeWorld.toRelay.map(({ request }) => request.type)).toEqual([
            'relay.side',
            'relay.close',
        ]);
        expect(chromeWorld.badge.title).toBe('Tencil is on for this site. Click to turn it off.');
        expect(tabs()).toEqual({});

        // Nothing is ever taken off that page: a second click tries the same again.
        await click(`${DEPLOYED}/`);
        expect(chromeWorld.injected).toEqual([...tried, ...tried]);
    });

    it("puts nothing beside an overlay of the page's own on plain http", async () => {
        network(true);
        chromeWorld.own = true;
        await boot();
        await click('http://shop.example/');

        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.toRelay).toEqual([]);
        expect(chromeWorld.badge.text).toBe('ON');
        expect(tabs()).toEqual({});
    });

    it("finds an overlay of the page's own again after a page load", async () => {
        network(true);
        chromeWorld.own = true;
        await boot();
        await click(`${LOCAL}/`);
        expect(tabs()[7]).toMatchObject({ own: true, documentId: DOCUMENT });

        chromeWorld.document = 'document-2';
        await tabChanged('loading', `${LOCAL}/`);
        expect(tabs()).toEqual({});
        await pageLoaded(`${LOCAL}/`);

        expect(tabs()).toEqual({
            7: { mode: 'local', origin: LOCAL, documentId: 'document-2', side: true, own: true },
        });
        expect(chromeWorld.injected).not.toContain('MAIN unload');
    });

    it('still takes an overlay off that it loaded itself, in a tab it lost track of', async () => {
        network(true);
        // As after the extension was updated under the page: the overlay is there, marked
        // as the extension's, and nothing is kept about the tab.
        chromeWorld.own = true;
        chromeWorld.loaded = true;
        chromeWorld.local.stored.enabledOrigins = [LOCAL];
        await boot();
        await pageLoaded(`${LOCAL}/`);

        expect(tabs()).toEqual({
            7: { mode: 'local', origin: LOCAL, documentId: DOCUMENT, side: true },
        });

        await click(`${LOCAL}/`);
        expect(chromeWorld.injected.at(-1)).toBe('MAIN unload');
        expect(tabs()).toEqual({});
    });

    describe('when an overlay of the page comes up while it loads', () => {
        // Not there when asked, there when the tag would be added.
        async function lateOverlay(): Promise<void> {
            network(true);
            await boot();
            const execute = chrome.scripting.executeScript;
            chrome.scripting.executeScript = (async (details: { func?: { name: string } }) => {
                if (details.func?.name === 'loadScript') chromeWorld.own = true;
                return execute(details as never);
            }) as never;
            await click(`${DEPLOYED}/`);
        }

        it('keeps the relay beside it when it took the mark', async () => {
            await lateOverlay();

            expect(chromeWorld.toRelay.map(({ request }) => request.type)).toEqual(['relay.side']);
            expect(tabs()).toEqual({
                7: { mode: 'local', origin: DEPLOYED, documentId: DOCUMENT, side: true, own: true },
            });
            expect(chromeWorld.badge.text).toBe('ON');
        });

        it('takes the relay back when it did not', async () => {
            chromeWorld.took = false;
            await lateOverlay();

            expect(chromeWorld.toRelay.map(({ request }) => request.type)).toEqual([
                'relay.side',
                'relay.close',
            ]);
            expect(chromeWorld.injected.at(-1)).toBe('MAIN unmarkCloud');
            expect(tabs()).toEqual({});
            expect(chromeWorld.badge.text).toBe('ON');
        });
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
            title: 'Tencil Cloud is on for this site. Click to change it or turn it off.',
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

    it('opens the popup where Tencil Cloud is on alone, and turns nothing off', async () => {
        network(false);
        await boot();
        await click(`${DEPLOYED}/`);
        expect(tabs()).toEqual({ 7: expect.objectContaining({ mode: 'cloud', origin: DEPLOYED }) });
        // From here on Chrome opens the popup on a click, and the service worker hears none.
        expect(chromeWorld.under[7]).toBe(`${SETUP}?tab=7`);

        // A click that got here all the same, on a linked site: the popup, whatever the
        // page says about itself (`isLoaded`).
        await shows(null, false);
        chromeWorld.loaded = true;
        chromeWorld.injected.length = 0;
        await click(`${DEPLOYED}/`);

        expect(chromeWorld.open).toHaveLength(1);
        expect(chromeWorld.toRelay).toEqual([]);
        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.badge.text).toBe('ON');
        expect(tabs()).toEqual({ 7: expect.objectContaining({ mode: 'cloud' }) });
    });

    it('turns Tencil Cloud off from the popup, whatever the page says about itself', async () => {
        network(false);
        await boot();
        await click(`${DEPLOYED}/`);
        chromeWorld.popUp(7);

        // The page cleared the flag the overlay keeps (`isLoaded`): it is on all the same,
        // and the relay is told from here, not through the page.
        chromeWorld.loaded = false;
        chromeWorld.injected.length = 0;
        await fromPopup({ type: 'setup.act', action: { kind: 'off' } });

        expect(chromeWorld.toRelay).toEqual([{ tabId: 7, request: { type: 'relay.close' } }]);
        expect(chromeWorld.injected).toEqual(['MAIN unload']);
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        expect(tabs()).toEqual({});
        // The popup is gone, and none waits under the button: the next click turns it on again.
        expect(chromeWorld.open).toEqual([]);
        expect(chromeWorld.under[7]).toBe('');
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
        chromeWorld.popUp(7);
        await fromPopup({ type: 'setup.act', action: { kind: 'off' } });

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
            'Tencil Cloud is on for this site. Click to change it or turn it off.',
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
            'Tencil Cloud is on for this site. Click to change it or turn it off.',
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

        // The same document: the relay's socket and the popup it may have are still good.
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
        expect(chromeWorld.open).toHaveLength(1);

        // A load that began in the old page ends in the new one.
        await tabChanged('loading', `${DEPLOYED}/next`);
        chromeWorld.document = 'document-2';
        await pageLoaded(`${DEPLOYED}/next`);
        expect(chromeWorld.open).toEqual([]);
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
            'Tencil Cloud is on for this site. Click to change it or turn it off.',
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

describe('the popup', () => {
    /** Tencil Cloud was turned on with a click, and the relay says setup waits. */
    const setUp = async () => {
        network(false);
        await boot();
        await click(`${DEPLOYED}/cart`);
        await shows(picker, true);
    };

    it('opens after the click that turned Tencil Cloud on, as a page of the extension', async () => {
        await setUp();

        expect(chromeWorld.open.map(popup => popup.sender.url)).toEqual([`${SETUP}?tab=7`]);
        expect(chromeWorld.badge).toEqual(SETUP_BADGE);
    });

    it('waits under the toolbar button only where Tencil Cloud is on alone', async () => {
        // A page of the daemon's, with the relay beside it: the click turns Tencil off.
        network(true);
        await boot();
        await click(`${LOCAL}/`);
        expect(chromeWorld.under[7]).toBe('');

        // Tencil Cloud out of reach: the click tries again.
        network(false, () => {
            throw new TypeError('Failed to fetch');
        });
        await click(`${DEPLOYED}/`, 8);
        expect(chromeWorld.badge.text).toBe('!');
        expect(chromeWorld.under[8]).toBe('');

        // Tencil Cloud alone, linked or not: the click opens the popup.
        network(false);
        await click('https://blog.example/', 9);
        expect(chromeWorld.under[9]).toBe(`${SETUP}?tab=9`);
        await ask(
            { type: 'cloud.view', view: picker, seq: 1, setup: true },
            'https://blog.example/',
            {
                tab: { id: 9 },
            },
        );
        expect(chromeWorld.under[9]).toBe(`${SETUP}?tab=9`);
    });

    it('waits for a click where Chrome opens none: a tab that is not in front', async () => {
        network(false);
        await boot();
        chromeWorld.front = 8;
        await click(`${DEPLOYED}/cart`);
        await shows(picker, true);

        expect(chromeWorld.open).toEqual([]);
        expect(chromeWorld.asked).toBe(0);
        expect(chromeWorld.badge).toEqual(SETUP_BADGE);

        // The click on the toolbar button, once the tab is in front again.
        chromeWorld.popUp(7);
        expect(chromeWorld.open).toHaveLength(1);
    });

    it('is one per tab: what the relay shows next goes to the one that is open', async () => {
        await setUp();
        const next = { step: 'branch', repo: 'acme/shop' };
        await shows(next, true, 2);

        expect(chromeWorld.asked).toBe(1);
        expect(chromeWorld.toPopup).toEqual([{ view: next, seq: 2, setup: true }]);
    });

    it('opens on a click that got to the service worker: the click turns nothing off', async () => {
        await setUp();
        closedByUser();
        await click(`${DEPLOYED}/cart`);

        expect(chromeWorld.open).toHaveLength(1);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        expect(tabs()[7]).toMatchObject({ mode: 'cloud', setup: true });

        // While it is open, a click opens no second one.
        await click(`${DEPLOYED}/cart`);
        expect(chromeWorld.open).toHaveLength(1);
        expect(chromeWorld.asked).toBe(2);
    });

    it('never opens by itself after a page load: the badge says so and waits', async () => {
        network(false);
        chromeWorld.local.stored.cloudOrigins = [DEPLOYED];
        chromeWorld.granted.add(`${DEPLOYED}/*`);
        await boot();
        await pageLoaded(`${DEPLOYED}/cart`);
        await shows({ step: 'sign-in' }, true);

        expect(chromeWorld.open).toEqual([]);
        expect(chromeWorld.asked).toBe(0);
        expect(chromeWorld.badge).toEqual(SETUP_BADGE);
        // It is under the button for the click.
        expect(chromeWorld.under[7]).toBe(`${SETUP}?tab=7`);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
    });

    it('does not open for a setup that shows up long after the click, or after another view', async () => {
        vi.useFakeTimers({ now: new Date('2026-12-07T12:00:00Z') });
        network(false);
        await boot();
        await click(`${DEPLOYED}/cart`);
        vi.advanceTimersByTime(30_000);
        await shows(picker, true);
        expect(chromeWorld.asked).toBe(0);

        // The click was for the first thing shown, whatever that was.
        await click(`${DEPLOYED}/cart`);
        closedByUser();
        await shows(null, false, 2);
        await shows(picker, true, 3);
        expect(chromeWorld.asked).toBe(1);
        expect(chromeWorld.open).toEqual([]);
        vi.useRealTimers();
    });

    it('opens for a page now and then, never in a stream, and never a second one', async () => {
        vi.useFakeTimers({ now: new Date('2026-12-07T12:00:00Z') });
        network(false);
        await boot();
        await click(`${DEPLOYED}/cart`);
        await shows(null, false);

        await Promise.all(Array.from({ length: 20 }, () => ask({ type: 'cloud.window' })));
        expect(chromeWorld.asked).toBe(1);
        expect(chromeWorld.open).toHaveLength(1);

        // Closed, and asked for again at once: not yet.
        closedByUser();
        await ask({ type: 'cloud.window' });
        vi.advanceTimersByTime(4999);
        await ask({ type: 'cloud.window' });
        expect(chromeWorld.asked).toBe(1);

        vi.advanceTimersByTime(1);
        await ask({ type: 'cloud.window' });
        expect(chromeWorld.asked).toBe(2);

        // While one is open a page gets no other.
        await ask({ type: 'cloud.window' });
        vi.advanceTimersByTime(5000);
        await ask({ type: 'cloud.window' });
        expect(chromeWorld.asked).toBe(2);
        expect(chromeWorld.open).toHaveLength(1);
        vi.useRealTimers();
    });

    it('opens for no page Tencil Cloud is not on in', async () => {
        network(true);
        await boot();
        await ask({ type: 'cloud.window' });
        await shows(picker, true);
        expect(chromeWorld.asked).toBe(0);
        expect(chromeWorld.under).toEqual({});
        expect(chromeWorld.badge).toEqual({});

        // Nor for one the daemon serves alone.
        await click('http://shop.example/');
        await ask({ type: 'cloud.window' }, 'http://shop.example/');
        await ask(
            { type: 'cloud.view', view: picker, seq: 1, setup: true },
            'http://shop.example/',
        );
        expect(chromeWorld.asked).toBe(0);
        expect(chromeWorld.under[7]).toBe('');
        expect(chromeWorld.badge.text).toBe('ON');
    });

    it("opens beside a daemon only when the overlay asks, and the button stays the daemon's", async () => {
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
        expect(chromeWorld.asked).toBe(0);
        expect(chromeWorld.under[7]).toBe('');
        expect(chromeWorld.badge).toEqual(ON);
        expect(tabs()[7]?.setup).toBeUndefined();

        // The overlay's "Open": the popup, as a page of the extension, for that tab.
        await ask({ type: 'cloud.window' }, `${LOCAL}/`);
        expect(chromeWorld.open.map(popup => popup.sender.url)).toEqual([`${SETUP}?tab=7`]);
        // It is open: nothing waits under the button, and the next click is the daemon's.
        await vi.waitFor(() => expect(chromeWorld.under[7]).toBe(''));
        // What the relay shows next goes to it, and the badge still says nothing of it.
        await ask({ type: 'cloud.view', view: picker, seq: 2, setup: true }, `${LOCAL}/`);
        expect(chromeWorld.toPopup).toEqual([{ view: picker, seq: 2, setup: true }]);
        expect(chromeWorld.badge).toEqual(ON);

        // The popup is that tab's to talk to: what to draw, and the site it is for.
        chromeWorld.relay = () => ({ view: picker, seq: 2, setup: true });
        expect(await fromPopup({ type: 'setup.hello' })).toEqual({
            origin: LOCAL,
            beside: true,
            view: picker,
            seq: 2,
            setup: true,
        });

        // Setup is over: the popup closes, the daemon's badge stays.
        await ask({ type: 'cloud.view', view: null, seq: 3, setup: false }, `${LOCAL}/`);
        expect(chromeWorld.open).toEqual([]);
        expect(chromeWorld.badge).toEqual(ON);
        expect(chromeWorld.under[7]).toBe('');
    });

    it('waits beside a daemon where Chrome opens none, until there is nothing to show', async () => {
        network(true);
        await boot();
        await click(`${LOCAL}/`);
        await ask({ type: 'cloud.view', view: picker, seq: 1, setup: true }, `${LOCAL}/`);

        // The overlay asked, and the browser's window has no focus: the next click on the
        // toolbar button opens the popup the user asked for.
        chromeWorld.front = undefined;
        await ask({ type: 'cloud.window' }, `${LOCAL}/`);
        expect(chromeWorld.open).toEqual([]);
        expect(chromeWorld.under[7]).toBe(`${SETUP}?tab=7`);

        // Nobody clicked, and setup is over: the click is the daemon's again.
        await ask({ type: 'cloud.view', view: null, seq: 2, setup: false }, `${LOCAL}/`);
        expect(chromeWorld.under[7]).toBe('');
    });

    it('turns Tencil off on a click beside a daemon, also while setup waits', async () => {
        network(true);
        await boot();
        await click(`${LOCAL}/`);
        await ask({ type: 'cloud.view', view: picker, seq: 1, setup: true }, `${LOCAL}/`);
        await ask({ type: 'cloud.window' }, `${LOCAL}/`);
        expect(chromeWorld.open).toHaveLength(1);
        await vi.waitFor(() => expect(chromeWorld.under[7]).toBe(''));
        chromeWorld.toRelay.length = 0;

        // Not the popup, as where Tencil Cloud is on alone.
        chromeWorld.loaded = true;
        await click(`${LOCAL}/`);
        expect(chromeWorld.asked).toBe(1);
        expect(chromeWorld.open).toEqual([]);
        // We closed it: the relay is told Tencil is off, not that the user closed a popup.
        expect(chromeWorld.toRelay).toEqual([{ tabId: 7, request: { type: 'relay.close' } }]);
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

        expect(chromeWorld.asked).toBe(0);
        expect(chromeWorld.badge.text).toBe('ON');
    });

    it('closes when setup ends, and the badge says Tencil Cloud is on', async () => {
        await setUp();
        await shows({ step: 'linked', repo: 'acme/shop', branch: 'main' }, false, 2);

        expect(chromeWorld.open).toHaveLength(1);
        expect(chromeWorld.badge.text).toBe('ON');

        await shows(null, false, 3);
        expect(chromeWorld.open).toEqual([]);
        // We closed it: the relay is not told the user did.
        expect(chromeWorld.toRelay).toEqual([]);
        // It still waits under the button: the click shows what the site is linked to.
        expect(chromeWorld.under[7]).toBe(`${SETUP}?tab=7`);
    });

    it('closes with its tab', async () => {
        await setUp();
        await (chromeWorld.tabRemoved.listeners[0] as (tabId: number) => void)(7);

        await vi.waitFor(() => expect(chromeWorld.open).toEqual([]));
        expect(chromeWorld.toPopup).toEqual([{ closed: true }]);
        expect(tabs()).toEqual({});
    });

    it('closes when the tab goes to another page, on that site or another', async () => {
        for (const next of [`${DEPLOYED}/checkout`, 'https://other.example/']) {
            chromeWorld = fakeChrome();
            await setUp();

            // The load starts in the old page: that one is still there.
            await tabChanged('loading', next);
            expect(chromeWorld.open).toHaveLength(1);

            chromeWorld.document = 'document-2';
            await tabChanged('complete', next);
            expect(chromeWorld.open).toEqual([]);
            expect(chromeWorld.under[7]).toBe('');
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

        expect(chromeWorld.open).toHaveLength(1);
        expect(chromeWorld.under[7]).toBe(`${SETUP}?tab=7`);
        expect(chromeWorld.badge).toEqual(SETUP_BADGE);
        expect(tabs()[7]).toMatchObject({ mode: 'cloud', setup: true });
        expect(chromeWorld.injected).toEqual([]);
        // And the relay is still heard.
        await shows({ step: 'branch', repo: 'acme/shop' }, true, 2);
        expect(chromeWorld.toPopup).toHaveLength(1);
    });

    it('takes a click on a page the tab has left for a click on the new page', async () => {
        await setUp();
        // The new page is there before Chrome said its load was done.
        chromeWorld.document = 'document-2';
        chromeWorld.injected.length = 0;
        await click(`${DEPLOYED}/checkout`);

        expect(chromeWorld.open).toEqual([]);
        expect(chromeWorld.injected).toEqual(CLOUD_MODE);
        // The old page's load ending now takes nothing from the new one.
        await tabChanged('complete', `${DEPLOYED}/checkout`);
        expect(tabs()[7]).toMatchObject({ mode: 'cloud', documentId: 'document-2' });
    });

    it('tells the relay when the user closed it', async () => {
        await setUp();
        closedByUser();

        expect(chromeWorld.toRelay).toEqual([
            { tabId: 7, request: { type: 'relay.act', action: { kind: 'close' } } },
        ]);
        // Setup still waits: the badge keeps saying so, and the popup is a click away.
        expect(tabs()[7]).toMatchObject({ setup: true });
        expect(chromeWorld.under[7]).toBe(`${SETUP}?tab=7`);
    });

    it('takes no port that is not a popup of its own', async () => {
        await setUp();
        const heard: unknown[] = [];
        const connect = (name: string, sender: object) =>
            (chromeWorld.connected.listeners[0] as (port: unknown) => void)({
                name,
                sender,
                onDisconnect: event(),
                postMessage: (message: unknown) => heard.push(message),
            });

        // The relay in a page, another extension, and a page of ours that names no tab.
        connect('setup', { id: ID, tab: { id: 7 }, url: `${DEPLOYED}/cart` });
        connect('setup', { id: 'another-extension', url: `${SETUP}?tab=7` });
        connect('setup', { id: ID, url: SETUP });
        connect('other', { id: ID, url: `${SETUP}?tab=7` });
        const next = { step: 'branch', repo: 'acme/shop' };
        await shows(next, true, 2);

        // The one popup that is open hears it, and nobody else.
        expect(chromeWorld.toPopup).toEqual([{ view: next, seq: 2, setup: true }]);
        expect(heard).toEqual([]);
    });
});

describe('what the popup asks', () => {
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

        expect(await fromPopup({ type: 'setup.hello' })).toEqual({
            origin: DEPLOYED,
            beside: false,
            view: picker,
            seq: 4,
            setup: true,
        });
        expect(told()).toEqual([{ type: 'relay.view' }]);
    });

    it('has a linked site say what it is linked to when nothing waits to be shown', async () => {
        await setUp();
        const account = { step: 'account', repo: 'acme/shop', branch: 'main' };
        let opened = false;
        chromeWorld.relay = request => {
            if (request.type === 'relay.act') opened = true;
            return opened
                ? { view: account, seq: 6, setup: false }
                : { view: null, seq: 5, setup: false };
        };

        expect(await fromPopup({ type: 'setup.hello' })).toEqual({
            origin: DEPLOYED,
            beside: false,
            view: account,
            seq: 6,
            setup: false,
        });
        expect(told()).toEqual([
            { type: 'relay.view' },
            { type: 'relay.act', action: { kind: 'open' } },
            { type: 'relay.view' },
        ]);
    });

    it('is told when there is nothing to draw yet, and not to close', async () => {
        await setUp();
        // Tencil Cloud has not answered that page yet: neither a link nor a view.
        chromeWorld.relay = () => ({ view: null, seq: 0, setup: false });

        expect(await fromPopup({ type: 'setup.hello' })).toEqual({
            origin: DEPLOYED,
            beside: false,
            view: null,
            seq: 0,
            setup: false,
        });
    });

    it('is told to close when the relay of its tab is gone', async () => {
        await setUp();

        expect(await fromPopup({ type: 'setup.hello' })).toEqual({ closed: true });
    });

    it('answers for the tab in its own address, and for no other', async () => {
        await setUp();
        chromeWorld.relay = () => ({ view: picker, seq: 4, setup: true });
        const closed = { closed: true };

        // A popup for a tab Tencil is not on in: it closes, and none waits there anymore.
        chromeWorld.under[8] = `${SETUP}?tab=8`;
        expect(await fromPopup({ type: 'setup.hello' }, 8)).toEqual(closed);
        expect(await fromPopup({ type: 'setup.act', action: { kind: 'sign-out' } }, 8)).toEqual(
            closed,
        );
        expect(chromeWorld.under[8]).toBe('');
        // An address that names no tab, and a tab named in the message instead.
        expect(await fromPopup({ type: 'setup.hello' }, 'seven')).toBeUndefined();
        expect(await fromPopup({ type: 'setup.hello', tabId: 7 }, '')).toBeUndefined();
        // The relay in a page can't ask what a popup asks.
        expect(await ask({ type: 'setup.act', action: { kind: 'sign-out' } })).toBeUndefined();
        expect(await ask({ type: 'setup.hello', tabId: 7 })).toBeUndefined();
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
            expect(await fromPopup({ type: 'setup.act', action })).toEqual({ ok: true });
        }

        expect(told()).toEqual(actions.map(action => ({ type: 'relay.act', action })));
        expect(await fromPopup({ type: 'setup.act' })).toBeUndefined();
        expect(await fromPopup({ type: 'setup.everything' })).toBeUndefined();
    });

    it('signs in from here, and tells the relay how it went', async () => {
        await setUp();
        await fromPopup({ type: 'setup.act', action: { kind: 'sign-in' } });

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

    it('opens again after a sign-in, whose window took the focus and closed it', async () => {
        vi.useFakeTimers({ now: new Date('2026-12-07T12:00:00Z') });
        await setUp();
        // The sign-in's window comes up: the popup closes under it, as any popup does.
        chromeWorld.focused = false;
        closedByUser();
        await shows({ step: 'sign-in' }, true, 5);
        await fromPopup({ type: 'setup.act', action: { kind: 'sign-in' } });
        // Not yet: the relay still shows the sign-in, and Tencil Cloud is being asked.
        expect(chromeWorld.asked).toBe(1);

        // What the relay shows next opens it, once the browser's window has the focus back.
        await shows({ step: 'sign-in', state: 'failed' }, true, 6);
        expect(chromeWorld.open).toEqual([]);
        await vi.advanceTimersByTimeAsync(300);
        expect(chromeWorld.open).toEqual([]);
        chromeWorld.focused = true;
        await vi.advanceTimersByTimeAsync(300);
        expect(chromeWorld.open.map(popup => popup.sender.url)).toEqual([`${SETUP}?tab=7`]);

        // Only that once: closed again, a later view opens nothing.
        closedByUser();
        await shows(picker, true, 7);
        await vi.advanceTimersByTimeAsync(3000);
        expect(chromeWorld.open).toEqual([]);
        vi.useRealTimers();
    });

    it('opens again after a sign-in beside a daemon too, and only once', async () => {
        network(true);
        chromeWorld.local.stored.tencilCloud = tokens;
        await boot();
        await click(`${LOCAL}/`);
        await ask(
            { type: 'cloud.view', view: { step: 'sign-in' }, seq: 1, setup: true },
            `${LOCAL}/`,
        );
        await ask({ type: 'cloud.window' }, `${LOCAL}/`);
        closedByUser();
        await fromPopup({ type: 'setup.act', action: { kind: 'sign-in' } });

        await ask({ type: 'cloud.view', view: picker, seq: 2, setup: true }, `${LOCAL}/`);
        expect(chromeWorld.open).toHaveLength(1);
        expect(tabs()[7]).toMatchObject({ side: true, clickedAt: undefined });

        closedByUser();
        await ask({ type: 'cloud.view', view: picker, seq: 3, setup: true }, `${LOCAL}/`);
        expect(chromeWorld.open).toEqual([]);
    });

    it('says so when the user wants this computer and no daemon runs there', async () => {
        await setUp();
        chromeWorld.injected.length = 0;

        expect(await fromPopup({ type: 'setup.act', action: { kind: 'local' } })).toEqual({
            local: 'no-daemon',
        });
        // Tencil Cloud stays as it was: nothing came off the page, and the relay heard nothing.
        expect(chromeWorld.injected).toEqual([]);
        expect(told()).toEqual([]);
        expect(tabs()[7]).toMatchObject({ mode: 'cloud', origin: DEPLOYED });
        expect(chromeWorld.under[7]).toBe(`${SETUP}?tab=7`);
    });

    it('moves the tab to the daemon on this computer once one runs', async () => {
        // The popup is open: the click that turned Tencil Cloud on opened it.
        await setUp();
        chromeWorld.injected.length = 0;
        chromeWorld.toPopup.length = 0;
        // The user started it meanwhile.
        network(true);

        expect(await fromPopup({ type: 'setup.act', action: { kind: 'local' } })).toEqual({
            local: 'ok',
        });
        // Tencil Cloud's overlay comes off, and the page loads as a click with a daemon
        // does it: the daemon's overlay, with Tencil Cloud a switch away.
        expect(chromeWorld.injected).toEqual(['MAIN unload', ...BOTH]);
        expect(told().slice(0, 1)).toEqual([{ type: 'relay.close' }]);
        expect(tabs()[7]).toMatchObject({ mode: 'local', origin: DEPLOYED, side: true });
        expect(chromeWorld.badge).toEqual({
            text: 'ON',
            color: '#1a1a1a',
            title: 'Tencil is on for this site. Click to turn it off.',
        });
        // The popup closes, and the next click is the daemon's: it turns Tencil off.
        expect(chromeWorld.toPopup).toEqual([{ closed: true }]);
        expect(chromeWorld.under[7]).toBe('');
    });

    it('keeps a site on this computer for the daemon once it moved there', async () => {
        network(false);
        await boot();
        await click(`${LOCAL}/`);
        network(true);

        expect(await fromPopup({ type: 'setup.act', action: { kind: 'local' } })).toEqual({
            local: 'ok',
        });
        expect(chromeWorld.local.stored.enabledOrigins).toEqual([LOCAL]);
    });

    it('says so when the daemon runs and its overlay cannot go into the page', async () => {
        await setUp();
        network(true);
        // Nobody clicked in this tab, and the access to its site is gone.
        chromeWorld.needsAccess = `${DEPLOYED}/*`;

        expect(await fromPopup({ type: 'setup.act', action: { kind: 'local' } })).toEqual({
            local: 'failed',
        });
        // Nothing came off the page: Tencil Cloud is still on there.
        expect(tabs()[7]).toMatchObject({ mode: 'cloud', origin: DEPLOYED });
    });

    it('has nothing to move beside a daemon: the page is on this computer already', async () => {
        network(true);
        await boot();
        await click(`${LOCAL}/`);
        chromeWorld.injected.length = 0;
        chromeWorld.relay = () => ({ view: picker, seq: 1, setup: true });

        expect(await fromPopup({ type: 'setup.hello' })).toMatchObject({ beside: true });
        expect(await fromPopup({ type: 'setup.act', action: { kind: 'local' } })).toEqual({
            local: 'ok',
        });
        expect(chromeWorld.injected).toEqual([]);
        expect(tabs()[7]).toMatchObject({ mode: 'local', side: true });
    });

    it('tells the relay when the worker that held a sign-in is gone', async () => {
        await setUp();
        // The popup's request for the sign-in got no answer: it says so to the next worker.
        expect(await fromPopup({ type: 'setup.act', action: { kind: 'sign-in-lost' } })).toEqual({
            ok: true,
        });

        expect(told()).toEqual([{ type: 'relay.act', action: { kind: 'signed-in', ok: false } }]);
    });

    it('signs out from here: the tokens are gone before the relay hears of it', async () => {
        await setUp();
        chromeWorld.relay = () => {
            expect(chromeWorld.local.stored.tencilCloud).toBeUndefined();
        };
        await fromPopup({ type: 'setup.act', action: { kind: 'sign-out' } });

        expect(chromeWorld.local.stored).toEqual({});
        expect(told()).toEqual([{ type: 'relay.act', action: { kind: 'signed-out' } }]);
    });

    it('opens Tencil Cloud in a tab, and leaves the sign-in as it is', async () => {
        await setUp();
        const tokens = chromeWorld.local.stored.tencilCloud;
        await fromPopup({ type: 'setup.act', action: { kind: 'cloud' } });

        expect(chromeWorld.opened).toEqual([CLOUD]);
        expect(chromeWorld.local.stored.tencilCloud).toEqual(tokens);
        expect(told()).toEqual([]);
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

        await fromPopup({ type: 'setup.act', action: { kind: 'sign-out' } });

        const signedOut = { type: 'relay.act', action: { kind: 'signed-out' } };
        expect(chromeWorld.toRelay).toEqual([
            { tabId: 7, request: signedOut },
            { tabId: 8, request: signedOut },
            { tabId: 9, request: signedOut },
        ]);
    });

    it('turns Tencil off for the site: the relay, the overlay and the popup go', async () => {
        await setUp();
        chromeWorld.injected.length = 0;
        await fromPopup({ type: 'setup.act', action: { kind: 'off' } });

        expect(told()).toEqual([{ type: 'relay.close' }]);
        expect(chromeWorld.injected).toEqual(['MAIN unload']);
        expect(chromeWorld.open).toEqual([]);
        expect(chromeWorld.under[7]).toBe('');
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
        // "Sign out…" in the overlay's settings opened the popup.
        await shows({ step: 'account', repo: 'acme/shop', branch: 'main' }, false);
        await ask({ type: 'cloud.window' });
        chromeWorld.injected.length = 0;

        await fromPopup({ type: 'setup.act', action: { kind: 'off' } });

        expect(chromeWorld.injected).toEqual(['MAIN unload']);
        expect(told()).toEqual([{ type: 'relay.close' }]);
        expect(chromeWorld.removed).toEqual([`${DEPLOYED}/*`]);
        expect(chromeWorld.local.stored.cloudOrigins).toEqual([]);
        expect(chromeWorld.open).toEqual([]);
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        expect(tabs()).toEqual({});
    });

    it('still turns Tencil off when the overlay cannot be taken off the page', async () => {
        await setUp();
        // Chrome took the access away meanwhile: no script goes into the page anymore.
        chromeWorld.needsAccess = `${DEPLOYED}/*`;
        chromeWorld.injected.length = 0;
        await fromPopup({ type: 'setup.act', action: { kind: 'off' } });

        // The relay is told all the same, and tells the overlay that is left behind.
        expect(told()).toEqual([{ type: 'relay.close' }]);
        expect(chromeWorld.injected).toEqual([]);
        expect(chromeWorld.open).toEqual([]);
        expect(chromeWorld.badge.title).toBe('Turn on Tencil for this site');
        expect(tabs()).toEqual({});
    });
});

describe('the install link', () => {
    const INSTALL = 'https://github.com/apps/tencil-cloud/installations/new';
    const told = () => chromeWorld.toRelay.map(({ tabId, request }) => ({ tabId, ...request }));

    /** Tencil Cloud is on in tab 7, and its popup sent the user to GitHub, in tab 41. */
    async function toGitHub(): Promise<void> {
        network(false);
        await boot();
        await click(`${DEPLOYED}/`);
        expect(await ask({ type: 'cloud.open', url: INSTALL })).toEqual({ ok: true });
        chromeWorld.front = 41;
        chromeWorld.toRelay.length = 0;
    }

    it('keeps the tab that went to GitHub, and no other', async () => {
        await toGitHub();
        expect(tabs()[7]?.installTab).toBe(41);

        await ask({ type: 'cloud.open', url: `${CLOUD}/settings/billing` });
        expect(tabs()[7]?.installTab).toBe(41);
    });

    it('keeps no tab for a page Tencil is not on', async () => {
        network(false);
        await boot();

        expect(await ask({ type: 'cloud.open', url: INSTALL })).toEqual({ ok: true });
        expect(tabs()).toEqual({});
    });

    it('asks for the repositories again once that tab is back on Tencil Cloud', async () => {
        await toGitHub();
        // On GitHub Chrome tells no address, and a page of Tencil Cloud's that is not
        // where GitHub sends the user back to says nothing either.
        await pageLoaded(undefined, 41);
        await pageLoaded(`${CLOUD}/github/connection`, 41);
        await pageLoaded(`${CLOUD}.evil.example/github/callback`, 41);
        expect(told()).toEqual([]);

        await pageLoaded(`${CLOUD}/github/callback?code=abc&installation_id=1&state=def`, 41);
        await pageLoaded(`${CLOUD}/github/installed`, 41);
        const installed = { tabId: 7, type: 'relay.act', action: { kind: 'installed' } };
        expect(told()).toEqual([installed, installed]);
    });

    it('hears nothing from a tab that only happens to be on that page', async () => {
        await toGitHub();
        await pageLoaded(`${CLOUD}/github/callback?code=abc&state=def`, 42);

        expect(told()).toEqual([]);
    });

    it('comes back to the site with the popup open, and closes the tab GitHub was in', async () => {
        await toGitHub();
        chromeWorld.pages[41] = `${CLOUD}/github/callback?code=abc&state=def`;

        expect(await ask({ type: 'cloud.installed' })).toEqual({ ok: true });

        expect(chromeWorld.front).toBe(7);
        expect(chromeWorld.closed).toEqual([41]);
        expect(chromeWorld.open).toHaveLength(1);
        expect(tabs()[7]?.installTab).toBeUndefined();

        // Once per install link: said again, it moves nothing.
        chromeWorld.front = 9;
        await ask({ type: 'cloud.installed' });
        expect(chromeWorld.front).toBe(9);
        expect(chromeWorld.closed).toEqual([41]);
    });

    it('leaves the tab open when it went somewhere else, or is gone', async () => {
        await toGitHub();
        // Still on GitHub, as far as Chrome tells: the user came back by themselves.
        chromeWorld.front = 7;
        await ask({ type: 'cloud.installed' });

        expect(chromeWorld.closed).toEqual([]);
        expect(chromeWorld.open).toHaveLength(1);
    });

    it('pulls nothing to the front once the user is in another tab', async () => {
        await toGitHub();
        chromeWorld.pages[41] = `${CLOUD}/github/callback?code=abc&state=def`;
        chromeWorld.front = 9;

        await ask({ type: 'cloud.installed' });

        expect(chromeWorld.front).toBe(9);
        expect(chromeWorld.closed).toEqual([]);
        expect(chromeWorld.open).toEqual([]);
        // That was the news of this install link: it is not said again later.
        expect(tabs()[7]?.installTab).toBeUndefined();
    });

    it('nor while the browser does not have the focus: the user is in another app', async () => {
        await toGitHub();
        chromeWorld.pages[41] = `${CLOUD}/github/callback?code=abc&state=def`;
        // The tab GitHub was in is still the one in front of its window.
        chromeWorld.focused = false;

        await ask({ type: 'cloud.installed' });

        expect(chromeWorld.front).toBe(41);
        expect(chromeWorld.focused).toBe(false);
        expect(chromeWorld.closed).toEqual([]);
        expect(chromeWorld.open).toEqual([]);
    });

    it("comes back to a site with Tencil built in, beside the daemon's overlay", async () => {
        network(true);
        chromeWorld.own = true;
        await boot();
        await click(`${DEPLOYED}/`);
        // The overlay's switch asked for the popup, where the install link was pressed.
        await ask({ type: 'cloud.open', url: INSTALL });
        chromeWorld.pages[41] = `${CLOUD}/github/installed`;
        chromeWorld.front = 41;

        await ask({ type: 'cloud.installed' });

        expect(chromeWorld.front).toBe(7);
        expect(chromeWorld.closed).toEqual([41]);
        expect(chromeWorld.open).toHaveLength(1);
        expect(tabs()[7]).toMatchObject({ mode: 'local', side: true, own: true });
        // The popup is open, and the button is the daemon's again: the next click turns
        // Tencil Cloud off there, as it always did.
        await vi.waitFor(() => expect(chromeWorld.under[7]).toBe(''));
        expect(chromeWorld.badge.title).toBe('Tencil is on for this site. Click to turn it off.');
        expect(chromeWorld.injected).not.toContain('MAIN unload');
    });

    it("moves no tab on a relay's word alone", async () => {
        network(false);
        await boot();
        await click(`${DEPLOYED}/`);
        chromeWorld.front = 9;

        expect(await ask({ type: 'cloud.installed' })).toEqual({ ok: true });
        // Nor for a page this tab has left.
        await ask({ type: 'cloud.installed' }, 'https://other.example/');

        expect(chromeWorld.front).toBe(9);
        expect(chromeWorld.open).toEqual([]);
        expect(chromeWorld.closed).toEqual([]);
    });
});
