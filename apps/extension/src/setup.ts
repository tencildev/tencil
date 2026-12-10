import type { Shown } from './content.ts';
import { createSetup, type LocalAnswer, type PopupAction, type Setup } from './setup-view.ts';

/**
 * `setup.js`: the popup under the toolbar button, for one tab (`setup.html?tab=<id>`). The
 * service worker puts it there, says which site it is for, passes on what the tab's relay
 * wants shown, and takes what the user does here. Nothing in it comes from a page's own
 * words. The tab is the one in this page's address, which the service worker reads itself.
 */

/** What the popup asks the service worker. */
export type PopupRequest = { type: 'setup.hello' } | { type: 'setup.act'; action: PopupAction };

/**
 * `closed`: this popup has no tab to set up (anymore). `beside`: the daemon's overlay is
 * on the page, with Tencil Cloud as its switch.
 */
export type PopupHello =
    | { closed: true }
    | ({ closed?: false; origin: string; beside: boolean } & Shown);

/** What the service worker sends the popup: what the relay shows now, or that the tab is gone. */
export type PopupUpdate = Shown | { closed: true };

/** Nothing to show yet: asked again this often until there is. */
const ASK_AGAIN_MS = 1000;
/** A service worker that was stopped is given this long before it is woken. */
const RECONNECT_MS = 250;

async function ask(request: PopupRequest): Promise<unknown> {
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
async function act(action: PopupAction): Promise<void> {
    const answer = await ask({ type: 'setup.act', action });
    if (action.kind === 'sign-in' && !answer) {
        await ask({ type: 'setup.act', action: { kind: 'sign-in-lost' } });
    }
}

/** "Use this computer instead": what the service worker made of it. */
async function useLocal(): Promise<LocalAnswer> {
    const answer = (await ask({ type: 'setup.act', action: { kind: 'local' } })) as
        | { local?: LocalAnswer }
        | undefined;
    return answer?.local ?? 'failed';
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

/**
 * The service worker hears that this popup is open for as long as the port is. A worker
 * Chrome stopped lets go of it: the next one is told again, and asked what was missed.
 */
function connect(): void {
    const port = chrome.runtime.connect({ name: 'setup' });
    port.onMessage.addListener((update: PopupUpdate) => {
        if ('closed' in update) return window.close();
        draw(update);
    });
    port.onDisconnect.addListener(() => {
        setTimeout(() => {
            connect();
            void hello();
        }, RECONNECT_MS);
    });
}

async function hello(): Promise<void> {
    const answer = (await ask({ type: 'setup.hello' })) as PopupHello | undefined;
    if (!answer || answer.closed) return window.close();
    if (!setup) {
        const host = new URL(answer.origin).host;
        document.title = `Tencil Cloud: ${host}`;
        setup = createSetup(
            document.body,
            { origin: answer.origin, host, beside: answer.beside },
            action => void act(action),
            useLocal,
        );
    }
    const shown = early && early.seq > answer.seq ? early : answer;
    early = undefined;
    if (shown.view) return draw(shown);
    // What was shown is gone: as when the service worker says so.
    if (seq >= 0) return window.close();
    // Tencil Cloud has not answered this page yet. Never a popup that opens and shuts.
    setup.show({ step: 'connecting' });
    setTimeout(() => void hello(), ASK_AGAIN_MS);
}

connect();
void hello();
