import { accessToken, signIn, signOut } from './auth.ts';
import { CLOUD_URL, type Discovery, discover } from './cloud.ts';
import { isLoopback, originOf } from './origins.ts';
import { isLoaded, loadScript, markRelay, unload } from './page.ts';

const DAEMON_URL = 'http://localhost:4747';
const ENABLED_KEY = 'enabledOrigins';
/** Deployed sites linked on Tencil Cloud that we may load into again on our own. */
const CLOUD_KEY = 'cloudOrigins';
/** Linked sites Chrome was asked access to, until the user allows it (`storage.session`). */
const PENDING_KEY = 'cloudPendingOrigins';

type TabState = 'on' | 'cloud' | 'off' | 'no-daemon' | 'cloud-error' | 'cloud-outdated';

const titles: Record<TabState, string> = {
    on: 'Tencil is on for this site. Click to turn it off.',
    cloud: 'Tencil Cloud is on for this site. Click to turn it off.',
    off: 'Turn on Tencil for this site',
    'no-daemon': "Tencil isn't running. Start it with `tencil start`, then click again.",
    'cloud-error': "Can't reach Tencil Cloud. Click to try again.",
    'cloud-outdated': 'Update the Tencil extension to use Tencil Cloud.',
};

const badges: Record<TabState, { text: string; color: string }> = {
    on: { text: 'ON', color: '#1a1a1a' },
    cloud: { text: 'ON', color: '#3b8dff' },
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

async function loadLocal(tabId: number): Promise<void> {
    const target = { tabId };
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
    await show(tabId, 'on');
}

async function inject(tabId: number): Promise<void> {
    if (!(await daemonRunning())) return show(tabId, 'no-daemon');
    await loadLocal(tabId);
}

/**
 * No daemon: Tencil Cloud, if it takes the extension. The relay goes in first, in the
 * extension's own world, where it holds the socket, the sign-in and the token. The
 * overlay is the bundled one, because the store allows no code from elsewhere.
 */
async function loadCloud(tabId: number): Promise<Discovery['state']> {
    const { state } = await discover();
    if (state !== 'ok') {
        await show(tabId, refusals[state]);
        return state;
    }
    const target = { tabId };
    await chrome.scripting.executeScript({ target, world: 'ISOLATED', files: ['relay.js'] });
    await chrome.scripting.executeScript({ target, world: 'MAIN', func: markRelay });
    await chrome.scripting.executeScript({ target, world: 'MAIN', files: ['overlay.js'] });
    await show(tabId, 'cloud');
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
 * A site was linked on Tencil Cloud: load into it again on our own from now on, once
 * Chrome lets us. Sites on this computer are the daemon's, so they load on a click only.
 */
async function rememberCloud(tabId: number | undefined, origin: string): Promise<void> {
    if (isLoopback(origin)) return;
    const pattern = `${origin}/*`;
    if (await chrome.permissions.contains({ origins: [pattern] })) {
        return setOrigin(CLOUD_KEY, origin, true);
    }
    // Chrome then offers "Allow" in its extensions menu. Without it: on a click only.
    if (tabId === undefined || !chrome.permissions.addHostAccessRequest) return;
    await setOrigin(PENDING_KEY, origin, true, chrome.storage.session);
    await chrome.permissions.addHostAccessRequest({ tabId, pattern });
}

/** Only GitHub (to install the App) and Tencil Cloud itself open from the panel. */
async function openTab(url: unknown): Promise<boolean> {
    const origin = typeof url === 'string' ? originOf(url) : undefined;
    if (origin !== 'https://github.com' && origin !== originOf(CLOUD_URL)) return false;
    await chrome.tabs.create({ url: url as string });
    return true;
}

/** What the relay asks for. It never keeps a token: it asks before every `hello`. */
async function answer(
    message: { type?: unknown; url?: unknown; origin?: unknown },
    sender: chrome.runtime.MessageSender,
): Promise<unknown> {
    switch (message?.type) {
        case 'cloud.config': {
            const found = await discover();
            return found.state === 'ok'
                ? { runnerUrl: found.config.runnerUrl }
                : { error: titles[refusals[found.state]] };
        }
        case 'cloud.token':
            return { token: await accessToken() };
        case 'cloud.sign-in':
            return signIn();
        case 'cloud.sign-out':
            await signOut();
            return { ok: true };
        case 'cloud.open':
            return { ok: await openTab(message.url) };
        case 'cloud.linked':
            // The page the relay runs in, not whatever origin it names.
            if (message.origin === originOf(sender.url ?? '')) {
                await rememberCloud(sender.tab?.id, message.origin as string);
            }
            return { ok: true };
    }
    return undefined;
}

chrome.action.onClicked.addListener(async tab => {
    const origin = tab.url ? originOf(tab.url) : undefined;
    if (tab.id === undefined || !origin) return;
    const tabId = tab.id;
    try {
        const enabled = (await origins(ENABLED_KEY)).includes(origin);
        const cloud = (await origins(CLOUD_KEY)).includes(origin);
        const [loaded] = await chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN',
            func: isLoaded,
        });
        if (enabled || cloud || loaded?.result) {
            await setOrigin(ENABLED_KEY, origin, false);
            await forgetCloud(origin);
            await chrome.scripting.executeScript({
                target: { tabId },
                world: 'MAIN',
                func: unload,
            });
            return await show(tabId, 'off');
        }
        if (await daemonRunning()) {
            await rememberLocal(origin);
            return await loadLocal(tabId);
        }
        // Tencil Cloud switched off is today's "no daemon", the remembered site included.
        if ((await loadCloud(tabId)) === 'off') await rememberLocal(origin);
    } catch (error) {
        console.warn('Tencil could not load into this page', error);
        await show(tabId, 'off');
    }
});

chrome.tabs.onUpdated.addListener(async (tabId, change, tab) => {
    // A new page starts without the overlay; the badge has to say so too.
    if (change.status === 'loading') return show(tabId, 'off');
    if (change.status !== 'complete' || !tab.url) return;
    const origin = originOf(tab.url);
    if (!origin) return;
    try {
        // A remembered local site waits for its daemon: it never falls back to the cloud.
        if ((await origins(ENABLED_KEY)).includes(origin)) return await inject(tabId);
        if (
            (await origins(CLOUD_KEY)).includes(origin) &&
            (await chrome.permissions.contains({ origins: [`${origin}/*`] }))
        ) {
            await loadCloud(tabId);
        }
    } catch (error) {
        console.warn('Tencil could not load into this page', error);
    }
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    // Only our own relay, in a tab: never another extension or a page.
    if (sender.id !== chrome.runtime.id || !sender.tab) return;
    answer(message, sender).then(respond, () => respond(undefined));
    return true;
});

// The user allowed a linked site in Chrome's extensions menu.
chrome.permissions.onAdded.addListener(async added => {
    const pending = await origins(PENDING_KEY, chrome.storage.session);
    for (const origin of pending) {
        if (!added.origins?.includes(`${origin}/*`)) continue;
        await setOrigin(CLOUD_KEY, origin, true);
        await setOrigin(PENDING_KEY, origin, false, chrome.storage.session);
    }
});

// Tencil Cloud registers one redirect URI per build of the extension: this one.
console.info(`Tencil Cloud signs in through ${chrome.identity.getRedirectURL()}`);
