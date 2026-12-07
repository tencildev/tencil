import { CLOUD_URL, type CloudConfig, discover } from './cloud.ts';

/**
 * Signing in to Tencil Cloud, in the service worker: OAuth 2.1 authorization code with
 * PKCE through `chrome.identity`, and a refresh token that changes on every use. The
 * tokens stay in the extension's own storage. Nothing here ever goes to a page.
 */

const STORAGE_KEY = 'tencilCloud';
const SCOPE = 'extension';
/** Refresh this long before the access token runs out. */
const EARLY_MS = 60_000;

export const SIGN_IN_FAILED = 'Sign-in did not finish. Try again.';

export type SignInAnswer = { ok: true } | { ok: false; error: string };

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

/** Asks the token endpoint, and keeps what a 200 answers. Otherwise the status, 0 for none. */
async function exchange(
    config: CloudConfig,
    grant: Record<string, string>,
): Promise<Tokens | number> {
    const response = await fetch(config.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...grant, client_id: config.clientId }),
        credentials: 'omit',
    });
    if (response.status !== 200) return response.status;
    const answer = (await response.json()) as Record<string, unknown>;
    if (
        typeof answer.access_token !== 'string' ||
        typeof answer.refresh_token !== 'string' ||
        typeof answer.expires_in !== 'number'
    ) {
        return 0;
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
    if (answer.get('error') || !code) throw new Error(answer.get('error') ?? 'No code came back');
    const tokens = await exchange(found.config, {
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code_verifier: verifier,
        code,
    });
    if (typeof tokens === 'number') throw new Error(`The token endpoint answered ${tokens}`);
}

let signingIn: Promise<SignInAnswer> | undefined;

/** Signs in, in a window of the browser's. A second call while one runs waits for the first. */
export function signIn(): Promise<SignInAnswer> {
    signingIn ??= authorize()
        .then(
            (): SignInAnswer => ({ ok: true }),
            (error: unknown): SignInAnswer => {
                console.warn('Tencil Cloud sign-in did not finish', error);
                return { ok: false, error: SIGN_IN_FAILED };
            },
        )
        .finally(() => {
            signingIn = undefined;
        });
    return signingIn;
}

export async function signOut(): Promise<void> {
    await chrome.storage.local.remove(STORAGE_KEY);
}

async function refresh(tokens: Tokens): Promise<string | null> {
    /** Still good for now, when Tencil Cloud can't be asked. */
    const current = tokens.accessTokenExpiresAt > Date.now() ? tokens.accessToken : null;
    try {
        const found = await discover();
        if (found.state !== 'ok') return current;
        const next = await exchange(found.config, {
            grant_type: 'refresh_token',
            refresh_token: tokens.refreshToken,
        });
        if (typeof next !== 'number') return next.accessToken;
        // Refused (`invalid_grant`, `invalid_client`): this refresh token is spent.
        if (next >= 400 && next < 500) {
            await signOut();
            return null;
        }
        return current;
    } catch {
        return current;
    }
}

let refreshing: Promise<string | null> | undefined;

/**
 * The access token for a `hello`, refreshed first when it's about to run out, or null
 * when signed out. Tabs ask at the same time and a refresh token works once, so they
 * share one refresh.
 */
export async function accessToken(): Promise<string | null> {
    const tokens = await stored();
    if (!tokens) return null;
    if (tokens.accessTokenExpiresAt - Date.now() > EARLY_MS) return tokens.accessToken;
    refreshing ??= refresh(tokens).finally(() => {
        refreshing = undefined;
    });
    return refreshing;
}
