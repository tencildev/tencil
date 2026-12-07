import {
    type BrowserContext,
    test as base,
    chromium,
    expect,
    type Page,
    type Worker,
} from '@playwright/test';
import { CLOUD_PORT, DEPLOYED_HOST, EXTENSION, SITE_PORT } from './build.ts';
import { type FakeCloud, startFakeCloud, startSite } from './fake-cloud.ts';

export const LOCAL_SITE = `http://localhost:${SITE_PORT}`;
export const DEPLOYED_SITE = `http://${DEPLOYED_HOST}:${SITE_PORT}`;

/**
 * A Chromium with the built extension in it, a fake Tencil Cloud and a site without
 * Tencil. A developer's own daemon may run on this machine, and with it the extension
 * never gets to the cloud: this browser alone is told there is nothing on its port.
 */
export const test = base.extend<{ cloud: FakeCloud; context: BrowserContext; worker: Worker }>({
    // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from the pattern.
    cloud: async ({}, use) => {
        const cloud = await startFakeCloud(CLOUD_PORT);
        const site = await startSite(SITE_PORT);
        await use(cloud);
        await Promise.all([cloud.close(), site.close()]);
    },
    context: async ({ cloud: _ }, use) => {
        const context = await chromium.launchPersistentContext('', {
            // The headless shell doesn't load extensions; the full browser does.
            channel: 'chromium',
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

/** A click on the extension's toolbar button, for the tab in front. */
export async function clickTencil(worker: Worker): Promise<void> {
    await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        // Not in the types: how Chrome itself fires the event.
        (chrome.action.onClicked as unknown as { dispatch(tab: unknown): void }).dispatch(tab);
    });
}

export async function badge(
    worker: Worker,
): Promise<{ text: string; title: string; color: string }> {
    return worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        const tabId = tab?.id;
        const [red, green, blue] = await chrome.action.getBadgeBackgroundColor({ tabId });
        return {
            text: await chrome.action.getBadgeText({ tabId }),
            title: await chrome.action.getTitle({ tabId }),
            color: `rgb(${red}, ${green}, ${blue})`,
        };
    });
}

interface DomNode {
    nodeId: number;
    nodeType: number;
    localName: string;
    nodeValue: string;
    attributes?: string[];
    children?: DomNode[];
    shadowRoots?: DomNode[];
}

/**
 * The relay's panel, for a test. Its shadow root is closed, so no script in the page and
 * no Playwright locator gets in: this reads it through the debugger, as DevTools does,
 * and uses the real mouse and keyboard, which is all the panel listens to.
 */
export function panelOf(page: Page) {
    const debug = page.context().newCDPSession(page);
    /** Names and messages are drawn from `data-text`, not written as text (see `panel.ts`). */
    const drawn = (node: DomNode): string | undefined => {
        const at = node.attributes?.indexOf('data-text') ?? -1;
        return at < 0 ? undefined : node.attributes?.[at + 1];
    };
    const text = (node: DomNode): string =>
        node.nodeType === 3
            ? node.nodeValue
            : (drawn(node) ?? (node.children ?? []).map(text).join(' '));
    const all = (node: DomNode): DomNode[] => [node, ...(node.children ?? []).flatMap(all)];

    async function nodes(): Promise<DomNode[]> {
        const { root } = await (await debug).send('DOM.getDocument', { depth: -1, pierce: true });
        const html = (root as DomNode).children?.find(node => node.localName === 'html');
        const host = html?.children?.find(node => node.localName === 'tencil-cloud-panel');
        return host?.shadowRoots?.flatMap(all) ?? [];
    }

    async function find(localName: string, label: string): Promise<DomNode> {
        let found: DomNode | undefined;
        await expect(async () => {
            // A row can carry tags after its name ("main default protected").
            found = (await nodes()).find(
                node =>
                    node.localName === localName &&
                    (`${text(node).trim()} `.startsWith(`${label} `) ||
                        node.attributes?.includes(label)),
            );
            expect(found, `a ${localName} "${label}" in the panel`).toBeDefined();
        }).toPass();
        return found as DomNode;
    }

    async function press(node: DomNode): Promise<void> {
        const session = await debug;
        await session.send('DOM.scrollIntoViewIfNeeded', { nodeId: node.nodeId });
        const { model } = await session.send('DOM.getBoxModel', { nodeId: node.nodeId });
        const [left, top, , , right, bottom] = model.content as number[];
        await page.mouse.click((left! + right!) / 2, (top! + bottom!) / 2);
    }

    return {
        /** Everything the panel says, or nothing while it's away. */
        async text(): Promise<string> {
            return (await nodes())
                .map(node => (node.nodeType === 3 ? node.nodeValue : (drawn(node) ?? '')).trim())
                .filter(Boolean)
                .join(' | ');
        },
        async click(label: string): Promise<void> {
            await press(await find('button', label));
        },
        async type(placeholder: string, value: string): Promise<void> {
            await press(await find('input', placeholder));
            await page.keyboard.type(value);
        },
        /** Clicks from a script, as a page would if it could reach the button. */
        async scriptedClick(label: string): Promise<void> {
            const session = await debug;
            const { nodeId } = await find('button', label);
            const { object } = await session.send('DOM.resolveNode', { nodeId });
            await session.send('Runtime.callFunctionOn', {
                objectId: object.objectId,
                functionDeclaration: 'function () { this.click(); }',
            });
        },
    };
}

export { expect };
