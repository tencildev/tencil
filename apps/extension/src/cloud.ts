import { isLoopbackHost } from '@tencildev/overlay/relay';

declare const __TENCIL_CLOUD_URL__: string | undefined;

/** Where Tencil Cloud lives. Compiled in (`TENCIL_CLOUD_URL`): only developers change it. */
export const CLOUD_URL = (
    typeof __TENCIL_CLOUD_URL__ === 'string' ? __TENCIL_CLOUD_URL__ : 'https://cloud.tencil.dev'
).replace(/\/+$/, '');

/** What this extension can do, as Tencil Cloud has to list it before cloud mode starts. */
const PROTOCOL = 1;
const FEATURE = 'sites';
const CACHE_MS = 5 * 60_000;
/** A click shouldn't wait on a network that hangs: without an answer by then, there is none. */
export const TIMEOUT_MS = 5000;

/** What the extension needs from Tencil Cloud to sign in and to reach the runner. */
export interface CloudConfig {
    clientId: string;
    authorizeUrl: string;
    tokenUrl: string;
    /** Where the socket goes (`/ws`). Not always the cloud URL, so never a setting. */
    runnerUrl: string;
    /** Where signing out ends the tokens at Tencil Cloud too. An older Tencil Cloud has none. */
    revokeUrl?: string;
}

/**
 * `off`: Tencil Cloud answered, but doesn't take the extension (yet). `unreachable`: no
 * usable answer. `outdated`: it speaks a protocol this build doesn't.
 */
export type Discovery =
    | { state: 'ok'; config: CloudConfig }
    | { state: 'off' | 'unreachable' | 'outdated' };

let cached: { config: CloudConfig; until: number } | undefined;

/** `https`, or `http` on this computer for a Tencil Cloud a developer runs there. */
function safe(url: string): URL | undefined {
    try {
        const parsed = new URL(url);
        const local = parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
        return parsed.protocol === 'https:' || local ? parsed : undefined;
    } catch {
        return undefined;
    }
}

function read(body: unknown): Discovery {
    const answer = (body ?? {}) as Record<string, unknown>;
    const features = Array.isArray(answer.features) ? answer.features : [];
    if (answer.protocol !== PROTOCOL || !features.includes(FEATURE)) return { state: 'outdated' };
    const { clientId, authorizeUrl, tokenUrl, runnerUrl } = answer;
    if (
        typeof clientId !== 'string' ||
        typeof authorizeUrl !== 'string' ||
        typeof tokenUrl !== 'string' ||
        typeof runnerUrl !== 'string'
    ) {
        return { state: 'unreachable' };
    }
    // The sign-in and the tokens stay on the Tencil Cloud this build was made for, and
    // nothing, the socket with the token included, travels in the clear. An answer that
    // says otherwise is no answer.
    const cloud = safe(CLOUD_URL)?.origin;
    if (
        !cloud ||
        safe(authorizeUrl)?.origin !== cloud ||
        safe(tokenUrl)?.origin !== cloud ||
        !safe(runnerUrl)
    ) {
        return { state: 'unreachable' };
    }
    // A token goes there too, so only to the same Tencil Cloud. Without it, signing out
    // still works here.
    const revokeUrl =
        typeof answer.revokeUrl === 'string' && safe(answer.revokeUrl)?.origin === cloud
            ? answer.revokeUrl
            : undefined;
    return {
        state: 'ok',
        config: { clientId, authorizeUrl, tokenUrl, runnerUrl, ...(revokeUrl && { revokeUrl }) },
    };
}

/**
 * Asks Tencil Cloud whether it takes the extension, and where to sign in and connect. A
 * good answer is kept for 5 minutes; anything else is asked again, so "click to try
 * again" does.
 */
export async function discover(): Promise<Discovery> {
    if (cached && cached.until > Date.now()) return { state: 'ok', config: cached.config };
    try {
        const response = await fetch(`${CLOUD_URL}/api/extension`, {
            credentials: 'omit',
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        // Any answer but a 200 (a 503 while it's switched off): as if there were no cloud.
        if (response.status !== 200) return { state: 'off' };
        const found = read(await response.json());
        if (found.state === 'ok') cached = { config: found.config, until: Date.now() + CACHE_MS };
        return found;
    } catch {
        return { state: 'unreachable' };
    }
}
