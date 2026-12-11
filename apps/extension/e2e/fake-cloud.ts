import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { ClientMessage, ServerMessage, SiteErrorCode } from '@tencildev/protocol';
import { type WebSocket, WebSocketServer } from 'ws';

/**
 * A Tencil Cloud small enough to read: discovery, the sign-in the extension runs in
 * `launchWebAuthFlow`, the token endpoint with rotating refresh tokens, and a runner that
 * speaks the exchange of a page without a build. Tests set what it answers and read back
 * what it was sent.
 */
export interface FakeCloud {
    readonly url: string;
    /** What `GET /api/extension` answers. */
    discovery: 'ok' | 'off' | 'outdated';
    /** Where discovery says the runner is. This server, unless a test takes it away. */
    runnerUrl: string;
    /** Logged in to Tencil Cloud: the sign-in page comes straight back with a code. */
    loggedIn: boolean;
    /** Seconds the access tokens it hands out last. */
    expiresIn: number;
    /** Answer a refresh with this status instead (a 429, say), without touching the tokens. */
    refreshStatus: number | undefined;
    /** Milliseconds a refresh takes to answer. */
    refreshDelay: number;
    /** Milliseconds linking a site takes to answer. */
    linkDelay: number;
    repositories: string[];
    /** Where the GitHub App is installed from. */
    install: string | undefined;
    /** Branches of every repository, the default one first. */
    branches: Array<{ name: string; protected: boolean }>;
    truncated: boolean;
    /** Answer the next pick with this error instead. */
    refuse: { code: SiteErrorCode; message: string } | undefined;
    /** Sent with the next `project.unknown`. */
    lost: Pick<Extract<ServerMessage, { type: 'project.unknown' }>, 'reason' | 'previous'>;
    /** Sites the signed-in user linked, by origin. */
    readonly links: Map<string, { repo: string; branch: string }>;
    /** How often the sign-in page was opened. */
    authorizations: number;
    readonly hellos: Array<{ origin: string | undefined; message: Record<string, unknown> }>;
    /** Every other message the runner got. */
    readonly received: ClientMessage[];
    /** Close every open socket, as the runner does when a token ran out (4401). */
    closeSockets(code: number): void;
    /** How many sockets are open. */
    sockets(): number;
    /**
     * Stop taking the access tokens handed out so far, as "Sign out of the extension" in
     * Tencil Cloud's settings does, whatever their expiry says. The refresh token stays.
     */
    revokeAccessTokens(): void;
    close(): Promise<void>;
}

function body(request: IncomingMessage): Promise<URLSearchParams> {
    return new Promise(resolve => {
        let text = '';
        request.on('data', chunk => {
            text += chunk;
        });
        request.on('end', () => resolve(new URLSearchParams(text)));
    });
}

export async function startFakeCloud(port: number): Promise<FakeCloud> {
    const url = `http://localhost:${port}`;
    let issued = 0;
    /** Access tokens that still work, and the one refresh token that does. */
    const accessTokens = new Set<string>();
    let refreshToken: string | undefined;
    const codes = new Map<string, string>();
    const sockets = new Set<WebSocket>();

    function issue() {
        issued++;
        accessTokens.add(`access-${issued}`);
        refreshToken = `refresh-${issued}`;
        return {
            token_type: 'Bearer',
            expires_in: cloud.expiresIn,
            access_token: `access-${issued}`,
            refresh_token: refreshToken,
        };
    }

    const server: Server = createServer(async (request, response) => {
        const target = new URL(request.url ?? '/', url);
        const json = (status: number, answer: unknown) => {
            response.writeHead(status, { 'content-type': 'application/json' });
            response.end(JSON.stringify(answer));
        };
        if (target.pathname === '/api/extension') {
            if (cloud.discovery === 'off') return json(503, { message: 'Not yet.' });
            return json(200, {
                clientId: 'fake-client',
                authorizeUrl: `${url}/oauth/authorize`,
                tokenUrl: `${url}/oauth/token`,
                scope: 'extension',
                runnerUrl: cloud.runnerUrl,
                protocol: cloud.discovery === 'outdated' ? 2 : 1,
                features: ['sites'],
            });
        }
        if (target.pathname === '/oauth/authorize') {
            cloud.authorizations++;
            if (!cloud.loggedIn) {
                response.writeHead(200, { 'content-type': 'text/html' });
                return response.end(
                    '<!doctype html><title>Log in</title><h1>Log in to Tencil Cloud</h1>',
                );
            }
            const code = `code-${cloud.authorizations}`;
            codes.set(code, target.searchParams.get('code_challenge') ?? '');
            const back = new URL(target.searchParams.get('redirect_uri') ?? '');
            back.searchParams.set('code', code);
            back.searchParams.set('state', target.searchParams.get('state') ?? '');
            response.writeHead(302, { location: back.href });
            return response.end();
        }
        if (target.pathname === '/oauth/token' && request.method === 'POST') {
            const form = await body(request);
            if (form.get('grant_type') === 'authorization_code') {
                const known = codes.delete(form.get('code') ?? '') && form.get('code_verifier');
                return known ? json(200, issue()) : json(400, { error: 'invalid_grant' });
            }
            await new Promise(resolve => setTimeout(resolve, cloud.refreshDelay));
            if (cloud.refreshStatus) return json(cloud.refreshStatus, { error: 'slow_down' });
            // A refresh token works once.
            if (form.get('refresh_token') !== refreshToken) {
                return json(400, { error: 'invalid_grant' });
            }
            return json(200, issue());
        }
        // Where GitHub sends the user back to once the App is installed.
        if (target.pathname === '/github/callback') {
            response.writeHead(200, { 'content-type': 'text/html' });
            return response.end(
                '<!doctype html><title>GitHub App installed</title><h1>GitHub App installed</h1>',
            );
        }
        response.writeHead(404);
        response.end();
    });

    const runner = new WebSocketServer({ server, path: '/ws' });
    runner.on('connection', (socket, request) => {
        const origin = request.headers.origin;
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        const send = (message: ServerMessage) => socket.send(JSON.stringify(message));
        const choices = () => cloud.repositories.map(repo => ({ root: repo, title: repo }));
        const install = () => (cloud.install ? { url: cloud.install } : undefined);
        const serve = (link: { repo: string; branch: string }) => {
            send({
                type: 'ready',
                protocol: 1,
                version: '0.0.0',
                project: { name: link.repo, root: `${link.repo}@${link.branch}` },
                provider: { id: 'cloud', label: 'Tencil Cloud', state: 'ready' },
                settings: {
                    provider: 'cloud',
                    providers: [{ id: 'cloud', label: 'Tencil Cloud' }],
                    batch: false,
                    ruler: true,
                    context: '',
                },
                threads: [],
                viewer: { name: 'Ada', login: 'ada', access: 'write' },
            });
            send({ type: 'site.linked', origin: origin ?? '', ...link });
        };
        const refused = () => {
            const refusal = cloud.refuse;
            cloud.refuse = undefined;
            if (refusal) send({ type: 'error', ...refusal });
            return Boolean(refusal);
        };

        socket.on('message', data => {
            const message = JSON.parse(String(data)) as ClientMessage;
            if (message.type !== 'hello') cloud.received.push(message);
            switch (message.type) {
                case 'hello': {
                    cloud.hellos.push({ origin, message });
                    if (!message.token || !accessTokens.has(message.token)) {
                        return send({
                            type: 'auth.required',
                            signIn: {
                                authorizeUrl: `${url}/oauth/authorize`,
                                tokenUrl: `${url}/oauth/token`,
                                clientId: 'fake-client',
                                redirectUri: '',
                                scope: 'extension',
                            },
                            ...(message.token && { reason: 'Sign in again' }),
                        });
                    }
                    const link = cloud.links.get(origin ?? '');
                    if (link) return serve(link);
                    const lost = cloud.lost;
                    cloud.lost = {};
                    return send({
                        type: 'project.unknown',
                        pageUrl: message.pageUrl,
                        choices: choices(),
                        install: install(),
                        ...lost,
                    });
                }
                case 'project.choices':
                    return send({
                        type: 'project.choices',
                        choices: choices(),
                        install: install(),
                    });
                case 'project.select':
                    if (refused()) return;
                    return send({
                        type: 'branch.choices',
                        repo: message.root,
                        defaultBranch: cloud.branches[0]?.name ?? 'main',
                        branches: [...cloud.branches].sort((a, b) => a.name.localeCompare(b.name)),
                        truncated: cloud.truncated,
                        selected: cloud.branches[0]?.name ?? 'main',
                    });
                case 'branch.select': {
                    if (refused()) return;
                    const link = { repo: message.repo, branch: message.branch };
                    cloud.links.set(origin ?? '', link);
                    setTimeout(() => serve(link), cloud.linkDelay);
                    return;
                }
            }
        });
    });

    const cloud: FakeCloud = {
        url,
        discovery: 'ok',
        runnerUrl: url,
        loggedIn: true,
        expiresIn: 7200,
        refreshStatus: undefined,
        refreshDelay: 0,
        linkDelay: 0,
        repositories: ['acme/storefront', 'acme/secret-plans'],
        install: 'https://github.com/apps/tencil-cloud/installations/new',
        branches: [
            { name: 'main', protected: true },
            { name: 'preview', protected: false },
            { name: 'quarterly-secrets', protected: false },
        ],
        truncated: false,
        refuse: undefined,
        lost: {},
        links: new Map(),
        authorizations: 0,
        hellos: [],
        received: [],
        closeSockets(code) {
            for (const socket of sockets) socket.close(code);
        },
        sockets: () => sockets.size,
        revokeAccessTokens: () => accessTokens.clear(),
        close: () =>
            new Promise(resolve => {
                for (const socket of sockets) socket.terminate();
                runner.close();
                server.close(() => resolve());
            }),
    };

    await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
    return cloud;
}

/**
 * A site that was never built for Tencil, behind a policy that lets it connect nowhere
 * and takes no inline styles. With `tls` it is served over `https`, as a deployed site is.
 * `open`: without that policy, as a dev server is, so the daemon's overlay can connect.
 * Under `/built-in` the page loads the daemon's overlay itself, as a site with Tencil built
 * in does.
 */
export async function startSite(
    port: number,
    tls?: { key: Buffer; cert: Buffer },
    open = false,
): Promise<{ close(): Promise<void> }> {
    const serve = (request: IncomingMessage, response: ServerResponse) => {
        const builtIn = request.url?.startsWith('/built-in') ?? false;
        response.writeHead(200, {
            'content-type': 'text/html',
            ...(!open && { 'content-security-policy': "connect-src 'none'; style-src 'self'" }),
        });
        response.end(`<!doctype html>
<title>A deployed site</title>
<script>
    // What a page's own script can get at: every message on its window.
    window.overheard = [];
    window.addEventListener('message', event => window.overheard.push(JSON.stringify(event.data)));
</script>
<main>
    <h1>Storefront</h1>
    <p>A page with no Tencil in it.</p>
    <button type="button">Add to cart</button>
</main>${builtIn ? '<script src="http://localhost:4747/tencil.js"></script>' : ''}`);
    };
    const server = tls ? createSecureServer(tls, serve) : createServer(serve);
    await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
    return {
        close: () => new Promise(resolve => server.close(() => resolve())),
    };
}
