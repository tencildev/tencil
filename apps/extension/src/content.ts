import { isLoopbackHost, postRelay, readRelay } from '@tencildev/overlay/relay';
import { type CloudRequest, createRelay, lostComment, type SetupView } from './relay.ts';

/**
 * `relay.js`: the relay on a real page. It runs in the extension's own world of the
 * page, where the page's scripts can't reach it and the page's `connect-src` doesn't
 * apply to its socket. It puts nothing in the page's document: what the user has to see
 * or decide is drawn in a popup of the extension's own. It stays for the life of the
 * page: the service worker turns it off and on, never the page.
 */

declare global {
    interface Window {
        /** Set in the extension's own world, so a second injection only turns it on again. */
        __tencilRelayInstalled?: { alive(): boolean; on(): void };
    }
}

/** What the popup shows, numbered so one that was overtaken on the way is never drawn. */
export interface Shown {
    view: SetupView | null;
    seq: number;
    /** Tencil Cloud waits for the user before it serves this page. */
    setup: boolean;
}

/** What the service worker sends the relay. Nothing else can: pages have no way in. */
export type RelayRequest =
    | { type: 'relay.view' }
    | { type: 'relay.act'; action: unknown }
    /** The daemon's overlay loads next: the relay is the second place a comment can go. */
    | { type: 'relay.side'; known: boolean }
    | { type: 'relay.close' };

/** False once the extension was updated or reloaded under this page. */
const alive = (): boolean => Boolean(chrome.runtime?.id);

const installed = window.__tencilRelayInstalled;
if (installed?.alive()) {
    installed.on();
} else {
    let shown: Shown = { view: null, seq: 0, setup: false };
    // The service worker may be restarting or gone: no answer is an answer too.
    const ask = async (request: CloudRequest | ({ type: 'cloud.view' } & Shown)) => {
        try {
            return await chrome.runtime.sendMessage(request);
        } catch {
            return undefined;
        }
    };
    const relay = createRelay({
        connect(url, events) {
            const socket = new WebSocket(url);
            socket.addEventListener('open', () => events.open());
            socket.addEventListener('message', event => events.message(String(event.data)));
            socket.addEventListener('close', event => events.close(event.code));
            return socket;
        },
        ask,
        down: message => postRelay('down', message),
        show(view, setup) {
            shown = { view, seq: shown.seq + 1, setup };
            void ask({ type: 'cloud.view', ...shown });
        },
        page: {
            href: () => location.href,
            origin: location.origin,
            loopback: isLoopbackHost(location.hostname),
            active: () => navigator.userActivation.isActive,
        },
    });
    window.__tencilRelayInstalled = { alive, on: () => relay.on() };

    const gone = (): void => {
        window.removeEventListener('pointerdown', pressed, true);
        window.removeEventListener('keydown', pressed, true);
        relay.close();
        postRelay('down', { kind: 'gone' });
    };
    const listen = (event: MessageEvent): void => {
        const message = readRelay(event, 'up');
        if (!message) return;
        // This relay can't reach its extension anymore. It says so and leaves: a refresh,
        // or the next click on the toolbar button, brings the new one.
        if (!alive()) {
            window.removeEventListener('message', listen);
            const lost = lostComment(message);
            if (lost) postRelay('down', lost);
            gone();
            return;
        }
        relay.up(message);
    };
    window.addEventListener('message', listen);
    // Presses, for the comment that follows one (`Relay.input`). On `window`, while the
    // event is still on its way down, and from before the overlay is on the page: the
    // overlay stops presses on its own buttons right there, for the listeners after it.
    const pressed = (event: Event): void => {
        if (!event.isTrusted) return;
        // Said before a comment is written, rather than when it can't be sent anymore.
        if (alive()) relay.input();
        else gone();
    };
    window.addEventListener('pointerdown', pressed, true);
    window.addEventListener('keydown', pressed, true);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') relay.visible();
    });
    chrome.runtime.onMessage.addListener((message: RelayRequest, sender, respond) => {
        // Only the service worker: nothing in a tab reaches another tab's relay, and the
        // popup asks the service worker.
        if (sender.id !== chrome.runtime.id || sender.tab) return;
        switch (message?.type) {
            case 'relay.view':
                respond(shown);
                return;
            case 'relay.act':
                relay.act(message.action as Parameters<typeof relay.act>[0]);
                respond(true);
                return;
            case 'relay.side':
                relay.side(message.known === true);
                respond(true);
                return;
            case 'relay.close':
                relay.close();
                respond(true);
                return;
        }
    });
}
