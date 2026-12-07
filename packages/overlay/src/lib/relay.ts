/**
 * The channel between the overlay, in the page, and the relay: the Tencil extension's
 * content script, which holds the socket to Tencil Cloud and the sign-in on pages
 * without a daemon. Both sides post to the page's own window, so the page can read and
 * forge these messages. That's accepted: the relay decides what goes on to Tencil Cloud,
 * and the token never comes down.
 *
 * Shared with the extension (`@tencildev/overlay/relay`): nothing here runs at import
 * or pulls in the rest of the overlay.
 */

declare global {
    interface Window {
        /** Set by the extension before it loads the overlay on a page without a daemon. */
        __TENCIL_RELAY__?: { version: 1 };
    }
}

/** What the relay's panel needs the user for. */
export type SetupStep = 'sign-in' | 'repository' | 'branch' | 'error';

/** Overlay to relay. */
export type RelayUp =
    /** Open a fresh socket to Tencil Cloud, closing the one before it. */
    | { kind: 'open' }
    /** One `ClientMessage`, as JSON text. */
    | { kind: 'send'; data: string }
    /** Close the socket and remove the panel. */
    | { kind: 'close' }
    /** Show the panel again. */
    | { kind: 'panel' }
    /** Start picking another repository and branch for this site. */
    | { kind: 'change-link' }
    /** Forget the tokens in the extension, then connect again. */
    | { kind: 'sign-out' };

/** Relay to overlay. */
export type RelayDown =
    /** The socket is open: the overlay sends its `hello` now, every time. */
    | { kind: 'open' }
    /** One `ServerMessage`, as JSON text. */
    | { kind: 'message'; data: string }
    /** The socket closed: the overlay asks for a new one (`open`) after its usual wait. */
    | { kind: 'close'; code: number }
    /** The panel needs the user, or (`null`) it's done. */
    | { kind: 'setup'; step: SetupStep | null; text?: string };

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
    'This page runs on your computer. Tencil Cloud changes the code on GitHub, and the change arrives as a pull request, not in this dev server.';
