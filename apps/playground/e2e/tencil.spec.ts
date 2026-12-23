import { expect, type Locator, type Page, test } from '@playwright/test';
import { takeRefusals } from '@tencildev/testing/no-real-agents';
import { cleanSlate } from './clean-slate';
import { ports } from './ports';

/**
 * Drives the real overlay in a real browser: playground (Vite + tencil
 * plugin) → bridge → fake T3 Code. Playwright CSS locators pierce the
 * overlay's open shadow root.
 */
const overlay = (page: Page) => page.locator('tencil-overlay');

async function openPlayground(page: Page) {
    await page.goto('/');
    await expect(overlay(page).locator('.status-dot.status-ok')).toBeVisible({ timeout: 15_000 });
}

async function pinElement(page: Page, target: string, prompt: string) {
    await page.keyboard.press('c');
    const element = page.getByRole('button', { name: target });
    await element.hover();
    await expect(overlay(page).locator('.highlight-label')).toContainText('PricingCard');
    await element.click();
    const composer = overlay(page).locator('.composer textarea');
    await expect(composer).toBeFocused();
    await composer.fill(prompt);
    await composer.press('Enter');
}

/** The playground with one pin whose agent is done, its thread closed. */
async function openWithPin(page: Page, prompt = 'Make this button green') {
    await openPlayground(page);
    await pinElement(page, 'Choose Pro', prompt);
    await expect(overlay(page).locator('.pin.pin-done')).toHaveCount(1, { timeout: 10_000 });
    await overlay(page).locator('.thread').getByTitle('Close (Esc)').click();
    await expect(overlay(page).locator('.thread')).toHaveCount(0);
}

/** Pastes a picture, wide enough to be scaled down, into a field of the overlay. */
async function pasteImage(field: Locator) {
    await field.evaluate(async (textarea, edge) => {
        const canvas = document.createElement('canvas');
        canvas.width = edge;
        canvas.height = 40;
        canvas.getContext('2d')!.fillRect(0, 0, edge, 40);
        const blob = await new Promise<Blob | null>(done => canvas.toBlob(done));
        const data = new DataTransfer();
        data.items.add(new File([blob!], 'image.png', { type: 'image/png' }));
        textarea.dispatchEvent(
            new ClipboardEvent('paste', {
                clipboardData: data,
                bubbles: true,
                composed: true,
                cancelable: true,
            }),
        );
    }, 2400);
}

/** The daemon, for as long as a test wants it there, and what the page sends to it. */
interface Daemon {
    online: boolean;
    /** Asks for a sign-in, as Tencil Cloud does, until this is turned off again. */
    signIn?: boolean;
    disconnect: () => void;
    sent: Array<{ type: string } & Record<string, unknown>>;
}

async function routeDaemon(page: Page): Promise<Daemon> {
    const daemon: Daemon = { online: true, disconnect: () => {}, sent: [] };
    await page.routeWebSocket(new RegExp(`:${ports.daemon}/`), ws => {
        if (!daemon.online) {
            void ws.close();
            return;
        }
        const server = ws.connectToServer();
        ws.onMessage(data => {
            daemon.sent.push(JSON.parse(String(data)));
            server.send(data);
        });
        daemon.disconnect = () => {
            daemon.online = false;
            void ws.close();
        };
    });
    return daemon;
}

const connected = (page: Page) => overlay(page).locator('.status-dot.status-ok');

test.beforeEach(cleanSlate);
// Every comment is for the fake T3 Code: one that went to another agent fails its test.
test.afterEach(() => {
    expect(takeRefusals(process.env.TENCIL_REFUSED_AGENTS as string)).toEqual([]);
});

test('connects to the agent through the bridge', async ({ page }) => {
    await openPlayground(page);
    // The playground lives in this repository, so its T3 Code project is the
    // checkout's root folder, whatever it is called.
    const status = overlay(page).locator('.status-button');
    await expect(status).toHaveAttribute('aria-label', /^Tencil status: T3 Code · \S/);

    // Hovering the dot explains the connection.
    await status.hover();
    const card = overlay(page).getByRole('tooltip');
    await expect(card).toContainText('Tencil');
    // By its label: the workspace's folder name may contain "daemon" too.
    const daemonRow = card
        .locator('.status-card-row')
        .filter({ has: page.locator('dt', { hasText: /^Daemon$/ }) });
    await expect(daemonRow).toContainText('Connected');
    await expect(
        card.locator('.status-card-row').filter({ hasText: 'Agent' }).first(),
    ).toContainText('T3 Code');
    await page.mouse.move(640, 300);
    await expect(card).toHaveCount(0);
});

test('pins a prompt on an element and streams the reply into it', async ({ page }) => {
    await openPlayground(page);
    await pinElement(page, 'Choose Pro', 'Make this button green');

    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.chip')).toContainText('PricingCard');
    await expect(thread.locator('.thread-source')).toContainText('pricing-card.tsx');
    await expect(thread.locator('.message-user')).toHaveText('Make this button green');
    await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
        timeout: 10_000,
    });
    await expect(thread.locator('.message-assistant li')).toHaveCount(2);
    await expect(overlay(page).locator('.pin.pin-done')).toHaveCount(1);
});

test('shows the screenshot the agent takes and opens it full size', async ({ page }) => {
    await openPlayground(page);
    await pinElement(page, 'Choose Pro', 'Take a screenshot after making it green');

    const thread = overlay(page).locator('.thread');
    const shot = thread.locator('.message-image img');
    await expect(shot).toBeVisible({ timeout: 10_000 });
    await expect(shot).toHaveAttribute('src', /^data:image\/png;base64,/);
    await expect(thread.locator('.message-assistant').last()).toContainText('Updated it.');

    await thread.locator('.message-image').click();
    const viewer = overlay(page).getByRole('dialog', { name: 'Screenshot from the agent' });
    await expect(viewer.locator('img')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(thread).toBeVisible();

    // Still there after a reload, from the daemon's image store.
    await page.reload();
    await expect(overlay(page).locator('.status-dot.status-ok')).toBeVisible({ timeout: 15_000 });
    await overlay(page).locator('.pin .pin-body').last().click();
    await expect(overlay(page).locator('.thread .message-image img')).toBeVisible();
    await overlay(page).getByRole('button', { name: 'Delete' }).click();
    await expect(overlay(page).locator('.pin')).toHaveCount(0);
});

test('sends pasted images along with a comment and a reply', async ({ page }) => {
    // Playwright's `pageerror` leaves out ResizeObserver loops, which pages do see.
    await page.addInitScript(() => {
        const seen: string[] = [];
        Object.assign(window, { seenErrors: seen });
        window.addEventListener('error', event => seen.push(event.message));
    });
    const sent: Array<{ type: string; attachments?: unknown[] }> = [];
    page.on('websocket', ws =>
        ws.on('framesent', ({ payload }) => {
            if (!ws.url().includes(`:${ports.daemon}`)) return;
            sent.push(JSON.parse(String(payload)));
        }),
    );
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Pro' }).click();
    const composer = overlay(page).locator('.composer');
    await pasteImage(composer.locator('textarea'));
    await expect(composer.locator('.prompt-image')).toHaveCount(1);
    await composer.getByRole('button', { name: 'Remove image 1' }).click();
    await expect(composer.locator('.prompt-image')).toHaveCount(0);
    await pasteImage(composer.locator('textarea'));
    await expect(composer.locator('.prompt-image')).toHaveCount(1);
    // The comment box moves up to fit the image.
    await expect(composer.getByRole('button', { name: 'Send' })).toBeInViewport({ ratio: 1 });
    await composer.locator('textarea').fill('Make it look like this');
    await composer.locator('textarea').press('Enter');

    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.message-assistant')).toHaveCount(1, { timeout: 10_000 });
    const image = { mimeType: 'image/png', pasted: true, dataUrl: expect.stringMatching(/^data:/) };
    expect(sent.find(message => message.type === 'thread.create')?.attachments).toEqual([
        expect.objectContaining(image),
    ]);

    await pasteImage(thread.locator('textarea'));
    await expect(thread.locator('.prompt-image')).toHaveCount(1);
    await thread.locator('textarea').fill('And this');
    await thread.locator('textarea').press('Enter');
    await expect(thread.locator('.message-assistant')).toHaveCount(2, { timeout: 10_000 });
    await expect(thread.locator('.prompt-image')).toHaveCount(0);
    // The popover growing gives the page no errors.
    expect(await page.evaluate(() => Reflect.get(window, 'seenErrors'))).toEqual([]);
    expect(sent.find(message => message.type === 'thread.reply')?.attachments).toEqual([
        expect.objectContaining(image),
    ]);

    // The panel gets shorter once the agent is done, which moves its buttons.
    await expect(thread.getByText('Working…')).toHaveCount(0);
    await thread.getByRole('button', { name: 'Delete' }).click();
    await expect(overlay(page).locator('.pin')).toHaveCount(0);
});

test('keeps the buttons of a thread under the pointer when it gets shorter', async ({ page }) => {
    const thread = overlay(page).locator('.thread');
    const text = thread.locator('textarea');
    const height = () => thread.evaluate(panel => (panel as HTMLElement).offsetHeight);
    // Low on the page the panel stands on the window's edge: its header moves with its height.
    const checkButtons = async () => {
        await text.fill('One');
        await page.mouse.move(5, 5);
        await nextFrames(page);
        const short = await height();
        for (const name of ['Send', 'Delete']) {
            await text.fill('One\nTwo\nThree\nFour');
            await expect.poll(height).toBeGreaterThan(short);
            const button = thread.getByRole('button', { name, exact: name === 'Send' });
            await button.hover();
            const before = await button.boundingBox();
            await text.fill('One');
            await nextFrames(page);
            expect(await button.boundingBox()).toEqual(before);
        }
        // Off the panel it takes the height it needs again.
        await page.mouse.move(5, 5);
        await expect.poll(height).toBe(short);
    };

    await openWithPin(page);
    await overlay(page).locator('.pin .pin-body').click();
    await settledBox(thread, 380);
    await checkButtons();
    await page.keyboard.press('Escape');

    // A queued comment has no messages, only its text.
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Team' }).click();
    await overlay(page).locator('.composer').getByRole('button', { name: 'Batch' }).click();
    await overlay(page).locator('.composer textarea').fill('Rename to Business');
    await overlay(page).locator('.composer textarea').press('Enter');
    await page.keyboard.press('Escape');
    await overlay(page).locator('.pin.pin-queued .pin-body').click();
    await settledBox(thread, 380);
    await checkButtons();
});

test('continues the conversation and keeps pins across reloads', async ({ page }) => {
    await openWithPin(page);
    // The pin itself is a 0×0 anchor; its body is what you see and click.
    await overlay(page).locator('.pin .pin-body').first().click();
    const reply = overlay(page).locator('.thread textarea');
    await reply.fill('Also make it bigger');
    await reply.press('Enter');
    await expect(overlay(page).locator('.thread .message-assistant')).toHaveCount(2, {
        timeout: 10_000,
    });

    await page.reload();
    await expect(overlay(page).locator('.pin')).toHaveCount(1, { timeout: 15_000 });
});

test('opens a thread at its latest message', async ({ page }) => {
    await openWithPin(page, ['Make this button', 'green', 'and', 'a', 'bit', 'bigger'].join('\n'));
    // A short window so the conversation overflows the thread panel.
    await page.setViewportSize({ width: 1280, height: 360 });
    await page.getByRole('button', { name: 'Choose Pro' }).scrollIntoViewIfNeeded();
    await overlay(page).locator('.pin .pin-body').first().click();
    const messages = overlay(page).locator('.thread .messages');
    await expect(messages.locator('.message-assistant')).toHaveCount(1);
    await expect
        .poll(() =>
            messages.evaluate(element => ({
                overflows: element.scrollHeight > element.clientHeight,
                atBottom: element.scrollHeight - element.scrollTop - element.clientHeight < 2,
            })),
        )
        .toEqual({ overflows: true, atBottom: true });
});

test('drags a pin onto another element and keeps it there', async ({ page }) => {
    await openWithPin(page);
    const pin = overlay(page).locator('.pin .pin-body').first();
    const from = (await pin.boundingBox())!;
    const heading = (await page.getByRole('heading', { level: 1 }).boundingBox())!;
    // The pin's tip is its bottom-left corner; grab the body and land the tip on the heading.
    const grab = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    const tip = { x: heading.x + 20, y: heading.y + heading.height / 2 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(tip.x + (grab.x - from.x), tip.y - (from.y + from.height - grab.y), {
        steps: 12,
    });
    await page.mouse.up();
    // A drag isn't a click: the thread stays closed.
    await expect(overlay(page).locator('.thread')).toHaveCount(0);

    await page.reload();
    await expect(overlay(page).locator('.pin')).toHaveCount(1, { timeout: 15_000 });
    const to = (await overlay(page).locator('.pin .pin-body').first().boundingBox())!;
    expect(Math.abs(to.x - tip.x)).toBeLessThan(4);
    expect(Math.abs(to.y + to.height - tip.y)).toBeLessThan(4);
});

test('keeps a pin dragged past the window edge at that edge', async ({ page }) => {
    await openWithPin(page);
    const pin = overlay(page).locator('.pin .pin-body').first();
    const from = (await pin.boundingBox())!;
    const grab = { x: from.x + 6, y: from.y + from.height / 2 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    // The tip sits left of the pointer, so this puts it outside the window.
    await page.mouse.move(2, 300, { steps: 12 });
    await page.mouse.up();

    await page.reload();
    await expect(overlay(page).locator('.pin')).toHaveCount(1, { timeout: 15_000 });
    const to = (await overlay(page).locator('.pin .pin-body').first().boundingBox())!;
    expect(to.x).toBeLessThan(4);
});

/** A popover's box once its open animation (a scale) has finished. */
async function settledBox(locator: Locator, width: number) {
    await expect.poll(async () => (await locator.boundingBox())?.width).toBeCloseTo(width, 0);
    return (await locator.boundingBox())!;
}

async function dragBy(page: Page, x: number, y: number, dx: number, dy: number) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 12 });
    await page.mouse.up();
}

test('drags the composer out of the way until it closes', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Pro' }).click();
    const composer = overlay(page).locator('.composer');
    const handle = composer.locator('.composer-target');
    await expect(composer.locator('textarea')).toBeFocused();
    const from = await settledBox(composer, 380);

    // The chip is no button, so grabbing it moves the composer.
    const chip = (await handle.locator('.chip').boundingBox())!;
    await dragBy(page, chip.x + 8, chip.y + chip.height / 2, -200, -120);
    const moved = (await composer.boundingBox())!;
    expect(Math.abs(moved.x - (from.x - 200))).toBeLessThan(2);
    expect(Math.abs(moved.y - (from.y - 120))).toBeLessThan(2);

    // A double click on the header puts it back beside the pin.
    await handle.locator('.chip').dblclick();
    await expect.poll(async () => (await composer.boundingBox())?.x).toBeCloseTo(from.x, 0);

    // Moved again, then closed: the next composer starts beside its pin.
    await dragBy(page, chip.x + 8, chip.y + chip.height / 2, -200, -120);
    await composer.locator('textarea').press('Escape');
    await expect(composer).toHaveCount(0);
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Pro' }).click();
    expect(Math.abs((await settledBox(composer, 380)).y - from.y)).toBeLessThan(2);
    await composer.locator('textarea').press('Escape');
});

test('drags the thread panel by its header and puts it back on reopen', async ({ page }) => {
    await openWithPin(page);
    await overlay(page).locator('.pin .pin-body').first().click();
    const thread = overlay(page).locator('.thread');
    const header = thread.locator('.thread-header');
    const from = await settledBox(thread, 380);

    const number = (await header.locator('.thread-number').boundingBox())!;
    await dragBy(page, number.x + 4, number.y + number.height / 2, -300, -150);
    const moved = (await thread.boundingBox())!;
    expect(Math.abs(moved.x - (from.x - 300))).toBeLessThan(2);
    expect(Math.abs(moved.y - (from.y - 150))).toBeLessThan(2);

    // Buttons in the header still click instead of dragging.
    await header.getByTitle('Close (Esc)').click();
    await expect(thread).toHaveCount(0);
    await overlay(page).locator('.pin .pin-body').first().click();
    expect(Math.abs((await settledBox(thread, 380)).y - from.y)).toBeLessThan(2);
});

test("lists the agent's threads and opens one in the dock", async ({ page }) => {
    await openWithPin(page);
    await overlay(page).locator('.tool[title="Pins"]').click();
    await overlay(page).getByRole('button', { name: 'T3 Code', exact: true }).click();
    const row = overlay(page).locator('.provider-item').first();
    await expect(row).toContainText('PricingCard');
    await row.click();
    await expect(overlay(page).locator('.thread.thread-docked')).toBeVisible();
});

test('drags the toolbar to another corner', async ({ page }) => {
    await openPlayground(page);
    const handle = overlay(page).locator('.divider');
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(60, 60, { steps: 12 });
    await page.mouse.up();
    await expect(overlay(page).locator('.toolbar-wrap')).toHaveClass(/dock-top-left/);

    await page.reload();
    await expect(overlay(page).locator('.toolbar-wrap')).toHaveClass(/dock-top-left/);

    // Up there it sits over the logo link: the browser mustn't start dragging the link instead.
    const again = (await handle.boundingBox())!;
    await page.mouse.move(again.x + again.width / 2, again.y + again.height / 2);
    await page.mouse.down();
    await page.mouse.move(1180, 660, { steps: 12 });
    await page.mouse.up();
    await expect(overlay(page).locator('.toolbar-wrap')).toHaveClass(/dock-bottom-right/);
});

/** Long enough for the overlay to notice a change on the page and draw again. */
async function nextFrames(page: Page) {
    await page.evaluate(
        () =>
            new Promise<void>(resolve => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            }),
    );
}

test('keeps a comment being typed when the page builds its element again', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Pro' }).click();
    const composer = overlay(page).locator('.composer');
    const textarea = composer.locator('textarea');
    await expect(textarea).toBeFocused();
    await textarea.pressSequentially('Make this ');
    const from = await settledBox(composer, 380);

    // A list drawn from scratch on every update leaves a new node where the picked one was.
    await page.getByRole('button', { name: 'Choose Pro' }).evaluate(button => {
        button.replaceWith(button.cloneNode(true));
    });
    await nextFrames(page);
    await expect(textarea).toBeFocused();
    await textarea.pressSequentially('button green');
    await expect(textarea).toHaveValue('Make this button green');
    // Still beside the element, with its pin on the new node.
    const after = (await composer.boundingBox())!;
    expect(Math.abs(after.x - from.x)).toBeLessThan(2);
    expect(Math.abs(after.y - from.y)).toBeLessThan(2);
    await expect(overlay(page).locator('.pin-draft .pin-body')).toBeVisible();

    await textarea.press('Enter');
    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.message-user')).toHaveText('Make this button green');
    await expect(thread.locator('.chip')).toContainText('PricingCard');
    await expect(overlay(page).locator('.pin.pin-done')).toHaveCount(1, { timeout: 10_000 });
});

test('keeps a comment being typed when its element leaves the page', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Pro' }).click();
    const composer = overlay(page).locator('.composer');
    const textarea = composer.locator('textarea');
    await expect(textarea).toBeFocused();
    await textarea.pressSequentially('Make this ');
    const from = await settledBox(composer, 380);

    await page.getByRole('button', { name: 'Choose Pro' }).evaluate(button => button.remove());
    await nextFrames(page);
    // Nothing to point at anymore: the box stays where it was, the pin goes.
    await expect(overlay(page).locator('.pin-draft')).toHaveCount(0);
    await expect(textarea).toBeFocused();
    await textarea.pressSequentially('button green');
    await expect(textarea).toHaveValue('Make this button green');
    const after = (await composer.boundingBox())!;
    expect(Math.abs(after.x - from.x)).toBeLessThan(2);
    expect(Math.abs(after.y - from.y)).toBeLessThan(2);

    await textarea.press('Enter');
    await expect(overlay(page).locator('.message-user')).toHaveText('Make this button green');
});

test('keeps the comment box off a neighbour that takes the place of its element', async ({
    page,
}) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Get started' }).click();
    const composer = overlay(page).locator('.composer');
    const textarea = composer.locator('textarea');
    await expect(textarea).toBeFocused();
    await textarea.pressSequentially('Make this ');
    const from = await settledBox(composer, 380);

    // The next button is now the first of its kind, where the selector looks.
    await page.getByRole('button', { name: 'Get started' }).evaluate(button => button.remove());
    await nextFrames(page);
    await expect(overlay(page).locator('.pin-draft')).toHaveCount(0);
    await expect(textarea).toBeFocused();
    await expect(textarea).toHaveValue('Make this ');
    const after = (await composer.boundingBox())!;
    expect(Math.abs(after.x - from.x)).toBeLessThan(2);
    expect(Math.abs(after.y - from.y)).toBeLessThan(2);
});

test('cancels comment mode with Escape without touching the page', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await expect(overlay(page).locator('.tool-active')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(overlay(page).locator('.tool-active')).toHaveCount(0);
});

test('types in a thread on a page whose own shortcut takes the letter', async ({ page }) => {
    // A shortcut of the page's own, as a review toolbar has: C does something, unless a
    // field has the focus. The overlay's field is in a shadow root, where the page sees
    // only the overlay itself.
    const shortcut = (target: 'window' | 'document') => {
        const taken = { count: 0 };
        Object.assign(window, { __shortcut: taken });
        (target === 'window' ? window : document).addEventListener(
            'keydown',
            event => {
                const on = event.target;
                if (!(event instanceof KeyboardEvent) || event.key !== 'c') return;
                if (on instanceof Element && on.closest('input, textarea')) return;
                taken.count++;
                event.preventDefault();
            },
            true,
        );
    };
    const taken = () =>
        page.evaluate(() => (window as unknown as { __shortcut: { count: number } }).__shortcut);
    const thread = overlay(page).locator('.thread');
    const reply = thread.locator('textarea');
    const typeReply = async () => {
        await overlay(page).locator('.pin .pin-body').first().click();
        await reply.click();
        await page.keyboard.type('cab c');
        await expect(reply).toHaveValue('cab c');
        // The overlay's own keys still work from there.
        await page.keyboard.press('Shift+Enter');
        await expect(reply).toHaveValue('cab c\n');
        await page.keyboard.press('Escape');
        await expect(thread).toHaveCount(0);
    };

    // Added once the overlay is there: the page never hears the key.
    await openWithPin(page);
    await page.evaluate(shortcut, 'document' as const);
    await typeReply();
    expect(await taken()).toEqual({ count: 0 });
    // Outside the overlay the shortcut is the page's as ever.
    await page.keyboard.press('Escape');
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('c');
    expect(await taken()).toEqual({ count: 1 });
    await page.keyboard.press('Escape');

    // On `window` from before the overlay loaded, as when the extension adds it to a
    // page: that one hears the key first and cancels it. The letter is typed all the same.
    await page.addInitScript(shortcut, 'window' as const);
    await openPlayground(page);
    await typeReply();
    expect(await taken()).toEqual({ count: 2 });
});

/**
 * A daemon that can't tell which project the page belongs to, so the overlay asks. With
 * `focusFirst`, it only does so once that element of the page has the focus.
 */
async function askForProject(page: Page, focusFirst?: string) {
    await page.routeWebSocket(new RegExp(`:${ports.daemon}/`), ws => {
        ws.onMessage(async data => {
            const message = JSON.parse(String(data));
            if (message.type !== 'hello') return;
            if (focusFirst) await page.locator(`${focusFirst}:focus`).waitFor();
            ws.send(
                JSON.stringify({
                    type: 'project.unknown',
                    pageUrl: message.pageUrl,
                    choices: [
                        { root: '/code/api', title: 'api' },
                        { root: '/code/checkout', title: 'checkout' },
                        { root: '/code/website', title: 'website' },
                    ],
                }),
            );
        });
    });
}

test('searches the projects with what is typed once the page asks for one', async ({ page }) => {
    await askForProject(page);
    await page.goto('/');
    const search = overlay(page).getByLabel('Search projects');
    const options = overlay(page).locator('.project-picker-option');
    const picking = overlay(page).locator('.toolbar-hint', { hasText: 'Click any element' });

    // C is the Comment shortcut too, which would put the picker away.
    await expect(search).toBeFocused();
    await page.keyboard.type('check');
    await expect(search).toHaveValue('check');
    await expect(options).toHaveCount(1);
    await expect(picking).toHaveCount(0);

    // Escape gives the keyboard back to the page, where C comments.
    await page.keyboard.press('Escape');
    await expect(search).not.toBeFocused();
    await page.keyboard.press('c');
    await expect(picking).toBeVisible();
    await expect(search).toHaveCount(0);

    // The picker is back once comment mode ends, ready to type in again.
    await page.keyboard.press('Escape');
    await expect(search).toBeFocused();
});

test('searches the projects on a page that has focus on a button of its own', async ({ page }) => {
    await askForProject(page, '#page-button');
    await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
            const button = document.createElement('button');
            button.id = 'page-button';
            button.textContent = 'Menu';
            document.body.prepend(button);
            button.focus();
        });
    });
    await page.goto('/');
    const search = overlay(page).getByLabel('Search projects');
    await expect(search).toBeFocused();
    await page.keyboard.type('check');
    await expect(search).toHaveValue('check');

    // Escape puts the focus back where the page had it.
    await page.keyboard.press('Escape');
    await expect(page.locator('#page-button')).toBeFocused();
});

test('keeps searching the projects when the page builds its body again', async ({ page }) => {
    await askForProject(page);
    await page.goto('/');
    const search = overlay(page).getByLabel('Search projects');
    await expect(search).toBeFocused();
    await page.keyboard.type('che');
    // As a framework does when what the server sent doesn't match.
    await page.evaluate(() => document.body.replaceChildren(document.createElement('main')));
    await expect(search).toBeFocused();
    await page.keyboard.type('ck');
    await expect(search).toHaveValue('check');
});

test('leaves the focus to an open comment box when it asks for the project', async ({ page }) => {
    await askForProject(page);
    await page.goto('/');
    const search = overlay(page).getByLabel('Search projects');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Get started' }).click();
    const composer = overlay(page).locator('.composer');
    await expect(composer).toBeVisible();
    await expect(search).toBeVisible();
    await nextFrames(page);
    await expect(search).not.toBeFocused();

    await page.keyboard.press('Escape');
    await expect(composer).toHaveCount(0);
    await expect(search).toBeFocused();
});

test('leaves the page around its frame alone when it asks for the project', async ({ page }) => {
    await askForProject(page, '#shell-field');
    await page.route('**/shell', route =>
        route.fulfill({
            contentType: 'text/html',
            body: '<input id="shell-field" autofocus><iframe src="/" width="900" height="600"></iframe>',
        }),
    );
    await page.goto('/shell');
    const field = page.locator('#shell-field');
    const search = page.frameLocator('iframe').getByLabel('Search projects');
    await expect(search).toBeVisible();
    await nextFrames(page);
    await page.keyboard.type('Ada');
    await expect(field).toHaveValue('Ada');
});

test('leaves a field of the page alone when it asks for the project', async ({ page }) => {
    await askForProject(page, '#page-field');
    await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
            const field = document.createElement('input');
            field.id = 'page-field';
            document.body.prepend(field);
            field.focus();
        });
    });
    await page.goto('/');
    await expect(overlay(page).getByLabel('Search projects')).toBeVisible();
    await nextFrames(page);
    await page.keyboard.type('Ada');
    await expect(page.locator('#page-field')).toHaveValue('Ada');
});

test('keeps the shortcuts on after a click on a button in a thread', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-write']);
    await openWithPin(page);
    const pin = overlay(page).locator('.pin .pin-body').first();
    const thread = overlay(page).locator('.thread');
    const commenting = overlay(page).locator('.tool-active', { hasText: 'Comment' });

    // A letter typed in the reply box is the reply's, not a shortcut.
    await pin.click();
    const reply = thread.locator('textarea');
    await reply.click();
    await page.keyboard.type('cc');
    await expect(reply).toHaveValue('cc');
    await expect(commenting).toHaveCount(0);
    await reply.fill('');

    // The button keeps focus after its click: C starts a comment from there.
    const copy = thread.locator('.thread-tools .icon-button').first();
    await expect(copy).toHaveAttribute('title', 'Copy link to this pin');
    await copy.click();
    await expect(copy).toBeFocused();
    await page.keyboard.press('c');
    await expect(commenting).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(commenting).toHaveCount(0);

    // Escape closes the thread from there too, as its Close button says.
    await pin.click();
    await copy.click();
    await page.keyboard.press('Escape');
    await expect(thread).toHaveCount(0);

    // An open menu keeps its keys: neither one closes the thread around it.
    await pin.click();
    const model = thread.locator('.model-toggle');
    await model.press('Enter');
    await expect(thread.getByRole('listbox')).toBeVisible();
    await page.keyboard.press('c');
    await page.keyboard.press('Escape');
    await expect(commenting).toHaveCount(0);
    await expect(thread).toBeVisible();
    await model.press('Enter');
    await thread.getByTitle('Close (Esc)').click();

    // A row of the pins list keeps focus the same way once it opened its thread.
    await overlay(page).locator('.tool[title="Pins"]').click();
    const row = overlay(page).locator('.inbox-item').first();
    await row.click();
    await expect(thread).toBeVisible();
    await expect(row).toBeFocused();
    await page.keyboard.press('c');
    await expect(commenting).toBeVisible();
});

test('comments on a disabled button, which gets no click', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    const button = page.getByRole('button', { name: 'Current plan' });
    await expect(button).toBeDisabled();
    await button.hover();
    await expect(overlay(page).locator('.highlight-label')).toContainText('PricingCard');
    await button.click({ force: true });
    await expect(overlay(page).locator('.composer textarea')).toBeFocused();
    await expect(overlay(page).locator('.composer .chip')).toContainText('PricingCard');
});

test('comments on the selected text without picking', async ({ page }) => {
    const sent: string[] = [];
    page.on('websocket', socket =>
        socket.on('framesent', frame => {
            if (typeof frame.payload === 'string') sent.push(frame.payload);
        }),
    );
    await openPlayground(page);
    const commenting = overlay(page).locator('.tool-active', { hasText: 'Comment' });
    // A triple-click selects the paragraph up to the start of the next block.
    await page.getByText('Acme gives your team').click({ clickCount: 3 });
    await overlay(page).locator('.toolbar .tool', { hasText: 'Comment' }).click();
    await expect(overlay(page).locator('.composer textarea')).toBeFocused();
    await expect(overlay(page).locator('.composer .chip')).toContainText('Hero · p');
    await expect(commenting).toHaveCount(0);
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');

    // The selection was used up: the next comment picks.
    await page.keyboard.press('Escape');
    await page.keyboard.press('c');
    await expect(commenting).toHaveCount(1);
    await page.keyboard.press('Escape');

    // The shortcut takes the selection too: the heading's last words, dragged
    // backwards from the start of the paragraph below it.
    await page.evaluate(() => {
        const heading = document.querySelector('.hero h1')?.firstChild;
        const below = document.querySelector('.hero p')?.firstChild;
        if (!heading || !below) throw new Error('No hero');
        window.getSelection()?.setBaseAndExtent(below, 0, heading, 5);
    });
    await page.keyboard.press('c');
    await expect(overlay(page).locator('.composer .chip')).toContainText('Hero · h1');
    await expect(commenting).toHaveCount(0);

    // The agent gets the selected words with the element.
    const composer = overlay(page).locator('.composer textarea');
    await composer.fill('Make this bold');
    await composer.press('Enter');
    await expect
        .poll(() =>
            sent.map(text => JSON.parse(text)).find(message => message.type === 'thread.create'),
        )
        .toMatchObject({ context: { tagName: 'h1', selection: 'your product faster' } });
});

test('closes the thread once it is resolved', async ({ page }) => {
    await openWithPin(page);
    await overlay(page).locator('.pin .pin-body').first().click();
    const thread = overlay(page).locator('.thread');
    await expect(thread).toBeVisible();
    await thread.getByTitle('Resolve').click();
    await expect(thread).toHaveCount(0);
});

test("switches the project's agent in settings and remembers it", async ({ page }) => {
    await openPlayground(page);
    const settings = overlay(page).locator('.settings-panel');
    await overlay(page).locator('.tool[title="Settings"]').click();
    await settings.getByRole('button', { name: 'Agent', exact: true }).click();
    await expect(settings.getByRole('radio', { name: 'T3 Code' })).toBeChecked();

    await settings.getByText('Claude Code').click();
    await expect(overlay(page).locator('.status-button')).toHaveAttribute(
        'aria-label',
        /^Tencil status: Claude Code/,
        {
            timeout: 15_000,
        },
    );

    await page.reload();
    await overlay(page).locator('.tool[title="Settings"]').click();
    await settings.getByRole('button', { name: 'Agent', exact: true }).click();
    await expect(settings.getByRole('radio', { name: 'Claude Code' })).toBeChecked();

    await settings.getByText('T3 Code').click();
    await expect(overlay(page).locator('.status-button')).toHaveAttribute(
        'aria-label',
        /^Tencil status: T3 Code/,
    );
});

test('picks the agent and model new threads run on', async ({ page }) => {
    await openPlayground(page);
    // Pins the heading: near the top, the composer stays clear of the toolbar.
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    const composer = overlay(page).locator('.composer');
    const toggle = composer.locator('.model-toggle');
    // The default set in T3 Code.
    await expect(toggle).toHaveText('GPT Test');
    await toggle.click();
    await composer.getByRole('option', { name: 'Claude Test Mini' }).click();
    await expect(toggle).toHaveText('Claude Test Mini');

    // Saved for the project.
    await page.reload();
    await expect(overlay(page).locator('.status-dot.status-ok')).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await expect(toggle).toHaveText('Claude Test Mini');
    const input = composer.locator('textarea');
    await input.fill('Use the brand font');
    await input.press('Enter');
    await expect(overlay(page).locator('.thread .message-assistant')).toContainText('Updated it.', {
        timeout: 10_000,
    });

    // The new T3 Code thread runs on Claude.
    await overlay(page).locator('.thread').getByTitle('Close (Esc)').click();
    await overlay(page).locator('.tool[title="Pins"]').click();
    await overlay(page).getByRole('button', { name: 'T3 Code', exact: true }).click();
    const row = overlay(page).locator('.provider-item').filter({ hasText: 'Use the brand font' });
    await expect(row.getByRole('img', { name: 'Claude' })).toBeVisible();

    // Back to T3 Code's default for the tests after this one.
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await toggle.click();
    await composer.getByRole('option', { name: /^Default/ }).click();
    await expect(toggle).toHaveText('GPT Test');
});

test("changes a thread's model from its popover, for the rest of the thread", async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    const composer = overlay(page).locator('.composer');
    await composer.locator('.model-toggle').click();
    await composer.getByRole('option', { name: 'Claude Test', exact: true }).click();
    await composer.locator('textarea').fill('Tighten the heading');
    await composer.locator('textarea').press('Enter');
    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
        timeout: 10_000,
    });

    // The thread runs on Claude; this T3 Code can switch it to any agent's model.
    const toggle = thread.locator('.model-toggle');
    await expect(toggle).toHaveText('Claude Test');
    await toggle.click();
    await expect(thread.getByRole('option')).toHaveText([
        'GPT Test',
        'Claude Test',
        'Claude Test Mini',
    ]);
    await thread.getByRole('option', { name: 'Claude Test Mini' }).click();
    await expect(thread.locator('.message-system')).toHaveText('Switched to Claude Test Mini');
    await expect(toggle).toHaveText('Claude Test Mini');

    const reply = thread.locator('textarea');
    await reply.fill('And a little bolder');
    await reply.press('Enter');
    await expect(thread.locator('.message-assistant')).toHaveCount(2, { timeout: 10_000 });
    await expect(thread.locator('.message-system')).toHaveCount(1);
    await expect(toggle).toHaveText('Claude Test Mini');
    await thread.getByTitle('Close (Esc)').click();

    // Back to T3 Code's default for the tests after this one.
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await composer.locator('.model-toggle').click();
    await composer.getByRole('option', { name: /^Default/ }).click();
    await expect(composer.locator('.model-toggle')).toHaveText('GPT Test');
});

test('runs a new thread on a machine T3 Code links to', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    const composer = overlay(page).locator('.composer');
    const machine = composer.locator('.machine-toggle');
    await expect(machine).toHaveText('Studio');
    await machine.click();
    // An expired link is shown but can't be picked.
    await expect(composer.getByRole('option', { name: /VPS/ })).toBeDisabled();
    await composer.getByRole('option', { name: 'MacBook Pro' }).click();
    await expect(machine).toHaveText('MacBook Pro');
    // That machine's own models; nothing is picked, so it names the one that runs.
    const model = composer.locator('.model-toggle');
    await expect(model).toHaveText('Claude on the Mac');
    await model.click();
    await expect(composer.getByRole('option', { name: /^Default/ })).toContainText(
        'Claude on the Mac',
    );
    await composer.getByRole('option', { name: 'Small Claude on the Mac' }).click();
    await expect(model).toHaveText('Small Claude on the Mac');
    await expect(composer.locator('.hint')).toHaveCount(0);

    const input = composer.locator('textarea');
    await input.fill('Make the heading bolder');
    await input.press('Enter');
    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
        timeout: 15_000,
    });

    // Back to this machine for the tests after this one.
    await thread.getByTitle('Close (Esc)').click();
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await machine.click();
    await composer.getByRole('option', { name: /^Studio/ }).click();
    await expect(machine).toHaveText('Studio');
    // The Mac's pick isn't a model here, so this machine's default runs.
    await expect(composer.locator('.model-toggle')).toHaveText('GPT Test');
    await composer.locator('.model-toggle').click();
    await composer.getByRole('option', { name: /^Default/ }).click();
});

test("keeps a model picked here that a linked machine has but doesn't list", async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    const composer = overlay(page).locator('.composer');
    const machine = composer.locator('.machine-toggle');
    const model = composer.locator('.model-toggle');
    await model.click();
    await composer.getByRole('option', { name: 'Claude Test Mini' }).click();
    await machine.click();
    await composer.getByRole('option', { name: 'MacBook Pro' }).click();
    await expect(machine).toHaveText('MacBook Pro');
    await expect(model).toHaveText('Claude Test Mini');
    await model.click();
    await expect(composer.getByRole('option', { name: 'Claude Test Mini' })).toHaveAttribute(
        'aria-selected',
        'true',
    );

    // Back to this machine and its default for the tests after this one.
    await composer.getByRole('option', { name: /^Default/ }).click();
    await expect(model).toHaveText('Claude on the Mac');
    await machine.click();
    await composer.getByRole('option', { name: /^Studio/ }).click();
    await expect(machine).toHaveText('Studio');
    await expect(model).toHaveText('GPT Test');
});

test('closes the workspace and machine menus on a press outside them', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    const heading = page.getByRole('heading', { level: 1 });
    await heading.click();
    const composer = overlay(page).locator('.composer');
    const input = composer.locator('textarea');
    await input.fill('Make the heading bolder');

    // Each menu covers one side of the comment box: press on the other.
    for (const [name, x] of [
        ['workspace', 10],
        ['machine', 320],
    ] as const) {
        const toggle = composer.locator(`.${name}-toggle`);
        const menu = composer.locator('.menu-float');
        // Elsewhere in the comment box.
        await toggle.click();
        await expect(menu).toBeVisible();
        await input.click({ position: { x, y: 10 } });
        await expect(menu).toHaveCount(0);
        // On the page: the comment box stays, with what is typed in it.
        await toggle.click();
        await expect(menu).toBeVisible();
        await heading.click();
        await expect(menu).toHaveCount(0);
        await expect(input).toHaveValue('Make the heading bolder');
        // The toggle itself closes its menu, and doesn't open it again.
        await toggle.click();
        await expect(menu).toBeVisible();
        await toggle.click();
        await expect(menu).toHaveCount(0);
    }

    // From one menu straight to the other.
    await composer.locator('.workspace-toggle').click();
    await composer.locator('.machine-toggle').click();
    await expect(composer.locator('.workspace-menu')).toHaveCount(0);
    await expect(composer.getByRole('option', { name: 'MacBook Pro' })).toBeVisible();

    // A press inside still picks.
    const workspace = composer.locator('.workspace-toggle');
    await workspace.click();
    await composer.getByRole('option', { name: /New worktree/ }).click();
    await expect(workspace).toHaveText('New worktree');
    // Back to the checkout for the tests after this one.
    await workspace.click();
    await composer.getByRole('option', { name: /Current checkout/ }).click();
    await expect(workspace).toHaveText('Current checkout');
});

test('closes an open menu of the comment box with Escape, not the box', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    const composer = overlay(page).locator('.composer');
    const input = composer.locator('textarea');
    await input.fill('Make the heading bolder');
    const menu = composer.getByRole('listbox');
    // An Escape that closes a menu never gets to the page.
    await page.evaluate(() => {
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape') document.body.dataset.escaped = 'true';
        });
    });

    for (const name of [
        'composer-provider',
        'model-toggle',
        'machine-toggle',
        'workspace-toggle',
    ]) {
        const toggle = composer.locator(`.${name}`);
        // Focus moves without a press, which would close some of the menus by itself.
        const focuses = {
            toggle: () => expect(toggle).toBeFocused(),
            field: async () => {
                await input.focus();
                await expect(input).toBeFocused();
            },
            page: async () => {
                await toggle.evaluate((button: HTMLElement) => button.blur());
                expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
            },
        };
        for (const [where, focus] of Object.entries(focuses)) {
            await test.step(`${name}, focus on the ${where}`, async () => {
                await toggle.click();
                await focus();
                await expect(menu).toBeVisible();
                await page.keyboard.press('Escape');
                await expect(menu).toHaveCount(0);
                await expect(input).toHaveValue('Make the heading bolder');
            });
        }
    }
    await expect(page.locator('body')).not.toHaveAttribute('data-escaped');

    // Settings opened over the box takes its own Escape first.
    await composer.locator('.model-toggle').click();
    await overlay(page).locator('.tool[title="Settings"]').click();
    const settings = overlay(page).locator('.settings-panel');
    await settings.getByRole('button').first().focus();
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(menu).toBeVisible();

    // With the menu closed, the next Escape cancels the comment as before.
    await input.press('Escape');
    await expect(menu).toHaveCount(0);
    await input.press('Escape');
    await expect(composer).toHaveCount(0);
});

/** An iframe in a corner of the page, which keeps its presses to itself. */
async function addFrame(page: Page) {
    await page.evaluate(() => {
        const frame = document.createElement('iframe');
        frame.title = 'Preview';
        frame.srcdoc = '<p>Preview</p>';
        frame.style.cssText = 'position:fixed;left:0;bottom:0;width:150px;height:100px';
        document.body.append(frame);
    });
}

test('closes the workspace menu where no press is heard, and before the next comment', async ({
    page,
}) => {
    await openPlayground(page);
    await addFrame(page);
    await overlay(page).getByRole('button', { name: 'Ruler', exact: true }).click();
    await overlay(page).locator('.tool[title="Comment (C)"]').click();
    const heading = page.getByRole('heading', { level: 1 });
    await heading.click();
    const composer = overlay(page).locator('.composer');
    const input = composer.locator('textarea');
    await input.fill('Make the heading bolder');
    const toggle = composer.locator('.workspace-toggle');
    const menu = composer.locator('.workspace-menu');

    // In an iframe.
    await toggle.click();
    await expect(menu).toBeVisible();
    await page.frameLocator('iframe[title="Preview"]').getByText('Preview').click();
    await expect(menu).toHaveCount(0);

    // A measure-click, which the picker keeps to itself.
    await toggle.click();
    await expect(menu).toBeVisible();
    const card = page.getByRole('heading', { name: 'Hobby' });
    await card.hover();
    await page.keyboard.down('Alt');
    await expect(overlay(page).locator('.measure-target')).toHaveCount(1);
    await card.click({ modifiers: ['Alt'] });
    await page.keyboard.up('Alt');
    await expect(composer.locator('.composer-measure')).toBeVisible();
    await expect(menu).toHaveCount(0);
    await expect(input).toHaveValue('Make the heading bolder');

    // Left open while the comment box closes: the next one starts without it.
    await toggle.click();
    await expect(menu).toBeVisible();
    // Escape would close the menu first: pick again with the shortcut, from the page.
    await toggle.evaluate((button: HTMLElement) => button.blur());
    await page.keyboard.press('c');
    await expect(composer).toHaveCount(0);
    await heading.click();
    await expect(composer).toBeVisible();
    await expect(menu).toHaveCount(0);
});

test('tries a pin that could not start again, on the machine picked now', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    const composer = overlay(page).locator('.composer');
    const machine = composer.locator('.machine-toggle');
    await machine.click();
    await composer.getByRole('option', { name: 'Mac mini' }).click();
    await expect(machine).toHaveText('Mac mini');
    await composer.locator('textarea').fill('Make the heading blue');
    await composer.locator('textarea').press('Enter');

    // The project isn't there: trying again says so again.
    const thread = overlay(page).locator('.thread');
    const reason = thread.locator('.status-error');
    const tryAgain = thread.getByRole('button', { name: 'Try again' });
    await expect(reason).toContainText('Mac mini has no T3 Code project');
    await tryAgain.click();
    await expect(reason).toContainText('Mac mini has no T3 Code project');

    // Back to this machine, for this pin and the tests after this one.
    await thread.getByTitle('Close (Esc)').click();
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await machine.click();
    await composer.getByRole('option', { name: /^Studio/ }).click();
    await expect(machine).toHaveText('Studio');
    await page.keyboard.press('Escape');
    await expect(composer).toHaveCount(0);

    await overlay(page).locator('.pin .pin-body').last().click();
    await expect(thread.locator('.message-user')).toHaveText('Make the heading blue');
    await tryAgain.click();
    await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
        timeout: 15_000,
    });
    await expect(tryAgain).toHaveCount(0);
    await expect(thread.locator('.message-user')).toHaveCount(1);
    await expect(thread.locator('.machine-tag')).toHaveCount(0);
    await thread.getByTitle(/^Delete pin/).click();
});

test('says a reply was not sent, and sends it along with the next one', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    const composer = overlay(page).locator('.composer textarea');
    await composer.fill('Make the heading blue');
    await composer.press('Enter');

    const thread = overlay(page).locator('.thread');
    const answers = thread.locator('.message-assistant');
    const reason = thread.locator('.status-error');
    const note = thread.locator('.message-system');
    const working = thread.getByText('Working…');
    const reply = thread.locator('textarea');
    await expect(answers).toHaveCount(1, { timeout: 15_000 });
    await expect(working).toHaveCount(0);

    await reply.fill('Refuse this: make it bigger too');
    await reply.press('Enter');
    await expect(reason).toContainText('Usage limit reached. See example.com/usage.');
    await expect(working).toHaveCount(0);
    await expect(thread.locator('.message-user').last()).toHaveText(
        'Refuse this: make it bigger too',
    );
    await expect(note).toHaveText("Couldn't send this to the agent");

    await reply.fill('Try again, and take your time');
    await reply.press('Enter');
    await expect(working).toBeVisible();
    await expect(reason).toHaveCount(0);
    await expect(note).toHaveCount(0);
    await expect(thread.locator('.message-user')).toHaveCount(3);

    // The turn goes on without a reply that is refused meanwhile.
    await reply.fill('Refuse this as well');
    await reply.press('Enter');
    await expect(note).toHaveText(
        "Couldn't send this to the agent: Usage limit reached. See example.com/usage.",
    );
    await expect(note.getByRole('link')).toHaveAttribute('href', 'https://example.com/usage');
    await expect(working).toBeVisible();
    await expect(thread.locator('.message-working')).toHaveText('Try again, and take your time');
    await expect(answers).toHaveCount(2, { timeout: 15_000 });
    await expect(working).toHaveCount(0);
    await expect(reason).toHaveCount(0);
    await thread.getByTitle(/^Delete pin/).click();
});

test('clones the project onto a machine that lacks it, then starts there', async ({ page }) => {
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    const composer = overlay(page).locator('.composer');
    const machine = composer.locator('.machine-toggle');
    await machine.click();
    await composer.getByRole('option', { name: 'Mac mini' }).click();
    await expect(machine).toHaveText('Mac mini');
    const input = composer.locator('textarea');
    await input.fill('Make the heading green');
    await input.press('Enter');

    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.status-error')).toContainText('Mac mini has no T3 Code project');
    const folder = thread.getByLabel('New folder on Mac mini');
    await expect(folder).toHaveValue('/Users/me/Code/tencil');

    // A folder that's in use is refused; the offer stays, with what was typed.
    await folder.fill('/Users/me/Code/site');
    await folder.press('Enter');
    await expect(thread.locator('.status-error')).toContainText('is not empty', {
        timeout: 10_000,
    });
    await expect(folder).toHaveValue('/Users/me/Code/site');

    // Typed key by key: none of them is a shortcut of the overlay here.
    await folder.fill('');
    await folder.pressSequentially('/Users/me/Code/tencil');
    await expect(folder).toHaveValue('/Users/me/Code/tencil');
    await expect(composer).toHaveCount(0);
    await thread.getByRole('button', { name: 'Clone it there' }).click();
    await expect(thread.locator('.activity-title')).toContainText('Cloning tencil onto Mac mini');
    await expect(folder).toHaveCount(0);
    await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
        timeout: 15_000,
    });
    await expect(thread.locator('.machine-tag')).toHaveText('Mac mini');

    // Back to this machine for the tests after this one.
    await thread.getByTitle('Close (Esc)').click();
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await machine.click();
    await composer.getByRole('option', { name: /^Studio/ }).click();
    await expect(machine).toHaveText('Studio');
});

test('clones the project for a whole batch, then sends it', async ({ page }) => {
    await openPlayground(page);
    const composer = overlay(page).locator('.composer');
    const machine = composer.locator('.machine-toggle');
    const batchToggle = composer.getByRole('button', { name: 'Batch' });
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await machine.click();
    await composer.getByRole('option', { name: 'Workshop' }).click();
    await expect(machine).toHaveText('Workshop');
    await batchToggle.click();
    await composer.locator('textarea').fill('Make the heading wider');
    await composer.locator('textarea').press('Enter');
    await page.getByRole('button', { name: 'Choose Team' }).click();
    await composer.locator('textarea').fill('Rename to Company');
    await composer.locator('textarea').press('Enter');
    await page.keyboard.press('Escape');
    await overlay(page).getByRole('button', { name: 'Send 2' }).click();

    // Back in the queue, with the offer on each of them.
    const queued = overlay(page).locator('.pin.pin-queued');
    await expect(queued).toHaveCount(2);
    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.status-queued')).toContainText('Workshop has no T3 Code project');
    const folder = thread.getByLabel('New folder on Workshop');
    await expect(folder).toHaveValue('~/tencil');
    await folder.fill('tencil');
    await folder.press('Enter');
    await expect(thread.locator('.status-queued')).toContainText('Give the whole path');
    await folder.fill('~/tencil');
    await thread.getByRole('button', { name: 'Clone it there' }).click();
    await expect(thread.locator('.activity-title')).toContainText('Cloning tencil onto Workshop');
    await expect(thread.locator('.message-user')).toContainText(
        /#\d+ Make the heading wider\s+#\d+ Rename to Company/,
        { timeout: 10_000 },
    );
    await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
        timeout: 15_000,
    });
    await expect(queued).toHaveCount(0);

    // Back to this machine, one comment at a time, for the tests after this one.
    await thread.getByTitle('Close (Esc)').click();
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await batchToggle.click();
    await machine.click();
    await composer.getByRole('option', { name: /^Studio/ }).click();
    await expect(machine).toHaveText('Studio');
});

test('turns other machines off in settings', async ({ page }) => {
    await openPlayground(page);
    const settings = overlay(page).locator('.settings-panel');
    const otherMachines = settings.getByRole('switch', { name: /Other machines/ });
    const composer = overlay(page).locator('.composer');
    const openSettings = async () => {
        await overlay(page).locator('.tool[title="Settings"]').click();
        await settings.getByRole('button', { name: 'Agent', exact: true }).click();
    };

    await openSettings();
    await expect(otherMachines).toBeChecked();
    await otherMachines.click();
    await expect(otherMachines).not.toBeChecked();
    await page.keyboard.press('Escape');
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await expect(composer.locator('.model-toggle')).toBeVisible();
    await expect(composer.locator('.machine-toggle')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // On again for the tests after this one.
    await openSettings();
    await otherMachines.click();
    await expect(otherMachines).toBeChecked();
    await page.keyboard.press('Escape');
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await expect(composer.locator('.machine-toggle')).toHaveText('Studio');
});

test('lets Auto balance start a pin here, and the next one elsewhere while that works', async ({
    page,
}) => {
    await openPlayground(page);
    const composer = overlay(page).locator('.composer');
    const machine = composer.locator('.machine-toggle');
    const thread = overlay(page).locator('.thread');
    const comment = async (text: string) => {
        await page.keyboard.press('c');
        // Off the middle, where the pin of the agent that still works sits.
        await page.getByRole('heading', { level: 1 }).click({ position: { x: 20, y: 20 } });
        const input = composer.locator('textarea');
        await expect(input).toBeFocused();
        await input.fill(text);
        await input.press('Enter');
        await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
            timeout: 15_000,
        });
    };

    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await machine.click();
    await composer.getByRole('option', { name: 'Auto balance' }).click();
    await expect(machine).toHaveText('Auto balance');
    // It may pick this machine, where the model picked here counts.
    await expect(composer.locator('.model-toggle')).toBeVisible();
    await page.keyboard.press('Escape');

    // This machine has the most room and no agent working yet: the first pin starts here.
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await composer.locator('textarea').fill('Take your time and make the heading bolder');
    await composer.locator('textarea').press('Enter');
    await expect(thread.getByTitle('Stop')).toBeVisible();
    await expect(thread.locator('.machine-tag')).toHaveCount(0);
    await thread.getByTitle('Close (Esc)').click();

    // That agent still works here, so the next one goes to the machine without one.
    await comment('Make the heading smaller');
    await expect(thread.locator('.machine-tag')).toHaveText('MacBook Pro');
    await thread.getByTitle('Close (Esc)').click();
    await overlay(page).locator('.tool[title="Pins"]').click();
    const item = overlay(page).locator('.inbox-item', { hasText: 'Make the heading smaller' });
    await expect(item.locator('.inbox-item-meta')).toContainText('On MacBook Pro');
    await page.keyboard.press('Escape');

    // Back to this machine for the tests after this one.
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await machine.click();
    await composer.getByRole('option', { name: /^Studio/ }).click();
    await expect(machine).toHaveText('Studio');
});

/**
 * A comment waits for its element's source file, but not forever. After this a held file
 * holds the comment however slow the machine is: that one timer (1.5 s) never fires.
 */
async function waitForSources(page: Page) {
    await page.addInitScript(() => {
        const original = window.setTimeout.bind(window);
        window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
            ms === 1500 ? 0 : original(run, ms, ...rest)) as typeof window.setTimeout;
    });
}

/** Keeps a source file from being read, on an open page, until the returned function is called. */
async function holdSource(page: Page, file: string): Promise<() => void> {
    let release = () => {};
    const held = new Promise<void>(resolve => {
        release = resolve;
    });
    await page.route(`**/${file}`, async route => {
        await held;
        await route.continue();
    });
    return release;
}

test('leaves what you do while a comment saves alone', async ({ page }) => {
    await waitForSources(page);
    await openPlayground(page);
    const composer = overlay(page).locator('.composer');
    const input = composer.locator('textarea');
    const batchToggle = composer.getByRole('button', { name: 'Batch' });
    const comment = overlay(page).locator('.tool[title="Comment (C)"]');
    const queued = overlay(page).locator('.pin.pin-queued');

    const releaseHero = await holdSource(page, 'hero.tsx');
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await batchToggle.click();
    await input.fill('Make the heading bigger');
    await input.press('Enter');
    await page.keyboard.press('Escape');
    await expect(composer).toHaveCount(0);
    // Another comment goes out while the first one still saves.
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Team' }).click();
    await input.fill('Rename to Business');
    await input.press('Enter');
    await expect(queued).toHaveCount(1);
    // Done commenting: the first one doesn't start picking again once it is queued.
    await page.keyboard.press('Escape');
    await expect(comment).not.toHaveClass(/tool-active/);
    releaseHero();
    await expect(queued).toHaveCount(2);
    await expect(comment).not.toHaveClass(/tool-active/);

    // Straight on to selected text, in the same box: what is typed there stays.
    const releaseNavbar = await holdSource(page, 'navbar.tsx');
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await input.fill('Rename to Log in');
    await input.press('Enter');
    await page.getByRole('heading', { name: 'Hobby' }).selectText();
    await comment.click();
    await expect(composer.locator('.chip')).toContainText('h2');
    await input.fill('Make this one blue');
    await expect(queued).toHaveCount(2);
    releaseNavbar();
    await expect(queued).toHaveCount(3);
    await expect(input).toHaveValue('Make this one blue');

    // One comment at a time and an empty queue again, for the tests after this one.
    await batchToggle.click();
    await input.press('Escape');
    await expect(composer).toHaveCount(0);
    for (const left of [2, 1, 0]) {
        await queued.first().locator('.pin-body').click();
        await overlay(page)
            .locator('.thread')
            .getByTitle(/^Delete pin/)
            .click();
        await expect(queued).toHaveCount(left);
    }
});

test('sends a comment for the page it was made on, and keeps one that cannot go out', async ({
    page,
}) => {
    await waitForSources(page);
    const sent: Array<{ prompt: string; pageUrl: string }> = [];
    let online = true;
    let disconnect = () => {};
    await page.routeWebSocket(new RegExp(`:${ports.daemon}/`), ws => {
        if (!online) {
            void ws.close();
            return;
        }
        const server = ws.connectToServer();
        disconnect = () => {
            online = false;
            void ws.close();
        };
        ws.onMessage(data => {
            const message = JSON.parse(String(data));
            // Kept from the daemon, so no pin is left for the tests after this one.
            if (message.type === 'thread.create') sent.push(message);
            else server.send(data);
        });
    });
    await openPlayground(page);
    const releaseHero = await holdSource(page, 'hero.tsx');
    const input = overlay(page).locator('.composer textarea');
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await input.fill('Make the heading bigger');
    await input.press('Enter');
    await page.evaluate(() => history.pushState(null, '', '/elsewhere'));
    await expect(input).toHaveCount(0);
    expect(sent).toHaveLength(0);
    releaseHero();
    await expect.poll(() => sent.length).toBe(1);
    expect(new URL(sent[0]!.pageUrl).pathname).toBe('/');
    // The page the user went to doesn't get its thread opened.
    await expect(overlay(page).locator('.thread')).toHaveCount(0);

    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await input.fill('Make the heading red');
    disconnect();
    await expect(overlay(page).locator('.status-dot.status-ok')).toHaveCount(0);
    await input.press('Enter');
    await expect(overlay(page).locator('.toast')).toContainText('Not connected');
    await expect(input).toHaveValue('Make the heading red');
    expect(sent).toHaveLength(1);
});

test('keeps a reply that cannot go out, with its image, and sends it later', async ({ page }) => {
    const daemon = await routeDaemon(page);
    await openWithPin(page);
    await overlay(page).locator('.pin .pin-body').click();
    const thread = overlay(page).locator('.thread');
    const reply = thread.locator('textarea');
    await reply.fill('Also make it bigger');
    await pasteImage(reply);
    await expect(thread.locator('.prompt-image')).toHaveCount(1);

    daemon.disconnect();
    await expect(connected(page)).toHaveCount(0);
    await reply.press('Enter');
    await expect(overlay(page).locator('.toast')).toContainText('Not connected');
    await expect(reply).toHaveValue('Also make it bigger');
    await expect(thread.locator('.prompt-image')).toHaveCount(1);

    daemon.online = true;
    await expect(connected(page)).toHaveCount(1, { timeout: 10_000 });
    await reply.press('Enter');
    await expect(thread.locator('.message-user').last()).toHaveText('Also make it bigger');
    await expect(thread.locator('.message-assistant')).toHaveCount(2, { timeout: 10_000 });
    await expect(reply).toHaveValue('');
    await expect(thread.locator('.prompt-image')).toHaveCount(0);
    const replies = daemon.sent.filter(message => message.type === 'thread.reply');
    expect(replies).toEqual([
        expect.objectContaining({
            text: 'Also make it bigger',
            attachments: [expect.objectContaining({ mimeType: 'image/png' })],
        }),
    ]);
});

test('keeps a queued comment open when its change cannot be saved', async ({ page }) => {
    const daemon = await routeDaemon(page);
    await openPlayground(page);
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    const composer = overlay(page).locator('.composer');
    await composer.getByRole('button', { name: 'Batch' }).click();
    await composer.locator('textarea').fill('Make the heading bigger');
    await composer.locator('textarea').press('Enter');
    await expect(overlay(page).locator('.toolbar-hint')).toContainText('Click any element');
    await page.keyboard.press('Escape');
    await overlay(page).locator('.pin.pin-queued .pin-body').click();
    const thread = overlay(page).locator('.thread');
    const edit = thread.locator('textarea');
    await expect(edit).toHaveValue('Make the heading bigger');

    daemon.disconnect();
    await expect(connected(page)).toHaveCount(0);
    await edit.fill('Make the heading much bigger');
    await edit.press('Enter');
    await expect(overlay(page).locator('.toast')).toContainText('Not connected');
    await expect(edit).toHaveValue('Make the heading much bigger');

    daemon.online = true;
    await expect(connected(page)).toHaveCount(1, { timeout: 10_000 });
    await edit.press('Enter');
    await expect(thread).toHaveCount(0);
    await overlay(page).locator('.pin.pin-queued .pin-body').click();
    await expect(edit).toHaveValue('Make the heading much bigger');
});

test('opens a comment again that was closed while it saved and could not go out', async ({
    page,
}) => {
    await waitForSources(page);
    const daemon = await routeDaemon(page);
    await openPlayground(page);
    const releaseHero = await holdSource(page, 'hero.tsx');
    const composer = overlay(page).locator('.composer');
    const input = composer.locator('textarea');
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await input.fill('Make the heading bigger');
    await pasteImage(input);
    await expect(composer.locator('.prompt-image')).toHaveCount(1);
    await input.press('Enter');
    await page.keyboard.press('Escape');
    await expect(composer).toHaveCount(0);

    // Another comment is being written when the first one turns out not to go out.
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Team' }).click();
    await input.fill('Rename to Business');
    daemon.disconnect();
    await expect(connected(page)).toHaveCount(0);
    releaseHero();
    await expect(overlay(page).locator('.toast')).toContainText('Not connected');
    await expect(input).toHaveValue('Rename to Business');
    await expect(composer.locator('.prompt-image')).toHaveCount(0);

    // Out of the way: the first one is back, with all that was in it.
    await input.press('Escape');
    await expect(composer.locator('.chip')).toContainText('Hero');
    await expect(input).toHaveValue('Make the heading bigger');
    await expect(composer.locator('.prompt-image')).toHaveCount(1);

    daemon.online = true;
    await expect(connected(page)).toHaveCount(1, { timeout: 10_000 });
    await input.press('Enter');
    await expect(overlay(page).locator('.thread .message-user')).toHaveText(
        'Make the heading bigger',
    );
    await expect(composer).toHaveCount(0);
    const created = daemon.sent.filter(message => message.type === 'thread.create');
    expect(created).toEqual([
        expect.objectContaining({
            prompt: 'Make the heading bigger',
            attachments: [expect.objectContaining({ mimeType: 'image/png' })],
        }),
    ]);

    // Closed by hand, it stays closed.
    await overlay(page).locator('.thread').getByTitle('Close (Esc)').click();
    await expect(composer).toHaveCount(0);
});

test('lets a comment that came back be thrown away', async ({ page }) => {
    await waitForSources(page);
    const daemon = await routeDaemon(page);
    await openPlayground(page);
    const releaseHero = await holdSource(page, 'hero.tsx');
    const composer = overlay(page).locator('.composer');
    const input = composer.locator('textarea');
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await input.fill('Make the heading bigger');
    await input.press('Enter');
    await page.keyboard.press('Escape');
    await expect(composer).toHaveCount(0);
    daemon.disconnect();
    await expect(connected(page)).toHaveCount(0);
    releaseHero();
    await expect(input).toHaveValue('Make the heading bigger');
    await input.press('Escape');
    await expect(composer).toHaveCount(0);
    // The next comment starts empty, on its own element.
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Team' }).click();
    await expect(input).toHaveValue('');
});

test('sends a comment that came back where it was going', async ({ page }) => {
    await waitForSources(page);
    const daemon = await routeDaemon(page);
    await openWithPin(page);
    const releaseHero = await holdSource(page, 'hero.tsx');
    const composer = overlay(page).locator('.composer');
    const input = composer.locator('textarea');
    const target = composer.locator('.composer-provider');
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await target.click();
    await composer.locator('.target-option').nth(1).click();
    await composer.locator('.model-toggle').click();
    await composer.getByRole('option', { name: 'Claude Test Mini' }).click();
    await input.fill('Tighten the heading');
    await input.press('Enter');
    await page.keyboard.press('Escape');
    await expect(composer).toHaveCount(0);

    // The next one is for a new thread.
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Team' }).click();
    await target.click();
    await composer.locator('.target-option').first().click();
    await expect(target).toContainText('New T3 Code thread');
    daemon.disconnect();
    await expect(connected(page)).toHaveCount(0);
    releaseHero();
    await expect(overlay(page).locator('.toast')).toContainText('Not connected');
    await input.press('Escape');

    await expect(input).toHaveValue('Tighten the heading');
    await expect(target).toContainText('Make this button green');
    daemon.online = true;
    await expect(connected(page)).toHaveCount(1, { timeout: 10_000 });
    await expect(composer.locator('.model-toggle')).toHaveText('Claude Test Mini');
    daemon.sent.length = 0;
    await input.press('Enter');
    await expect
        .poll(() => daemon.sent.filter(message => message.type === 'thread.create'))
        .toEqual([
            expect.objectContaining({
                prompt: 'Tighten the heading',
                providerThreadId: expect.any(String),
                model: expect.stringContaining('claude'),
            }),
        ]);
    // Until the agent is done, so the next test starts without it.
    await expect(overlay(page).locator('.thread .message-assistant')).toHaveCount(2, {
        timeout: 10_000,
    });
});

test('leaves what you type in the page alone when a comment comes back', async ({ page }) => {
    await waitForSources(page);
    const daemon = await routeDaemon(page);
    await openPlayground(page);
    await page.evaluate(() => {
        const field = document.createElement('input');
        field.id = 'page-field';
        document.body.prepend(field);
    });
    const releaseHero = await holdSource(page, 'hero.tsx');
    const input = overlay(page).locator('.composer textarea');
    const field = page.locator('#page-field');
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await input.fill('Make the heading bigger');
    await input.press('Enter');
    await page.keyboard.press('Escape');
    await expect(input).toHaveCount(0);

    await field.click();
    await page.keyboard.type('Ada ');
    daemon.disconnect();
    await expect(connected(page)).toHaveCount(0);
    releaseHero();
    await expect(input).toHaveValue('Make the heading bigger');
    // The box takes focus, when it does, only after it is drawn.
    await page.waitForTimeout(300);
    await page.keyboard.type('Lovelace');
    await expect(field).toHaveValue('Ada Lovelace');
    await expect(input).toHaveValue('Make the heading bigger');
});

// The overlay looks every so often whether the page changed. A comment that fails between two
// looks must not open for a moment and then close for good.
for (const [when, noticed] of [
    ['just after you went to another page', false],
    ['just after you came back from another page', true],
] as const) {
    test(`keeps a comment that could not go out ${when}`, async ({ page }) => {
        // Here it looks when the test says so.
        await page.addInitScript(() => {
            const every = window.setInterval.bind(window);
            const held = window as unknown as { holdPageCheck?: boolean };
            window.setInterval = ((run: () => void, ms: number) =>
                every(() => {
                    if (ms !== 400 || !held.holdPageCheck) run();
                }, ms)) as typeof window.setInterval;
        });
        const holdPageCheck = (on: boolean) =>
            page.evaluate(hold => void Object.assign(window, { holdPageCheck: hold }), on);
        const goTo = (path: string) => page.evaluate(to => history.pushState(null, '', to), path);
        await waitForSources(page);
        const daemon = await routeDaemon(page);
        await openPlayground(page);
        const releaseHero = await holdSource(page, 'hero.tsx');
        const composer = overlay(page).locator('.composer');
        const input = composer.locator('textarea');
        await page.keyboard.press('c');
        await page.getByRole('heading', { level: 1 }).click();
        await input.fill('Make the heading bigger');
        await input.press('Enter');
        daemon.disconnect();
        await expect(connected(page)).toHaveCount(0);

        if (noticed) {
            await goTo('/elsewhere');
            await expect(composer).toHaveCount(0);
        }
        await holdPageCheck(true);
        await goTo(noticed ? '/' : '/elsewhere');
        releaseHero();
        await expect(overlay(page).locator('.toast')).toContainText('Not connected');
        if (noticed) await expect(composer).toHaveCount(0);
        await holdPageCheck(false);
        if (!noticed) {
            await expect(composer).toHaveCount(0);
            await goTo('/');
        }
        await expect(input).toHaveValue('Make the heading bigger');
    });
}

test('keeps a comment on its pin when the model of its thread cannot be switched', async ({
    page,
}) => {
    await page.routeWebSocket(new RegExp(`:${ports.daemon}/`), ws => {
        const server = ws.connectToServer();
        ws.onMessage(data => {
            const message = JSON.parse(String(data));
            // Offered when it was picked, and gone by the time the comment is sent.
            if (message.model) message.model = 'claudeAgent/claude-gone';
            server.send(JSON.stringify(message));
        });
    });
    await openWithPin(page);
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    const composer = overlay(page).locator('.composer');
    await composer.locator('.composer-provider').click();
    await composer.locator('.target-option').nth(1).click();
    await composer.locator('.model-toggle').click();
    await composer.getByRole('option', { name: 'Claude Test Mini' }).click();
    await composer.locator('textarea').fill('Tighten the heading');
    await composer.locator('textarea').press('Enter');

    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.status-error')).toContainText("Couldn't switch the model");
    await expect(thread.locator('.message-user').last()).toHaveText('Tighten the heading');
    await expect(thread.locator('.message-system')).toHaveText("Couldn't send this to the agent");
    await expect(overlay(page).locator('.toast')).toHaveCount(0);

    // On the model the thread has: nothing says it switched after all.
    await thread.locator('textarea').fill('Go on');
    await thread.locator('textarea').press('Enter');
    await expect(thread.locator('.message-assistant')).toHaveCount(2, { timeout: 10_000 });
    await expect(thread.locator('.message-system')).toHaveCount(0);
    await expect(thread.locator('.model-toggle')).toHaveText('GPT Test');
});

test('queues several comments and sends them as one thread', async ({ page }) => {
    await openPlayground(page);
    const composer = overlay(page).locator('.composer');
    const batchToggle = composer.getByRole('button', { name: 'Batch' });
    const batchMode = overlay(page).getByRole('switch', { name: /Batch mode/ });
    // Batch mode is on by default, so the comment box offers the toggle right away.
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await batchToggle.click();
    await composer.locator('textarea').fill('Make the heading bigger');
    await composer.locator('textarea').press('Enter');

    // Queued, and straight back to picking the next element.
    await expect(overlay(page).locator('.toolbar-hint')).toContainText('Click any element');
    await page.getByRole('button', { name: 'Choose Team' }).click();
    await expect(composer.locator('.composer-batch')).toHaveText('→ Batch · 1 queued');
    await composer.locator('textarea').fill('Rename to Business');
    await composer.locator('textarea').press('Enter');
    await page.keyboard.press('Escape');

    const queued = overlay(page).locator('.pin.pin-queued');
    await expect(queued).toHaveCount(2);
    // Survives a reload, and can still be rewritten before sending.
    await page.reload();
    await expect(queued).toHaveCount(2, { timeout: 15_000 });
    await queued.first().locator('.pin-body').click();
    const edit = overlay(page).locator('.thread textarea');
    await expect(edit).toHaveValue('Make the heading bigger');
    await edit.fill('Make the heading much bigger');
    await edit.press('Enter');

    await overlay(page).getByRole('button', { name: 'Send 2' }).click();
    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.message-user')).toContainText(
        /#\d+ Make the heading much bigger\s+#\d+ Rename to Business/,
    );
    await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
        timeout: 10_000,
    });
    await expect(queued).toHaveCount(0);
    await expect(overlay(page).getByRole('button', { name: /^Send \d/ })).toHaveCount(0);

    // Turning batch mode off in the settings takes the toggle away again.
    await overlay(page).locator('.tool[title="Settings"]').click();
    await overlay(page).getByRole('button', { name: 'Tools' }).click();
    await expect(batchMode).toBeChecked();
    await batchMode.click();
    await expect(batchMode).not.toBeChecked();
    await page.keyboard.press('Escape');
    await page.keyboard.press('c');
    await page.getByRole('heading', { level: 1 }).click();
    await expect(batchToggle).toHaveCount(0);
});

test("opens settings on the project's page, with how it was detected", async ({ page }) => {
    await openPlayground(page);
    await overlay(page).locator('.tool[title="Settings"]').click();
    const panel = overlay(page).locator('.settings-panel');
    const nav = panel.locator('.settings-nav-project');
    await expect(nav).toHaveText('Project');
    await expect(nav).toHaveAttribute('aria-current', 'page');

    // The playground loads Tencil through the Vite plugin, which passes its git root.
    const detection = panel.locator('.detection');
    await expect(detection.locator('.detection-badge')).toHaveText('Automatic');
    await expect(detection).toContainText('the Vite or Next.js plugin passed along');
    await detection.getByRole('button', { name: 'Change' }).click();
    await expect(panel.locator('.detection-search')).toBeFocused();
    await expect(panel.locator('.detection-list')).toContainText(/No other projects|\//);
    await detection.getByRole('button', { name: 'Cancel' }).click();
    await expect(panel.locator('.detection-picker')).toHaveCount(0);
});

test('hides the whole dock from settings and brings it back with Alt+T', async ({ page }) => {
    await openPlayground(page);
    await pinElement(page, 'Choose Pro', 'Round the corners');
    const toolbar = overlay(page).locator('.toolbar');
    const pins = overlay(page).locator('.pin');
    await expect(pins).toHaveCount(1);

    await overlay(page).locator('.tool[title="Settings"]').click();
    await overlay(page).getByRole('button', { name: 'Dock' }).click();
    await overlay(page)
        .getByRole('switch', { name: /Hide the dock/ })
        .click();
    await expect(toolbar).toHaveCount(0);
    await expect(pins).toHaveCount(0);
    await expect(overlay(page).getByRole('status')).toContainText('Tencil is hidden');

    // Hidden, the other shortcuts leave the page alone, and it stays hidden across reloads.
    await page.keyboard.press('c');
    await expect(overlay(page).locator('.toolbar-hint')).toHaveCount(0);
    const mounted = page.waitForEvent('console', message =>
        message.text().startsWith('Tencil is hidden'),
    );
    await page.reload();
    await mounted;
    await expect(toolbar).toHaveCount(0);

    await page.keyboard.press('Alt+t');
    await expect(toolbar).toBeVisible({ timeout: 15_000 });
    await expect(pins).toHaveCount(1);
    await page.keyboard.press('Alt+t');
    await expect(toolbar).toHaveCount(0);
    await overlay(page).getByRole('status').getByRole('button', { name: 'Undo' }).click();
    await expect(toolbar).toBeVisible();
});

test('records a new Comment shortcut, uses it, swaps and resets', async ({ page }) => {
    await openPlayground(page);
    const panel = overlay(page).locator('.settings-panel');
    const hint = overlay(page).locator('.toolbar-hint');
    const commentKey = panel.getByRole('button', { name: 'Comment', exact: true });
    const rulerKey = panel.getByRole('button', { name: 'Ruler', exact: true });
    await overlay(page).locator('.tool[title="Settings"]').click();
    await panel.getByRole('button', { name: 'Shortcuts' }).click();
    await expect(commentKey).toHaveText('C');

    // Shortcuts the browser needs are refused, with the reason.
    await commentKey.click();
    await page.keyboard.press('Control+w');
    await expect(panel.getByRole('alert')).toContainText('already uses');

    await page.keyboard.press('Shift+K');
    await expect(commentKey).toHaveText(/^(⇧K|Shift\+K)$/);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);

    // The new key works straight away, and the old one leaves the page alone.
    await expect(overlay(page).locator('.tool[title^="Comment"] kbd')).toHaveText(/K$/);
    await page.keyboard.press('c');
    await expect(hint).toHaveCount(0);
    await page.keyboard.press('Shift+K');
    await expect(hint).toContainText('Click any element');
    await page.keyboard.press('Escape');

    // Taking a key another action has asks first, then swaps them.
    await overlay(page).locator('.tool[title="Settings"]').click();
    await rulerKey.click();
    await page.keyboard.press('Shift+K');
    await expect(panel.getByRole('alert')).toContainText('already used for Comment');
    await panel.getByRole('button', { name: 'Swap' }).click();
    await expect(rulerKey).toHaveText(/K$/);
    await expect(commentKey).toHaveText('R');

    await panel.getByRole('button', { name: 'Reset to defaults' }).click();
    await expect(commentKey).toHaveText('C');
    await expect(rulerKey).toHaveText('R');
});

test('starts dark and saves the theme on the machine, not just the browser', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await openPlayground(page);
    const root = overlay(page).locator('.root');
    await expect(root).toHaveClass(/\bdark\b/);

    await overlay(page).locator('.tool[title="Settings"]').click();
    await overlay(page).getByRole('button', { name: 'Appearance' }).click();
    await overlay(page).locator('.settings-segmented label', { hasText: 'Light' }).click();
    await expect(root).not.toHaveClass(/\bdark\b/);

    // With the browser's copy gone, the daemon still has it: it applies once connected.
    await page.evaluate(() => localStorage.removeItem('tencil:theme'));
    await page.reload();
    await expect(overlay(page).locator('.status-dot.status-ok')).toBeVisible({ timeout: 15_000 });
    await expect(root).not.toHaveClass(/\bdark\b/);

    // System follows the browser, live.
    await overlay(page).locator('.tool[title="Settings"]').click();
    await overlay(page).getByRole('button', { name: 'Appearance' }).click();
    await overlay(page).locator('.settings-segmented label', { hasText: 'System' }).click();
    await expect(root).not.toHaveClass(/\bdark\b/);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(root).toHaveClass(/\bdark\b/);

    // The daemon is shared by the tests that follow.
    await overlay(page).locator('.settings-segmented label', { hasText: 'Dark' }).click();
});

test("stands beside Next.js's dev tools button in its corner", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('tencil:dock', 'bottom-left'));
    await openPlayground(page);
    // The same structure Next.js renders: an open shadow root holding #devtools-indicator.
    await page.evaluate(() => {
        const portal = document.createElement('nextjs-portal');
        const root = portal.attachShadow({ mode: 'open' });
        root.innerHTML =
            '<div id="devtools-indicator" style="position:fixed;left:20px;bottom:20px;width:36px;height:36px"></div>';
        document.body.append(portal);
    });
    const wrap = overlay(page).locator('.toolbar-wrap');
    await expect(wrap).toHaveCSS('left', '64px');

    // Somewhere else, no shift.
    await page.evaluate(() => {
        const indicator = document
            .querySelector('nextjs-portal')
            ?.shadowRoot?.getElementById('devtools-indicator');
        indicator?.setAttribute(
            'style',
            'position:fixed;right:20px;bottom:20px;width:36px;height:36px',
        );
    });
    await expect(wrap).toHaveCSS('left', '20px');
});

test('measures spacing with Alt and sends it with the comment', async ({ page }) => {
    const sent: string[] = [];
    page.on('websocket', socket =>
        socket.on('framesent', frame => {
            if (typeof frame.payload === 'string') sent.push(frame.payload);
        }),
    );
    await openPlayground(page);
    const card = page.locator('article', { has: page.getByRole('button', { name: 'Choose Pro' }) });
    const button = card.getByRole('button', { name: 'Choose Pro' });

    // Hovering shows the box model once the ruler is on: the button's padding, the card's gap.
    await overlay(page).getByRole('button', { name: 'Ruler', exact: true }).click();
    await overlay(page).locator('.tool[title="Comment (C)"]').click();
    await button.hover();
    await expect(overlay(page).locator('.band-value-padding')).toHaveText(['12', '20', '12', '20']);
    await card.hover({ position: { x: 4, y: 4 } });
    await expect(overlay(page).locator('.band-value-gap').first()).toHaveText('12');

    // Alt: distances to the parent instead, without moving the mouse.
    await button.hover();
    await page.keyboard.down('Alt');
    await expect(overlay(page).locator('.band')).toHaveCount(0);
    // The card's 1px border plus its 24px padding.
    await expect(overlay(page).locator('.guide-value').filter({ hasText: /^25$/ })).toHaveCount(3);

    // Alt-click pins it with the spacing to its parent.
    await button.click({ modifiers: ['Alt'] });
    await page.keyboard.up('Alt');
    const measured = overlay(page).locator('.composer-measure');
    await expect(measured).toContainText('Parent');
    await expect(measured).toContainText('25 right, 25 below, 25 left');

    // With the comment open, Alt-click another element to measure against it instead.
    const heading = card.getByRole('heading', { name: 'Pro' });
    await heading.hover();
    await page.keyboard.down('Alt');
    await expect(overlay(page).locator('.measure-target')).toHaveCount(1);
    await heading.click({ modifiers: ['Alt'] });
    await page.keyboard.up('Alt');
    await expect(measured).toContainText('h2');
    await expect(measured).not.toContainText('Parent');

    const composer = overlay(page).locator('.composer textarea');
    await expect(composer).toBeFocused();
    await composer.fill('Move the button closer to the heading');
    await composer.press('Enter');

    await expect
        .poll(() =>
            sent.map(text => JSON.parse(text)).find(message => message.type === 'thread.create'),
        )
        .toMatchObject({
            context: {
                box: { padding: [12, 20, 12, 20] },
                spacing: { to: expect.stringContaining('h2'), top: expect.any(Number) },
            },
        });
});

test('starts with the ruler off and hides it in settings', async ({ page }) => {
    await openPlayground(page);
    const ruler = overlay(page).getByRole('button', { name: 'Ruler', exact: true });
    await expect(ruler).toHaveAttribute('aria-pressed', 'false');

    // Off: picking shows a plain highlight, and Alt measures nothing.
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Pro' }).hover();
    await expect(overlay(page).locator('.highlight')).toBeVisible();
    await expect(overlay(page).locator('.band')).toHaveCount(0);
    await page.keyboard.down('Alt');
    await expect(overlay(page).locator('.guide')).toHaveCount(0);
    await page.keyboard.up('Alt');
    await page.keyboard.press('Escape');

    // Turned on (R), it stays on across reloads.
    await page.keyboard.press('r');
    await expect(ruler).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(ruler).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });

    // The project setting takes the button away altogether.
    await overlay(page).locator('.tool[title="Settings"]').click();
    await overlay(page).getByRole('button', { name: 'Tools' }).click();
    const setting = overlay(page).getByRole('switch', { name: /Ruler/ });
    await expect(setting).toBeChecked();
    await setting.click();
    await expect(ruler).toHaveCount(0);
    await setting.click();
    await expect(ruler).toHaveCount(1);
});

test('measures with Alt outside comment mode and comments on the selection', async ({ page }) => {
    const sent: string[] = [];
    page.on('websocket', socket =>
        socket.on('framesent', frame => {
            if (typeof frame.payload === 'string') sent.push(frame.payload);
        }),
    );
    await openPlayground(page);
    await overlay(page).getByRole('button', { name: 'Ruler', exact: true }).click();
    const card = page.locator('article', { has: page.getByRole('button', { name: 'Choose Pro' }) });
    const button = card.getByRole('button', { name: 'Choose Pro' });

    // Without comment mode: nothing until Alt, then the box model and distances to the parent.
    await button.hover();
    await expect(overlay(page).locator('.highlight')).toHaveCount(0);
    await page.keyboard.down('Alt');
    await expect(overlay(page).locator('.band-value-padding')).toHaveText(['12', '20', '12', '20']);
    await expect(overlay(page).locator('.guide-value').filter({ hasText: /^25$/ })).toHaveCount(3);

    // Alt-click selects the button to measure from; Alt-hover measures to the heading.
    await button.click({ modifiers: ['Alt'] });
    await expect(overlay(page).locator('.measure-box')).toHaveCount(1);
    await card.getByRole('heading', { name: 'Pro' }).hover();
    await expect(overlay(page).locator('.measure-target')).toHaveCount(1);
    await page.keyboard.up('Alt');
    await expect(overlay(page).locator('.toolbar-hint')).toContainText('C to comment');

    // C comments on the selection, with the spacing it measured.
    await page.keyboard.press('c');
    await expect(overlay(page).locator('.composer-measure')).toContainText('h2');
    const composer = overlay(page).locator('.composer textarea');
    await composer.fill('Tighten the space above the button');
    await composer.press('Enter');
    await expect
        .poll(() =>
            sent.map(text => JSON.parse(text)).find(message => message.type === 'thread.create'),
        )
        .toMatchObject({
            context: { tagName: 'button', spacing: { to: expect.stringContaining('h2') } },
        });
});

test('shows the version in settings and offers the update, with a fallback when it fails', async ({
    page,
    context,
}) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openPlayground(page);
    // The fake registry says 99.0.0 is out: the settings button gets a dot.
    const button = overlay(page).locator('.tool[title="Settings"]');
    await expect(button.locator('.tool-dot')).toBeVisible();
    await button.click();
    await overlay(page).getByRole('button', { name: 'About (update available)' }).click();

    const about = overlay(page).getByRole('region', { name: 'About Tencil' });
    await expect(about.locator('.settings-version')).toHaveText(/^v\d+\.\d+\.\d+/);
    await expect(about).toContainText('Tencil 99.0.0 is available.');
    await expect(about.getByRole('link', { name: "What's new" })).toHaveAttribute(
        'href',
        'https://tencil.dev/changelog/99-0-0',
    );
    await expect(about.getByRole('link', { name: 'Changelog' })).toHaveAttribute(
        'href',
        'https://tencil.dev/changelog',
    );

    // It has no package to install, so the update fails and the old daemon stays.
    await about.getByRole('button', { name: 'Update' }).click();
    const failure = about.getByRole('alert');
    await expect(failure).toContainText("Couldn't update", { timeout: 60_000 });
    await expect(failure).toContainText('is still running');
    await expect(failure.locator('code')).toHaveText('npx tencil@latest setup');
    await expect(overlay(page).locator('.status-dot.status-ok')).toBeVisible();
    await expect(button.locator('.tool-dot')).toHaveCount(0);

    await failure.getByRole('button', { name: 'Copy' }).click();
    await expect(failure.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        'npx tencil@latest setup',
    );
    await expect(about.getByRole('button', { name: 'Try again' })).toBeEnabled();
});

test('resolves every done pin on the page at once', async ({ page }) => {
    await openPlayground(page);
    await pinElement(page, 'Choose Team', 'Rename to Business');
    await expect(overlay(page).locator('.thread .message-assistant')).toContainText('Updated it.', {
        timeout: 10_000,
    });
    await page.keyboard.press('Escape');
    // Only finished pins are resolved, so wait for this one to finish too.
    await expect(overlay(page).locator('.pin-working')).toHaveCount(0);

    await overlay(page).locator('.tool[title="Pins"]').click();
    const resolve = overlay(page).getByRole('button', { name: /^Resolve \d+ done$/ });
    await expect(resolve).toBeVisible();
    await resolve.click();
    await expect(resolve).toHaveCount(0);
    await expect(overlay(page).locator('.inbox-item')).toHaveCount(0);
    await expect(overlay(page).locator('.pin:not(.pin-leaving)')).toHaveCount(0);
});

test('comments inside a modal sheet without closing it', async ({ page }) => {
    await openPlayground(page);
    await page.getByRole('button', { name: 'View details' }).click();
    const sheet = page.getByRole('dialog', { name: 'Account details' });
    await expect(sheet).toBeVisible();

    // The toolbar is outside the sheet, but pressing it is no reason to close it.
    await overlay(page).locator('.tool', { hasText: 'Comment' }).click();
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Approve account' }).click();
    await expect(sheet).toBeVisible();

    // The sheet traps focus; the composer still keeps it.
    const composer = overlay(page).locator('.composer textarea');
    await expect(composer).toBeFocused();
    await composer.pressSequentially('Make this green');
    await expect(composer).toHaveValue('Make this green');
    await expect(sheet).toBeVisible();

    // The sheet locks scrolling outside itself; Tencil's panels still scroll.
    const blocked = await composer.evaluate(
        element =>
            !element.dispatchEvent(
                new WheelEvent('wheel', {
                    deltaY: 40,
                    bubbles: true,
                    cancelable: true,
                    composed: true,
                }),
            ),
    );
    expect(blocked).toBe(false);

    // Escape cancels the comment and leaves the sheet open.
    await composer.press('Escape');
    await expect(overlay(page).locator('.composer')).toHaveCount(0);
    await expect(sheet).toBeVisible();
});

test('keeps a box that reaches below a page shorter than the window', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1200 });
    await openPlayground(page);
    const pageBottom = await page.evaluate(() => document.body.getBoundingClientRect().bottom);
    expect(pageBottom).toBeLessThan(1000);
    await page.keyboard.press('c');
    await page.mouse.move(200, pageBottom - 100);
    await page.mouse.down();
    await page.mouse.move(900, pageBottom + 300, { steps: 3 });
    await page.mouse.up();
    await expect(overlay(page).locator('.composer .chip')).toHaveText(/^Area/);
    const box = (await overlay(page).locator('.area-box').boundingBox())!;
    expect(box.y).toBeCloseTo(pageBottom - 100, 0);
    expect(box.height).toBeCloseTo(400, 0);
    await page.keyboard.press('Escape');
});

test('drags a box over parts of two sections and comments on the area', async ({ page }) => {
    const sent: string[] = [];
    page.on('websocket', socket =>
        socket.on('framesent', frame => {
            if (typeof frame.payload === 'string') sent.push(frame.payload);
        }),
    );
    await openPlayground(page);
    // Screenshots are a setting, off by default: on for this test, off again at its end.
    const screenshotSetting = async () => {
        await overlay(page).locator('.tool[title="Settings"]').click();
        await overlay(page).getByRole('button', { name: 'Tools' }).click();
        await overlay(page)
            .getByRole('switch', { name: /Screenshot/ })
            .click();
        await page.keyboard.press('Escape');
    };
    await screenshotSetting();
    const text = (await page.locator('.hero > p').boundingBox())!;
    const cards = (await page.locator('.pricing').boundingBox())!;
    const details = (await page.getByRole('button', { name: 'View details' }).boundingBox())!;
    const dragOver = async (x0: number, y0: number, x1: number, y1: number) => {
        await page.mouse.move(x0, y0);
        await page.mouse.down();
        await page.mouse.move(x1, y1, { steps: 3 });
    };

    // A box dragged within a button doesn't press it.
    await page.keyboard.press('c');
    await dragOver(details.x + 4, details.y + 4, details.x + details.width - 4, details.y + 30);
    await page.mouse.up();
    await expect(overlay(page).locator('.composer .chip')).toHaveText('Area');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Escape drops the box, and letting go then picks nothing.
    await page.keyboard.press('c');
    await dragOver(details.x + 4, details.y + 4, details.x + details.width - 4, details.y + 30);
    await page.keyboard.press('Escape');
    await expect(overlay(page).locator('.area-box')).toHaveCount(0);
    await page.mouse.up();
    await expect(overlay(page).locator('.composer')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // From the hero's text down into the top of the pricing cards: neither is fully inside.
    await page.keyboard.press('c');
    await page.mouse.move(text.x - 20, text.y + 4);
    await page.mouse.down();
    await page.mouse.move(text.x + 100, text.y + 100, { steps: 3 });
    await expect(overlay(page).locator('.area-box')).toHaveCount(1);
    await page.mouse.move(text.x + text.width * 0.6, cards.y + 80, { steps: 3 });
    await page.mouse.up();

    await expect(overlay(page).locator('.composer .chip')).toHaveText('Area · 2 elements');
    const composer = overlay(page).locator('.composer textarea');
    await expect(composer).toBeFocused();
    await composer.fill('Make this take less space vertically');
    await composer.press('Enter');

    const created = () =>
        sent.map(frame => JSON.parse(frame)).find(message => message.type === 'thread.create');
    await expect.poll(created).toBeTruthy();
    const message = created();
    expect(message.context.tagName).toBe('main');
    const nodes = message.context.area.nodes as Array<{ depth: number; html: string }>;
    expect(nodes.filter(node => node.depth === 1).map(node => node.html)).toEqual([
        '<section class="hero">',
        '<section id="pricing" class="pricing">',
    ]);
    // On by default for an area: it's often about how it looks.
    expect(message.attachments).toHaveLength(1);
    await expect(overlay(page).locator('.thread .chip')).toContainText('Area in App');
    await page.keyboard.press('Escape');
    await screenshotSetting();
});

test('comments inside a native modal dialog', async ({ page }) => {
    await openPlayground(page);
    await page.getByRole('button', { name: 'Place order' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm order' });
    await expect(dialog).toBeVisible();

    // Everything outside a modal dialog is inert, so the overlay moves into it.
    await overlay(page).locator('.tool', { hasText: 'Comment' }).click();
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog).toBeVisible();

    const composer = overlay(page).locator('.composer textarea');
    await expect(composer).toBeFocused();
    await composer.pressSequentially('Make this green');
    await expect(composer).toHaveValue('Make this green');

    // Escape cancels the comment and leaves the dialog open.
    await composer.press('Escape');
    await expect(overlay(page).locator('.composer')).toHaveCount(0);
    await expect(dialog).toBeVisible();

    // Once the dialog closes, the overlay is back on <body>.
    await dialog.evaluate(element => (element as HTMLDialogElement).close());
    await expect(page.locator('body > tencil-overlay')).toHaveCount(1);
    await expect(overlay(page).locator('.status-dot.status-ok')).toBeVisible();
});

test('keeps focus in the composer next to a modal that traps focus on the document', async ({
    page,
}) => {
    await openPlayground(page);
    await page.getByRole('button', { name: 'Finish round' }).click();
    const modal = page.getByRole('dialog', { name: 'Did they finish?' });
    await expect(modal.getByRole('button', { name: 'Yes' })).toBeFocused();

    await overlay(page).locator('.tool', { hasText: 'Comment' }).click();
    // The picker takes the press, so the modal stays open.
    await modal.getByRole('button', { name: 'Yes' }).click();
    await expect(modal).toBeVisible();

    const composer = overlay(page).locator('.composer textarea');
    await expect(composer).toBeFocused();
    await composer.pressSequentially('Make this green');
    await expect(composer).toHaveValue('Make this green');
    await expect(composer).toBeFocused();
});

test('comments inside an open select without closing it', async ({ page }) => {
    await openPlayground(page);
    await page.getByRole('combobox', { name: 'Timezone' }).click();
    const list = page.getByRole('listbox');
    await expect(list).toBeVisible();

    // Base UI closes on presses outside it, caught on the document before the overlay.
    await overlay(page).locator('.tool', { hasText: 'Comment' }).click();
    await expect(list).toBeVisible();
    const option = page.getByRole('option', { name: 'Asia/Tokyo' });
    await option.hover();
    await option.click();
    await expect(list).toBeVisible();

    const composer = overlay(page).locator('.composer textarea');
    await expect(composer).toBeFocused();
    await composer.pressSequentially('Make this bold');
    await expect(composer).toHaveValue('Make this bold');
    await composer.click();
    await expect(list).toBeVisible();

    // Escape cancels the comment and leaves the select open.
    await composer.press('Escape');
    await expect(overlay(page).locator('.composer')).toHaveCount(0);
    await expect(list).toBeVisible();

    // Sending a comment leaves it open too.
    await overlay(page).locator('.tool', { hasText: 'Comment' }).click();
    await option.hover();
    await option.click();
    await composer.fill('Make this bold');
    await composer.press('Enter');
    await expect(overlay(page).locator('.thread .message-user')).toHaveText('Make this bold');
    await expect(list).toBeVisible();
});

/**
 * Opens a made-up pin with one comment of the viewer's own, and collects what is sent to it.
 * `fields` replace the pin's own, `ready` what the daemon says about itself. `daemon` gets a
 * way to disconnect it.
 */
async function openOwnComment(
    page: Page,
    fields: Record<string, unknown> = {},
    ready: Record<string, unknown> = {},
    daemon: Partial<Daemon> = {},
) {
    // Comments are Tencil Cloud's: turn them on in the daemon's `ready`, with a comment of the viewer's.
    const viewer = { id: '1', name: 'Ada', login: 'ada', access: 'write' };
    const now = new Date().toISOString();
    const comment = {
        id: 'comment:1',
        role: 'comment',
        text: 'Stretch the period',
        streaming: false,
        createdAt: now,
        author: { id: '1', name: 'Ada', login: 'ada' },
    };
    const sent: Array<Record<string, unknown>> = [];
    await page.routeWebSocket(new RegExp(`:${ports.daemon}/`), ws => {
        if (daemon.online === false) {
            void ws.close();
            return;
        }
        daemon.disconnect = () => {
            daemon.online = false;
            void ws.close();
        };
        const server = ws.connectToServer();
        server.onMessage(data => {
            const message = JSON.parse(String(data));
            if (message.type === 'ready' && daemon.signIn) {
                ws.send(JSON.stringify({ type: 'auth.required', signIn: {} }));
                return;
            }
            if (message.type === 'ready') {
                message.viewer = viewer;
                message.comments = true;
                message.members = [];
                message.threads = [
                    ...message.threads,
                    {
                        id: 'hand-off-pin',
                        title: 'Stretch the period',
                        status: 'idle',
                        resolved: false,
                        messages: [comment],
                        provider: { id: 't3code' },
                        createdAt: now,
                        updatedAt: now,
                        ...fields,
                    },
                ];
                Object.assign(message, ready);
            }
            ws.send(JSON.stringify(message));
        });
        ws.onMessage(data => {
            const message = JSON.parse(String(data));
            // The daemon doesn't know the made-up pin.
            if (message.threadId === 'hand-off-pin') sent.push(message);
            else server.send(data);
        });
    });
    await openPlayground(page);
    await overlay(page).locator('.tool[title="Pins"]').click();
    // Without an element it's on no page.
    await overlay(page).getByRole('button', { name: 'All pins' }).click();
    await overlay(page).locator('.inbox-item', { hasText: 'Stretch the period' }).click();
    return sent;
}

test('hands your own comment to Tencil with Enter', async ({ page }) => {
    const sent = await openOwnComment(page);

    const thread = overlay(page).locator('.thread');
    const yes = thread.locator('.hand-off-yes');
    await expect(yes).toHaveText('Yes');
    await expect(yes.locator('svg')).toBeVisible();

    // With something typed, Enter still sends that.
    const reply = thread.locator('.prompt-input textarea');
    await reply.fill('Only on mobile');
    await reply.press('Enter');
    await expect.poll(() => sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'thread.reply', text: 'Only on mobile' });
    expect(sent[0]).not.toHaveProperty('replaces');

    // Empty, it answers Yes.
    await expect(reply).toHaveValue('');
    await reply.press('Enter');
    await expect
        .poll(() => sent.slice(1))
        .toEqual([
            {
                type: 'thread.reply',
                threadId: 'hand-off-pin',
                text: '@tencil Stretch the period',
                replaces: 'comment:1',
            },
        ]);
});

test('says why the agent did not start, with a link to what helps', async ({ page }) => {
    const at = new Date().toISOString();
    await openOwnComment(page, {
        status: 'error',
        statusDetail: 'Out of credits. Get more at https://example.com/billing, then try again.',
        steps: [{ id: 'start', label: 'Connecting', status: 'failed', startedAt: at, endedAt: at }],
    });
    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.status-long')).toHaveText(
        'Out of credits. Get more at example.com/billing, then try again.',
    );
    const link = thread.getByRole('link', { name: 'example.com/billing' });
    await expect(link).toHaveAttribute('href', 'https://example.com/billing');
    await expect(link).toHaveAttribute('target', '_blank');
    // A turn that failed gets no check.
    await expect(thread.locator('.activity-summary')).toBeVisible();
    await expect(thread.locator('.activity-check')).toHaveCount(0);
});

/** A pin that was handed to the agent, which never started. */
const neverStarted = () => ({
    status: 'error',
    statusDetail: 'Out of credits. Get more at https://example.com/billing, then try again.',
    pageUrl: 'http://localhost/',
    context: {
        tagName: 'h1',
        selector: 'h1',
        html: '<h1>Pricing</h1>',
        components: [],
        rect: { x: 0, y: 0, width: 10, height: 10 },
        viewport: { width: 1280, height: 720, dpr: 1 },
    },
    messages: [
        {
            id: 'local:1',
            role: 'user',
            text: '@tencil Stretch the period',
            streaming: false,
            createdAt: new Date().toISOString(),
            author: { id: '1', name: 'Ada', login: 'ada' },
        },
    ],
});

test('tries a pin with comments again, for who can write', async ({ page }) => {
    const sent = await openOwnComment(page, neverStarted());
    await overlay(page).getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => sent).toEqual([{ type: 'thread.retry', threadId: 'hand-off-pin' }]);
});

test('offers no second try to a reader, or where the bridge knows none', async ({ page }) => {
    await openOwnComment(page, neverStarted(), { viewer: { name: 'Ada', access: 'read' } });
    const reason = overlay(page).locator('.thread .status-long');
    const tryAgain = overlay(page).getByRole('button', { name: 'Try again' });
    await expect(reason).toBeVisible();
    await expect(tryAgain).toHaveCount(0);

    await page.unrouteAll();
    await openOwnComment(page, neverStarted(), { retry: undefined });
    await expect(reason).toBeVisible();
    await expect(tryAgain).toHaveCount(0);
});

test('closes the menu of your own comment on a press elsewhere', async ({ page }) => {
    await openOwnComment(page);
    const thread = overlay(page).locator('.thread');
    const comment = thread.locator('.message-comment');
    const menu = overlay(page).getByRole('menu', { name: 'Comment' });

    // In the reply box, and on the thread itself.
    for (const elsewhere of [
        thread.locator('.prompt-input textarea'),
        thread.locator('.message-author-name'),
    ]) {
        await comment.click({ button: 'right' });
        await expect(menu).toBeVisible();
        await elsewhere.click();
        await expect(menu).toHaveCount(0);
    }

    // On the page, where the thread doesn't cover it.
    await comment.click({ button: 'right' });
    await expect(menu).toBeVisible();
    await page.getByRole('heading', { name: 'Hobby' }).click();
    await expect(menu).toHaveCount(0);

    // In an iframe, which keeps its presses to itself. Arrow keys leave the menu open.
    await addFrame(page);
    await comment.click({ button: 'right' });
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
    await page.frameLocator('iframe[title="Preview"]').getByText('Preview').click();
    await expect(menu).toHaveCount(0);

    // A press inside still picks, also right after one in the iframe.
    await comment.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Edit' }).click();
    await expect(menu).toHaveCount(0);
    await expect(thread.locator('.message-edit textarea')).toHaveValue('Stretch the period');
});

test('keeps your place when the keyboard closes the menu of your own comment', async ({ page }) => {
    await openOwnComment(page);
    const thread = overlay(page).locator('.thread');
    const comment = thread.locator('.message-comment');
    const menu = overlay(page).getByRole('menu', { name: 'Comment' });
    const edit = menu.getByRole('menuitem', { name: 'Edit' });

    for (const key of ['Escape', 'Tab', 'Shift+Tab']) {
        await comment.click({ button: 'right' });
        await expect(edit).toBeFocused();
        await page.keyboard.press(key);
        await expect(menu).toHaveCount(0);
        await expect(comment).toBeFocused();
        await expect(thread).toBeVisible();
    }

    // After a press elsewhere, focus is where that was.
    const reply = thread.locator('.prompt-input textarea');
    await comment.click({ button: 'right' });
    await expect(edit).toBeFocused();
    await reply.click();
    await expect(menu).toHaveCount(0);
    await expect(reply).toBeFocused();
    await addFrame(page);
    await comment.click({ button: 'right' });
    await expect(edit).toBeFocused();
    await page.frameLocator('iframe[title="Preview"]').getByText('Preview').click();
    await expect(menu).toHaveCount(0);
    await expect(comment).not.toBeFocused();
    await expect(page.locator('iframe[title="Preview"]')).toBeFocused();
});

test('keeps a comment being edited when the change cannot be saved', async ({ page }) => {
    const daemon: Partial<Daemon> = {};
    await openOwnComment(page, {}, {}, daemon);
    const thread = overlay(page).locator('.thread');
    await thread.locator('.message-comment').click({ button: 'right' });
    await overlay(page).getByRole('menuitem', { name: 'Edit' }).click();
    const edit = thread.locator('.message-edit textarea');
    await edit.fill('Stretch the period a little');
    daemon.disconnect?.();
    await expect(connected(page)).toHaveCount(0);
    await edit.press('Enter');
    await expect(overlay(page).locator('.toast')).toContainText('Not connected');
    await expect(edit).toHaveValue('Stretch the period a little');

    // Back, but signed out: it waits for that too.
    Object.assign(daemon, { online: true, signIn: true });
    await expect(edit).toBeDisabled({ timeout: 10_000 });
    await expect(edit).toHaveValue('Stretch the period a little');
    daemon.disconnect?.();
    Object.assign(daemon, { online: true, signIn: false });
    await expect(edit).toBeEnabled({ timeout: 10_000 });
    await expect(edit).toHaveValue('Stretch the period a little');
});

test('keeps a thread without an element on screen where the list leaves no room', async ({
    page,
}) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openOwnComment(page);
    const thread = overlay(page).locator('.thread');
    const list = overlay(page).locator('.inbox');
    const box = async (width: number) => {
        const { x, width: wide } = await settledBox(thread, width);
        return { left: Math.round(x), right: Math.round(x + wide) };
    };
    await expect.poll(() => box(380)).toEqual({ left: 528, right: 908 });

    // The last width where they fit next to each other, and the first where they don't.
    await page.setViewportSize({ width: 764, height: 800 });
    await expect.poll(() => box(380)).toEqual({ left: 12, right: 392 });
    await page.setViewportSize({ width: 763, height: 800 });
    await expect.poll(() => box(380)).toEqual({ left: 367, right: 747 });
    await expect(thread).toBeInViewport({ ratio: 1 });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => box(366)).toEqual({ left: 12, right: 378 });
    // Over the list, not under it: its buttons take the press.
    await thread.getByTitle('Close (Esc)').click();
    await expect(thread).toHaveCount(0);
    await expect(list).toBeVisible();
    const item = list.locator('.inbox-item', { hasText: 'Stretch the period' });
    await item.click();
    await expect(thread).toBeInViewport({ ratio: 1 });

    // The list opened over the thread is in front, until its thread is picked again.
    const pins = overlay(page).locator('.tool[title="Pins"]');
    await thread.locator('.prompt-input textarea').fill('Only on mobile');
    await pins.click();
    await expect(list).toHaveCount(0);
    await pins.click();
    await item.click();
    await thread.getByTitle('Close (Esc)').click({ trial: true });
    await expect(thread.locator('.prompt-input textarea')).toHaveValue('Only on mobile');
});

test('opens a thread on an element over the list on a phone too', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { pageUrl: _, ...onHeading } = neverStarted();
    await openOwnComment(page, {
        ...onHeading,
        anchor: { selector: 'h1', offsetX: 0.5, offsetY: 0.5 },
    });
    await expect(overlay(page).locator('.inbox')).toBeVisible();
    await overlay(page).locator('.thread').getByTitle('Close (Esc)').click();
    await expect(overlay(page).locator('.thread')).toHaveCount(0);
    await expect(overlay(page).locator('.inbox')).toBeVisible();
});

const PAUSED = 'The agent is paused. See https://example.com/status.';

/** Another host's bridge: `ready` replaces what the daemon says about itself. Returns a way to say more. */
async function hostSays(page: Page, ready: Record<string, unknown>) {
    let say = (_: Record<string, unknown>) => {};
    await page.routeWebSocket(new RegExp(`:${ports.daemon}/`), ws => {
        say = message => ws.send(JSON.stringify(message));
        ws.connectToServer().onMessage(data => {
            const message = JSON.parse(String(data));
            if (message.type === 'ready') Object.assign(message, ready);
            ws.send(JSON.stringify(message));
        });
    });
    await openPlayground(page);
    return (message: Record<string, unknown>) => say(message);
}

async function openComposer(page: Page) {
    await page.keyboard.press('c');
    await page.getByRole('button', { name: 'Choose Pro' }).click();
    const composer = overlay(page).locator('.composer');
    await expect(composer.locator('textarea')).toBeFocused();
    return composer;
}

test("says that the agent can't start before a comment is sent, and holds nothing back", async ({
    page,
}) => {
    const say = await hostSays(page, { agentUnavailable: PAUSED });
    const composer = await openComposer(page);
    // Every comment goes to the agent here, so it's there from the start.
    const note = composer.getByRole('status');
    await expect(note).toHaveText('The agent is paused. See example.com/status.');
    await expect(composer.locator('textarea')).toHaveAccessibleDescription(
        'The agent is paused. See example.com/status.',
    );
    const link = note.getByRole('link', { name: 'example.com/status' });
    await expect(link).toHaveAttribute('href', 'https://example.com/status');
    await expect(link).toHaveAttribute('target', '_blank');

    // Out of date by now, perhaps: the comment goes out all the same.
    await composer.locator('textarea').fill('Make this button red');
    await composer.locator('textarea').press('Enter');
    const thread = overlay(page).locator('.thread');
    await expect(thread.locator('.message-assistant')).toContainText('Updated it.', {
        timeout: 10_000,
    });

    // The reply box says it too, and follows what the host says while the page is open.
    const line = thread.locator('.agent-note > p');
    await expect(line).toBeVisible();
    say({ type: 'agent.unavailable', reason: 'The agent is being updated.' });
    await expect(line).toHaveText('The agent is being updated.');
    say({ type: 'agent.unavailable' });
    await expect(line).toBeHidden();
    await expect(line).toBeEmpty();

    // Later tests count the pins on the page.
    await thread.getByRole('button', { name: 'Delete' }).click();
    await expect(thread).toHaveCount(0);
});

test("says that the agent can't start only once a team comment is for the agent", async ({
    page,
}) => {
    await hostSays(page, {
        viewer: { id: '1', name: 'Ada', login: 'ada', access: 'write' },
        comments: true,
        members: [],
        agentUnavailable: PAUSED,
    });
    const composer = await openComposer(page);
    const textarea = composer.locator('textarea');
    const line = composer.locator('.agent-note > p');
    await textarea.pressSequentially('Looks good to me ');
    await expect(line).toBeHidden();

    // It unfolds under the text, by no more than a line of it.
    const height = () => composer.evaluate(box => (box as HTMLElement).offsetHeight);
    const before = await height();
    await textarea.pressSequentially('@tencil ');
    await expect(line).toBeVisible();
    const lineHeight = await textarea.evaluate(box =>
        Number.parseFloat(getComputedStyle(box).lineHeight),
    );
    await expect.poll(async () => (await height()) - before).toBe(lineHeight);

    // A screen reader hears it once: typing on touches nothing in it.
    await composer.locator('.agent-note').evaluate(note => {
        const seen = { changes: 0 };
        Object.assign(window, { seenInNote: seen });
        new MutationObserver(records => {
            seen.changes += records.length;
        }).observe(note, {
            attributes: true,
            characterData: true,
            childList: true,
            subtree: true,
        });
    });
    await textarea.pressSequentially('make it red');
    await expect(textarea).toHaveValue('Looks good to me @tencil make it red');
    expect(await page.evaluate(() => (window as never as SeenInNote).seenInNote.changes)).toBe(0);
    await expect(line).toBeVisible();

    await textarea.fill('Looks good to me');
    await expect(line).toBeHidden();
    await expect.poll(height).toBe(before);
});

interface SeenInNote {
    seenInNote: { changes: number };
}

test("wraps why the agent can't start in the reply box of a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const reason = `${PAUSED} Someone on your team can start it again from there, so your comment can wait until then.`;
    // On an element, so the pin floats beside it.
    const { pageUrl: _, ...onHeading } = neverStarted();
    await openOwnComment(
        page,
        {
            ...onHeading,
            status: 'discussion',
            statusDetail: undefined,
            anchor: { selector: 'h1', offsetX: 0.5, offsetY: 0.5 },
        },
        { agentUnavailable: reason },
    );
    const thread = overlay(page).locator('.thread');
    const line = thread.locator('.agent-note > p');
    await expect(line).toBeHidden();
    await thread.locator('.prompt-input textarea').fill('@tencil do it');
    await expect(line).toBeVisible();
    await expect.poll(async () => (await line.boundingBox())!.height).toBeGreaterThan(50);
    expect(await line.evaluate(p => p.scrollWidth <= p.clientWidth)).toBe(true);
    await expect(thread.getByRole('button', { name: 'Send' })).toBeInViewport({ ratio: 1 });
    await expect(line).toBeInViewport({ ratio: 1 });
});

test("does not tell a reader that the agent can't start", async ({ page }) => {
    await openOwnComment(
        page,
        {},
        { agentUnavailable: PAUSED, viewer: { name: 'Ada', access: 'read' } },
    );
    const thread = overlay(page).locator('.thread');
    await thread.locator('.prompt-input textarea').fill('@tencil do it');
    await expect(thread.locator('.prompt-hint')).toContainText('write access');
    await expect(thread.locator('.agent-note > p')).toBeHidden();
});
