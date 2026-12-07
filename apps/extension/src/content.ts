/**
 * `relay.js`: the relay on a real page. It runs in the extension's own world of the
 * page, where the page's scripts can't reach it and the page's `connect-src` doesn't
 * apply to its socket. It stays for the life of the page.
 */

declare global {
    interface Window {
        /** Set in the extension's own world, so a second injection does nothing. */
        __tencilRelayInstalled?: boolean;
    }
}

// The socket and the setup panel come next: until then the overlay waits for a relay.
window.__tencilRelayInstalled = true;

export {};
