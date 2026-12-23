/**
 * The channel between the overlay, in the page, and the relay: the Tencil extension's
 * content script, which holds the socket to Tencil Cloud on pages without a daemon. Both
 * sides post to the page's own window, so the page can read and forge these messages.
 * That's accepted: the relay decides what goes on to Tencil Cloud, the token never comes
 * down, and signing in, picking the repository and signing out happen in a window of the
 * extension's own, where no page reaches.
 *
 * Shared with the extension (`@tencildev/overlay/relay`): nothing here runs at import
 * or pulls in the rest of the overlay.
 */

declare global {
    interface Window {
        /** Set by the extension before it loads the overlay on a page without a daemon. */
        __TENCIL_RELAY__?: { version: 1 };
        /**
         * Set by the extension before the overlay loads on a page with a daemon: its relay
         * is there too, so a comment can run on Tencil Cloud instead of on this machine.
         * `known`: this site used Tencil Cloud before, so its pins are asked for at once.
         * Otherwise the relay opens a socket only right after a press on the page.
         * `taken`: set by the overlay once it offers the switch, so the extension can tell
         * an overlay from before the switch, which leaves the relay unused.
         * On a page whose overlay was there first (a site with Tencil built in) the mark
         * comes late, and it goes when the extension is turned off there: the extension
         * then sends a `tencil:cloud` event on the window, and the overlay looks again.
         * `retry`: its relay passes `thread.retry` on. The daemon's overlay can be newer
         * than the extension, whose relay drops what it doesn't know.
         * `agentUnavailable`: the same for `agent.unavailable`, on its way to the overlay.
         */
        __TENCIL_CLOUD__?: {
            version: 1;
            known?: boolean;
            taken?: boolean;
            retry?: boolean;
            agentUnavailable?: boolean;
        };
    }
}

/**
 * Overlay to relay. A page can forge every one of these, so none of them decides
 * anything: turning Tencil off and signing out are the extension's own.
 */
export type RelayUp =
    /** Open a fresh socket to Tencil Cloud, closing the one before it. */
    | { kind: 'open' }
    /** One `ClientMessage`, as JSON text. */
    | { kind: 'send'; data: string }
    /** Bring up the extension's window for this tab: to finish setting up, or to sign out. */
    | { kind: 'window' }
    /** Bring it up to pick another repository and branch for this site. */
    | { kind: 'change-link' };

/** Relay to overlay. */
export type RelayDown =
    /** The socket is open. The relay says `hello` itself: a page's own is dropped. */
    | { kind: 'open' }
    /** One `ServerMessage`, as JSON text. */
    | { kind: 'message'; data: string }
    /** The socket closed: the overlay asks for a new one (`open`) after its usual wait. */
    | { kind: 'close'; code: number }
    /**
     * The extension was updated or reloaded under this page: this relay can't reach it
     * anymore. Only a refresh brings Tencil Cloud back, so there is nothing to retry.
     */
    | { kind: 'gone' }
    /**
     * Tencil Cloud waits for the user in the extension's window before it serves this
     * page, or (`false`) it's done. Never for what: whether someone is signed in is none
     * of the page's business.
     */
    | { kind: 'setup'; pending: boolean };

interface Directions {
    up: RelayUp;
    down: RelayDown;
}

export function postRelay<D extends keyof Directions>(dir: D, message: Directions[D]): void {
    window.postMessage({ tencilRelay: 1, dir, ...message }, location.origin);
}

/** The message `event` carries in direction `dir`, if it's one of ours from this window. */
export function readRelay<D extends keyof Directions>(
    event: MessageEvent,
    dir: D,
): Directions[D] | undefined {
    if (event.source !== window) return undefined;
    const data = event.data as { tencilRelay?: unknown; dir?: unknown; kind?: unknown } | null;
    if (data?.tencilRelay !== 1 || data.dir !== dir || typeof data.kind !== 'string') {
        return undefined;
    }
    return data as unknown as Directions[D];
}

/** A page on this computer: Tencil Cloud changes the code on GitHub, not what runs here. */
export function isLoopbackHost(hostname: string): boolean {
    return (
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '[::1]' ||
        hostname.endsWith('.localhost')
    );
}

export const LOOPBACK_NOTE =
    'This page runs on your computer. Tencil Cloud changes the code on GitHub using a pull request, not in this dev server.';
