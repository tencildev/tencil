import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    type BrowserContext,
    test as base,
    type CDPSession,
    chromium,
    expect,
    type Page,
    type Worker,
} from '@playwright/test';
import { FakeT3Server } from '@tencildev/testing';
import {
    CERTIFICATE,
    CLOUD_PORT,
    DAEMON_PORT,
    DEPLOYED_HOST,
    DEV_PORT,
    EXTENSION,
    OPEN_PORT,
    SECURE_PORT,
    SITE_PORT,
    T3_PORT,
} from './build.ts';
import { type FakeCloud, startFakeCloud, startSite } from './fake-cloud.ts';

export const LOCAL_SITE = `http://localhost:${SITE_PORT}`;
/** A dev server on this computer: nothing keeps the daemon's overlay from connecting. */
export const DEV_SITE = `http://localhost:${DEV_PORT}`;
export const DEPLOYED_SITE = `https://${DEPLOYED_HOST}:${SECURE_PORT}`;
/** A deployed site whose policy lets the daemon's overlay connect, as most sites do. */
export const OPEN_SITE = `https://${DEPLOYED_HOST}:${OPEN_PORT}`;
/** The deployed site without TLS: anyone on the network could be "the page" there. */
export const PLAIN_SITE = `http://${DEPLOYED_HOST}:${SITE_PORT}`;

const repository = realpathSync.native(fileURLToPath(new URL('../../..', import.meta.url)));

/**
 * The real daemon from the built CLI, on a port of these tests' own, with its settings
 * and pins in a folder that is thrown away and a fake T3 Code as its agent. It finds the
 * dev site's project from the port that site listens on, as on a developer's machine.
 */
async function startDaemon(): Promise<{ close(): Promise<void> }> {
    const home = mkdtempSync(join(tmpdir(), 'tencil-extension-e2e-'));
    const t3 = await FakeT3Server.start({
        port: T3_PORT,
        protocol: 2,
        token: 'test-token',
        projects: [{ id: 'tencil', title: 'tencil', workspaceRoot: repository }],
        reply: () => 'Updated it.',
    });
    const daemon: ChildProcess = spawn(
        'node',
        [`${repository}/packages/tencil/dist/cli.mjs`, 'daemon', '--port', String(DAEMON_PORT)],
        {
            env: {
                ...process.env,
                TENCIL_T3_URL: t3.url,
                TENCIL_T3_TOKEN: 'test-token',
                XDG_CONFIG_HOME: home,
                T3CODE_HOME: join(home, 't3'),
                // No update check leaves this machine.
                TENCIL_REGISTRY_URL: 'http://127.0.0.1:9',
                CI: '',
            },
            stdio: 'ignore',
        },
    );
    const gone = new Promise<void>(resolve => daemon.once('exit', () => resolve()));
    await expect
        .poll(
            () =>
                fetch(`http://127.0.0.1:${DAEMON_PORT}/health`).then(
                    answer => answer.ok,
                    () => false,
                ),
            { message: 'the daemon of these tests answers', timeout: 15_000 },
        )
        .toBe(true);
    return {
        async close() {
            daemon.kill();
            await gone;
            await t3.close();
        },
    };
}

/**
 * A Chromium with the built extension in it, a fake Tencil Cloud and a site without
 * Tencil. A developer's own daemon may run on this machine, and with it the extension
 * never gets to the cloud: this browser alone is told there is nothing on its port.
 * With `daemon` it is told that a daemon of these tests' own is there.
 */
export const test = base.extend<{
    cloud: FakeCloud;
    context: BrowserContext;
    worker: Worker;
    daemon: boolean;
}>({
    daemon: [false, { option: true }],
    // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from the pattern.
    cloud: async ({}, use) => {
        const cloud = await startFakeCloud(CLOUD_PORT);
        const tls = {
            key: readFileSync(`${CERTIFICATE}/key.pem`),
            cert: readFileSync(`${CERTIFICATE}/cert.pem`),
        };
        const sites = await Promise.all([
            startSite(SITE_PORT),
            startSite(DEV_PORT, undefined, true),
            startSite(SECURE_PORT, tls),
            startSite(OPEN_PORT, tls, true),
        ]);
        await use(cloud);
        await Promise.all([cloud.close(), ...sites.map(site => site.close())]);
    },
    context: async ({ cloud: _, daemon }, use) => {
        const running = daemon ? await startDaemon() : undefined;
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
                    `MAP localhost:4747 127.0.0.1:${running ? DAEMON_PORT : 9}`,
                    `MAP ${DEPLOYED_HOST} 127.0.0.1`,
                    'MAP github.com 127.0.0.1:9',
                ].join(', ')}`,
            ],
        });
        await use(context);
        await context.close();
        await running?.close();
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
