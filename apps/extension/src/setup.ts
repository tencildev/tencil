import type { Shown } from './content.ts';
import { createSetup, type Setup, type WindowAction } from './setup-view.ts';

/**
 * `setup.js`: the setup window of one tab (`setup.html?tab=<id>`). The service worker
 * opens it, says which site it is for, passes on what the tab's relay wants shown, and
 * takes what the user does here. Nothing in it comes from a page's own words.
 */

/** What the window asks the service worker. */
export type WindowRequest =
    | { type: 'setup.hello'; tabId: number }
    | { type: 'setup.act'; tabId: number; action: WindowAction };

/** `closed`: this window has no tab to set up (anymore). */
export type WindowHello = { closed: true } | ({ closed?: false; origin: string } & Shown);

/** What the service worker sends the window when the relay shows something else. */
export type WindowUpdate = { type: 'setup.view'; tabId: number } & Shown;

const tabId = Number(new URLSearchParams(location.search).get('tab'));

async function ask(request: WindowRequest): Promise<unknown> {
    try {
        return await chrome.runtime.sendMessage(request);
    } catch {
        return undefined;
    }
}

/**
 * The service worker holds a sign-in for as long as its window is open. A worker Chrome
 * stopped meanwhile never answers, and what the sign-in brings back has nobody left to go
 * to. Said at once, so the user can sign in again and isn't left waiting for good.
 */
async function act(action: WindowAction): Promise<void> {
    const answer = await ask({ type: 'setup.act', tabId, action });
    if (action.kind === 'sign-in' && !answer) {
        await ask({ type: 'setup.act', tabId, action: { kind: 'sign-in-lost' } });
    }
}

let setup: Setup | undefined;
let seq = -1;
/** An update that got here before the first answer did. */
let early: Shown | undefined;

function draw(shown: Shown): void {
    if (shown.seq <= seq) return;
    if (!shown.view) {
        window.close();
        return;
    }
    if (!setup) {
        early = shown;
        return;
    }
    seq = shown.seq;
    setup.show(shown.view);
}

chrome.runtime.onMessage.addListener((message: WindowUpdate, sender) => {
    // Only the service worker. The relays of every tab talk on this channel too.
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (message?.type === 'setup.view' && message.tabId === tabId) draw(message);
});

async function start(): Promise<void> {
    const hello = (await ask({ type: 'setup.hello', tabId })) as WindowHello | undefined;
    if (!hello || hello.closed) return window.close();
    const host = new URL(hello.origin).host;
    document.title = `Tencil Cloud: ${host}`;
    setup = createSetup(document.body, { origin: hello.origin, host }, action => {
        void act(action);
    });
    draw(early && early.seq > hello.seq ? early : hello);
}

void start();
