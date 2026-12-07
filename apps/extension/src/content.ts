import { isLoopbackHost, postRelay, readRelay } from '@tencildev/overlay/relay';
import { createPanel } from './panel.ts';
import { type CloudRequest, createRelay } from './relay.ts';

/**
 * `relay.js`: the relay on a real page. It runs in the extension's own world of the
 * page, where the page's scripts can't reach it and the page's `connect-src` doesn't
 * apply to its socket. It stays for the life of the page: turning Tencil off closes its
 * socket and panel, turning it on again just asks for a socket.
 */

declare global {
    interface Window {
        /** Set in the extension's own world, so a second injection does nothing. */
        __tencilRelayInstalled?: { alive(): boolean };
    }
}

/** False once the extension was updated or reloaded under this page. */
const alive = (): boolean => Boolean(chrome.runtime?.id);

if (!window.__tencilRelayInstalled?.alive()) {
    window.__tencilRelayInstalled = { alive };

    const panel = createPanel(action => relay.act(action));
    const relay = createRelay({
        connect(url, events) {
            const socket = new WebSocket(url);
            socket.addEventListener('open', () => events.open());
            socket.addEventListener('message', event => events.message(String(event.data)));
            socket.addEventListener('close', event => events.close(event.code));
            return socket;
        },
        // The service worker may be restarting or gone: no answer is an answer too.
        async ask(request: CloudRequest) {
            try {
                return await chrome.runtime.sendMessage(request);
            } catch {
                return undefined;
            }
        },
        down: message => postRelay('down', message),
        panel: view => panel.show(view),
        page: {
            href: () => location.href,
            origin: location.origin,
            host: location.host,
            loopback: isLoopbackHost(location.hostname),
        },
    });

    const listen = (event: MessageEvent): void => {
        const message = readRelay(event, 'up');
        if (!message) return;
        // This relay can't reach its extension anymore. It leaves, and the next click on
        // the toolbar button brings the new one.
        if (!alive()) {
            window.removeEventListener('message', listen);
            relay.up({ kind: 'close' });
            return;
        }
        relay.up(message);
    };
    window.addEventListener('message', listen);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') relay.visible();
    });
}
