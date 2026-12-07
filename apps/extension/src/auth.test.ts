import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLOUD = 'https://cloud.tencil.dev';
const REDIRECT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/';
const discovery = {
    clientId: 'client-1',
    authorizeUrl: `${CLOUD}/oauth/authorize`,
    tokenUrl: `${CLOUD}/oauth/token`,
    scope: 'extension',
    runnerUrl: CLOUD,
    protocol: 1,
    features: ['sites'],
};

function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status });
}

function sha256(text: string): Promise<string> {
    return crypto.subtle
        .digest('SHA-256', new TextEncoder().encode(text))
        .then(digest => Buffer.from(digest).toString('base64url'));
}

/** The browser around the service worker: its storage, `chrome.identity` and the network. */
function browser() {
    const stored: Record<string, unknown> = {};
    const posts: URLSearchParams[] = [];
    const world = {
        stored,
        posts,
        /** What the sign-in window comes back with, given the page it opened. */
        flow: (url: URL): Promise<string | undefined> | string | undefined =>
            `${REDIRECT}?code=the-code&state=${url.searchParams.get('state')}`,
        launched: [] as URL[],
        /** What the token endpoint answers. */
        token: (_form: URLSearchParams): Response =>
            json(200, {
                token_type: 'Bearer',
                expires_in: 7200,
                access_token: `access-${posts.length}`,
                refresh_token: `refresh-${posts.length}`,
            }),
    };
    vi.stubGlobal('chrome', {
        storage: {
            local: {
                get: async (key: string) => (key in stored ? { [key]: stored[key] } : {}),
                set: async (items: Record<string, unknown>) => void Object.assign(stored, items),
                remove: async (key: string) => void delete stored[key],
            },
        },
        identity: {
            getRedirectURL: () => REDIRECT,
            launchWebAuthFlow: async (details: { url: string; interactive: boolean }) => {
                const url = new URL(details.url);
                world.launched.push(url);
                return world.flow(url);
            },
        },
    });
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string, init?: RequestInit) => {
            if (input === `${CLOUD}/api/extension`) return json(200, discovery);
            if (input !== discovery.tokenUrl) throw new Error(`Unexpected request to ${input}`);
            const form = init?.body as URLSearchParams;
            posts.push(form);
            return world.token(form);
        }),
    );
    return world;
}

function tokens(expiresIn: number, cloudUrl = CLOUD) {
    return {
        cloudUrl,
        accessToken: 'access-0',
        accessTokenExpiresAt: Date.now() + expiresIn,
        refreshToken: 'refresh-0',
    };
}

let world: ReturnType<typeof browser>;
let auth: typeof import('./auth.ts');

beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2026-12-07T12:00:00Z') });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    world = browser();
    // Fresh module state: no sign-in or refresh in flight, no discovery remembered.
    vi.resetModules();
    auth = await import('./auth.ts');
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('signing in', () => {
    it('builds the authorize URL with every parameter', () => {
        const url = new URL(
            auth.authorizeUrl(discovery, {
                redirectUri: REDIRECT,
                challenge: 'the-challenge',
                state: 'the-state',
            }),
        );

        expect(`${url.origin}${url.pathname}`).toBe(discovery.authorizeUrl);
        expect(Object.fromEntries(url.searchParams)).toEqual({
            response_type: 'code',
            client_id: 'client-1',
            redirect_uri: REDIRECT,
            code_challenge: 'the-challenge',
            code_challenge_method: 'S256',
            state: 'the-state',
            scope: 'extension',
        });
    });

    it('trades the code for tokens with the verifier of its challenge, and keeps them', async () => {
        expect(await auth.signIn()).toEqual({ ok: true });

        const asked = world.launched[0]?.searchParams;
        const form = world.posts[0];
        expect(Object.fromEntries(form ?? [])).toEqual({
            grant_type: 'authorization_code',
            redirect_uri: REDIRECT,
            code_verifier: expect.stringMatching(/^[\w-]{86}$/),
            code: 'the-code',
            client_id: 'client-1',
        });
        expect(asked?.get('code_challenge')).toBe(await sha256(form?.get('code_verifier') ?? ''));
        expect(asked?.get('state')).toMatch(/^[\w-]{43}$/);
        expect(world.stored).toEqual({
            tencilCloud: {
                cloudUrl: CLOUD,
                accessToken: 'access-1',
                accessTokenExpiresAt: Date.now() + 7200_000,
                refreshToken: 'refresh-1',
            },
        });
    });

    it('fails when the answer carries another state', async () => {
        world.flow = () => `${REDIRECT}?code=the-code&state=someone-elses`;

        expect(await auth.signIn()).toEqual({
            ok: false,
            error: 'Sign-in did not finish. Try again.',
        });
        expect(world.posts).toEqual([]);
        expect(world.stored).toEqual({});
    });

    it('fails when Tencil Cloud sends an error, the window is closed or the code is refused', async () => {
        const failed = { ok: false, error: 'Sign-in did not finish. Try again.' };

        world.flow = url =>
            `${REDIRECT}?error=access_denied&state=${url.searchParams.get('state')}`;
        expect(await auth.signIn()).toEqual(failed);

        world.flow = () => Promise.reject(new Error('The user did not approve access.'));
        expect(await auth.signIn()).toEqual(failed);

        world.flow = () => undefined;
        expect(await auth.signIn()).toEqual(failed);
        expect(world.posts).toEqual([]);

        world.flow = url => `${REDIRECT}?code=the-code&state=${url.searchParams.get('state')}`;
        world.token = () => json(400, { error: 'invalid_grant' });
        expect(await auth.signIn()).toEqual(failed);
        expect(world.stored).toEqual({});
    });

    it('runs one sign-in at a time: a second call waits for the first', async () => {
        const [first, second] = await Promise.all([auth.signIn(), auth.signIn()]);

        expect(first).toEqual({ ok: true });
        expect(second).toBe(first);
        expect(world.launched).toHaveLength(1);

        // Afterwards a new one can start.
        await auth.signIn();
        expect(world.launched).toHaveLength(2);
    });
});

describe('the access token', () => {
    it('is null when signed out', async () => {
        expect(await auth.accessToken()).toBeNull();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('is the stored one while it lasts', async () => {
        world.stored.tencilCloud = tokens(61_000);

        expect(await auth.accessToken()).toBe('access-0');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('is refreshed 60 seconds before it runs out, and the refresh token changes with it', async () => {
        world.stored.tencilCloud = tokens(60_000);

        expect(await auth.accessToken()).toBe('access-1');
        expect(Object.fromEntries(world.posts[0] ?? [])).toEqual({
            grant_type: 'refresh_token',
            refresh_token: 'refresh-0',
            client_id: 'client-1',
        });
        expect(world.stored.tencilCloud).toEqual({
            cloudUrl: CLOUD,
            accessToken: 'access-1',
            accessTokenExpiresAt: Date.now() + 7200_000,
            refreshToken: 'refresh-1',
        });

        // The next refresh spends the new refresh token.
        vi.advanceTimersByTime(7200_000);
        expect(await auth.accessToken()).toBe('access-2');
        expect(world.posts[1]?.get('refresh_token')).toBe('refresh-1');
    });

    it('is refreshed once when several tabs ask together', async () => {
        world.stored.tencilCloud = tokens(-1);

        expect(await Promise.all([auth.accessToken(), auth.accessToken()])).toEqual([
            'access-1',
            'access-1',
        ]);
        expect(world.posts).toHaveLength(1);
    });

    it('is forgotten when the refresh is refused', async () => {
        world.stored.tencilCloud = tokens(30_000);
        world.token = () => json(400, { error: 'invalid_grant' });

        expect(await auth.accessToken()).toBeNull();
        expect(world.stored).toEqual({});
    });

    it('stays as it is while Tencil Cloud cannot be asked', async () => {
        world.stored.tencilCloud = tokens(30_000);
        world.token = () => json(503, {});
        expect(await auth.accessToken()).toBe('access-0');

        world.token = () => {
            throw new TypeError('Failed to fetch');
        };
        expect(await auth.accessToken()).toBe('access-0');
        expect(world.stored.tencilCloud).toEqual(tokens(30_000));

        // Run out by now: nothing to send, but still signed in for the next try.
        vi.advanceTimersByTime(30_000);
        expect(await auth.accessToken()).toBeNull();
        expect(world.stored.tencilCloud).toBeDefined();
    });

    it('belongs to one Tencil Cloud: tokens of another mean signed out', async () => {
        world.stored.tencilCloud = tokens(3600_000, 'http://localhost:8000');

        expect(await auth.accessToken()).toBeNull();
    });

    it('is gone after signing out', async () => {
        world.stored.tencilCloud = tokens(3600_000);
        await auth.signOut();

        expect(world.stored).toEqual({});
        expect(await auth.accessToken()).toBeNull();
    });
});
