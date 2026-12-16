import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_T3_URL = 'http://127.0.0.1:3773';

/** Where T3 Code keeps its data: `$T3CODE_HOME`, else `~/.t3`. */
export function t3Home(): string {
    return process.env.T3CODE_HOME ?? join(homedir(), '.t3');
}

/**
 * The T3 Code server this user runs, from the `userdata/server-runtime.json`
 * it writes on start (the `t3` CLI finds its server the same way). Undefined
 * when the file is missing or its process is gone (stale after a crash).
 * Checking the file matters on shared machines, where 3773 can be someone else's.
 */
export async function runningT3Url(baseDir = t3Home()): Promise<string | undefined> {
    try {
        const runtime = JSON.parse(
            await readFile(join(baseDir, 'userdata', 'server-runtime.json'), 'utf8'),
        ) as { pid?: unknown; origin?: unknown };
        if (typeof runtime.origin !== 'string' || !isAlive(runtime.pid)) return undefined;
        return normalizeBaseUrl(runtime.origin);
    } catch {
        return undefined;
    }
}

function isAlive(pid: unknown): boolean {
    // 0 and below signal a process group, which always "succeeds".
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        // EPERM: the process exists, it just isn't ours to signal.
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

/**
 * The T3 Code to talk to: the configured URL, else the server paired with
 * last, else the one running for this user, else localhost:3773. A running
 * T3 Code beats a server paired on this machine: its port can change between
 * starts (another user may hold 3773), so a paired local port goes stale.
 */
export async function resolveT3Url(
    options: { baseUrl?: string; credentials?: CredentialStore; baseDir?: string } = {},
): Promise<string> {
    if (options.baseUrl) return normalizeBaseUrl(options.baseUrl);
    const paired = await (options.credentials ?? new CredentialStore()).lastBaseUrl();
    if (paired && !isLoopback(paired)) return normalizeBaseUrl(paired);
    return normalizeBaseUrl((await runningT3Url(options.baseDir)) ?? paired ?? DEFAULT_T3_URL);
}

/** `localhost`, `127.x` and `[::1]`: a server on this machine. */
function isLoopback(baseUrl: string): boolean {
    const { hostname } = new URL(normalizeBaseUrl(baseUrl));
    return hostname === 'localhost' || hostname === '[::1]' || hostname.startsWith('127.');
}

/** Scopes Tencil needs: read thread state and launch/steer threads. */
const SCOPES = 'orchestration:read orchestration:operate';

export interface StoredCredential {
    token: string;
    scope: string;
    expiresAt: string;
}

export interface PairingTarget {
    baseUrl: string;
    credential: string;
}

/**
 * Accepts what T3 Code hands out in Settings → Connections or `t3 pair`:
 * a pairing URL (`http://host:3773/pair#token=…`, token may also be in the
 * query string) or a bare pairing code combined with `fallbackBaseUrl`.
 */
export function parsePairingInput(input: string, fallbackBaseUrl: string): PairingTarget {
    const trimmed = input.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
        if (!trimmed) throw new Error('Pairing code is empty');
        return { baseUrl: normalizeBaseUrl(fallbackBaseUrl), credential: trimmed };
    }
    const url = new URL(trimmed);
    const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
    const credential = hash.get('token')?.trim() || url.searchParams.get('token')?.trim();
    if (!credential) throw new Error('Pairing link has no token. Copy the full link from T3 Code.');
    // Hosted pairing links carry the real backend in `host`.
    const hostedBackend = url.searchParams.get('host')?.trim();
    return {
        baseUrl: normalizeBaseUrl(hostedBackend || url.origin),
        credential,
    };
}

export function normalizeBaseUrl(raw: string): string {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
    return url.origin;
}

export async function exchangePairingCredential(
    target: PairingTarget,
    clientLabel = 'Tencil',
): Promise<StoredCredential> {
    const body = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token: target.credential,
        subject_token_type: 'urn:t3:params:oauth:token-type:environment-bootstrap',
        requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        scope: SCOPES,
        client_label: clientLabel,
        client_device_type: 'desktop',
    });
    const response = await fetch(`${target.baseUrl}/oauth/token`, {
        signal: AbortSignal.timeout(15_000),
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
    });
    if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
            error?: string;
            error_description?: string;
        } | null;
        const reason = body?.error_description ?? body?.error;
        throw new Error(
            `T3 Code rejected the pairing code (${response.status}${reason ? `: ${reason}` : ''}). ` +
                'Codes work once and expire after about 5 minutes; use the `Token:` value, not the link id.',
        );
    }
    const result = (await response.json()) as {
        access_token: string;
        token_type: string;
        expires_in: number;
        scope: string;
    };
    if (result.token_type !== 'Bearer') {
        throw new Error(`Unsupported token type "${result.token_type}"`);
    }
    return {
        token: result.access_token,
        scope: result.scope,
        expiresAt: new Date(Date.now() + result.expires_in * 1000).toISOString(),
    };
}

/**
 * The environment minus the lowercase `npm_*` variables an outer npm or npx
 * passes down: under `npx --package <spec> tencil`, `npm_config_package` makes
 * a nested `npx t3` run that package instead. Variables the user set
 * (`NPM_CONFIG_REGISTRY`) are uppercase and stay.
 */
export function withoutNpmEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('npm_')));
}

/**
 * Mint a pairing code on a local T3 Code by running the `t3` CLI that matches
 * the server's own version (mismatched CLIs may migrate the database).
 * Returns undefined when the server isn't local or the CLI fails, and throws
 * when the server keeps its data somewhere other than `baseDir`: a code made
 * there would be unknown to it.
 */
export async function createLocalPairingCode(
    baseUrl: string,
    baseDir = t3Home(),
): Promise<string | undefined> {
    const { hostname } = new URL(baseUrl);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return undefined;
    const response = await fetch(new URL('/.well-known/t3/environment', baseUrl), {
        signal: AbortSignal.timeout(8_000),
    }).catch(() => null);
    if (!response?.ok) return undefined;
    const { serverVersion, environmentId } = (await response.json()) as {
        serverVersion?: string;
        environmentId?: string;
    };
    if (!serverVersion) return undefined;
    // On a shared machine the server can be another user's (3773 is first come,
    // first served), or this user's under another T3CODE_HOME.
    const ownId = await readFile(join(baseDir, 'userdata', 'environment-id'), 'utf8').then(
        id => id.trim(),
        () => undefined,
    );
    if (ownId && environmentId && ownId !== environmentId) {
        throw new Error(
            `The T3 Code at ${baseUrl} isn't the one whose data is in ${baseDir}, so it can't be paired from here`,
        );
    }
    const args = ['auth', 'pairing', 'create', '--base-dir', baseDir];
    // T3 Code installs its runtime here (desktop app, SSH launch); fall back to npm.
    const installed = join(baseDir, 'runtime', 'versions', serverVersion, 't3');
    const output = existsSync(installed)
        ? await run(installed, args, { timeout: 30_000 })
        : await run(
              process.platform === 'win32' ? 'npx.cmd' : 'npx',
              ['-y', `t3@${serverVersion}`, ...args],
              // Windows needs a shell to run .cmd shims.
              { timeout: 120_000, shell: process.platform === 'win32' },
          );
    return output.match(/^Token:\s*(\S+)/m)?.[1];
}

/**
 * What a command printed, whether or not it succeeded. Never the blocking kind:
 * the daemon serves every project from the one loop while this runs.
 */
function run(
    command: string,
    args: string[],
    options: { timeout: number; shell?: boolean },
): Promise<string> {
    return new Promise(resolve => {
        execFile(
            command,
            args,
            { ...options, encoding: 'utf8', env: withoutNpmEnv() },
            (_error, stdout, stderr) => resolve(`${stdout}\n${stderr}`),
        );
    });
}

export async function requestWebSocketTicket(
    baseUrl: string,
    token: string,
    timeoutMs = 8_000,
): Promise<string> {
    const response = await fetch(`${baseUrl}/api/auth/websocket-ticket`, {
        signal: AbortSignal.timeout(timeoutMs),
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
    });
    if (response.status === 401 || response.status === 403) throw new UnauthorizedError();
    if (!response.ok) throw new Error(`WebSocket ticket request failed (${response.status})`);
    const { ticket } = (await response.json()) as { ticket: string };
    return ticket;
}

export class UnauthorizedError extends Error {
    constructor(
        message = 'T3 Code rejected the stored token. Run `tencil connect` to pair again.',
    ) {
        super(message);
        this.name = 'UnauthorizedError';
    }
}

/** One change to a credentials file at a time: each project's provider has its own store on it. */
const changes = new Map<string, Promise<unknown>>();

interface CredentialFile {
    /** Server most recently paired with; used when no URL is configured. */
    lastBaseUrl?: string;
    servers: Record<string, StoredCredential>;
    /** Tokens for each server's `/mcp`, which reaches the machines it links to. */
    mcp?: Record<string, StoredCredential>;
}

/** Credentials live outside the project so they never end up in git. */
export class CredentialStore {
    constructor(
        readonly path = join(
            process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'),
            'tencil',
            'credentials.json',
        ),
    ) {}

    async get(baseUrl: string): Promise<StoredCredential | undefined> {
        const file = await this.#read();
        const credential = file.servers[credentialKey(baseUrl)];
        if (!credential) return undefined;
        if (Date.parse(credential.expiresAt) <= Date.now()) return undefined;
        return credential;
    }

    async lastBaseUrl(): Promise<string | undefined> {
        return (await this.#read()).lastBaseUrl;
    }

    async set(baseUrl: string, credential: StoredCredential): Promise<void> {
        await this.#change(file => {
            file.servers[credentialKey(baseUrl)] = credential;
            file.lastBaseUrl = normalizeBaseUrl(baseUrl);
        });
    }

    /** The token for a server's `/mcp`, while it's valid. */
    async getMcp(baseUrl: string): Promise<StoredCredential | undefined> {
        const credential = (await this.#read()).mcp?.[credentialKey(baseUrl)];
        if (!credential || Date.parse(credential.expiresAt) <= Date.now()) return undefined;
        return credential;
    }

    /** Saves (or with undefined, forgets) a server's `/mcp` token; `lastBaseUrl` stays. */
    async setMcp(baseUrl: string, credential: StoredCredential | undefined): Promise<void> {
        await this.#change(file => {
            const { [credentialKey(baseUrl)]: _previous, ...rest } = file.mcp ?? {};
            file.mcp = credential ? { ...rest, [credentialKey(baseUrl)]: credential } : rest;
        });
    }

    /** Reads, changes and saves in one go, after any change already under way. */
    #change(apply: (file: CredentialFile) => void): Promise<void> {
        const change = (changes.get(this.path) ?? Promise.resolve())
            // A change that failed doesn't hold up the next one.
            .catch(() => undefined)
            .then(async () => {
                const file = await this.#read();
                apply(file);
                await this.#write(file);
            });
        changes.set(this.path, change);
        const settled = () => {
            if (changes.get(this.path) === change) changes.delete(this.path);
        };
        change.then(settled, settled);
        return change;
    }

    /** Saved under another name first, so nothing reads half a file and takes it for empty. */
    async #write(file: CredentialFile): Promise<void> {
        await mkdir(dirname(this.path), { recursive: true });
        const temp = `${this.path}.${randomUUID()}.tmp`;
        try {
            await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
            await rename(temp, this.path);
        } catch (error) {
            await rm(temp, { force: true });
            throw error;
        }
    }

    async #read(): Promise<CredentialFile> {
        try {
            const parsed = JSON.parse(await readFile(this.path, 'utf8')) as Partial<CredentialFile>;
            return {
                lastBaseUrl: parsed.lastBaseUrl,
                servers: parsed.servers ?? {},
                ...(parsed.mcp ? { mcp: parsed.mcp } : {}),
            };
        } catch {
            return { servers: {} };
        }
    }
}

/** `localhost`, `127.0.0.1` and `[::1]` reach the same server; share one credential. */
function credentialKey(baseUrl: string): string {
    const url = new URL(normalizeBaseUrl(baseUrl));
    if (isLoopback(url.origin)) url.hostname = '127.0.0.1';
    return url.origin;
}

export interface T3ProjectSummary {
    id: string;
    title: string;
    workspaceRoot: string;
}

/**
 * The T3 Code projects on this machine, for the "which project is this
 * page?" picker. Uses the paired token; returns [] when not paired or offline.
 */
export async function listT3Projects(
    options: { baseUrl?: string; credentials?: CredentialStore; token?: string } = {},
): Promise<T3ProjectSummary[]> {
    const credentials = options.credentials ?? new CredentialStore();
    const baseUrl = await resolveT3Url({ baseUrl: options.baseUrl, credentials });
    const token = options.token ?? (await credentials.get(baseUrl))?.token;
    if (!token) return [];
    try {
        const response = await fetch(`${baseUrl}/api/orchestration/shell`, {
            signal: AbortSignal.timeout(8_000),
            headers: { authorization: `Bearer ${token}`, 'x-t3-orchestration-protocol': '2' },
        });
        if (!response.ok) return [];
        const shell = (await response.json()) as { projects: T3ProjectSummary[] };
        return shell.projects.map(({ id, title, workspaceRoot }) => ({ id, title, workspaceRoot }));
    } catch {
        return [];
    }
}
