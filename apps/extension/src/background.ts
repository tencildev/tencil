import { accessToken, signIn, signOut } from './auth.ts';
import { CLOUD_URL, type Discovery, discover } from './cloud.ts';
import type { RelayRequest, Shown } from './content.ts';
import { isLoopback, originOf, takesCloud } from './origins.ts';
import {
    hasOverlay,
    isLoaded,
    isThere,
    loadScript,
    markCloud,
    markRelay,
    tookCloud,
    unload,
} from './page.ts';
import type { SetupAction } from './relay.ts';
import type { WindowHello, WindowRequest, WindowUpdate } from './setup.ts';

const DAEMON_URL = 'http://localhost:4747';
const ENABLED_KEY = 'enabledOrigins';
/** Deployed sites linked on Tencil Cloud that we may load into again on our own. */
const CLOUD_KEY = 'cloudOrigins';
/**
 * Sites linked on Tencil Cloud while the daemon's overlay was on them, and sites on this
 * computer linked from here at all: the overlay there asks for Tencil Cloud's socket by
 * itself, and without a daemon a page load there gets Tencil Cloud.
 */
const KNOWN_KEY = 'cloudSideOrigins';
/** Linked sites Chrome was asked access to, until the user allows it (`storage.session`). */
const PENDING_KEY = 'cloudPendingOrigins';
/** The tabs Tencil is on in (`storage.session`): ours to know, never the page's to say. */
const TABS_KEY = 'tencilTabs';

/** The setup window: a page of the extension's own, which no web page can open or frame. */
const SETUP_URL = chrome.runtime.getURL('setup.html');
const SETUP_SIZE = { width: 400, height: 600 };
/** A setup that shows up this soon after the click that turned Tencil on opens its window. */
const CLICK_MS = 30_000;
/** A page may ask for the window (the overlay's "Open") this often, per tab. */
const WINDOW_GAP_MS = 5000;

type TabState =
    | 'on'
    | 'cloud'
    | 'cloud-setup'
    | 'off'
    | 'no-daemon'
    | 'cloud-error'
    | 'cloud-outdated';

const titles: Record<TabState, string> = {
    on: 'Tencil is on for this site. Click to turn it off.',
    cloud: 'Tencil Cloud is on for this site. Click to turn it off.',
    'cloud-setup': 'Tencil Cloud needs you to set up this site. Click to continue.',
    off: 'Turn on Tencil for this site',
    'no-daemon': "Tencil isn't running. Start it with `tencil start`, then click again.",
    'cloud-error': "Can't reach Tencil Cloud. Click to try again.",
    'cloud-outdated': 'Update the Tencil extension to use Tencil Cloud.',
};

const badges: Record<TabState, { text: string; color: string }> = {
    on: { text: 'ON', color: '#1a1a1a' },
    cloud: { text: 'ON', color: '#3b8dff' },
    'cloud-setup': { text: '...', color: '#3b8dff' },
    off: { text: '', color: '#1a1a1a' },
    'no-daemon': { text: '!', color: '#d93025' },
    'cloud-error': { text: '!', color: '#d93025' },
    'cloud-outdated': { text: '!', color: '#d93025' },
};

/** What the badge says when Tencil Cloud can't take this page. */
const refusals: Record<Exclude<Discovery['state'], 'ok'>, TabState> = {
    // Switched off there: exactly as if there were no cloud.
    off: 'no-daemon',
    unreachable: 'cloud-error',
    outdated: 'cloud-outdated',
};

/**
 * A tab Tencil is on in. Whether it is on, and for which site, is decided here: a flag
 * in the page could be cleared or set by the page.
 */
interface TabRecord {
    mode: 'local' | 'cloud';
    /** From the tab's own address when Tencil was turned on. */
    origin: string;
    /** The document the relay went into. One the tab left behind is not heard anymore. */
    documentId?: string;
    /**
     * A local tab that has the relay too: the daemon's overlay can send a comment to
     * Tencil Cloud. The badge, the click and the page loads stay the daemon's.
     */
    side?: true;
    /** Tencil Cloud waits for the user: the click opens the setup window. */
    setup?: boolean;
    /** The setup window of this tab, while there is one. */
    windowId?: number;
    /** When the toolbar click turned Tencil Cloud on, until the first thing it shows. */
    clickedAt?: number;
    /** When the page last got the window opened or brought forward. */
    askedAt?: number;
}

async function origins(key: string, area = chrome.storage.local): Promise<string[]> {
    const stored = await area.get(key);
    return (stored[key] as string[] | undefined) ?? [];
}

async function setOrigin(
    key: string,
    origin: string,
    listed: boolean,
    area = chrome.storage.local,
): Promise<void> {
    const others = (await origins(key, area)).filter(o => o !== origin);
    await area.set({ [key]: listed ? [...others, origin] : others });
}

/** Takes `origin` off a list it is on. A list it is not on is left as it is. */
async function dropOrigin(key: string, origin: string): Promise<void> {
    if ((await origins(key)).includes(origin)) await setOrigin(key, origin, false);
}

let turn: Promise<unknown> = Promise.resolve();

/**
 * One at a time. Events arrive side by side, and each reads the tabs before it writes
 * them: twenty requests for a window in one tick would otherwise all find none open.
 */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
    const next = turn.then(run, run);
    turn = next.catch(() => undefined);
    return next;
}

async function tabs(): Promise<Record<string, TabRecord>> {
    const stored = await chrome.storage.session.get(TABS_KEY);
    return (stored[TABS_KEY] as Record<string, TabRecord> | undefined) ?? {};
}

/** The relay is in this tab's page: Tencil Cloud alone, or beside the daemon's overlay. */
function hasRelay(record: TabRecord | undefined): record is TabRecord {
    return record?.mode === 'cloud' || record?.side === true;
}

async function tabOf(tabId: number): Promise<TabRecord | undefined> {
    return (await tabs())[tabId];
}

/** Call in turn (`inTurn`). `undefined` forgets the tab. */
async function setTab(tabId: number, record: TabRecord | undefined): Promise<void> {
    const { [tabId]: _, ...others } = await tabs();
    await chrome.storage.session.set({
        [TABS_KEY]: record ? { ...others, [tabId]: record } : others,
    });
}

async function show(tabId: number, state: TabState): Promise<void> {
    await Promise.all([
        chrome.action.setBadgeText({ tabId, text: badges[state].text }),
        chrome.action.setBadgeBackgroundColor({ tabId, color: badges[state].color }),
        chrome.action.setTitle({ tabId, title: titles[state] }),
    ]);
}

async function daemonRunning(): Promise<boolean> {
    try {
        return (await fetch(`${DAEMON_URL}/tencil.js`, { method: 'HEAD' })).ok;
    } catch {
        return false;
    }
}

/** Remember the site only where we may load into it again on our own (local dev servers). */
async function rememberLocal(origin: string): Promise<void> {
    if (await chrome.permissions.contains({ origins: [`${origin}/*`] })) {
        await setOrigin(ENABLED_KEY, origin, true);
    }
}

/**
 * Whether this site used Tencil Cloud from this browser before. Read from what is kept
 * here: nothing is asked of Tencil Cloud.
 */
async function knownToCloud(origin: string): Promise<boolean> {
    return (
        (await origins(CLOUD_KEY)).includes(origin) || (await origins(KNOWN_KEY)).includes(origin)
    );
}

/**
 * Puts the relay next to the daemon's overlay, which loads right after, so a comment can
 * go to Tencil Cloud too. Nothing is asked of Tencil Cloud here: the relay opens no socket
 * until the overlay asks for one. The answer is the document it went into, or nothing when
 * it could not go in: the page then gets the daemon alone, as before.
 */
async function loadSide(tabId: number, origin: string): Promise<{ documentId?: string } | null> {
    const target = { tabId };
    try {
        const [relay] = await chrome.scripting.executeScript({
            target,
            world: 'ISOLATED',
            files: ['relay.js'],
        });
        const known = await knownToCloud(origin);
        // The relay has to hear which mode this is before the page is told it is there:
        // unmarked, the overlay never asks it for a socket.
        if ((await toRelay(tabId, { type: 'relay.side', known })) !== true) {
            await toRelay(tabId, { type: 'relay.close' });
            return null;
        }
        await chrome.scripting.executeScript({
            target,
            world: 'MAIN',
            func: markCloud,
            args: [known],
        });
        return { documentId: relay?.documentId };
    } catch {
        // Whatever went in of it is turned off again: an unmarked page has no use for it.
        await toRelay(tabId, { type: 'relay.close' });
        return null;
    }
}

/**
 * The daemon's overlay, with the relay beside it where Tencil Cloud can work (`beside`).
 * `clicked`: the user asked for it just now, which a Tencil Cloud that takes over hears.
 */
async function loadLocal(
    tabId: number,
    origin: string,
    clicked = false,
    beside = true,
): Promise<void> {
    const target = { tabId };
    // The page had Tencil already, its own. On it is, and the badge says so, but the tab is
    // not kept: as ours, the next click would take the page's own overlay away. Nothing
    // goes in either, the relay included.
    const [own] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: hasOverlay });
    if (own?.result) {
        await leaveTab(tabId);
        return show(tabId, 'on');
    }
    const side = beside && takesCloud(origin) ? await loadSide(tabId, origin) : null;
    const record: TabRecord = { mode: 'local', origin, ...(side && { ...side, side: true }) };
    await inTurn(() => setTab(tabId, record));
    const [loaded] = await chrome.scripting.executeScript({
        target,
        world: 'MAIN',
        func: loadScript,
        args: [`${DAEMON_URL}/tencil.js`],
    });
    // Files from the extension aren't subject to the page's CSP. The overlay finds the
    // daemon on its default address, though a strict `connect-src` can still block it.
    if (loaded?.result === 'blocked') {
        await chrome.scripting.executeScript({ target, world: 'MAIN', files: ['overlay.js'] });
    }
    // An overlay of the page's own that came up meanwhile: as above, and the relay goes.
    if (loaded?.result === 'present') {
        if (side) await toRelay(tabId, { type: 'relay.close' });
        await leaveTab(tabId);
        return show(tabId, 'on');
    }
    if (side && (await withoutSwitch(tabId, origin, clicked))) return;
    await show(tabId, 'on');
}

/**
 * The overlay that loaded is from before the switch, as an older daemon serves it: the
 * relay beside it would never be asked. It goes, and the tab is the daemon's alone. A
 * site remembered for Tencil Cloud would lose Tencil Cloud that way, so it gets Tencil
 * Cloud alone, as before there was a switch, and the daemon only where that fails. True
 * when the page was loaded again from here, badge included.
 */
async function withoutSwitch(tabId: number, origin: string, clicked: boolean): Promise<boolean> {
    const target = { tabId };
    const [took] = await chrome.scripting
        .executeScript({ target, world: 'MAIN', func: tookCloud })
        .catch(() => []);
    if (took?.result === true) return false;
    await toRelay(tabId, { type: 'relay.close' });
    await inTurn(() => setTab(tabId, { mode: 'local', origin }));
    if (!(await origins(CLOUD_KEY)).includes(origin)) return false;
    await chrome.scripting.executeScript({ target, world: 'MAIN', func: unload });
    await leaveTab(tabId);
    if ((await loadCloud(tabId, origin, clicked)) === 'ok') return true;
    await loadLocal(tabId, origin, clicked, false);
    return true;
}

/**
 * A page load on a site the daemon takes. Without a daemon, a site on this computer that
 * was linked on Tencil Cloud from here gets Tencil Cloud: the badge would otherwise say
 * to start a daemon nobody needs there. Any other site waits for its daemon.
 */
async function inject(tabId: number, origin: string): Promise<void> {
    if (await daemonRunning()) return loadLocal(tabId, origin);
    if (isLoopback(origin) && (await origins(KNOWN_KEY)).includes(origin)) {
        const state = await loadCloud(tabId, origin, false);
        if (state === 'ok' || state === 'present') return;
    }
    await show(tabId, 'no-daemon');
}

/**
 * No daemon: Tencil Cloud, if it takes the extension. The relay goes in first, in the
 * extension's own world, where it holds the socket and gets the token. The overlay is
 * the bundled one, because the store allows no code from elsewhere. `clicked`: the user
 * asked for it just now, so a setup that follows may open its window.
 *
 * `present`: the page has an overlay already, its own (a preview built for Tencil Cloud).
 * Nothing goes in then and the tab is not kept: marked as ours, the next click would take
 * the page's own overlay away.
 */
async function loadCloud(
    tabId: number,
    origin: string,
    clicked: boolean,
): Promise<Discovery['state'] | 'present'> {
    const target = { tabId };
    const [own] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: hasOverlay });
    if (own?.result) return 'present';
    const { state } = await discover();
    // What the badge says then depends on the site: the caller's to show.
    if (state !== 'ok') return state;
    const [relay] = await chrome.scripting.executeScript({
        target,
        world: 'ISOLATED',
        files: ['relay.js'],
    });
    const record: TabRecord = {
        mode: 'cloud',
        origin,
        documentId: relay?.documentId,
        ...(clicked && { clickedAt: Date.now() }),
    };
    await inTurn(() => setTab(tabId, record));
    // Before the overlay is there and asks the relay for a socket: what the relay says
    // next (that setup waits) is the newer word.
    await show(tabId, 'cloud');
    await chrome.scripting.executeScript({ target, world: 'MAIN', func: markRelay });
    await chrome.scripting.executeScript({ target, world: 'MAIN', files: ['overlay.js'] });
    return state;
}

/** Forget a deployed site, and hand back the access Chrome gave us to it. */
async function forgetCloud(origin: string): Promise<void> {
    const listed = (await origins(CLOUD_KEY)).includes(origin);
    const pending = (await origins(PENDING_KEY, chrome.storage.session)).includes(origin);
    if (!listed && !pending) return;
    await setOrigin(CLOUD_KEY, origin, false);
    await setOrigin(PENDING_KEY, origin, false, chrome.storage.session);
    await chrome.permissions.remove({ origins: [`${origin}/*`] }).catch(() => false);
}

/**
 * A linked site is kept as Tencil Cloud's, and not as the daemon's too: a page load there
 * would wait for the daemon and never reach the cloud. With a daemon it gets both anyway.
 */
async function rememberLinked(origin: string): Promise<void> {
    await setOrigin(CLOUD_KEY, origin, true);
    await dropOrigin(ENABLED_KEY, origin);
}

/**
 * A site was linked on Tencil Cloud: load into it again on our own from now on, once
 * Chrome lets us. Sites on this computer stay the daemon's: they are known instead
 * (`KNOWN_KEY`), and get Tencil Cloud only while no daemon runs.
 */
async function rememberCloud(tabId: number | undefined, origin: string): Promise<void> {
    if (isLoopback(origin) || !takesCloud(origin)) return;
    const pattern = `${origin}/*`;
    if (await chrome.permissions.contains({ origins: [pattern] })) return rememberLinked(origin);
    // Chrome then offers "Allow" in its extensions menu. Without it: on a click only.
    if (tabId === undefined || !chrome.permissions.addHostAccessRequest) return;
    await setOrigin(PENDING_KEY, origin, true, chrome.storage.session);
    await chrome.permissions.addHostAccessRequest({ tabId, pattern });
}

/** Only GitHub (to install the App) and Tencil Cloud itself open from the setup window. */
async function openTab(url: unknown): Promise<boolean> {
    const origin = typeof url === 'string' ? originOf(url) : undefined;
    if (origin !== 'https://github.com' && origin !== originOf(CLOUD_URL)) return false;
    await chrome.tabs.create({ url: url as string });
    return true;
}

/** To the relay in a tab's own page. A tab without one answers nothing. */
async function toRelay(tabId: number, request: RelayRequest): Promise<unknown> {
    try {
        return await chrome.tabs.sendMessage(tabId, request, { frameId: 0 });
    } catch {
        return undefined;
    }
}

/**
 * Opens the setup window of a tab, or brings the one it has forward: never a second.
 * `user`: a click on the toolbar button. Otherwise a page asked (the overlay's buttons
 * live in the page's world, so the page can press them): now and then, not in a stream.
 */
function openWindow(tabId: number, user: boolean): Promise<void> {
    return inTurn(async () => {
        const record = await tabOf(tabId);
        if (!hasRelay(record)) return;
        const now = Date.now();
        if (!user && now - (record.askedAt ?? Number.NEGATIVE_INFINITY) < WINDOW_GAP_MS) return;
        const next: TabRecord = { ...record, clickedAt: undefined, ...(!user && { askedAt: now }) };
        if (record.windowId !== undefined) {
            const there = await chrome.windows
                .update(record.windowId, { focused: true })
                .then(() => true)
                .catch(() => false);
            if (there) return setTab(tabId, next);
        }
        // Next to the page it is about, where that can be told.
        const tab = await chrome.tabs.get(tabId).catch(() => undefined);
        const parent = tab
            ? await chrome.windows.get(tab.windowId).catch(() => undefined)
            : undefined;
        const beside =
            parent?.left !== undefined && parent.top !== undefined && parent.width !== undefined
                ? {
                      left: Math.max(0, parent.left + parent.width - SETUP_SIZE.width - 24),
                      top: parent.top + 72,
                  }
                : {};
        const options: chrome.windows.CreateData = {
            url: `${SETUP_URL}?tab=${tabId}`,
            type: 'popup',
            focused: true,
            ...SETUP_SIZE,
        };
        // Chrome refuses a place that is mostly off the screen, where a browser window that
        // hangs over the screen's edge puts it. Then wherever Chrome opens it: never no window.
        const made = await chrome.windows
            .create({ ...options, ...beside })
            .catch(() => chrome.windows.create(options));
        await setTab(tabId, { ...next, windowId: made?.id });
    });
}

function closeWindow(tabId: number): Promise<void> {
    return inTurn(async () => {
        const record = await tabOf(tabId);
        if (record?.windowId === undefined) return;
        // Forgotten first: its `onRemoved` then isn't taken for the user closing it.
        await setTab(tabId, { ...record, windowId: undefined });
        await chrome.windows.remove(record.windowId).catch(() => undefined);
    });
}

/**
 * The tab left its page, or is gone: its window goes with it, and Tencil is off there.
 * `stale`: only if the tab still has that record, not one a click made meanwhile.
 */
function leaveTab(tabId: number, stale?: TabRecord): Promise<void> {
    return inTurn(async () => {
        const record = await tabOf(tabId);
        if (!record || (stale && record.documentId !== stale.documentId)) return;
        await forget(tabId, record);
    });
}

/** Call in turn (`inTurn`). */
async function forget(tabId: number, record: TabRecord): Promise<void> {
    await setTab(tabId, undefined);
    if (record.windowId !== undefined) {
        await chrome.windows.remove(record.windowId).catch(() => undefined);
    }
}

/**
 * A load began in the tab: Tencil is off there, and the badge says so. Only while the tab
 * is as that event `found` it. A click a moment later makes a record the event never saw:
 * that one and its badge are about the new page, and not this event's to take away.
 */
function loadBegan(tabId: number, found: TabRecord | undefined): Promise<void> {
    return inTurn(async () => {
        const record = await tabOf(tabId);
        if (record && (!found || record.documentId !== found.documentId)) return;
        if (record) await forget(tabId, record);
        await show(tabId, 'off');
    });
}

/**
 * Whether the page Tencil Cloud went into is still the tab's page. A single-page app
 * changes its address without leaving its page, and Chrome reports that as a load like
 * any other: only the document tells the two apart. A script goes into a document that
 * is there, and into no other.
 */
async function stillThere(tabId: number, record: TabRecord): Promise<boolean> {
    if (!hasRelay(record) || record.documentId === undefined) return false;
    try {
        const [found] = await chrome.scripting.executeScript({
            target: { tabId, documentIds: [record.documentId] },
            world: 'ISOLATED',
            func: isThere,
        });
        return found?.result === true;
    } catch {
        return false;
    }
}

/**
 * The relay of the page Tencil Cloud is on in. A page the tab has left can still say a
 * last word while it goes: that one is about a site this tab no longer shows.
 */
async function isCurrent(tabId: number, sender: chrome.runtime.MessageSender): Promise<boolean> {
    const record = await tabOf(tabId);
    if (!hasRelay(record) || record.origin !== originOf(sender.url ?? '')) return false;
    return record.documentId === undefined || record.documentId === sender.documentId;
}

/**
 * Turns Tencil off in a tab. The relay is told from here, where the page has no say: a
 * page that swallows the overlay's goodbye still loses its socket and the window.
 */
async function turnOff(tabId: number, origin: string): Promise<void> {
    const record = await tabOf(tabId);
    // The overlay first, while a script still goes into the page: a tab nobody clicked the
    // toolbar button in is reached only through the access `forgetCloud` hands back. Where
    // none goes in anymore, the relay tells the overlay that is left that its socket closed.
    await chrome.scripting
        .executeScript({ target: { tabId }, world: 'MAIN', func: unload })
        .catch(() => undefined);
    if (record?.mode !== 'local' || record.side) await toRelay(tabId, { type: 'relay.close' });
    await setOrigin(ENABLED_KEY, origin, false);
    await dropOrigin(KNOWN_KEY, origin);
    await forgetCloud(origin);
    await leaveTab(tabId);
    await show(tabId, 'off');
}

let viewTurn: Promise<unknown> = Promise.resolve();

/** The relay shows something else, or nothing anymore. In the order it said so. */
function viewChanged(tabId: number, message: Partial<Shown>): Promise<void> {
    const next = viewTurn.then(() => showView(tabId, message));
    viewTurn = next.catch(() => undefined);
    return next;
}

async function showView(tabId: number, message: Partial<Shown>): Promise<void> {
    const view = message.view ?? null;
    const setup = message.setup === true;
    const record = await inTurn(async () => {
        const current = await tabOf(tabId);
        if (!hasRelay(current)) return undefined;
        // Beside a daemon nothing is kept: a click there turns Tencil off, as it always did.
        if (current.side) return current;
        // The click's own setup, if this is it. Whatever comes later is never the click's.
        await setTab(tabId, { ...current, setup, clickedAt: undefined });
        return current;
    });
    if (!record) return;
    // Beside a daemon the badge stays the daemon's `ON`: the overlay says what waits.
    if (!record.side) await show(tabId, setup ? 'cloud-setup' : 'cloud');
    if (!view) return closeWindow(tabId);
    if (record.windowId !== undefined) {
        const update: WindowUpdate = {
            type: 'setup.view',
            tabId,
            view,
            seq: Number(message.seq) || 0,
            setup,
        };
        await chrome.runtime.sendMessage(update).catch(() => undefined);
        return;
    }
    // A site that needs setup after a page load never opens a window by itself: the
    // badge says so and waits for a click. Only the click that turned Tencil on does.
    // Beside a daemon that click was for the daemon: the window opens when the overlay asks.
    const clicked = record.clickedAt !== undefined && Date.now() - record.clickedAt < CLICK_MS;
    if (setup && clicked) await openWindow(tabId, true);
}

/** What the relay asks for. It never keeps a token: it asks before every `hello`. */
async function answerRelay(
    message: { type?: unknown; url?: unknown; origin?: unknown; force?: unknown },
    sender: chrome.runtime.MessageSender,
    tabId: number,
): Promise<unknown> {
    switch (message?.type) {
        case 'cloud.config': {
            const found = await discover();
            return found.state === 'ok'
                ? { runnerUrl: found.config.runnerUrl }
                : { error: titles[refusals[found.state]] };
        }
        case 'cloud.token':
            return accessToken(message.force === true);
        case 'cloud.open':
            return { ok: await openTab(message.url) };
        case 'cloud.linked':
            // The page the relay runs in, not whatever origin it names.
            if (message.origin === originOf(sender.url ?? '')) {
                const origin = message.origin as string;
                // Linked from beside a daemon, or on this computer at all: the next page of
                // this site asks for Tencil Cloud's socket by itself, and a site on this
                // computer, otherwise never remembered for Tencil Cloud, gets it on a page
                // load without a daemon.
                const side = (await tabOf(tabId))?.side === true;
                if ((side || isLoopback(origin)) && (await isCurrent(tabId, sender))) {
                    await setOrigin(KNOWN_KEY, origin, true);
                }
                await rememberCloud(tabId, origin);
            }
            return { ok: true };
        case 'cloud.view':
            if (await isCurrent(tabId, sender)) await viewChanged(tabId, message as Partial<Shown>);
            return { ok: true };
        case 'cloud.window':
            if (await isCurrent(tabId, sender)) await openWindow(tabId, false);
            return { ok: true };
    }
    return undefined;
}

/**
 * What the user did in a setup window. Signing in, signing out and turning Tencil off
 * happen here, on that click: the relay runs inside the page's process and is not asked.
 */
async function answerWindow(
    message: Partial<WindowRequest>,
    sender: chrome.runtime.MessageSender,
): Promise<unknown> {
    const tabId = message.tabId;
    if (typeof tabId !== 'number') return undefined;
    // In turn: the window can ask before the one that opened it has written its id down.
    const record = await inTurn(() => tabOf(tabId));
    if (!hasRelay(record) || record.windowId !== sender.tab?.windowId) {
        const closed: WindowHello = { closed: true };
        return closed;
    }
    if (message.type === 'setup.hello') {
        const shown = (await toRelay(tabId, { type: 'relay.view' })) as Shown | undefined;
        if (!shown?.view) return { closed: true } satisfies WindowHello;
        // The site is the tab's, as the browser gave it when Tencil was turned on there.
        return { origin: record.origin, ...shown } satisfies WindowHello;
    }
    const action = message.type === 'setup.act' ? message.action : undefined;
    if (!action) return undefined;
    const tell = (action: SetupAction) => toRelay(tabId, { type: 'relay.act', action });
    switch (action.kind) {
        case 'off':
            await turnOff(tabId, record.origin).catch(() => undefined);
            break;
        case 'sign-in': {
            await tell({ kind: 'sign-in' });
            const answer = await signIn();
            await tell({ kind: 'signed-in', ok: answer.ok });
            break;
        }
        case 'sign-in-lost':
            // The worker that held the sign-in was stopped. This one knows nothing of it.
            await tell({ kind: 'signed-in', ok: false });
            break;
        case 'sign-out': {
            await signOut();
            // Every tab Tencil Cloud is on in, not this window's alone, and those it is on
            // in beside a daemon: their relays hold sockets that were opened with the
            // token that is gone now.
            const others = Object.entries(await tabs()).filter(([, tab]) => hasRelay(tab));
            await Promise.all(
                others.map(([id]) =>
                    toRelay(Number(id), { type: 'relay.act', action: { kind: 'signed-out' } }),
                ),
            );
            break;
        }
        default:
            await tell(action);
    }
    return { ok: true };
}

// The tokens are for the service worker and the setup window. A content script runs in a
// page's process: it gets a token when it asks for one, and never reads the storage.
void chrome.storage.local
    .setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    .catch(error => console.warn('Tencil could not close its storage to pages', error));

chrome.action.onClicked.addListener(async tab => {
    const origin = tab.url ? originOf(tab.url) : undefined;
    if (tab.id === undefined || !origin) return;
    const tabId = tab.id;
    try {
        let record = await tabOf(tabId);
        // A record of a page this tab has left since says nothing about this one.
        if (record?.documentId !== undefined && !(await stillThere(tabId, record))) {
            await leaveTab(tabId, record);
            record = undefined;
        }
        // Tencil Cloud waits for the user: the click is for that, not for turning it off.
        // The window has "Turn off Tencil for this site".
        if (record?.mode === 'cloud' && record.setup) return await openWindow(tabId, true);
        // The page's own flag only ever adds to what we know: clearing it turns nothing on.
        const [loaded] = await chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN',
            func: isLoaded,
        });
        // Off only where Tencil is on. A remembered site whose daemon or Tencil Cloud did not
        // answer when the page loaded has a badge that says "click again": the click tries.
        if (record || loaded?.result) return await turnOff(tabId, origin);
        const cloud = (await origins(CLOUD_KEY)).includes(origin);
        // A daemon that runs takes the page, and the relay goes in beside its overlay: a
        // site remembered for Tencil Cloud gets both, as on a page load. It stays Tencil
        // Cloud's: remembered for the daemon too, its page loads would wait for the
        // daemon and never reach the cloud.
        if (await daemonRunning()) {
            if (!cloud) await rememberLocal(origin);
            return await loadLocal(tabId, origin, true);
        }
        // Tencil Cloud switched off is today's "no daemon", the remembered site included.
        // So is a page on plain `http` that isn't on this computer.
        const state = takesCloud(origin) ? await loadCloud(tabId, origin, true) : 'off';
        if (state === 'ok') return;
        // A site on this computer is the daemon's first. Whatever keeps Tencil Cloud away
        // (switched off, out of reach, a newer protocol), it is as it was before there was
        // a cloud: start the daemon, and the site is remembered for when it runs.
        // So is a page with an overlay of its own: the extension never loaded into one.
        const asBefore = state === 'off' || state === 'present' || isLoopback(origin);
        await show(tabId, asBefore ? 'no-daemon' : refusals[state]);
        if (asBefore && !cloud) await rememberLocal(origin);
    } catch (error) {
        console.warn('Tencil could not load into this page', error);
        await show(tabId, 'off');
    }
});

chrome.tabs.onUpdated.addListener(async (tabId, change, tab) => {
    if (change.status !== 'loading' && change.status !== 'complete') return;
    const record = await tabOf(tabId);
    // Tencil Cloud stays on while the tab stays in the page it went into, whatever that
    // page does to its address. With a daemon it is as it always was.
    if (record && (await stillThere(tabId, record))) return;
    // A new page starts without the overlay; the badge has to say so too.
    if (change.status === 'loading') return loadBegan(tabId, record).catch(() => undefined);
    // A load that began in the old page ends in the new one: only now is the old one gone.
    if (hasRelay(record)) {
        await leaveTab(tabId, record).catch(() => undefined);
        await show(tabId, 'off');
    }
    if (!tab.url) return;
    const origin = originOf(tab.url);
    if (!origin) return;
    try {
        // A remembered local site waits for its daemon, unless it is on this computer and
        // was linked on Tencil Cloud from here: then Tencil Cloud takes it without one.
        if (
            (await origins(ENABLED_KEY)).includes(origin) ||
            (isLoopback(origin) && (await origins(KNOWN_KEY)).includes(origin))
        ) {
            return await inject(tabId, origin);
        }
        if (
            takesCloud(origin) &&
            (await origins(CLOUD_KEY)).includes(origin) &&
            (await chrome.permissions.contains({ origins: [`${origin}/*`] }))
        ) {
            // With a daemon it gets both: the daemon's overlay, and the relay beside it.
            if (await daemonRunning()) return await loadLocal(tabId, origin);
            const state = await loadCloud(tabId, origin, false);
            if (state !== 'ok' && state !== 'present') await show(tabId, refusals[state]);
        }
    } catch (error) {
        console.warn('Tencil could not load into this page', error);
    }
});

chrome.tabs.onRemoved.addListener(tabId => void leaveTab(tabId).catch(() => undefined));

// The user closed a setup window: its tab's relay hears it, and may call a change off.
chrome.windows.onRemoved.addListener(async windowId => {
    const tabId = await inTurn(async () => {
        const found = Object.entries(await tabs()).find(([, tab]) => tab.windowId === windowId);
        if (!found) return undefined;
        await setTab(Number(found[0]), { ...found[1], windowId: undefined });
        return Number(found[0]);
    });
    if (tabId !== undefined) await toRelay(tabId, { type: 'relay.act', action: { kind: 'close' } });
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    // Only our own code, in a tab: never another extension or a page.
    if (sender.id !== chrome.runtime.id || sender.tab?.id === undefined) return;
    // A setup window is a tab too. What it may ask, a relay may not, and the other way round.
    const answer = sender.url?.startsWith(SETUP_URL)
        ? answerWindow(message, sender)
        : sender.frameId === 0
          ? answerRelay(message, sender, sender.tab.id)
          : undefined;
    if (!answer) return;
    answer.then(respond, () => respond(undefined));
    return true;
});

// The user allowed a linked site in Chrome's extensions menu.
chrome.permissions.onAdded.addListener(async added => {
    const pending = await origins(PENDING_KEY, chrome.storage.session);
    for (const origin of pending) {
        if (!added.origins?.includes(`${origin}/*`)) continue;
        await rememberLinked(origin);
        await setOrigin(PENDING_KEY, origin, false, chrome.storage.session);
    }
});

// Tencil Cloud registers one redirect URI per build of the extension: this one.
console.info(`Tencil Cloud signs in through ${chrome.identity.getRedirectURL()}`);
