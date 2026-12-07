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

/** A site on this computer: the daemon's ground, never remembered for Tencil Cloud. */
export function isLoopback(origin: string): boolean {
    try {
        return isLoopbackHost(new URL(origin).hostname);
    } catch {
        return false;
    }
}
