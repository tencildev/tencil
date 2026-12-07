import type { Page } from '@playwright/test';
import { badge, clickTencil, DEPLOYED_SITE, expect, LOCAL_SITE, panelOf, test } from './browser.ts';

/**
 * The built extension in a real Chromium, on a page without Tencil, against a fake
 * Tencil Cloud. Playwright's locators pierce the overlay's open shadow root, not the
 * panel's closed one (see `panelOf`).
 */
const overlay = (page: Page) => page.locator('tencil-overlay');
const status = (page: Page) => overlay(page).locator('.status-button');

/** Everything a script of the page can read: its messages, its storage and its DOM. */
const pageKnows = (page: Page) =>
    page.evaluate(() =>
        [
            ...(window as unknown as { overheard: string[] }).overheard,
            JSON.stringify(localStorage),
            JSON.stringify(sessionStorage),
            document.documentElement.outerHTML,
        ].join('\n'),
    );

/**
 * A closed shadow root hides its nodes, not its text: the browser's own search and
 * "select all" reach into it, and a page can call both.
 */
const pageFinds = (page: Page, word: string) =>
    page.evaluate(word => {
        const found = (window as unknown as { find(text: string): boolean }).find(word);
        document.execCommand('selectAll');
        const selected = String(getSelection());
        getSelection()?.removeAllRanges();
        return found || selected.includes(word);
    }, word);

/** From the click to a linked site: sign in, pick the repository, pick the branch. */
async function link(page: Page, repo: string, branch: string): Promise<void> {
    const panel = panelOf(page);
    await panel.click('Sign in with GitHub');
    await panel.click(repo);
    await panel.click(branch);
    await expect(overlay(page).locator('.status-dot.status-ok')).toBeVisible();
}

test("signs in and links a site from the panel, out of the page's reach", async ({
    page,
    worker,
    cloud,
}) => {
    await page.goto(LOCAL_SITE);
    await clickTencil(worker);
    const panel = panelOf(page);

    // No token yet: Tencil Cloud asks to sign in, and only the panel can.
    await expect.poll(panel.text).toContain('Sign in to Tencil Cloud');
    await expect.poll(panel.text).toContain('Sign in with GitHub to change this site');
    await expect(status(page)).toHaveAttribute('aria-label', /Set up Tencil Cloud/);
    expect(await badge(worker)).toEqual({
        text: 'ON',
        title: 'Tencil Cloud is on for this site. Click to turn it off.',
        color: 'rgb(59, 141, 255)',
    });

    // A click a script made is not the user's.
    await panel.scriptedClick('Sign in with GitHub');
    await page.waitForTimeout(300);
    expect(cloud.authorizations).toBe(0);

    await panel.click('Sign in with GitHub');
    await expect.poll(panel.text).toContain('Which repository is this site?');
    await expect.poll(panel.text).toContain('acme/secret-plans');
    await expect.poll(panel.text).toContain('This page runs on your computer.');
    expect(cloud.authorizations).toBe(1);
    // The list is on screen, and the page still can't look a name up in it.
    expect(await pageFinds(page, 'Storefront')).toBe(true);
    expect(await pageFinds(page, 'secret-plans')).toBe(false);

    // Keys typed in the panel are the panel's: the overlay's shortcut to hide itself
    // does nothing from here.
    await panel.type('Search repositories', 'x');
    await page.keyboard.press('Alt+KeyT');
    await expect(overlay(page).locator('.toolbar')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('store');
    await expect.poll(panel.text).not.toContain('acme/secret-plans');
    await panel.click('acme/storefront');

    await expect.poll(panel.text).toContain('Which branch is this site built from?');
    await expect.poll(panel.text).toContain('main | default | protected');
    await expect.poll(panel.text).toContain('Changes arrive as a pull request.');
    expect(await pageFinds(page, 'quarterly-secrets')).toBe(false);
    await panel.click('preview');

    await expect
        .poll(panel.text)
        .toContain(
            `Linked localhost:${new URL(LOCAL_SITE).port} to acme/storefront on preview. Changes arrive as pull requests.`,
        );
    await expect(overlay(page).locator('.status-dot.status-ok')).toBeVisible();
    // The note goes away by itself.
    await expect.poll(panel.text, { timeout: 8000 }).toBe('');

    // The socket carried the page's origin and the extension's token, through the
    // page's `connect-src 'none'`.
    const hello = cloud.hellos.at(-1);
    expect(hello?.origin).toBe(LOCAL_SITE);
    expect(hello?.message).toEqual({
        type: 'hello',
        protocol: 1,
        pageUrl: `${LOCAL_SITE}/`,
        token: 'access-1',
    });

    // The page heard the overlay talk to the relay, and learned what it's linked to.
    const known = await pageKnows(page);
    expect(known).toContain('"kind":"setup"');
    expect(known).toContain('site.linked');
    // Never the token, nor the repositories and branches that were not picked.
    for (const secret of ['access-1', 'refresh-1', 'secret-plans', 'quarterly-secrets']) {
        expect(known).not.toContain(secret);
    }
    expect(
        await page.evaluate(() => document.querySelector('tencil-cloud-panel')?.shadowRoot ?? null),
    ).toBeNull();
});

test('passes on only what a page may send', async ({ page, worker, cloud }) => {
    await page.goto(LOCAL_SITE);
    await clickTencil(worker);
    await link(page, 'acme/storefront', 'preview');
    const hellos = cloud.hellos.length;
    // The picks so far were the panel's.
    cloud.received.length = 0;

    await page.evaluate(() => {
        const send = (message: unknown) =>
            window.postMessage(
                { tencilRelay: 1, dir: 'up', kind: 'send', data: JSON.stringify(message) },
                location.origin,
            );
        send({ type: 'project.choices' });
        send({ type: 'project.select', root: 'acme/secret-plans' });
        send({ type: 'branch.select', repo: 'acme/secret-plans', branch: 'main' });
        send({
            type: 'hello',
            protocol: 1,
            pageUrl: 'https://elsewhere.test/',
            token: 'forged',
            root: '/etc',
        });
        send({ type: 'provider.models' });
    });

    await expect
        .poll(() => cloud.received.map(message => message.type))
        .toContain('provider.models');
    expect(cloud.received.map(message => message.type)).toEqual(['provider.models']);
    expect(cloud.links.get(LOCAL_SITE)).toEqual({ repo: 'acme/storefront', branch: 'preview' });
    // A page's `hello` goes out as the relay's own.
    await expect.poll(() => cloud.hellos.length).toBe(hellos + 1);
    expect(cloud.hellos.at(-1)?.message).toEqual({
        type: 'hello',
        protocol: 1,
        pageUrl: `${LOCAL_SITE}/`,
        token: 'access-1',
    });
});

test('comes back with a new token when the old one runs out', async ({ page, worker, cloud }) => {
    // Short enough that the extension refreshes before every `hello`.
    cloud.expiresIn = 30;
    await page.goto(LOCAL_SITE);
    await clickTencil(worker);
    await link(page, 'acme/storefront', 'preview');
    const hellos = cloud.hellos.length;

    cloud.closeSockets(4401);

    await expect.poll(() => cloud.hellos.length).toBe(hellos + 1);
    expect(cloud.hellos.at(-1)?.message.token).not.toBe(cloud.hellos.at(-2)?.message.token);
    await expect(overlay(page).locator('.status-dot.status-ok')).toBeVisible();
    await expect(status(page)).not.toHaveAttribute('aria-label', /unreachable/);
});

test('signs out in the extension and asks to sign in again', async ({ page, worker, cloud }) => {
    await page.goto(LOCAL_SITE);
    await clickTencil(worker);
    await link(page, 'acme/storefront', 'preview');
    const panel = panelOf(page);

    // What the overlay's "Sign out" posts.
    await page.evaluate(() =>
        window.postMessage({ tencilRelay: 1, dir: 'up', kind: 'sign-out' }, location.origin),
    );

    await expect.poll(panel.text).toContain('Sign in to Tencil Cloud');
    expect(cloud.hellos.at(-1)?.message.token).toBeUndefined();
    expect(await worker.evaluate(() => chrome.storage.local.get('tencilCloud'))).toEqual({});
    await expect(status(page)).toHaveAttribute('aria-label', /Set up Tencil Cloud/);
});

test('says so when the sign-in window is closed', async ({ page, worker, cloud, context }) => {
    cloud.loggedIn = false;
    await page.goto(LOCAL_SITE);
    await clickTencil(worker);
    const panel = panelOf(page);

    const signIn = context.waitForEvent('page');
    await panel.click('Sign in with GitHub');
    await expect.poll(panel.text).toContain('Finish signing in in the window that opened.');
    await (await signIn).close();

    await expect.poll(panel.text).toContain('Sign-in did not finish. Try again.');
    cloud.loggedIn = true;
    await panel.click('Sign in with GitHub');
    await expect.poll(panel.text).toContain('Which repository is this site?');
});

test('loads a linked deployed site again on its own, until it is turned off', async ({
    page,
    worker,
}) => {
    await page.goto(DEPLOYED_SITE);
    await clickTencil(worker);
    await link(page, 'acme/storefront', 'main');
    const stored = () => worker.evaluate(() => chrome.storage.local.get('cloudOrigins'));
    await expect.poll(stored).toEqual({ cloudOrigins: [DEPLOYED_SITE] });

    // No click this time, and no sign-in or picker: the site is linked.
    await page.reload();
    await expect(overlay(page).locator('.status-dot.status-ok')).toBeVisible();
    expect((await badge(worker)).title).toBe(
        'Tencil Cloud is on for this site. Click to turn it off.',
    );
    expect(await panelOf(page).text()).toBe('');

    await clickTencil(worker);
    await expect(overlay(page)).toHaveCount(0);
    await expect.poll(stored).toEqual({ cloudOrigins: [] });
    expect((await badge(worker)).title).toBe('Turn on Tencil for this site');
    await page.reload();
    await page.waitForTimeout(500);
    await expect(overlay(page)).toHaveCount(0);
});

test('stays as it was while Tencil Cloud does not take the extension', async ({
    page,
    worker,
    cloud,
}) => {
    cloud.discovery = 'off';
    await page.goto(LOCAL_SITE);
    await clickTencil(worker);

    await expect
        .poll(() => badge(worker))
        .toEqual({
            text: '!',
            title: "Tencil isn't running. Start it with `tencil start`, then click again.",
            color: 'rgb(217, 48, 37)',
        });
    await expect(overlay(page)).toHaveCount(0);
    expect(await panelOf(page).text()).toBe('');
});

test('asks for an update when Tencil Cloud speaks a newer protocol', async ({
    page,
    worker,
    cloud,
}) => {
    cloud.discovery = 'outdated';
    await page.goto(LOCAL_SITE);
    await clickTencil(worker);

    await expect
        .poll(async () => (await badge(worker)).title)
        .toBe('Update the Tencil extension to use Tencil Cloud.');
    await expect(overlay(page)).toHaveCount(0);
});
