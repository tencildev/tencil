import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    type BrowserContext,
    test as base,
    type CDPSession,
    chromium,
    expect,
    type Locator,
    type Page,
    type Worker,
} from '@playwright/test';
import { FakeT3Server } from '@tencildev/testing';
import { noRealAgents, takeRefusals } from '@tencildev/testing/no-real-agents';
import { CERTIFICATE, DEPLOYED_HOST, EXTENSION } from './build.ts';
import { type FakeCloud, startFakeCloud, startSite } from './fake-cloud.ts';
import {
    CLOUD_PORT,
    DAEMON_PORT,
    DEV_PORT,
    OPEN_PORT,
    SECURE_PORT,
    SITE_PORT,
    T3_PORT,
} from './ports.ts';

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
 * No other agent can start, and closing it fails the test if one was asked to.
 */
export async function startDaemon(): Promise<{ close(): Promise<void> }> {
    const home = mkdtempSync(join(tmpdir(), 'tencil-extension-e2e-'));
    const refusals = join(home, 'refused-agents.log');
    const t3 = await FakeT3Server.start({
        port: T3_PORT,
        protocol: 2,
        token: 'test-token',
        // With one, the daemon downloads that version's `t3` to pair with it.
        serverVersion: '',
        projects: [{ id: 'tencil', title: 'tencil', workspaceRoot: repository }],
        reply: () => 'Updated it.',
    });
    const daemon: ChildProcess = spawn(
        'node',
        [
            `${repository}/packages/tencil/dist/cli.mjs`,
            'daemon',
            '--port',
            String(DAEMON_PORT),
            '--provider',
            't3code',
        ],
        {
            env: {
                ...process.env,
                ...noRealAgents(refusals),
                TENCIL_T3_URL: t3.url,
                TENCIL_T3_TOKEN: 'test-token',
                XDG_CONFIG_HOME: home,
                T3CODE_HOME: join(home, 't3'),
                // No update check leaves this machine.
                TENCIL_REGISTRY_URL: 'http://127.0.0.1:9',
                CI: '',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        },
    );
    let output = '';
    for (const stream of [daemon.stdout, daemon.stderr]) {
        stream?.setEncoding('utf8').on('data', (text: string) => {
            output += text;
        });
    }
    let stopped = false;
    // Not `exit`: that one can come before the last of the output.
    const gone = new Promise<void>(resolve =>
        daemon.once('close', () => {
            stopped = true;
            resolve();
        }),
    );
    const answered = await expect
        .poll(
            () =>
                stopped ||
                fetch(`http://127.0.0.1:${DAEMON_PORT}/health`, {
                    // Whatever else holds the port may never answer.
                    signal: AbortSignal.timeout(1000),
                }).then(
                    answer => answer.ok,
                    () => false,
                ),
            { timeout: 15_000 },
        )
        .toBe(true)
        .then(
            () => !stopped,
            () => false,
        );
    if (!answered) {
        const what = stopped ? 'stopped before it answered' : 'did not answer within 15 seconds';
        daemon.kill();
        await gone;
        // Its port too, or a retry can't start.
        await t3.close();
        throw new Error(`The daemon of these tests ${what}. Its output:\n${output || '(none)'}`);
    }
    return {
        async close() {
            daemon.kill();
            await gone;
            await t3.close();
            // Soft: a test that closes it after a failure keeps that failure too.
            expect.soft(takeRefusals(refusals)).toEqual([]);
        },
    };
}

/**
 * A Chromium with the built extension in it, a fake Tencil Cloud and a site without
 * Tencil. A developer's own daemon may run on this machine, and with it the extension
 * never gets to the cloud: this browser alone is told there is nothing on its port.
 * With `daemon` it is told that a daemon of these tests' own is there. `later`: where that
 * one will be, once the test starts it (`startDaemon`); until then nothing answers there.
 */
export const test = base.extend<{
    cloud: FakeCloud;
    context: BrowserContext;
    worker: Worker;
    daemon: boolean | 'later';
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
        const running = daemon === true ? await startDaemon() : undefined;
        const context = await chromium.launchPersistentContext('', {
            // The headless shell doesn't load extensions; the full browser does.
            channel: 'chromium',
            ignoreHTTPSErrors: true,
            // Windows as big as they are made, the stand-in for the popup above all.
            viewport: null,
            args: [
                `--disable-extensions-except=${EXTENSION}`,
                `--load-extension=${EXTENSION}`,
                // Nothing leaves this machine either: GitHub, where the install link goes.
                `--host-resolver-rules=${[
                    `MAP localhost:4747 127.0.0.1:${daemon ? DAEMON_PORT : 9}`,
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
 * A click on the extension's toolbar button, for the tab `page` is in. Where a popup waits
 * under the button, Chrome opens it and tells the extension nothing: asked for here the
 * way the extension itself would. Anywhere else the extension hears the click.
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
        if (await chrome.action.getPopup({ tabId: tab.id })) {
            await chrome.tabs.update(tab.id as number, { active: true });
            await chrome.action.openPopup({ windowId: tab.windowId });
            return;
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

/**
 * Chrome's own popups under the toolbar button. Playwright does not see them as pages:
 * the extension is asked, and they are reached over the debugging protocol (`RealPopup`).
 */
export async function realPopups(context: BrowserContext): Promise<string[]> {
    const worker = context.serviceWorkers()[0] as Worker;
    return worker.evaluate(async () => {
        const open = await chrome.runtime.getContexts({
            contextTypes: ['POPUP' as chrome.runtime.ContextType],
        });
        return open.map(popup => popup.documentUrl ?? '');
    });
}

/** The pages that stand in for a popup, so Playwright can click in them (`popup`). */
function standIns(context: BrowserContext): Page[] {
    return context.pages().filter(page => page.url().includes('/setup.html'));
}

/** How many popups are open: Chrome's own, and the ones that stand in for them. */
export async function popups(context: BrowserContext): Promise<number> {
    return (await realPopups(context)).length + standIns(context).length;
}

/**
 * The popup, once Chrome has opened it under the toolbar button, as a page Playwright can
 * drive: the same page of the extension, for the same tab, in a window of its own. Chrome's
 * own popup is closed once that one is there, so the extension never hears that the user
 * closed it. Closing the stand-in is the user closing the popup.
 */
export async function popup(context: BrowserContext): Promise<Page> {
    await expect.poll(() => popups(context), 'one popup').toBe(1);
    if (standIns(context).length === 0) {
        const [url] = await realPopups(context);
        const worker = context.serviceWorkers()[0] as Worker;
        await worker.evaluate(
            address =>
                chrome.windows.create({ url: address, type: 'popup', width: 400, height: 600 }),
            url as string,
        );
        await expect.poll(() => standIns(context).length, 'its stand-in').toBe(1);
        await expect(standIns(context)[0]?.locator('.panel') as Locator).toBeVisible();
        await (await RealPopup.find(context)).close();
        await expect.poll(async () => (await realPopups(context)).length).toBe(0);
    }
    const [setup] = standIns(context);
    await setup?.waitForLoadState();
    return setup as Page;
}

/**
 * Chrome's own popup, over the debugging protocol: what Playwright has no page for. Enough
 * to see that the real thing works as its stand-in does, and to take a picture of it.
 */
export class RealPopup {
    private id = 0;
    private readonly waiting = new Map<number, (result: Record<string, unknown>) => void>();

    private constructor(
        private readonly session: CDPSession,
        private readonly targetId: string,
        private readonly sessionId: string,
    ) {
        session.on('Target.receivedMessageFromTarget', event => {
            if (event.sessionId !== sessionId) return;
            const message = JSON.parse(event.message) as {
                id?: number;
                result?: Record<string, unknown>;
            };
            if (message.id === undefined) return;
            this.waiting.get(message.id)?.(message.result ?? {});
            this.waiting.delete(message.id);
        });
    }

    /** The one popup that is open. */
    static async find(context: BrowserContext): Promise<RealPopup> {
        const page = context.pages().find(page => !page.url().includes('/setup.html')) as Page;
        const session = await context.newCDPSession(page);
        let targetId: string | undefined;
        await expect
            .poll(async () => {
                // The same page of the extension as its stand-ins, which Playwright knows.
                const known = await Promise.all(
                    standIns(context).map(async standIn => {
                        const own = await context.newCDPSession(standIn);
                        const { targetInfo } = await own.send('Target.getTargetInfo');
                        await own.detach();
                        return targetInfo.targetId;
                    }),
                );
                const { targetInfos } = await session.send('Target.getTargets');
                targetId = targetInfos.find(
                    target =>
                        target.type === 'page' &&
                        target.url.includes('/setup.html?tab=') &&
                        !known.includes(target.targetId),
                )?.targetId;
                return targetId;
            }, "Chrome's own popup")
            .toBeTruthy();
        const { sessionId } = await session.send('Target.attachToTarget', {
            targetId: targetId as string,
            flatten: false,
        });
        return new RealPopup(session, targetId as string, sessionId);
    }

    private send(method: string, params: object = {}): Promise<Record<string, unknown>> {
        const id = ++this.id;
        return new Promise(resolve => {
            this.waiting.set(id, resolve);
            void this.session.send('Target.sendMessageToTarget', {
                sessionId: this.sessionId,
                message: JSON.stringify({ id, method, params }),
            });
        });
    }

    /** Runs `expression` in the popup's page. */
    async evaluate<T>(expression: string): Promise<T> {
        const answer = await this.send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
            userGesture: true,
        });
        return (answer.result as { value: T }).value;
    }

    /** What the popup says, as a person reads it. */
    text(): Promise<string> {
        return this.evaluate('document.body.innerText');
    }

    /** A click on the button with this label, once it is there. */
    async press(label: string): Promise<void> {
        await expect
            .poll(
                () =>
                    this.evaluate<boolean>(
                        `(() => {
                            const button = [...document.querySelectorAll('button')].find(
                                button => button.textContent === ${JSON.stringify(label)},
                            );
                            button?.click();
                            return Boolean(button);
                        })()`,
                    ),
                `a "${label}" button in the popup`,
            )
            .toBe(true);
    }

    /** Its size, as Chrome made it for what is in it. */
    size(): Promise<{ width: number; height: number }> {
        return this.evaluate('({ width: innerWidth, height: innerHeight })');
    }

    async screenshot(path: string, scheme: 'light' | 'dark' = 'light'): Promise<void> {
        await this.send('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-color-scheme', value: scheme }],
        });
        const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(path, Buffer.from(data as string, 'base64'));
    }

    async close(): Promise<void> {
        await this.session.send('Target.closeTarget', { targetId: this.targetId });
    }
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
