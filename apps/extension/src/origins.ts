import { isLoopbackHost } from '@tencildev/overlay/relay';

/** The page's origin, or nothing for pages Tencil can't load into (`chrome:`, `file:`). */
export function originOf(url: string): string | undefined {
    try {
        const { protocol, origin } = new URL(url);
        return protocol === 'http:' || protocol === 'https:' ? origin : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Tencil Cloud only works on pages nobody on the network can change: `https`, or a site on
 * this computer. On plain `http` whoever sits in between is "the page", and a linked site
 * lets the page start runs.
 */
export function takesCloud(origin: string): boolean {
    return origin.startsWith('https://') || isLoopback(origin);
}

/** A site on this computer: the daemon's ground, Tencil Cloud's only while no daemon runs. */
export function isLoopback(origin: string): boolean {
    try {
        return isLoopbackHost(new URL(origin).hostname);
    } catch {
        return false;
    }
}
