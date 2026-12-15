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
    unmarkCloud,
} from './page.ts';
import type { SetupAction } from './relay.ts';
import type { PopupHello, PopupRequest, PopupUpdate } from './setup.ts';
import type { LocalAnswer } from './setup-view.ts';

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

/**
 * The popup under the toolbar button: a page of the extension's own, which no web page can
 * open or frame.
 */
const SETUP_URL = chrome.runtime.getURL('setup.html');
/** A setup that shows up this soon after the click that turned Tencil on opens the popup. */
const CLICK_MS = 30_000;
/** A page may ask for the popup (the overlay's "Open") this often, per tab. */
const POPUP_GAP_MS = 5000;
/** How long a popup that Chrome would not open yet is tried again, and how often. */
const REOPEN_TRIES = 10;
const REOPEN_GAP_MS = 200;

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
    cloud: 'Tencil Cloud is on for this site. Click to change it or turn it off.',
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
    /** Tencil Cloud waits for the user, which the badge says. */
    setup?: boolean;
    /** When the toolbar click turned Tencil Cloud on, until the first thing it shows. */
    clickedAt?: number;
    /** When the page last got the popup opened. */
    askedAt?: number;
    /**
     * The overlay beside the relay is the page's own (a site with Tencil built in), not
     * one that was loaded from here: turning Tencil off takes Tencil Cloud away from it,
     * and never the overlay.
     */
    own?: true;
    /** The tab the popup's install link opened on GitHub, until its repositories are here. */
    installTab?: number;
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
 * them: twenty requests for the popup in one tick would otherwise all find none asked for.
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

/**
 * Puts the popup under the toolbar button of a tab, or takes it away. With one there,
 * Chrome opens it on a click and `action.onClicked` stays silent. Taking it away leaves a
 * popup that is open as it is.
 */
async function arm(tabId: number, on: boolean): Promise<void> {
    await chrome.action
        .setPopup({ tabId, popup: on ? `${SETUP_URL}?tab=${tabId}` : '' })
        .catch(() => undefined);
}

/**
 * What the toolbar button says, and what a click on it does: where Tencil Cloud alone is
 * on, the click opens the popup. Everywhere else it turns Tencil on or off, or tries again.
 */
async function show(tabId: number, state: TabState): Promise<void> {
    await Promise.all([
        chrome.action.setBadgeText({ tabId, text: badges[state].text }),
        chrome.action.setBadgeBackgroundColor({ tabId, color: badges[state].color }),
        chrome.action.setTitle({ tabId, title: titles[state] }),
        arm(tabId, state === 'cloud' || state === 'cloud-setup'),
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

/** Whether the overlay on the page took the relay's mark: it offers the switch. */
async function offersSwitch(tabId: number): Promise<boolean> {
    const [took] = await chrome.scripting
        .executeScript({ target: { tabId }, world: 'MAIN', func: tookCloud })
        .catch(() => []);
    return took?.result === true;
}

/**
 * The page had Tencil already, its own: a site with Tencil built in, or a preview built
 * for Tencil Cloud. No overlay goes in, and the page's is never taken off. On it is, and
 * the badge says so. Where that overlay took the relay (`side`), it has Tencil Cloud in
 * its switch, and the tab is kept for that alone (`own`). Anywhere else the relay goes
 * again and the tab is not kept: there is nothing here for a click to turn off.
 */
async function besideOwn(
    tabId: number,
    origin: string,
    side: { documentId?: string } | null,
): Promise<void> {
    if (side && (await offersSwitch(tabId))) {
        // One that was loaded from here, in a tab that was lost track of since (the
        // extension was updated under it), is not the page's: a click still takes it off.
        const [ours] = await chrome.scripting
            .executeScript({ target: { tabId }, world: 'MAIN', func: isLoaded })
            .catch(() => []);
        const record: TabRecord = {
            mode: 'local',
            origin,
            ...side,
            side: true,
            ...(!ours?.result && { own: true }),
        };
        await inTurn(() => setTab(tabId, record));
        return show(tabId, 'on');
    }
    if (side) {
        await toRelay(tabId, { type: 'relay.close' });
        await chrome.scripting
            .executeScript({ target: { tabId }, world: 'MAIN', func: unmarkCloud })
            .catch(() => undefined);
    }
    await leaveTab(tabId);
    await show(tabId, 'on');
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
    const [own] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: hasOverlay });
    // The relay goes in all the same: an overlay that is there hears of it (`markCloud`).
    const side = beside && takesCloud(origin) ? await loadSide(tabId, origin) : null;
    if (own?.result) return besideOwn(tabId, origin, side);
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
    // An overlay of the page's own that came up meanwhile: as above.
    if (loaded?.result === 'present') return besideOwn(tabId, origin, side);
    if (side && (await withoutSwitch(tabId, origin, clicked))) return;
    await show(tabId, 'on');
}

/**
 * "Use this computer instead", in the popup of a tab where Tencil Cloud alone is on: the
 * user has, or just started, a daemon. Tencil Cloud's overlay comes off and the page is
 * loaded as a click with a daemon does it, with Tencil Cloud a switch away. Nothing that
 * is kept about the site for Tencil Cloud is forgotten.
 */
async function toDaemon(tabId: number, record: TabRecord): Promise<LocalAnswer> {
    // Beside a daemon the page is on this computer already.
    if (record.mode !== 'cloud') return 'ok';
    if (!(await daemonRunning())) return 'no-daemon';
    const { origin } = record;
    try {
        await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: unload });
        await toRelay(tabId, { type: 'relay.close' });
        await leaveTab(tabId);
        if (!(await origins(CLOUD_KEY)).includes(origin)) await rememberLocal(origin);
        await loadLocal(tabId, origin, true);
        return 'ok';
    } catch (error) {
        console.warn('Tencil could not load into this page', error);
        // Tencil Cloud's overlay may be gone by now: the badge says what is left.
        if (!(await tabOf(tabId))) await show(tabId, 'off');
        return 'failed';
    }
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
    if (await offersSwitch(tabId)) return false;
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
 * asked for it just now, so a setup that follows may open the popup.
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

/**
 * Only GitHub (to install the App) and Tencil Cloud itself open from the popup. `github`:
 * the tab that went to GitHub.
 */
async function openTab(url: unknown): Promise<{ ok: boolean; github?: number }> {
    const origin = typeof url === 'string' ? originOf(url) : undefined;
    if (origin !== 'https://github.com' && origin !== originOf(CLOUD_URL)) return { ok: false };
    const tab = await chrome.tabs.create({ url: url as string });
    return { ok: true, ...(origin === 'https://github.com' && { github: tab?.id }) };
}

/** Where GitHub sends the user once the App is installed, or what it reaches was changed. */
const INSTALLED_PATHS = ['/github/callback', '/github/installed'];

function isInstalledPage(url: string | undefined): boolean {
    try {
        const { origin, pathname } = new URL(url ?? '');
        return origin === originOf(CLOUD_URL) && INSTALLED_PATHS.includes(pathname);
    } catch {
        return false;
    }
}

/**
 * A tab finished loading the page GitHub sends the user back to. If the popup's install
 * link opened that tab, the relay of the site it was opened from asks for its repositories
 * again, and says so when there is news (`cloud.installed`). Chrome tells the address of a
 * tab on Tencil Cloud's own host, which is all that is read: never the page.
 */
async function installLanded(tabId: number, url: string | undefined): Promise<void> {
    if (!isInstalledPage(url)) return;
    const site = Object.entries(await tabs()).find(([, record]) => record.installTab === tabId);
    if (!site) return;
    await toRelay(Number(site[0]), { type: 'relay.act', action: { kind: 'installed' } });
}

/** The tab the user is looking at: the one in front, in the window that has the focus. */
async function inFront(tab: chrome.tabs.Tab | undefined): Promise<boolean> {
    if (!tab?.active) return false;
    const window = await chrome.windows.get(tab.windowId).catch(() => undefined);
    return window?.focused === true;
}

/**
 * The repositories of a site changed after its popup sent the user to GitHub: back to the
 * site, with the popup open on the new list, and nothing to press. The tab GitHub was in
 * closes while it still shows the page that only says to go back. Once per install link:
 * without one, a relay's word moves no tab. Only while the user is still in one of the
 * two tabs: the news can come long after they left for something else.
 */
async function backFromInstall(tabId: number): Promise<void> {
    const installTab = await inTurn(async () => {
        const record = await tabOf(tabId);
        if (!hasRelay(record) || record.installTab === undefined) return undefined;
        await setTab(tabId, { ...record, installTab: undefined });
        return record.installTab;
    });
    if (installTab === undefined) return;
    const site = await chrome.tabs.get(tabId).catch(() => undefined);
    const left = await chrome.tabs.get(installTab).catch(() => undefined);
    // The user went on to something else meanwhile, another window or another app
    // included: nothing is pulled to the front, and the list waits under the toolbar button.
    if (!site || !((await inFront(site)) || (await inFront(left)))) return;
    await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
    await chrome.windows.update(site.windowId, { focused: true }).catch(() => undefined);
    if (isInstalledPage(left?.url)) await chrome.tabs.remove(installTab).catch(() => undefined);
    if ((await openPopup(tabId, true)) === 'unfocused') void openPopupSoon(tabId);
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
 * The popups that are open, by the tab they are for. In memory, as their ports are: a
 * popup that outlives this worker connects to the next one (`setup.ts`).
 */
const popups = new Map<number, Set<chrome.runtime.Port>>();
/** Popups that were told to close: their going is not the user's doing. */
const dismissed = new WeakSet<chrome.runtime.Port>();

/**
 * The tab a popup is for: the one in its own address, which only `arm` writes. No web page
 * can be at that address, and a popup has no tab of its own to go by.
 */
function popupTab(sender: chrome.runtime.MessageSender | undefined): number | undefined {
    if (sender?.id !== chrome.runtime.id || !sender.url?.startsWith(`${SETUP_URL}?`)) {
        return undefined;
    }
    const tab = new URL(sender.url).searchParams.get('tab');
    return tab && /^\d+$/.test(tab) ? Number(tab) : undefined;
}

function toPopups(tabId: number, update: PopupUpdate): void {
    for (const port of popups.get(tabId) ?? []) {
        if ('closed' in update || !update.view) dismissed.add(port);
        try {
            port.postMessage(update);
        } catch {
            // Closed a moment ago: its `onDisconnect` takes it off the list.
        }
    }
}

/**
 * Opens the popup of a tab under the toolbar button: never a second. Chrome opens it only
 * in the tab in front, of the window that has the focus. Anywhere else it waits under the
 * button, and the next click there opens it (`waits`). `unfocused`: Chrome refused, as it
 * does for a window that has not got the focus (back) yet.
 * `user`: a click on the toolbar button. Otherwise a page asked (the overlay's buttons
 * live in the page's world, so the page can press them): now and then, not in a stream.
 */
async function openPopup(tabId: number, user: boolean): Promise<'open' | 'waits' | 'unfocused'> {
    const allowed = await inTurn(async () => {
        const record = await tabOf(tabId);
        if (!hasRelay(record)) return false;
        const now = Date.now();
        if (!user && now - (record.askedAt ?? Number.NEGATIVE_INFINITY) < POPUP_GAP_MS) {
            return false;
        }
        await setTab(tabId, { ...record, clickedAt: undefined, ...(!user && { askedAt: now }) });
        return true;
    });
    if (!allowed) return 'waits';
    if (popups.get(tabId)?.size) return 'open';
    await arm(tabId, true);
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    // Not in Chrome before 127: there it waits for the click.
    if (!tab?.active || !chrome.action.openPopup) return 'waits';
    return chrome.action.openPopup({ windowId: tab.windowId }).then(
        () => 'open' as const,
        () => 'unfocused' as const,
    );
}

/**
 * Once more, for a moment: after a sign-in, whose window had the focus, the browser's own
 * window takes that long to have it back. Nobody waits for this.
 */
async function openPopupSoon(tabId: number): Promise<void> {
    for (let tries = 0; tries < REOPEN_TRIES; tries++) {
        await new Promise(resolve => setTimeout(resolve, REOPEN_GAP_MS));
        if ((await openPopup(tabId, true)) !== 'unfocused') return;
    }
}

/**
 * The tab left its page, or is gone: its popup goes with it, and Tencil is off there.
 * `stale`: only if the tab still has that record, not one a click made meanwhile.
 */
function leaveTab(tabId: number, stale?: TabRecord): Promise<void> {
    return inTurn(async () => {
        const record = await tabOf(tabId);
        if (!record || (stale && record.documentId !== stale.documentId)) return;
        await forget(tabId);
    });
}

/** Call in turn (`inTurn`). A popup that is open closes, and none waits under the button. */
async function forget(tabId: number): Promise<void> {
    await setTab(tabId, undefined);
    toPopups(tabId, { closed: true });
    await arm(tabId, false);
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
        if (record) await forget(tabId);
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
 * page that swallows the overlay's goodbye still loses its socket and the popup.
 */
async function turnOff(tabId: number, origin: string): Promise<void> {
    const record = await tabOf(tabId);
    // The overlay first, while a script still goes into the page: a tab nobody clicked the
    // toolbar button in is reached only through the access `forgetCloud` hands back. Where
    // none goes in anymore, the relay tells the overlay that is left that its socket closed.
    // An overlay of the page's own stays where it is: only the relay's mark goes.
    await chrome.scripting
        .executeScript({
            target: { tabId },
            world: 'MAIN',
            func: record?.own ? unmarkCloud : unload,
        })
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
        // The click's own setup, if this is it. Whatever comes later is never the click's.
        // Beside a daemon nothing else is kept, and the badge stays the daemon's `ON`: a
        // click there turns Tencil off, as it always did, and the overlay says what waits.
        if (current.side) {
            if (current.clickedAt !== undefined) {
                await setTab(tabId, { ...current, clickedAt: undefined });
            }
            return current;
        }
        await setTab(tabId, { ...current, setup, clickedAt: undefined });
        // In the same turn: a relay that is turned off says a last word (nothing to show),
        // and a tab that is forgotten meanwhile must not get its badge and popup back.
        await show(tabId, setup ? 'cloud-setup' : 'cloud');
        return current;
    });
    if (!record) return;
    // A popup that is open draws it, or closes when there is nothing left to show.
    if (popups.get(tabId)?.size) {
        return toPopups(tabId, { view, seq: Number(message.seq) || 0, setup });
    }
    if (!view) {
        // Beside a daemon, a popup the overlay asked for and nobody opened waits no longer:
        // the button is the daemon's again.
        if (record.side) await arm(tabId, false);
        return;
    }
    // A site that needs setup after a page load never opens the popup by itself: the
    // badge says so and waits for a click. Only the click that turned Tencil on does, and
    // a sign-in that was started in the popup. Beside a daemon that click was for the
    // daemon: the popup opens when the overlay asks.
    const clicked = record.clickedAt !== undefined && Date.now() - record.clickedAt < CLICK_MS;
    if (setup && clicked && (await openPopup(tabId, true)) === 'unfocused') {
        void openPopupSoon(tabId);
    }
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
        case 'cloud.open': {
            const { ok, github } = await openTab(message.url);
            // To GitHub, for the App: the tab is kept, to come back from by itself.
            if (github !== undefined && (await isCurrent(tabId, sender))) {
                await inTurn(async () => {
                    const current = await tabOf(tabId);
                    if (hasRelay(current)) await setTab(tabId, { ...current, installTab: github });
                });
            }
            return { ok };
        }
        case 'cloud.installed':
            if (await isCurrent(tabId, sender)) await backFromInstall(tabId);
            return { ok: true };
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
            if (await isCurrent(tabId, sender)) await openPopup(tabId, false);
            return { ok: true };
    }
    return undefined;
}

/**
 * What the user did in a popup. Signing in, signing out and turning Tencil off happen
 * here, on that click: the relay runs inside the page's process and is not asked.
 */
async function answerPopup(
    message: Partial<PopupRequest>,
    sender: chrome.runtime.MessageSender,
): Promise<unknown> {
    const tabId = popupTab(sender);
    if (tabId === undefined) return undefined;
    const record = await inTurn(() => tabOf(tabId));
    if (!hasRelay(record)) {
        // Nothing to open here anymore: the next click is a plain one again.
        await arm(tabId, false);
        return { closed: true } satisfies PopupHello;
    }
    if (message.type === 'setup.hello') {
        const read = async () =>
            (await toRelay(tabId, { type: 'relay.view' })) as Shown | undefined;
        let shown = await read();
        // Nothing waits for the user: a linked site shows what it is linked to.
        if (shown && !shown.view) {
            await toRelay(tabId, { type: 'relay.act', action: { kind: 'open' } });
            shown = await read();
        }
        if (!shown) return { closed: true } satisfies PopupHello;
        // The site is the tab's, as the browser gave it when Tencil was turned on there.
        return {
            origin: record.origin,
            beside: record.side === true,
            ...shown,
        } satisfies PopupHello;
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
            // The sign-in's window took the focus, which closed the popup. As after the
            // click that turned Tencil Cloud on, what the relay shows next (the
            // repositories, or why it failed) opens it again: never the sign-in button
            // once more while Tencil Cloud is still being asked.
            await inTurn(async () => {
                const current = await tabOf(tabId);
                if (hasRelay(current)) await setTab(tabId, { ...current, clickedAt: Date.now() });
            });
            await tell({ kind: 'signed-in', ...answer });
            break;
        }
        case 'sign-in-lost':
            // The worker that held the sign-in was stopped. This one knows nothing of it.
            await tell({ kind: 'signed-in', ok: false });
            break;
        case 'local':
            // The service worker's own, like turning off: the relay is not asked.
            return { local: await toDaemon(tabId, record) };
        case 'cloud':
            await openTab(CLOUD_URL);
            break;
        case 'sign-out': {
            await signOut();
            // Every tab Tencil Cloud is on in, not this popup's alone, and those it is on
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

// The tokens are for the service worker and the popup. A content script runs in a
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
        // Tencil Cloud alone: the click is for its popup, never for turning Tencil off.
        // Chrome opens it by itself once it is under the button, so this is a click that
        // came before that. The popup has "Turn off Tencil for this site".
        if (record?.mode === 'cloud') return void (await openPopup(tabId, true));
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
    if (change.status === 'complete') await installLanded(tabId, tab.url).catch(() => undefined);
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

// A popup opened. It hears what its tab's relay shows from here on.
chrome.runtime.onConnect.addListener(port => {
    const tabId = popupTab(port.sender);
    // Anything else is left unheard, and not hung up on: a popup takes that for a service
    // worker that was stopped, and connects again.
    if (port.name !== 'setup' || tabId === undefined) return;
    const open = popups.get(tabId) ?? new Set();
    popups.set(tabId, open.add(port));
    port.onDisconnect.addListener(() => {
        open.delete(port);
        if (open.size > 0) return;
        popups.delete(tabId);
        if (dismissed.has(port)) return;
        // The user closed it: the tab's relay hears it, and may call a change off.
        void toRelay(tabId, { type: 'relay.act', action: { kind: 'close' } });
    });
    // Beside a daemon the button stays the daemon's: this popup is open, and the next
    // click turns Tencil off, as it always did.
    void tabOf(tabId).then(record => (record?.side ? arm(tabId, false) : undefined));
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    // Only our own code: never another extension or a page.
    if (sender.id !== chrome.runtime.id) return;
    // The popup is a page of ours, with no tab. What it may ask, a relay may not, and the
    // other way round.
    const answer = sender.url?.startsWith(SETUP_URL)
        ? answerPopup(message, sender)
        : sender.tab?.id !== undefined && sender.frameId === 0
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
