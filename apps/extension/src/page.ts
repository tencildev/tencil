/**
 * Runs in the page itself (`world: 'MAIN'`), so the overlay sees what a script tag
 * would: React's fibers on the DOM and the page's own origin. `executeScript`
 * serializes these functions, so each one may only use what's inside its body.
 */

type PageWindow = Window & {
    __TENCIL__?: { destroy(): void };
    /** Set when this extension put Tencil on the page. */
    __TENCIL_EXTENSION__?: boolean;
    /** Set when the overlay reaches Tencil Cloud through the extension's relay. */
    __TENCIL_RELAY__?: { version: 1 };
    /** Set when the relay is on the page next to the daemon's overlay (`markCloud`). */
    __TENCIL_CLOUD__?: {
        version: 1;
        known: boolean;
        taken?: boolean;
        retry: true;
        agentUnavailable: true;
    };
};

/** `blocked` when the page refused the tag, usually its Content-Security-Policy. */
export type LoadResult = 'loaded' | 'present' | 'blocked';

/** Adds the daemon's own script tag, so the overlay always matches the daemon. */
export function loadScript(src: string): Promise<LoadResult> {
    const page = window as PageWindow;
    if (page.__TENCIL__) return Promise.resolve('present');
    page.__TENCIL_EXTENSION__ = true;
    return new Promise(resolve => {
        const script = document.createElement('script');
        script.src = src;
        script.dataset.tencilExtension = '';
        script.onload = () => resolve('loaded');
        script.onerror = () => {
            script.remove();
            resolve('blocked');
        };
        document.documentElement.append(script);
    });
}

/**
 * Tells the bundled overlay, which loads right after, that there is no daemon here: it
 * talks to Tencil Cloud through the relay, the content script that is already on the page.
 */
export function markRelay(): void {
    const page = window as PageWindow;
    page.__TENCIL_EXTENSION__ = true;
    page.__TENCIL_RELAY__ = { version: 1 };
}

/**
 * Tells the overlay, which loads right after from the daemon or was there already, that
 * the relay is on the page too: a comment can go to Tencil Cloud instead of this computer. `known`: this site
 * used Tencil Cloud from this browser before, so the overlay may ask for its socket at
 * once. Not `__TENCIL_RELAY__`: that one says there is no daemon, and an overlay from
 * before this would leave its daemon for it. `retry`: this relay passes `thread.retry` on.
 * `agentUnavailable`: and `agent.unavailable` down.
 */
export function markCloud(known: boolean): void {
    (window as PageWindow).__TENCIL_CLOUD__ = {
        version: 1,
        known,
        retry: true,
        agentUnavailable: true,
    };
    // An overlay that was on the page first (a site with Tencil built in) looked for the
    // mark when it started, and looks again when it hears this.
    window.dispatchEvent(new Event('tencil:cloud'));
}

/**
 * Takes the mark back from a page whose overlay is its own: that overlay stays, and hears
 * that Tencil Cloud is gone from its switch.
 */
export function unmarkCloud(): void {
    delete (window as PageWindow).__TENCIL_CLOUD__;
    window.dispatchEvent(new Event('tencil:cloud'));
}

/**
 * Whether the overlay that loaded offers the switch: it says so on the mark it was left
 * (`taken`). An overlay from before the switch, as an older daemon serves, never does.
 */
export function tookCloud(): boolean {
    return (window as PageWindow).__TENCIL_CLOUD__?.taken === true;
}

/** Runs only in a document that is still there: asking it is how we know it is. */
export function isThere(): boolean {
    return true;
}

export function isLoaded(): boolean {
    return Boolean((window as PageWindow).__TENCIL_EXTENSION__);
}

/** Tencil is on the page, the extension's or the page's own (a Tencil Cloud preview's). */
export function hasOverlay(): boolean {
    return Boolean((window as PageWindow).__TENCIL__);
}

/**
 * Takes the overlay off the page. The relay is not closed from here: the page could
 * swallow that, so the service worker tells the relay itself.
 */
export function unload(): void {
    const page = window as PageWindow;
    page.__TENCIL__?.destroy();
    page.__TENCIL_EXTENSION__ = undefined;
    delete page.__TENCIL_RELAY__;
    delete page.__TENCIL_CLOUD__;
    document.querySelector('script[data-tencil-extension]')?.remove();
}
