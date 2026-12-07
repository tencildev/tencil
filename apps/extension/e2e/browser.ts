import { readFileSync } from 'node:fs';
import {
    type BrowserContext,
    test as base,
    type CDPSession,
    chromium,
    expect,
    type Page,
    type Worker,
} from '@playwright/test';
import {
    CERTIFICATE,
    CLOUD_PORT,
    DEPLOYED_HOST,
    EXTENSION,
    SECURE_PORT,
    SITE_PORT,
} from './build.ts';
import { type FakeCloud, startFakeCloud, startSite } from './fake-cloud.ts';

export const LOCAL_SITE = `http://localhost:${SITE_PORT}`;
export const DEPLOYED_SITE = `https://${DEPLOYED_HOST}:${SECURE_PORT}`;
/** The deployed site without TLS: anyone on the network could be "the page" there. */
export const PLAIN_SITE = `http://${DEPLOYED_HOST}:${SITE_PORT}`;

/**
 * A Chromium with the built extension in it, a fake Tencil Cloud and a site without
 * Tencil. A developer's own daemon may run on this machine, and with it the extension
 * never gets to the cloud: this browser alone is told there is nothing on its port.
 */
export const test = base.extend<{ cloud: FakeCloud; context: BrowserContext; worker: Worker }>({
    // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from the pattern.
    cloud: async ({}, use) => {
        const cloud = await startFakeCloud(CLOUD_PORT);
        const sites = await Promise.all([
            startSite(SITE_PORT),
            startSite(SECURE_PORT, {
                key: readFileSync(`${CERTIFICATE}/key.pem`),
                cert: readFileSync(`${CERTIFICATE}/cert.pem`),
            }),
        ]);
        await use(cloud);
        await Promise.all([cloud.close(), ...sites.map(site => site.close())]);
    },
    context: async ({ cloud: _ }, use) => {
        const context = await chromium.launchPersistentContext('', {
            // The headless shell doesn't load extensions; the full browser does.
            channel: 'chromium',
            ignoreHTTPSErrors: true,
            // Windows as big as the extension makes them, the setup window above all.
            viewport: null,
            args: [
                `--disable-extensions-except=${EXTENSION}`,
                `--load-extension=${EXTENSION}`,
                // Nothing leaves this machine either: GitHub, where the install link goes.
                `--host-resolver-rules=${[
                    'MAP localhost:4747 127.0.0.1:9',
                    `MAP ${DEPLOYED_HOST} 127.0.0.1`,
                    'MAP github.com 127.0.0.1:9',
                ].join(', ')}`,
            ],
        });
        await use(context);
        await context.close();
    },
    worker: async ({ context }, use) => {
        await use(context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker')));
    },
    page: async ({ context }, use) => {
        await use(context.pages()[0] ?? (await context.newPage()));
    },
});

/**
 * A click on the extension's toolbar button, for the tab `page` is in. Not "the tab in
 * front": once a setup window is open, that is the window.
 */
export async function clickTencil(worker: Worker, page: Page): Promise<void> {
    await worker.evaluate(async url => {
        const find = async () => (await chrome.tabs.query({})).find(tab => tab.url === url);
        let tab = await find();
        // A faked click gets here faster than the news that the page finished loading.
        while (tab?.status !== 'complete') {
            await new Promise(resolve => setTimeout(resolve, 20));
            tab = await find();
        }
        // Not in the types: how Chrome itself fires the event.
        (chrome.action.onClicked as unknown as { dispatch(tab: unknown): void }).dispatch(tab);
    }, page.url());
}

export async function badge(
    worker: Worker,
    page: Page,
): Promise<{ text: string; title: string; color: string }> {
    return worker.evaluate(async url => {
        const tabId = (await chrome.tabs.query({})).find(tab => tab.url === url)?.id;
        const [red, green, blue] = await chrome.action.getBadgeBackgroundColor({ tabId });
        return {
            text: await chrome.action.getBadgeText({ tabId }),
            title: await chrome.action.getTitle({ tabId }),
            color: `rgb(${red}, ${green}, ${blue})`,
        };
    }, page.url());
}

/** The setup windows that are open: pages of the extension's own, each in its own window. */
export function setupWindows(context: BrowserContext): Page[] {
    return context.pages().filter(page => page.url().includes('/setup.html'));
}

/** The one setup window, once it is there. */
export async function setupWindow(context: BrowserContext): Promise<Page> {
    await expect.poll(() => setupWindows(context).length, 'one setup window').toBe(1);
    const [setup] = setupWindows(context);
    await setup?.waitForLoadState();
    return setup as Page;
}

const sessions = new WeakMap<Page, Promise<CDPSession>>();

/**
 * Runs `expression` as a script of the page would: without the user gesture Playwright's
 * own `evaluate` comes with, which the relay takes for a click of the user's.
 */
export async function asPageScript(page: Page, expression: string): Promise<unknown> {
    if (!sessions.has(page)) sessions.set(page, page.context().newCDPSession(page));
    const session = await sessions.get(page);
    const answer = await session?.send('Runtime.evaluate', {
        expression,
        userGesture: false,
        returnByValue: true,
    });
    return answer?.result.value;
}

/** Waits until the page's last real click or key press has worn off (about 5 seconds). */
export async function untouched(page: Page): Promise<void> {
    await expect
        .poll(() => asPageScript(page, 'navigator.userActivation.isActive'), { timeout: 10_000 })
        .toBe(false);
}

export { expect };
