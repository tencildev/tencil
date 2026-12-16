import { CLOUD_URL, type CloudConfig, discover, TIMEOUT_MS } from './cloud.ts';

/**
 * Signing in to Tencil Cloud, in the service worker: OAuth 2.1 authorization code with
 * PKCE through `chrome.identity`, and a refresh token that changes on every use. The
 * tokens stay in the extension's own storage. Nothing here ever goes to a page.
 */

const STORAGE_KEY = 'tencilCloud';
const SCOPE = 'extension';
/** Refresh this long before the access token runs out. */
const EARLY_MS = 60_000;
/** A token renewed this short ago because one was refused is the answer for the next tab too. */
const FRESH_MS = 10_000;

export const SIGN_IN_FAILED = 'Sign-in did not finish. Try again.';

/** A longer reason than this is cut: it has to fit the window. */
const REASON_MAX = 300;

/** Tencil Cloud refused the sign-in and said why, in words for the user. */
class Refused extends Error {}

/**
 * Why Tencil Cloud refused, when it says so to the user. Its other errors, such as the user
 * pressing Cancel, carry a `hint`: those words are for developers.
 */
function reasonOf(answer: URLSearchParams): string | undefined {
    if (answer.get('error') !== 'access_denied' || answer.has('hint')) return undefined;
    return answer.get('error_description')?.trim().slice(0, REASON_MAX) || undefined;
}

export type SignInAnswer = { ok: true } | { ok: false; error: string };

/**
 * What a `hello` gets. `unreachable`: there is a sign-in, but no token that works right
 * now and no way to ask for one. That is not "signed out".
 */
export interface TokenAnswer {
    token: string | null;
    unreachable?: true;
}

/** The token endpoint said no: its status (0 for none) and its OAuth `error`, if it gave one. */
interface Refusal {
    status: number;
    error?: string;
}

interface Tokens {
    /** The Tencil Cloud these belong to: another one means signed out. */
    cloudUrl: string;
    accessToken: string;
    /** Epoch milliseconds. */
    accessTokenExpiresAt: number;
    refreshToken: string;
}

function base64url(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replace(/=+$/, '');
}

function random(bytes: number): string {
    return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function challengeOf(verifier: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return base64url(new Uint8Array(digest));
}

/** The page `launchWebAuthFlow` opens: Tencil Cloud's login, consent and GitHub's own. */
export function authorizeUrl(
    config: Pick<CloudConfig, 'authorizeUrl' | 'clientId'>,
    request: { redirectUri: string; challenge: string; state: string },
): string {
    const params = new URLSearchParams({
        response_type: 'code',
        client_id: config.clientId,
        redirect_uri: request.redirectUri,
        code_challenge: request.challenge,
        code_challenge_method: 'S256',
        state: request.state,
        scope: SCOPE,
    });
    return `${config.authorizeUrl}?${params}`;
}

async function stored(): Promise<Tokens | undefined> {
    const tokens = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY] as Tokens | undefined;
    return tokens?.cloudUrl === CLOUD_URL ? tokens : undefined;
}

/** Goes up with every sign out, so an answer that was on its way then is not kept. */
let signOuts = 0;
/** When a refused token was last replaced, in this run of the service worker. */
let replacedAt = Number.NEGATIVE_INFINITY;

/** Asks the token endpoint, and keeps what a 200 answers. Otherwise how it refused. */
async function exchange(
    config: CloudConfig,
    grant: Record<string, string>,
): Promise<Tokens | Refusal> {
    const before = signOuts;
    const response = await fetch(config.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...grant, client_id: config.clientId }),
        credentials: 'omit',
    });
    const answer = (await response.json().catch(() => ({}))) as Record<string, unknown> | null;
    if (response.status !== 200) {
        const error = answer?.error;
        return { status: response.status, ...(typeof error === 'string' && { error }) };
    }
    if (
        typeof answer?.access_token !== 'string' ||
        typeof answer.refresh_token !== 'string' ||
        typeof answer.expires_in !== 'number'
    ) {
        return { status: 0 };
    }
    // The user signed out while this was on its way: signed out is what they stay, and
    // these tokens end at Tencil Cloud too.
    if (before !== signOuts) {
        void revoke(answer.refresh_token);
        return { status: 0 };
    }
    const tokens: Tokens = {
        cloudUrl: CLOUD_URL,
        accessToken: answer.access_token,
        accessTokenExpiresAt: Date.now() + answer.expires_in * 1000,
        refreshToken: answer.refresh_token,
    };
    await chrome.storage.local.set({ [STORAGE_KEY]: tokens });
    return tokens;
}

async function authorize(): Promise<void> {
    const found = await discover();
    if (found.state !== 'ok') throw new Error(`Tencil Cloud is ${found.state}`);
    const redirectUri = chrome.identity.getRedirectURL();
    const verifier = random(64);
    const state = random(32);
    const url = authorizeUrl(found.config, {
        redirectUri,
        challenge: await challengeOf(verifier),
        state,
    });
    const result = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
    const answer = new URL(result ?? '').searchParams;
    const code = answer.get('code');
    if (answer.get('state') !== state) throw new Error('The answer is not for this sign-in');
    const reason = reasonOf(answer);
    if (reason) throw new Refused(reason);
    if (answer.get('error') || !code) throw new Error(answer.get('error') ?? 'No code came back');
    const tokens = await exchange(found.config, {
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code_verifier: verifier,
        code,
    });
    if ('status' in tokens) throw new Error(`The token endpoint answered ${tokens.status}`);
}

let signingIn: Promise<SignInAnswer> | undefined;

/** Signs in, in a window of the browser's. A second call while one runs waits for the first. */
export function signIn(): Promise<SignInAnswer> {
    signingIn ??= authorize()
        .then(
            (): SignInAnswer => ({ ok: true }),
            (error: unknown): SignInAnswer => {
                console.warn('Tencil Cloud sign-in did not finish', error);
                return {
                    ok: false,
                    error: error instanceof Refused ? error.message : SIGN_IN_FAILED,
                };
            },
        )
        .finally(() => {
            signingIn = undefined;
        });
    return signingIn;
}

/**
 * Asks Tencil Cloud to end the session of a refresh token, and with it its access token.
 * Best effort: when it can't be asked, the tokens still run out there by themselves.
 */
async function revoke(refreshToken: string): Promise<void> {
    try {
        const found = await discover();
        if (found.state !== 'ok' || !found.config.revokeUrl) return;
        await fetch(found.config.revokeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: refreshToken, client_id: found.config.clientId }),
            credentials: 'omit',
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        // Signed out here is what counts.
    }
}

/**
 * Forgets the tokens here at once, then asks Tencil Cloud to end them, without waiting
 * for its answer: a sign out never hangs on the network.
 */
export async function signOut(): Promise<void> {
    signOuts++;
    const tokens = await stored();
    await chrome.storage.local.remove(STORAGE_KEY);
    if (tokens) void revoke(tokens.refreshToken);
}

/** Forgets tokens Tencil Cloud already ended: there is nothing to revoke. */
async function forget(): Promise<void> {
    signOuts++;
    await chrome.storage.local.remove(STORAGE_KEY);
}

async function refresh(tokens: Tokens, refused: boolean): Promise<TokenAnswer> {
    /** Still good for now, when Tencil Cloud can't be asked. Not one it just refused. */
    const usable = !refused && tokens.accessTokenExpiresAt > Date.now();
    const current: TokenAnswer = usable
        ? { token: tokens.accessToken }
        : { token: null, unreachable: true };
    try {
        const found = await discover();
        if (found.state !== 'ok') return current;
        const next = await exchange(found.config, {
            grant_type: 'refresh_token',
            refresh_token: tokens.refreshToken,
        });
        if (!('status' in next)) {
            if (refused) replacedAt = Date.now();
            return { token: next.accessToken };
        }
        // Only when Tencil Cloud says this refresh token is spent. A 429, a 408 or a
        // proxy's 403 says nothing about it: the sign-in stays, and it is tried again.
        const spent = next.error === 'invalid_grant' || next.error === 'invalid_client';
        if ((next.status === 400 || next.status === 401) && spent) {
            await forget();
            return { token: null };
        }
        return current;
    } catch {
        return current;
    }
}

let refreshing: Promise<TokenAnswer> | undefined;

/**
 * The access token for a `hello`, refreshed first when it's about to run out, or null
 * when signed out. Tabs ask at the same time and a refresh token works once, so they
 * share one refresh. `force`: Tencil Cloud refused the token it was given (a `4401`
 * close), so its expiry here means nothing and it is renewed anyway.
 */
export async function accessToken(force = false): Promise<TokenAnswer> {
    const tokens = await stored();
    if (!tokens) return { token: null };
    const refused = force && Date.now() - replacedAt > FRESH_MS;
    if (!refused && tokens.accessTokenExpiresAt - Date.now() > EARLY_MS) {
        return { token: tokens.accessToken };
    }
    refreshing ??= refresh(tokens, refused).finally(() => {
        refreshing = undefined;
    });
    return refreshing;
}
