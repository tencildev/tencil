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
    document.querySelector('script[data-tencil-extension]')?.remove();
}
