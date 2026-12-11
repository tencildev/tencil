import type { BrowserContext, Page } from '@playwright/test';
import {
    asPageScript,
    badge,
    clickTencil,
    DEV_SITE,
    expect,
    OPEN_SITE,
    popup,
    popups,
    RealPopup,
    realPopups,
    startDaemon,
    test,
    untouched,
} from './browser.ts';

/**
 * The built extension in a real Chromium, with a daemon on this computer and a fake
 * Tencil Cloud: the daemon's overlay is on the page, the relay beside it, and each
 * comment picks where it runs.
 */
test.use({ daemon: true });

const overlay = (page: Page) => page.locator('tencil-overlay');
const connected = (page: Page) => overlay(page).locator('.status-dot.status-ok');
const composer = (page: Page) => overlay(page).locator('.composer');
const runOn = (page: Page, name: 'This computer' | 'Tencil Cloud') =>
    composer(page).getByRole('button', { name, exact: true });
const row = (setup: Page, name: string) =>
    setup.locator('.row').filter({ has: setup.locator('.name', { hasText: name }) });
const ON = 'Tencil is on for this site. Click to turn it off.';

/** Comment mode, and a click on something of the page's: the comment box opens beside it. */
async function pick(page: Page, text = 'Add to cart'): Promise<void> {
    await page.keyboard.press('c');
    // Another element each time: the pin of an earlier comment sits where it was clicked.
    await page.getByText(text, { exact: true }).click();
    await expect(composer(page).locator('textarea')).toBeVisible();
}

async function comment(page: Page, text: string): Promise<void> {
    const box = composer(page).locator('textarea');
    await expect(box).toBeEnabled();
    await box.fill(text);
    await box.press('Enter');
}

/** The popup that came up by itself: sign in, pick the repository and the branch, confirm. */
async function link(context: BrowserContext, repo: string, branch: string): Promise<void> {
    const setup = await popup(context);
    await setup.getByRole('button', { name: 'Sign in with GitHub' }).click();
    await row(setup, repo).click();
    await row(setup, branch).click();
    await setup.getByRole('button', { name: 'Link', exact: true }).click();
    await expect.poll(() => popups(context), { timeout: 8000 }).toBe(0);
}

const created = (cloud: { received: Array<{ type: string }> }) =>
    cloud.received.filter(message => message.type === 'thread.create');

test('sends one comment to this computer and the next to Tencil Cloud', async ({
    page,
    worker,
    cloud,
    context,
}) => {
    // Three comments and a setup window: more than one test usually does.
    test.setTimeout(90_000);
    await page.goto(DEV_SITE);
    await clickTencil(worker, page);
    await expect(connected(page)).toBeVisible({ timeout: 15_000 });
    expect(await badge(worker, page)).toMatchObject({ text: 'ON', title: ON });

    // The comment box offers both, and starts on this computer.
    await pick(page);
    await expect(runOn(page, 'This computer')).toHaveAttribute('aria-pressed', 'true');
    await expect(runOn(page, 'Tencil Cloud')).toHaveAttribute('aria-pressed', 'false');
    // Tencil Cloud has not heard of this site: nobody picked it.
    expect(cloud.hellos).toHaveLength(0);

    await comment(page, 'Make this button green');
    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
        timeout: 10_000,
    });
    await expect(thread.locator('.side-tag')).toHaveCount(0);
    expect(cloud.hellos).toHaveLength(0);
    await page.keyboard.press('Escape');

    // The pick is a press on the page: the relay opens its socket, and the popup of the
    // extension comes up for the setup that follows.
    await pick(page, 'Storefront');
    await runOn(page, 'Tencil Cloud').click();
    await link(context, 'acme/storefront', 'preview');
    await expect(composer(page)).toContainText('PR into preview');
    // The badge stayed the daemon's all along, and so did the click: no popup waits under
    // the toolbar button, so it still turns Tencil off.
    expect(await badge(worker, page)).toMatchObject({ text: 'ON', title: ON });
    expect(
        await worker.evaluate(async url => {
            const tabId = (await chrome.tabs.query({})).find(tab => tab.url === url)?.id;
            return chrome.action.getPopup({ tabId });
        }, page.url()),
    ).toBe('');

    await comment(page, 'Make this button red');
    await expect.poll(() => created(cloud)).toHaveLength(1);
    expect(created(cloud)[0]).toMatchObject({ prompt: 'Make this button red' });
    await expect(thread.locator('.side-tag')).toHaveAccessibleName('Tencil Cloud');
    await expect(thread.locator('.message-user')).toHaveText('Make this button red');
    // Both pins are on the page, one of each.
    await expect(overlay(page).locator('.pin')).toHaveCount(2);

    // Back on this computer, the next comment is the daemon's again.
    await page.keyboard.press('Escape');
    await pick(page, 'A page with no Tencil in it.');
    await runOn(page, 'This computer').click();
    await comment(page, 'Make this button blue');
    await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
        timeout: 10_000,
    });
    expect(created(cloud)).toHaveLength(1);
});

test('opens no socket to Tencil Cloud for a page that asks without a press', async ({
    page,
    worker,
    cloud,
}) => {
    await page.goto(DEV_SITE);
    await clickTencil(worker, page);
    await expect(connected(page)).toBeVisible({ timeout: 15_000 });
    await untouched(page);

    // What the overlay posts when Tencil Cloud is picked, from a script, with no click.
    await asPageScript(
        page,
        `window.postMessage({ tencilRelay: 1, dir: 'up', kind: 'open' }, location.origin)`,
    );
    await page.waitForTimeout(1500);
    expect(cloud.hellos).toHaveLength(0);
    expect(cloud.sockets()).toBe(0);
});

test('has the pins of both again after a reload, and forgets Tencil Cloud when turned off', async ({
    page,
    worker,
    cloud,
    context,
}) => {
    test.setTimeout(90_000);
    await page.goto(DEV_SITE);
    await clickTencil(worker, page);
    await expect(connected(page)).toBeVisible({ timeout: 15_000 });
    await pick(page);
    await runOn(page, 'Tencil Cloud').click();
    await link(context, 'acme/storefront', 'preview');
    const hellos = cloud.hellos.length;

    // A site on this computer is remembered for the daemon, and now known to Tencil
    // Cloud too: the overlay asks for its socket by itself, with no press.
    await page.reload();
    await expect(connected(page)).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => cloud.hellos.length).toBeGreaterThan(hellos);
    await pick(page);
    // The switch is where it was left.
    await expect(runOn(page, 'Tencil Cloud')).toHaveAttribute('aria-pressed', 'true');
    await expect(composer(page)).toContainText('PR into preview');
    await page.keyboard.press('Escape');

    // Off, and on again: Tencil Cloud is not asked until it is picked once more.
    await clickTencil(worker, page);
    await expect(overlay(page)).toHaveCount(0);
    await expect.poll(() => cloud.sockets()).toBe(0);
    // The badge is the last thing turning off does: a click before it would turn off twice.
    await expect.poll(async () => (await badge(worker, page)).text).toBe('');
    const before = cloud.hellos.length;
    await clickTencil(worker, page);
    await expect(connected(page)).toBeVisible({ timeout: 15_000 });
    await pick(page);
    await expect(runOn(page, 'This computer')).toHaveAttribute('aria-pressed', 'true');
    expect(cloud.hellos).toHaveLength(before);
});

test('puts Tencil Cloud in the switch of a site with Tencil built in, and leaves its overlay alone', async ({
    page,
    worker,
    cloud,
    context,
}) => {
    test.setTimeout(90_000);
    // The page loads the daemon's overlay itself: nobody clicked the extension yet.
    await page.goto(`${DEV_SITE}/built-in`);
    await expect(connected(page)).toBeVisible({ timeout: 15_000 });
    await pick(page);
    await expect(composer(page).locator('textarea')).toBeVisible();
    await expect(runOn(page, 'Tencil Cloud')).toHaveCount(0);

    // The click puts the relay beside that overlay, which hears of it: the comment box
    // that is open has the switch now.
    await clickTencil(worker, page);
    await expect(runOn(page, 'This computer')).toHaveAttribute('aria-pressed', 'true');
    expect(await badge(worker, page)).toMatchObject({ text: 'ON', title: ON });
    expect(cloud.hellos).toHaveLength(0);

    await runOn(page, 'Tencil Cloud').click();
    await link(context, 'acme/storefront', 'preview');
    await expect(composer(page)).toContainText('PR into preview');
    await comment(page, 'Make this button red');
    await expect.poll(() => created(cloud)).toHaveLength(1);
    await expect(overlay(page).locator('.thread .side-tag')).toHaveAccessibleName('Tencil Cloud');
    await page.keyboard.press('Escape');

    // The next click takes Tencil Cloud away again, with its pin. The overlay is the
    // page's own: it stays, connected to its daemon.
    await clickTencil(worker, page);
    await expect.poll(async () => (await badge(worker, page)).text).toBe('');
    await expect.poll(() => cloud.sockets()).toBe(0);
    await expect(connected(page)).toBeVisible();
    await expect(overlay(page).locator('.pin')).toHaveCount(0);
    await pick(page, 'Storefront');
    await expect(composer(page).locator('textarea')).toBeVisible();
    await expect(runOn(page, 'Tencil Cloud')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // And a page load finds it again: the site is remembered, and known to Tencil Cloud.
    await clickTencil(worker, page);
    await expect.poll(async () => (await badge(worker, page)).text).toBe('ON');
    await page.reload();
    await expect(connected(page)).toBeVisible({ timeout: 15_000 });
    await pick(page);
    await expect(runOn(page, 'Tencil Cloud')).toBeVisible();
});

test('gives a linked deployed site both, and starts it on Tencil Cloud', async ({
    page,
    worker,
    cloud,
    context,
}) => {
    test.setTimeout(90_000);
    const status = overlay(page).locator('.status-button');
    await page.goto(OPEN_SITE);
    await clickTencil(worker, page);
    // The daemon is there, and does not know this site: that is what the toolbar says
    // while comments go to this computer.
    await expect(status).toHaveAttribute('aria-label', /Site not allowed yet/, {
        timeout: 15_000,
    });
    await pick(page);
    await runOn(page, 'Tencil Cloud').click();
    await link(context, 'acme/storefront', 'preview');
    await expect(status).toHaveAttribute('aria-label', /Tencil Cloud$/);
    await page.keyboard.press('Escape');

    // As a site linked while no daemon ran: the switch was never touched there.
    await page.evaluate(() => localStorage.removeItem('tencil:run-on'));
    const hellos = cloud.hellos.length;
    cloud.received.length = 0;

    // Remembered for Tencil Cloud, its page loads get both while a daemon runs: the
    // daemon's overlay, and Tencil Cloud beside it, asked at once.
    await page.reload();
    await expect(status).toHaveAttribute('aria-label', /Tencil Cloud$/, { timeout: 15_000 });
    await expect(connected(page)).toBeVisible();
    expect(cloud.hellos.length).toBeGreaterThan(hellos);
    expect(await badge(worker, page)).toMatchObject({ text: 'ON', title: ON });

    await pick(page);
    await expect(runOn(page, 'Tencil Cloud')).toHaveAttribute('aria-pressed', 'true');
    await comment(page, 'Make this button red');
    await expect.poll(() => created(cloud)).toHaveLength(1);

    // And the daemon is a switch away, with what it has to say about this site.
    await page.keyboard.press('Escape');
    await pick(page, 'Storefront');
    await runOn(page, 'This computer').click();
    await expect(status).toHaveAttribute('aria-label', /Site not allowed yet/);
});

test.describe('with a daemon that is started later', () => {
    test.use({ daemon: 'later' });

    test('offers this computer in the popup, and moves there once the daemon runs', async ({
        page,
        worker,
        context,
    }, testInfo) => {
        test.setTimeout(90_000);
        await page.goto(DEV_SITE);
        // No daemon yet: the click turns Tencil Cloud on, and its popup asks to sign in.
        await clickTencil(worker, page);
        const real = await RealPopup.find(context);
        await expect.poll(() => real.text()).toContain('Sign in to Tencil Cloud');
        expect(await real.text()).toContain(
            'Or change the files on this computer, with your own coding agent.',
        );
        await real.screenshot(testInfo.outputPath('popup-choice-light.png'));
        await real.screenshot(testInfo.outputPath('popup-choice-dark.png'), 'dark');

        // Nothing runs on this computer: the popup says how to start it, and Tencil Cloud
        // stays on meanwhile.
        await real.press('Use this computer instead');
        await expect.poll(() => real.text()).toContain("Tencil isn't running on this computer");
        expect(await real.text()).toContain('npx tencil setup');
        await real.screenshot(testInfo.outputPath('popup-local-light.png'));
        await real.screenshot(testInfo.outputPath('popup-local-dark.png'), 'dark');
        expect((await badge(worker, page)).title).toMatch(/^Tencil Cloud /);
        await expect(overlay(page)).toHaveCount(1);

        // Back is the sign-in again, and the choice with it.
        await real.press('Back');
        await expect.poll(() => real.text()).toContain('Sign in to Tencil Cloud');
        await real.press('Use this computer instead');
        await expect.poll(() => real.text()).toContain("Tencil isn't running on this computer");

        const daemon = await startDaemon();
        try {
            await real.press('Try again');
            // The daemon's overlay took the page, the popup closed, and the toolbar button
            // is the daemon's: no popup waits under it, the next click turns Tencil off.
            await expect(connected(page)).toBeVisible({ timeout: 15_000 });
            await expect.poll(() => realPopups(context)).toHaveLength(0);
            await expect
                .poll(async () => await badge(worker, page))
                .toMatchObject({ text: 'ON', title: ON });
            await expect
                .poll(() =>
                    worker.evaluate(async url => {
                        const tabId = (await chrome.tabs.query({})).find(
                            tab => tab.url === url,
                        )?.id;
                        return chrome.action.getPopup({ tabId });
                    }, page.url()),
                )
                .toBe('');
            await expect(overlay(page)).toHaveCount(1);

            // Tencil Cloud is a switch away, and the comment box starts on this computer.
            await pick(page);
            await expect(runOn(page, 'This computer')).toHaveAttribute('aria-pressed', 'true');
            await expect(runOn(page, 'Tencil Cloud')).toHaveAttribute('aria-pressed', 'false');
        } finally {
            await daemon.close();
        }
    });
});
