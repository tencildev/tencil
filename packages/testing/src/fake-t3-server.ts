import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { type WebSocket, WebSocketServer } from 'ws';
import { testScreenshot } from './test-image.ts';

/**
 * A small stand-in for a T3 Code server: the HTTP auth endpoints, the shell
 * snapshot and the Effect RPC WebSocket, for both orchestration protocols.
 * It simulates agent turns (streamed replies, interrupts) so the provider,
 * bridge and overlay can be tested end to end without a real T3 Code.
 */
export interface FakeT3Options {
    protocol?: 1 | 2;
    serverVersion?: string;
    /** Bearer token the server accepts. */
    token?: string;
    projects?: FakeProject[];
    /** Assistant reply for a user message. */
    reply?: (text: string) => string;
    /** Refuse a follow-up message with this error, as when T3 Code can't take it. */
    refuse?: (text: string) => string | undefined;
    /** Delay between streamed reply chunks. */
    chunkDelayMs?: number;
    /**
     * V2: turns whose prompt this matches take a screenshot first, a tool call
     * whose image only `orchestration.getTurnItem` returns. Prompts that say "screenshot" by default.
     */
    screenshot?: (text: string) => boolean;
    /**
     * V2 only: tool calls each turn makes before it replies, as turn items
     * (`command_execution`, `file_change`…) that run for `durationMs`. A function picks them per prompt.
     */
    tools?: FakeToolCall[] | ((text: string) => FakeToolCall[]);
    /** Agents in `server.getConfig`; one Codex instance by default. */
    providers?: FakeProvider[];
    /** Server settings in `server.getConfig`, e.g. `defaultModelSelection`. */
    settings?: Record<string, unknown>;
    /** Accept connections but never answer (a server mid-restart). */
    stall?: boolean;
    /** Machines this one links to; only reachable through `/mcp`, as in T3 Code. */
    linkedMachines?: FakeLinkedMachine[];
    /** Machine name in `/.well-known/t3/environment`. */
    label?: string;
    /** This machine's load in `t3_environment_read`; left out by default. */
    load?: FakeMachineLoad;
    /** A pairing code that always works, for a stand-in `t3` CLI to print. */
    pairingCode?: string;
    port?: number;
}

export interface FakeToolCall {
    type: string;
    durationMs: number;
    /** Type-specific fields, e.g. `input` for a command or `fileName` for a file change. */
    fields?: Record<string, unknown>;
    failed?: boolean;
}

export interface FakeProject {
    id: string;
    title: string;
    workspaceRoot: string;
    defaultModelSelection?: { instanceId: string; model: string } | null;
    repositoryIdentity?: {
        canonicalKey?: string;
        owner?: string;
        name?: string;
        locator?: { remoteUrl: string };
        origin?: { canonicalKey: string; remoteUrl?: string };
    } | null;
    projectIcon?: { kind: 'emoji'; emoji: string } | null;
}

/** Another machine T3 Code links to (Settings → Labs → Linked environments). */
export interface FakeLinkedMachine {
    environmentId: string;
    label: string;
    status?: 'reachable' | 'unreachable' | 'expired';
    projects: FakeProject[];
    /** Its load in `t3_environment_read`; left out, as an older T3 Code does. */
    load?: FakeMachineLoad;
    /**
     * Its agents, as `orchestrator_capabilities` lists them. Left out, T3 Code refuses
     * the call as one from before the tool took `environmentId`.
     */
    agents?: FakeLinkedAgent[];
    /** Set: `orchestrator_capabilities` fails with it, as when the machine can't answer now. */
    agentsError?: string;
    /** Folders with files in them besides its projects', which a clone refuses. */
    folders?: string[];
    /** Set: `t3_project_clone` fails with it, as when git can't sign in there. */
    cloneError?: string;
    /** Set: `t3_project_read` fails with it. */
    readError?: string;
    /** Set: `t3_project_create` fails with it. */
    createError?: string;
}

/** A machine's CPU and memory, as `/mcp`'s `t3_environment_read` reports them. */
export interface FakeMachineLoad {
    cpuCount: number;
    cpuUsedPercent: number;
    memoryAvailableGb: number;
    memoryTotalGb: number;
}

/** An agent on a linked machine, as `orchestrator_capabilities` lists it. */
export interface FakeLinkedAgent {
    providerInstanceId: string;
    driverKind: string;
    displayName: string;
    models: Array<{
        id: string;
        label?: string;
        options?: Array<{ id: string; values: Array<string | boolean> }>;
    }>;
    /** Models T3 Code leaves off its short list; only a search shows them. */
    unlisted?: Array<{ id: string; label?: string }>;
    constraints: string[];
}

/** A thread on a linked machine, as `/mcp`'s `t3_thread_read` shows it. */
export interface FakeRemoteThread {
    id: string;
    environmentId: string;
    projectId: string;
    title: string;
    items: Array<{ itemId: string; type: string; text: string; status: string }>;
    activeRunId: string | null;
    /** What `t3_thread_launch` was asked to run it on, if anything. */
    modelSelection?: { instanceId: string; model: string };
}

export interface FakeProvider {
    instanceId: string;
    driver: string;
    displayName?: string;
    enabled: boolean;
    installed: boolean;
    status: 'ready' | 'warning' | 'error' | 'disabled';
    /** Left out, as an older T3 Code does. */
    auth?: { status: 'authenticated' | 'unauthenticated' | 'unknown' };
    models: Array<{ slug: string; name?: string; isDefault?: boolean }>;
}

export const CODEX_PROVIDER: FakeProvider = {
    instanceId: 'codex',
    driver: 'codex',
    displayName: 'Codex',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'gpt-test', name: 'GPT Test', isDefault: true }],
};

export interface FakeMessage {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    streaming: boolean;
    createdAt: string;
    attachments?: unknown[];
}

export interface FakeThread {
    id: string;
    projectId: string;
    title: string;
    branch: string | null;
    updatedAt: string;
    createdAt: string;
    modelSelection: { instanceId: string; model: string };
    messages: FakeMessage[];
    runOrdinal: number;
    activeRunId: string | null;
    /** V2 tool calls (`dynamic_tool` turn items), with their full output. */
    toolItems?: Array<Record<string, unknown> & { id: string; output: unknown }>;
    sessionStatus: 'idle' | 'running' | 'ready' | 'interrupted' | 'error';
    /** The worktree it runs in; null (the default) in the project's own checkout. */
    worktreePath?: string | null;
}

interface RecordedCall {
    tag: string;
    payload: Record<string, unknown>;
}

type Frame =
    | { _tag: 'Request'; id: string; tag: string; payload: Record<string, unknown> }
    | { _tag: 'Ack' | 'Interrupt'; requestId: string }
    | { _tag: 'Ping' };

const PNG_1PX = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);

/** A `/mcp` tool this T3 Code doesn't have. */
class UnknownToolError extends Error {}

export class FakeT3Server {
    readonly environmentId = 'env-test';
    readonly calls: RecordedCall[] = [];
    readonly projects: FakeProject[];
    readonly threads = new Map<string, FakeThread>();
    /** Threads started on linked machines, by thread id. */
    readonly remoteThreads = new Map<string, FakeRemoteThread>();
    linkedMachines: FakeLinkedMachine[];
    /** This machine's load in `t3_environment_read`. */
    load: FakeMachineLoad | undefined;
    providers: FakeProvider[];
    settings: Record<string, unknown>;
    stall: boolean;
    /** Hold a `/mcp` tool's answer back after it was made up, as a slow machine would. */
    holdMcpReply?: (tool: string) => Promise<void> | undefined;

    readonly #options: Required<
        Pick<FakeT3Options, 'protocol' | 'serverVersion' | 'token' | 'chunkDelayMs'>
    > &
        FakeT3Options;
    readonly #http: Server;
    readonly #wss = new WebSocketServer({ noServer: true });
    readonly #pairingCodes = new Set<string>();
    readonly #tickets = new Set<string>();
    readonly #subscribers = new Map<string, Set<(item: unknown) => void>>();
    readonly #sockets = new Set<Socket>();
    readonly #cancelled = new Set<string>();
    readonly #mcpCodes = new Set<string>();
    readonly #mcpSessions = new Set<string>();
    #sequence = 0;
    #port = 0;

    private constructor(options: FakeT3Options) {
        this.#options = {
            protocol: 1,
            serverVersion: '0.0.45',
            token: 'test-token',
            chunkDelayMs: 5,
            ...options,
        };
        this.stall = options.stall ?? false;
        this.projects = options.projects ?? [];
        this.linkedMachines = options.linkedMachines ?? [];
        this.load = options.load;
        this.providers = options.providers ?? [CODEX_PROVIDER];
        this.settings = options.settings ?? { defaultModelSelection: null };
        this.#http = createServer((request, response) => void this.#route(request, response));
        this.#http.on('connection', socket => {
            this.#sockets.add(socket);
            socket.on('close', () => this.#sockets.delete(socket));
        });
        this.#http.on('upgrade', (request, socket, head) => {
            if (this.stall) return;
            const url = new URL(request.url ?? '/', 'http://localhost');
            const ticket = url.searchParams.get('wsTicket') ?? '';
            const protocolOk =
                this.#options.protocol === 1 ||
                url.searchParams.get('orchestrationProtocol') === '2';
            if (url.pathname !== '/ws' || !this.#tickets.delete(ticket) || !protocolOk) {
                socket.write(`HTTP/1.1 ${protocolOk ? 401 : 426} Rejected\r\n\r\n`);
                socket.destroy();
                return;
            }
            this.#wss.handleUpgrade(request, socket, head, ws => this.#serveSocket(ws));
        });
    }

    static async start(options: FakeT3Options = {}): Promise<FakeT3Server> {
        const server = new FakeT3Server(options);
        await new Promise<void>(resolve =>
            server.#http.listen(options.port ?? 0, '127.0.0.1', resolve),
        );
        const address = server.#http.address();
        server.#port = typeof address === 'object' && address ? address.port : 0;
        return server;
    }

    get url(): string {
        return `http://127.0.0.1:${this.#port}`;
    }

    get token(): string {
        return this.#options.token;
    }

    /** The token `/mcp` accepts; the WebSocket token is refused there, as in T3 Code. */
    get mcpToken(): string {
        return `mcp-${this.#options.token}`;
    }

    /** Forget every `/mcp` session, as a restarting T3 Code would. */
    dropMcpSessions(): void {
        this.#mcpSessions.clear();
    }

    issuePairingCode(): string {
        const code = randomUUID().slice(0, 12).toUpperCase();
        this.#pairingCodes.add(code);
        return code;
    }

    /** Seed an existing thread, e.g. for listing or continuing it. */
    addThread(input: Partial<FakeThread> & { projectId: string; title: string }): FakeThread {
        const now = new Date().toISOString();
        const thread: FakeThread = {
            id: input.id ?? randomUUID(),
            branch: null,
            createdAt: now,
            updatedAt: now,
            modelSelection: { instanceId: 'codex', model: 'gpt-test' },
            messages: [],
            runOrdinal: 0,
            activeRunId: null,
            sessionStatus: 'idle',
            ...input,
        };
        this.threads.set(thread.id, thread);
        return thread;
    }

    /** Drop every open WebSocket, as a restarting T3 Code would. */
    disconnectAll(): void {
        for (const client of this.#wss.clients) client.terminate();
    }

    callsOf(tag: string): Record<string, unknown>[] {
        return this.calls.filter(call => call.tag === tag).map(call => call.payload);
    }

    async close(): Promise<void> {
        this.disconnectAll();
        for (const socket of this.#sockets) socket.destroy();
        await new Promise<void>(resolve => this.#http.close(() => resolve()));
    }

    /* ---------------------------------- http ---------------------------------- */

    async #route(request: IncomingMessage, response: ServerResponse): Promise<void> {
        if (this.stall) return;
        const url = new URL(request.url ?? '/', 'http://localhost');
        const authorized = request.headers.authorization === `Bearer ${this.#options.token}`;
        const json = (status: number, body: unknown) => {
            response.writeHead(status, { 'content-type': 'application/json' });
            response.end(JSON.stringify(body));
        };

        if (request.method === 'GET' && url.pathname === '/.well-known/t3/environment') {
            return json(200, {
                environmentId: this.environmentId,
                ...(this.#options.label ? { label: this.#options.label } : {}),
                capabilities: { peerLinks: true },
                serverVersion: this.#options.serverVersion,
                ...(this.#options.protocol === 2 ? { orchestrationProtocolVersion: 2 } : {}),
            });
        }
        if (request.method === 'POST' && url.pathname === '/oauth/token') {
            const form = new URLSearchParams(await readBody(request));
            const code = form.get('subject_token') ?? '';
            if (!this.#pairingCodes.delete(code)) return json(401, { error: 'invalid_grant' });
            return json(200, {
                access_token: this.#options.token,
                issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
                token_type: 'Bearer',
                expires_in: 30 * 24 * 3600,
                scope: form.get('scope') ?? 'orchestration:read orchestration:operate',
            });
        }
        if (request.method === 'POST' && url.pathname === '/api/auth/websocket-ticket') {
            if (!authorized) return json(401, { error: 'unauthorized' });
            const ticket = randomUUID();
            this.#tickets.add(ticket);
            return json(200, { ticket, expiresAt: new Date(Date.now() + 60_000).toISOString() });
        }
        if (request.method === 'GET' && url.pathname === '/api/orchestration/shell') {
            if (!authorized) return json(401, { error: 'unauthorized' });
            return json(200, {
                snapshotSequence: this.#sequence,
                projects: this.projects,
                threads: [...this.threads.values()].map(thread => this.#shellThread(thread)),
            });
        }
        if (request.method === 'POST' && url.pathname === '/oauth/mcp/register') {
            return json(201, { client_id: `client-${randomUUID()}` });
        }
        if (request.method === 'POST' && url.pathname === '/oauth/mcp/decision') {
            const body = JSON.parse(await readBody(request)) as {
                authorization: { redirect_uri: string; state: string };
                decision: { _tag: string; code: string };
            };
            const code = body.decision.code;
            if (code !== this.#options.pairingCode && !this.#pairingCodes.delete(code)) {
                return json(400, {
                    _tag: 'AuthMcpApprovalError',
                    message: 'That pairing code is unknown, expired, or already used.',
                });
            }
            const authorization = randomUUID();
            this.#mcpCodes.add(authorization);
            const redirect = new URL(body.authorization.redirect_uri);
            redirect.searchParams.set('code', authorization);
            redirect.searchParams.set('state', body.authorization.state);
            return json(200, { redirectTo: redirect.toString() });
        }
        if (request.method === 'POST' && url.pathname === '/oauth/mcp/token') {
            const form = new URLSearchParams(await readBody(request));
            if (!this.#mcpCodes.delete(form.get('code') ?? '')) {
                return json(400, { error: 'invalid_grant' });
            }
            return json(200, {
                access_token: this.mcpToken,
                token_type: 'Bearer',
                expires_in: 30 * 24 * 3600,
                scope: 'orchestration:read orchestration:operate',
            });
        }
        if (request.method === 'POST' && url.pathname === '/mcp') {
            return this.#serveMcp(request, response);
        }
        if (request.method === 'GET' && url.pathname.startsWith('/api/assets/')) {
            response.writeHead(200, { 'content-type': 'image/png' });
            response.end(PNG_1PX);
            return;
        }
        json(404, { error: 'not_found' });
    }

    /* ----------------------------------- mcp ---------------------------------- */

    async #serveMcp(request: IncomingMessage, response: ServerResponse): Promise<void> {
        if (request.headers.authorization !== `Bearer ${this.mcpToken}`) {
            response.writeHead(401).end();
            return;
        }
        const message = JSON.parse(await readBody(request)) as {
            id?: number;
            method: string;
            params?: { name: string; arguments: Record<string, unknown> };
        };
        if (message.method === 'initialize') {
            const session = randomUUID();
            this.#mcpSessions.add(session);
            response.writeHead(200, {
                'content-type': 'application/json',
                'mcp-session-id': session,
            });
            response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }));
            return;
        }
        const session = request.headers['mcp-session-id'];
        if (typeof session !== 'string' || !this.#mcpSessions.has(session)) {
            response.writeHead(404).end();
            return;
        }
        if (message.id === undefined) {
            response.writeHead(202).end();
            return;
        }
        const { name, arguments: args } = message.params ?? { name: '', arguments: {} };
        this.calls.push({ tag: `mcp:${name}`, payload: args });
        let answer: Record<string, unknown>;
        try {
            answer = {
                result: {
                    isError: false,
                    structuredContent: this.#mcpTool(name, args),
                    content: [],
                },
            };
        } catch (error) {
            const { message: failure } = error as Error;
            const colon = failure.indexOf(': ');
            const code = failure.slice(0, colon);
            const text = failure.slice(colon + 2);
            // Like T3 Code's MCP server: an unknown tool is a JSON-RPC error, not a tool failure.
            answer =
                error instanceof UnknownToolError
                    ? { error: { code: -32602, message: failure } }
                    : {
                          result: {
                              isError: true,
                              content: [
                                  { type: 'text', text: JSON.stringify({ code, message: text }) },
                              ],
                          },
                      };
        }
        const reply = JSON.stringify({ jsonrpc: '2.0', id: message.id, ...answer });
        await this.holdMcpReply?.(name);
        // T3 Code answers a call still running when first flushed as SSE; reads take that path.
        if (name === 't3_thread_read') {
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            response.end(`event: message\ndata: ${reply}\n\n`);
            return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(reply);
    }

    #mcpTool(name: string, args: Record<string, unknown>): unknown {
        const machine = (id: unknown) => {
            const found = this.linkedMachines.find(m => m.environmentId === id);
            if (!found) throw new Error('invalid_request: No linked environment with that id.');
            if ((found.status ?? 'reachable') !== 'reachable') {
                throw new Error(`orchestration_error: ${found.label} is unreachable.`);
            }
            return found;
        };
        const thread = (id: unknown) => {
            const found = this.remoteThreads.get(String(id));
            if (!found) throw new Error('thread_not_found: Thread is no longer available.');
            return found;
        };
        switch (name) {
            case 't3_environment_links':
                return {
                    environmentId: this.environmentId,
                    links: this.linkedMachines.map(m => ({
                        environmentId: m.environmentId,
                        label: m.label,
                        status: m.status ?? 'reachable',
                        access: 'full-access',
                        expiresAt: null,
                        lastError: null,
                    })),
                };
            case 't3_environment_read': {
                // Without an id, or with its own, it's this machine.
                if (args.environmentId === undefined || args.environmentId === this.environmentId) {
                    return {
                        environmentId: this.environmentId,
                        label: this.#options.label ?? 'This machine',
                        ...(this.load ? { machine: this.load } : {}),
                    };
                }
                const target = machine(args.environmentId);
                return {
                    environmentId: target.environmentId,
                    label: target.label,
                    ...(target.load ? { machine: target.load } : {}),
                };
            }
            case 't3_thread_list': {
                const target = machine(args.environmentId);
                const statuses = Array.isArray(args.statuses) ? args.statuses : undefined;
                const threads = [...this.remoteThreads.values()]
                    .filter(
                        remote =>
                            remote.environmentId === target.environmentId &&
                            (args.projectId === undefined || remote.projectId === args.projectId),
                    )
                    .map(remote => ({
                        threadId: remote.id,
                        projectId: remote.projectId,
                        title: remote.title,
                        status: remote.activeRunId ? 'running' : 'completed',
                    }))
                    .filter(remote => !statuses || statuses.includes(remote.status));
                return { projectId: args.projectId ?? null, threads, nextCursor: null };
            }
            case 't3_project_list':
                return { projects: machine(args.environmentId).projects, nextCursor: null };
            case 't3_project_clone': {
                const target = machine(args.environmentId);
                if (target.cloneError) throw new Error(target.cloneError);
                const cwd = String(args.destinationPath);
                target.folders ??= [];
                if (
                    target.folders.includes(cwd) ||
                    target.projects.some(p => p.workspaceRoot === cwd)
                ) {
                    throw new Error(
                        'orchestration_error: Destination path already exists and is not empty.',
                    );
                }
                target.folders.push(cwd);
                return { cwd, remoteUrl: args.remoteUrl, repository: null };
            }
            case 't3_project_create': {
                const target = machine(args.environmentId);
                if (target.createError) throw new Error(target.createError);
                // T3 Code reads the git remote later, so a new project has no repository yet.
                const project: FakeProject = {
                    id: randomUUID(),
                    title: String(args.title),
                    workspaceRoot: String(args.workspaceRoot),
                    repositoryIdentity: null,
                };
                target.projects.push(project);
                return project;
            }
            case 't3_project_read': {
                const { projects, readError } = machine(args.environmentId);
                if (readError) throw new Error(readError);
                const project = projects.find(p => p.id === args.projectId);
                if (!project) throw new Error('invalid_request: The project was not found.');
                return { defaultModelSelection: null, ...project };
            }
            case 'orchestrator_capabilities': {
                const { agents, agentsError } = machine(args.environmentId);
                if (agentsError) throw new Error(agentsError);
                if (!agents) {
                    throw new Error(
                        `invalid_request: Invalid parameters for tool '${name}': Unknown argument "environmentId". Accepted arguments: search.`,
                    );
                }
                // The short list, or up to 8 models with the searched text in their name.
                const search = String(args.search ?? '').toLowerCase();
                return {
                    providers: agents.map(({ unlisted = [], ...agent }) => {
                        if (!search) return agent;
                        const matches = [...agent.models, ...unlisted].filter(model =>
                            `${model.id} ${model.label ?? ''}`.toLowerCase().includes(search),
                        );
                        return { ...agent, models: matches.slice(0, 8) };
                    }),
                };
            }
            case 't3_thread_launch': {
                const target = machine(args.environmentId);
                if (!target.projects.some(p => p.id === args.projectId)) {
                    throw new Error('invalid_request: The project was not found.');
                }
                const remote: FakeRemoteThread = {
                    id: randomUUID(),
                    environmentId: target.environmentId,
                    projectId: String(args.projectId),
                    title: String(args.title),
                    items: [],
                    activeRunId: null,
                    ...(args.modelSelection
                        ? {
                              modelSelection:
                                  args.modelSelection as FakeRemoteThread['modelSelection'],
                          }
                        : {}),
                };
                this.remoteThreads.set(remote.id, remote);
                this.#runRemote(remote, String(args.message ?? ''));
                return {
                    threadId: remote.id,
                    projectId: remote.projectId,
                    runId: remote.activeRunId,
                };
            }
            case 't3_thread_send': {
                machine(args.environmentId);
                const remote = thread(args.threadId);
                this.#runRemote(remote, String(args.message));
                return { threadId: remote.id, runId: remote.activeRunId, delivery: 'started' };
            }
            case 't3_thread_interrupt': {
                machine(args.environmentId);
                const remote = thread(args.threadId);
                const runId = remote.activeRunId;
                remote.activeRunId = null;
                for (const item of remote.items) {
                    if (item.status === 'running') item.status = 'interrupted';
                }
                return {
                    threadId: remote.id,
                    runId,
                    status: runId ? 'interrupt_requested' : 'no_active_run',
                };
            }
            case 't3_thread_read': {
                machine(args.environmentId);
                const remote = thread(args.threadId);
                const after = typeof args.afterPosition === 'number' ? args.afterPosition : -1;
                // Oldest first, a page at a time; pages are tiny here so paging gets exercised.
                const later = remote.items
                    .map((item, index) => ({
                        ...item,
                        // Positions are sparse, as in T3 Code's messages view.
                        position: index * 10,
                        updatedAt: new Date().toISOString(),
                    }))
                    .filter(item => item.position > after);
                const items = later.slice(0, Math.min(Number(args.limit ?? 50), 2));
                return {
                    thread: {
                        // A finished turn reads as `waiting`, as on a real T3 Code.
                        status: remote.activeRunId ? 'running' : 'waiting',
                        activeRunId: remote.activeRunId,
                        pendingRequestCount: 0,
                    },
                    items,
                    nextPosition: items.at(-1)?.position ?? null,
                    hasMore: later.length > items.length,
                };
            }
            default:
                throw new UnknownToolError(`Tool '${name}' not found`);
        }
    }

    /** A turn on a linked machine: the user's message, then a reply that finishes shortly after. */
    #runRemote(remote: FakeRemoteThread, text: string): void {
        const runId = randomUUID();
        remote.activeRunId = runId;
        remote.items.push({
            itemId: randomUUID(),
            type: 'user_message',
            text,
            status: 'completed',
        });
        const reply = {
            itemId: randomUUID(),
            type: 'assistant_message',
            text: '',
            status: 'running',
        };
        remote.items.push(reply);
        setTimeout(() => {
            if (remote.activeRunId !== runId) return;
            reply.text = this.#options.reply?.(text) ?? `Done: ${text.split('\n')[0]}`;
            reply.status = 'completed';
            remote.activeRunId = null;
        }, this.#options.chunkDelayMs * 10);
    }

    /* ----------------------------------- rpc ---------------------------------- */

    #serveSocket(ws: WebSocket): void {
        const streams = new Map<string, () => void>();
        const send = (frame: unknown) => {
            if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
        };
        const ok = (id: string, value: unknown) =>
            send({ _tag: 'Exit', requestId: id, exit: { _tag: 'Success', value } });
        const fail = (id: string, tag: string, message: string) =>
            send({
                _tag: 'Exit',
                requestId: id,
                exit: { _tag: 'Failure', cause: [{ _tag: 'Fail', error: { _tag: tag, message } }] },
            });

        ws.on('message', data => {
            const frame = JSON.parse(String(data)) as Frame;
            if (this.stall) return;
            if (frame._tag === 'Ping') return send({ _tag: 'Pong' });
            if (frame._tag === 'Interrupt') {
                streams.get(frame.requestId)?.();
                streams.delete(frame.requestId);
                return;
            }
            if (frame._tag !== 'Request') return;
            this.calls.push({ tag: frame.tag, payload: frame.payload });
            try {
                const result = this.#handle(frame.tag, frame.payload, values =>
                    send({ _tag: 'Chunk', requestId: frame.id, values }),
                );
                if (result.kind === 'stream') streams.set(frame.id, result.unsubscribe);
                else ok(frame.id, result.value);
            } catch (error) {
                const { tag, message } = error as { tag?: string; message: string };
                if (tag === 'Defect') {
                    send({
                        _tag: 'Exit',
                        requestId: frame.id,
                        exit: { _tag: 'Failure', cause: [{ _tag: 'Die', defect: message }] },
                    });
                } else {
                    fail(frame.id, tag ?? 'Error', message);
                }
            }
        });
        ws.on('close', () => {
            for (const unsubscribe of streams.values()) unsubscribe();
        });
    }

    #handle(
        tag: string,
        payload: Record<string, unknown>,
        chunk: (values: unknown[]) => void,
    ): { kind: 'value'; value: unknown } | { kind: 'stream'; unsubscribe: () => void } {
        const value = (v: unknown) => ({ kind: 'value' as const, value: v });
        const v2 = this.#options.protocol === 2;

        switch (tag) {
            case 'server.getConfig':
                return value({ providers: this.providers, settings: this.settings });
            case 'assets.createUrl':
                return value({
                    relativeUrl: '/api/assets/icon.png',
                    expiresAt: Date.now() + 60_000,
                });
            case 'orchestration.subscribeThread':
                return this.#subscribe(String(payload.threadId), chunk);
            case 'orchestration.getTurnItem': {
                if (!v2) break;
                const thread = this.threads.get(String(payload.threadId));
                const item = thread?.toolItems?.find(tool => tool.id === payload.itemId);
                return value({ item: item ?? null });
            }
            case 'assets.persistChatAttachments': {
                if (!v2) break;
                const attachments = (payload.attachments as UploadAttachment[]).map(verifyUpload);
                return value({ attachments: attachments.map(a => ({ ...a, id: randomUUID() })) });
            }
            case 'projects.mutate':
                if (!v2) break;
                this.#createProject(payload);
                return value({});
            case 'orchestration.launchThread': {
                if (!v2) break;
                const threadId = String(payload.threadId ?? randomUUID());
                const message = payload.initialMessage as { text: string; attachments: unknown[] };
                this.#createThread(threadId, payload);
                this.#startTurn(threadId, message.text, message.attachments);
                return value({ threadId, resumed: false, projection: {} });
            }
            case 'orchestration.dispatchCommand':
                return value(this.#dispatch(payload));
        }
        throw Object.assign(new Error(`Unknown request tag: ${tag}`), { tag: 'Defect' });
    }

    #dispatch(command: Record<string, unknown>): { sequence: number } {
        const v2 = this.#options.protocol === 2;
        switch (command.type) {
            case 'project.create':
                this.#createProject(command);
                break;
            case 'thread.turn.start': {
                if (v2) throw new Error('thread.turn.start is a V1 command');
                const threadId = String(command.threadId);
                const bootstrap = command.bootstrap as
                    | { createThread?: Record<string, unknown> }
                    | undefined;
                if (bootstrap?.createThread) this.#createThread(threadId, bootstrap.createThread);
                const message = command.message as {
                    text: string;
                    attachments: UploadAttachment[];
                };
                const attachments = message.attachments.map(verifyUpload);
                if (!bootstrap?.createThread) this.#mayRefuse(message.text);
                this.#switchModel(threadId, command.modelSelection);
                this.#startTurn(threadId, message.text, attachments);
                break;
            }
            case 'message.dispatch':
                this.#mayRefuse(String(command.text));
                this.#switchModel(String(command.threadId), command.modelSelection);
                this.#startTurn(String(command.threadId), String(command.text), []);
                break;
            case 'thread.turn.interrupt':
            case 'run.interrupt':
                this.#interrupt(String(command.threadId));
                break;
            default:
                throw Object.assign(new Error(`Unsupported command ${String(command.type)}`), {
                    tag: 'OrchestrationDispatchCommandError',
                });
        }
        return { sequence: ++this.#sequence };
    }

    #mayRefuse(text: string): void {
        const reason = this.#options.refuse?.(text);
        if (!reason) return;
        throw Object.assign(new Error(reason), { tag: 'OrchestrationDispatchCommandError' });
    }

    /* --------------------------------- domain --------------------------------- */

    #createProject(input: Record<string, unknown>): void {
        this.projects.push({
            id: String(input.projectId),
            title: String(input.title),
            workspaceRoot: String(input.workspaceRoot),
            defaultModelSelection: null,
        });
    }

    #createThread(threadId: string, input: Record<string, unknown>): void {
        if (this.threads.has(threadId)) return;
        if (!this.projects.some(project => project.id === input.projectId)) {
            throw Object.assign(new Error('Project not found'), { tag: 'ProjectNotFound' });
        }
        this.addThread({
            id: threadId,
            projectId: String(input.projectId),
            title: String(input.title),
            modelSelection: input.modelSelection as FakeThread['modelSelection'],
        });
    }

    /** A follow-up's model applies from its turn on; a V1 session can't leave its agent. */
    #switchModel(threadId: string, selection: unknown): void {
        const thread = this.threads.get(threadId);
        if (!thread || !selection) return;
        const next = selection as FakeThread['modelSelection'];
        if (this.#options.protocol === 1 && next.instanceId !== thread.modelSelection.instanceId) {
            throw Object.assign(
                new Error(`Thread is bound to ${thread.modelSelection.instanceId}`),
                { tag: 'OrchestrationDispatchCommandError' },
            );
        }
        thread.modelSelection = next;
    }

    #startTurn(threadId: string, text: string, attachments: unknown[]): void {
        const thread = this.threads.get(threadId);
        if (!thread) throw Object.assign(new Error('Thread not found'), { tag: 'ThreadNotFound' });
        const now = new Date().toISOString();
        const user: FakeMessage = {
            id: randomUUID(),
            role: 'user',
            text,
            streaming: false,
            createdAt: now,
            attachments,
        };
        thread.messages.push(user);
        thread.runOrdinal += 1;
        const runId = `run-${thread.runOrdinal}`;
        thread.activeRunId = runId;
        thread.sessionStatus = 'running';
        thread.updatedAt = now;
        this.#cancelled.delete(runId);

        this.#emitMessage(thread, user);
        this.#emitRun(thread, runId, 'running');
        const screenshot = this.#options.screenshot ?? ((t: string) => /screenshot/i.test(t));
        if (this.#options.protocol === 2 && screenshot(text)) this.#takeScreenshot(thread, runId);

        const reply = (this.#options.reply ?? ((t: string) => `Done: ${t.split('\n')[0]}`))(text);
        const words = reply.split(/(?<=\s)/);
        const assistant: FakeMessage = {
            id: randomUUID(),
            role: 'assistant',
            text: '',
            streaming: true,
            createdAt: new Date().toISOString(),
        };
        thread.messages.push(assistant);
        let index = 0;
        const option = this.#options.tools ?? [];
        const tools =
            this.#options.protocol !== 2
                ? []
                : typeof option === 'function'
                  ? option(text)
                  : option;
        let tool = 0;
        const runTool = () => {
            if (this.#cancelled.has(runId)) return;
            const call = tools[tool];
            if (!call) return void setTimeout(step, this.#options.chunkDelayMs);
            const item = {
                id: `${runId}-tool-${tool++}`,
                threadId: thread.id,
                runId,
                type: call.type,
                title: null,
                startedAt: new Date().toISOString(),
                completedAt: null,
                updatedAt: new Date().toISOString(),
                ...call.fields,
            };
            this.#emit(thread.id, 'turn-item.updated', { ...item, status: 'running' });
            setTimeout(() => {
                if (this.#cancelled.has(runId)) return;
                const end = new Date().toISOString();
                this.#emit(thread.id, 'turn-item.updated', {
                    ...item,
                    status: call.failed ? 'failed' : 'completed',
                    completedAt: end,
                    updatedAt: end,
                });
                runTool();
            }, call.durationMs);
        };
        const step = () => {
            if (this.#cancelled.has(runId)) return;
            if (index < words.length) {
                const delta = words[index++]!;
                assistant.text += delta;
                this.#emitAssistant(thread, assistant, delta);
                setTimeout(step, this.#options.chunkDelayMs);
                return;
            }
            assistant.streaming = false;
            this.#emitAssistant(thread, assistant, '');
            thread.activeRunId = null;
            thread.sessionStatus = 'ready';
            this.#emitRun(thread, runId, 'completed');
        };
        setTimeout(runTool, this.#options.chunkDelayMs);
    }

    #takeScreenshot(thread: FakeThread, runId: string): void {
        const now = new Date().toISOString();
        const item = {
            type: 'dynamic_tool',
            id: `item-${randomUUID()}`,
            threadId: thread.id,
            runId,
            toolName: 'preview_screenshot',
            status: 'completed',
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            input: {},
            output: {
                content: [
                    { type: 'text', text: 'Screenshot of the page' },
                    { type: 'image', mimeType: 'image/png', data: testScreenshot() },
                ],
            },
        };
        thread.toolItems = [...(thread.toolItems ?? []), item];
        this.#emit(thread.id, 'turn-item.updated', wireToolItem(item));
    }

    #interrupt(threadId: string): void {
        const thread = this.threads.get(threadId);
        if (!thread?.activeRunId) return;
        const runId = thread.activeRunId;
        this.#cancelled.add(runId);
        thread.activeRunId = null;
        thread.sessionStatus = 'interrupted';
        this.#emitRun(thread, runId, 'interrupted');
    }

    /* --------------------------------- streams -------------------------------- */

    #subscribe(
        threadId: string,
        chunk: (values: unknown[]) => void,
    ): { kind: 'stream'; unsubscribe: () => void } {
        const thread = this.threads.get(threadId);
        if (!thread) throw Object.assign(new Error('Thread not found'), { tag: 'ThreadNotFound' });
        chunk([this.#snapshot(thread), { kind: 'synchronized' }]);
        const listener = (item: unknown) => chunk([item]);
        let set = this.#subscribers.get(threadId);
        if (!set) {
            set = new Set();
            this.#subscribers.set(threadId, set);
        }
        set.add(listener);
        return { kind: 'stream', unsubscribe: () => set.delete(listener) };
    }

    #snapshot(thread: FakeThread): unknown {
        const messages = thread.messages.map(m => ({ ...m }));
        if (this.#options.protocol === 2) {
            const runs = Array.from({ length: thread.runOrdinal }, (_, i) => ({
                id: `run-${i + 1}`,
                ordinal: i + 1,
                status:
                    `run-${i + 1}` === thread.activeRunId
                        ? 'running'
                        : thread.sessionStatus === 'interrupted' && i + 1 === thread.runOrdinal
                          ? 'interrupted'
                          : 'completed',
            }));
            return {
                kind: 'snapshot',
                snapshotSequence: this.#sequence,
                projection: {
                    runs,
                    messages,
                    turnItems: (thread.toolItems ?? []).map(wireToolItem),
                },
            };
        }
        return {
            kind: 'snapshot',
            snapshot: {
                snapshotSequence: this.#sequence,
                thread: {
                    ...this.#shellThread(thread),
                    messages,
                    session: {
                        status: thread.sessionStatus,
                        activeTurnId: thread.activeRunId,
                        lastError: null,
                    },
                    latestTurn: null,
                },
            },
        };
    }

    #emit(threadId: string, type: string, payload: unknown): void {
        const sequence = ++this.#sequence;
        const item =
            this.#options.protocol === 2
                ? { kind: 'event', sequence, event: { type, payload } }
                : { kind: 'event', event: { sequence, type, payload } };
        for (const listener of this.#subscribers.get(threadId) ?? []) listener(item);
    }

    #emitMessage(thread: FakeThread, message: FakeMessage): void {
        if (this.#options.protocol === 2) {
            this.#emit(thread.id, 'message.updated', { ...message, threadId: thread.id });
        } else {
            this.#emit(thread.id, 'thread.message-sent', {
                threadId: thread.id,
                messageId: message.id,
                role: message.role,
                text: message.text,
                streaming: message.streaming,
                createdAt: message.createdAt,
                updatedAt: message.createdAt,
                turnId: thread.activeRunId,
            });
        }
    }

    /** V1 streams deltas; V2 streams the cumulative text as a turn item. */
    #emitAssistant(thread: FakeThread, message: FakeMessage, delta: string): void {
        if (this.#options.protocol === 2) {
            this.#emit(thread.id, 'turn-item.updated', {
                type: 'assistant_message',
                messageId: message.id,
                text: message.text,
                streaming: message.streaming,
                createdAt: message.createdAt,
            });
            return;
        }
        this.#emit(thread.id, 'thread.message-sent', {
            threadId: thread.id,
            messageId: message.id,
            role: 'assistant',
            text: message.streaming ? delta : message.text,
            streaming: message.streaming,
            createdAt: message.createdAt,
            updatedAt: new Date().toISOString(),
            turnId: thread.activeRunId,
        });
    }

    #emitRun(thread: FakeThread, runId: string, status: string): void {
        if (this.#options.protocol === 2) {
            const type = status === 'running' ? 'run.created' : 'run.updated';
            this.#emit(thread.id, type, {
                id: runId,
                ordinal: Number(runId.split('-')[1]),
                status,
            });
            return;
        }
        if (status === 'running') this.#emit(thread.id, 'thread.turn-start-requested', {});
        this.#emit(thread.id, 'thread.session-set', {
            threadId: thread.id,
            session: {
                status:
                    status === 'running'
                        ? 'running'
                        : status === 'interrupted'
                          ? 'interrupted'
                          : 'ready',
                activeTurnId: status === 'running' ? runId : null,
                lastError: null,
            },
        });
    }

    #shellThread(thread: FakeThread): Record<string, unknown> {
        return {
            id: thread.id,
            projectId: thread.projectId,
            title: thread.title,
            branch: thread.branch,
            worktreePath: thread.worktreePath ?? null,
            createdAt: thread.createdAt,
            updatedAt: thread.updatedAt,
            archivedAt: null,
            modelSelection: thread.modelSelection,
            session: { status: thread.sessionStatus, activeTurnId: thread.activeRunId },
            latestTurn: null,
            hasPendingApprovals: false,
            hasPendingUserInput: false,
        };
    }
}

/** T3 Code leaves a tool's output off the stream; `getTurnItem` has it. */
function wireToolItem({ output: _, ...item }: Record<string, unknown>): Record<string, unknown> {
    return { ...item, outputOmitted: true };
}

interface UploadAttachment {
    type: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    dataUrl: string;
}

/** T3 Code rejects uploads whose declared size doesn't match the payload. */
function verifyUpload(attachment: UploadAttachment): Omit<UploadAttachment, 'dataUrl'> {
    const decoded = Buffer.from(attachment.dataUrl.split(',', 2)[1] ?? '', 'base64').byteLength;
    if (decoded !== attachment.sizeBytes) {
        throw Object.assign(new Error(`sizeBytes ${attachment.sizeBytes} != ${decoded}`), {
            tag: 'AttachmentSizeMismatch',
        });
    }
    const { dataUrl: _, ...rest } = attachment;
    return rest;
}

function readBody(request: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        let body = '';
        request.on('data', chunk => {
            body += chunk;
        });
        request.on('end', () => resolve(body));
        request.on('error', reject);
    });
}
