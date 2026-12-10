/** The pin to open once threads have loaded: from the inbox (another page) or a pin link. */
export const PENDING_OPEN_KEY = 'tencil:open';

/** A pin link is its page with this parameter, set to the pin's id. */
export const PIN_PARAM = 'tencil-pin';

/** The link to a pin: its page, where the overlay opens it. */
export function pinLink(pageUrl: string, threadId: string): string {
    const url = new URL(pageUrl);
    url.searchParams.set(PIN_PARAM, threadId);
    return url.toString();
}

/**
 * When the page was opened from a pin link, remember the pin to open once
 * threads load, and take the parameter out of the address so a reload or a
 * shared URL doesn't carry it along.
 */
export function takePinFromUrl(): void {
    let url: URL;
    try {
        url = new URL(location.href);
    } catch {
        return;
    }
    const id = url.searchParams.get(PIN_PARAM);
    if (!id) return;
    try {
        sessionStorage.setItem(PENDING_OPEN_KEY, id);
    } catch {
        // No storage (a sandboxed frame): the link just opens the page.
    }
    url.searchParams.delete(PIN_PARAM);
    history.replaceState(history.state, '', url.toString());
}
