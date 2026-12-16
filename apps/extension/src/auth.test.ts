import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLOUD = 'https://cloud.tencil.dev';
const REDIRECT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/';
const discovery = {
    clientId: 'client-1',
    authorizeUrl: `${CLOUD}/oauth/authorize`,
    tokenUrl: `${CLOUD}/oauth/token`,
    revokeUrl: `${CLOUD}/oauth/revoke`,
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
    const revokes: URLSearchParams[] = [];
    const world = {
        stored,
        posts,
        revokes,
        /** What `/api/extension` answers. */
        discovery: discovery as Record<string, unknown>,
        /** What the revocation endpoint does. */
        revoke: (): Response => new Response(null, { status: 200 }),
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
            if (input === `${CLOUD}/api/extension`) return json(200, world.discovery);
            const form = init?.body as URLSearchParams;
            if (input === discovery.revokeUrl) {
                revokes.push(form);
                return world.revoke();
            }
            if (input !== discovery.tokenUrl) throw new Error(`Unexpected request to ${input}`);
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

    it('passes on why Tencil Cloud refused, only for this sign-in and not its words for developers', async () => {
        const refusal = (state: string | null, more = '') =>
            `${REDIRECT}?error=access_denied&error_description=Taken%20already.${more}&state=${state}`;
        const failed = { ok: false, error: 'Sign-in did not finish. Try again.' };

        world.flow = url => refusal(url.searchParams.get('state'));
        expect(await auth.signIn()).toEqual({ ok: false, error: 'Taken already.' });

        world.flow = () => refusal('someone-elses');
        expect(await auth.signIn()).toEqual(failed);

        world.flow = url => refusal(url.searchParams.get('state'), '&hint=The%20user%20denied');
        expect(await auth.signIn()).toEqual(failed);
        expect(world.posts).toEqual([]);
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
        expect(await auth.accessToken()).toEqual({ token: null });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('is the stored one while it lasts', async () => {
        world.stored.tencilCloud = tokens(61_000);

        expect(await auth.accessToken()).toEqual({ token: 'access-0' });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('is refreshed 60 seconds before it runs out, and the refresh token changes with it', async () => {
        world.stored.tencilCloud = tokens(60_000);

        expect(await auth.accessToken()).toEqual({ token: 'access-1' });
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
        expect(await auth.accessToken()).toEqual({ token: 'access-2' });
        expect(world.posts[1]?.get('refresh_token')).toBe('refresh-1');
    });

    it('is refreshed once when several tabs ask together', async () => {
        world.stored.tencilCloud = tokens(-1);

        expect(await Promise.all([auth.accessToken(), auth.accessToken()])).toEqual([
            { token: 'access-1' },
            { token: 'access-1' },
        ]);
        expect(world.posts).toHaveLength(1);
    });

    it('is forgotten when Tencil Cloud says the refresh token is spent', async () => {
        for (const [status, error] of [
            [400, 'invalid_grant'],
            [401, 'invalid_client'],
        ] as const) {
            world.stored.tencilCloud = tokens(30_000);
            world.token = () => json(status, { error });

            expect(await auth.accessToken()).toEqual({ token: null });
            expect(world.stored).toEqual({});
        }
    });

    it('is kept on any other refusal: that says nothing about the sign-in', async () => {
        const refusals = [
            json(429, { message: 'Too many requests.' }),
            json(408, {}),
            json(403, { error: 'forbidden' }),
            json(400, { error: 'invalid_request' }),
            json(400, {}),
            json(401, { message: 'Unauthenticated.' }),
            json(503, { error: 'invalid_grant' }),
            new Response('<html>Bad gateway</html>', { status: 502 }),
            // A 200 that is no token answer.
            json(200, { access_token: 'half' }),
        ];
        for (const refusal of refusals) {
            world.stored.tencilCloud = tokens(30_000);
            world.token = () => refusal;

            // Good for half a minute still: that one goes out.
            expect(await auth.accessToken()).toEqual({ token: 'access-0' });
            expect(world.stored.tencilCloud).toEqual(tokens(30_000));
        }
    });

    it("says it can't reach Tencil Cloud, not signed out, once the token ran out", async () => {
        world.stored.tencilCloud = tokens(30_000);
        world.token = () => {
            throw new TypeError('Failed to fetch');
        };
        expect(await auth.accessToken()).toEqual({ token: 'access-0' });

        // Run out by now: nothing to send, but still signed in for the next try.
        vi.advanceTimersByTime(30_000);
        world.token = () => json(429, {});
        expect(await auth.accessToken()).toEqual({ token: null, unreachable: true });
        expect(world.stored.tencilCloud).toBeDefined();
    });

    it('is renewed whatever its expiry says when Tencil Cloud refused it', async () => {
        world.stored.tencilCloud = tokens(3600_000);

        expect(await auth.accessToken(true)).toEqual({ token: 'access-1' });
        expect(world.posts[0]?.get('refresh_token')).toBe('refresh-0');

        // The next tab was refused the same old token: the new one is its answer too.
        expect(await auth.accessToken(true)).toEqual({ token: 'access-1' });
        expect(world.posts).toHaveLength(1);

        // Later a refusal is news again.
        vi.advanceTimersByTime(10_001);
        expect(await auth.accessToken(true)).toEqual({ token: 'access-2' });
    });

    it('never hands out again a token Tencil Cloud refused', async () => {
        world.stored.tencilCloud = tokens(3600_000);
        world.token = () => json(503, {});

        expect(await auth.accessToken(true)).toEqual({ token: null, unreachable: true });
        expect(world.stored.tencilCloud).toBeDefined();
    });

    it('belongs to one Tencil Cloud: tokens of another mean signed out', async () => {
        world.stored.tencilCloud = tokens(3600_000, 'http://localhost:8000');

        expect(await auth.accessToken()).toEqual({ token: null });
    });

    it('is gone after signing out', async () => {
        world.stored.tencilCloud = tokens(3600_000);
        await auth.signOut();

        expect(world.stored).toEqual({});
        expect(await auth.accessToken()).toEqual({ token: null });
    });
});

describe('signing out while an answer is on its way', () => {
    /** A token endpoint that answers when the test says so. */
    function held() {
        let answer: (response: Response) => void = () => {};
        let reached: () => void = () => {};
        const asked = new Promise<void>(resolve => {
            reached = resolve;
        });
        world.token = () => {
            reached();
            return new Promise<Response>(resolve => {
                answer = resolve;
            }) as never;
        };
        return { asked, answer: (response: Response) => answer(response) };
    }
    const fresh = () =>
        json(200, {
            token_type: 'Bearer',
            expires_in: 7200,
            access_token: 'access-late',
            refresh_token: 'refresh-late',
        });

    it('does not keep the tokens of a refresh that began before it', async () => {
        world.stored.tencilCloud = tokens(30_000);
        const endpoint = held();
        const token = auth.accessToken();
        await endpoint.asked;

        await auth.signOut();
        endpoint.answer(fresh());
        await token;
        await vi.runAllTimersAsync();

        expect(world.stored).toEqual({});
        expect(await auth.accessToken()).toEqual({ token: null });
        // Both sessions end at Tencil Cloud: the one signed out, and the one that came late.
        expect(world.revokes.map(form => form.get('token'))).toEqual(['refresh-0', 'refresh-late']);
    });

    it('does not keep the tokens of a sign-in that began before it', async () => {
        const endpoint = held();
        const signedIn = auth.signIn();
        await endpoint.asked;

        await auth.signOut();
        endpoint.answer(fresh());

        expect(await signedIn).toEqual({ ok: false, error: 'Sign-in did not finish. Try again.' });
        expect(world.stored).toEqual({});
    });
});

describe('signing out at Tencil Cloud', () => {
    it('ends the session there with the refresh token, after forgetting it here', async () => {
        world.stored.tencilCloud = tokens(3600_000);

        await auth.signOut();
        expect(world.stored).toEqual({});
        await vi.runAllTimersAsync();

        expect(world.revokes).toHaveLength(1);
        expect(Object.fromEntries(world.revokes[0] ?? [])).toEqual({
            token: 'refresh-0',
            client_id: 'client-1',
        });
    });

    it('is signed out here when Tencil Cloud cannot be reached', async () => {
        world.stored.tencilCloud = tokens(3600_000);
        world.revoke = () => {
            throw new TypeError('Failed to fetch');
        };

        await auth.signOut();
        await vi.runAllTimersAsync();

        expect(world.revokes).toHaveLength(1);
        expect(world.stored).toEqual({});
        expect(await auth.accessToken()).toEqual({ token: null });
    });

    it('sends nothing when there is no sign-in', async () => {
        await auth.signOut();
        await vi.runAllTimersAsync();

        expect(world.revokes).toEqual([]);
    });

    it('sends nothing to a Tencil Cloud without a revocation endpoint', async () => {
        world.stored.tencilCloud = tokens(3600_000);
        const { revokeUrl: _, ...older } = discovery;
        world.discovery = older;

        await auth.signOut();
        await vi.runAllTimersAsync();

        expect(world.revokes).toEqual([]);
        expect(world.stored).toEqual({});
    });

    it('never sends a token to a revocation endpoint on another site', async () => {
        world.stored.tencilCloud = tokens(3600_000);
        world.discovery = { ...discovery, revokeUrl: 'https://elsewhere.example/oauth/revoke' };
        const fetch = vi.mocked(globalThis.fetch);

        await auth.signOut();
        await vi.runAllTimersAsync();

        expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${CLOUD}/api/extension`]);
        expect(world.stored).toEqual({});
    });

    it('does not revoke a refresh token Tencil Cloud already said is spent', async () => {
        world.stored.tencilCloud = tokens(30_000);
        world.token = () => json(400, { error: 'invalid_grant' });

        expect(await auth.accessToken()).toEqual({ token: null });
        await vi.runAllTimersAsync();

        expect(world.revokes).toEqual([]);
    });
});
