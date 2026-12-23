import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
    AUTO_MACHINE,
    type CloneProjectInput,
    type CreatedThread,
    type CreateThreadInput,
    MissingProjectError,
    type Provider,
    type ProviderInfo,
    type ProviderMachines,
    type ProviderMessage,
    type ProviderModel,
    type ProviderModels,
    type ProviderProject,
    type ProviderThreadSummary,
    type SendMessageInput,
    type ThreadSink,
} from '@tencildev/protocol';
import {
    CredentialStore,
    createLocalPairingCode,
    DEFAULT_T3_URL,
    exchangePairingCredential,
    normalizeBaseUrl,
    requestWebSocketTicket,
    resolveT3Url,
    UnauthorizedError,
} from './auth.ts';
import {
    chooseLoadBalancedEnvironment,
    DEFAULT_WEIGHT,
    hostResources,
    type LoadBalancingSettings,
    readLoadBalancingSettings,
    type WireMachine,
} from './load-balancing.ts';
import { isTooOld, McpClient, McpToolError } from './mcp-client.ts';
import {
    type ModelSources,
    modelId,
    modelOptions,
    parseModelId,
    pickedSelection,
    remoteAgents,
    remoteModelOptions,
    remoteSelection,
    resolveModelSelection,
    type WireCapabilityProvider,
    type WireModelSettings,
    type WireServerProvider,
} from './model-selection.ts';
import type {
    ModelSelection,
    ProtocolAdapter,
    RuntimeMode,
    ThreadTracker,
    WorkspaceStrategy,
} from './protocols/adapter.ts';
import { v1 } from './protocols/v1.ts';
import { toolImageMessage, v2 } from './protocols/v2.ts';
import { RpcError, RpcSocket } from './rpc-socket.ts';

export interface T3CodeProviderOptions {
    /** Directory the dev site lives in; mapped to a T3 Code project by workspace root. */
    projectRoot: string;
    /**
     * Defaults to the T3 Code running for this user (its `server-runtime.json`) or
     * the server paired with last, then localhost:3773. See `resolveT3Url`.
     */
    baseUrl?: string;
    /** Explicit bearer token. Defaults to the one stored by `tencil connect`. */
    token?: string;
    credentials?: CredentialStore;
    modelSelection?: ModelSelection;
    runtimeMode?: RuntimeMode;
    interactionMode?: 'default' | 'plan';
    /** Register `projectRoot` as a T3 Code project when no project matches. */
    createProjectIfMissing?: boolean;
    /** Pair with a local T3 Code on its own when no token is stored. Defaults to true. */
    autoPair?: boolean;
    /** T3 Code's data folder, for its Auto balance settings. Defaults to `$T3CODE_HOME` or `~/.t3`. */
    t3Home?: string;
    /** Mints a pairing code. Defaults to running the `t3` CLI matching the server version. */
    createPairingCode?: (baseUrl: string) => Promise<string | undefined>;
    timeouts?: {
        httpMs?: number;
        rpcMs?: number;
        retryMinMs?: number;
        retryMaxMs?: number;
        /** How often a thread on a linked machine is read while it works, and once idle. */
        remoteBusyMs?: number;
        remoteIdleMs?: number;
        /** How long a linked machine's model list is reused to check the pick of a launch. */
        remoteModelsMs?: number;
        /** The same for a launch without a pick: long enough to write the comment in. */
        remoteDefaultMs?: number;
        /** How long cloning the project onto a linked machine may take. */
        cloneMs?: number;
    };
    log?: (message: string) => void;
}

interface WireProject {
    id: string;
    title: string;
    workspaceRoot: string;
    defaultModelSelection?: ModelSelection | null;
    repositoryIdentity?: {
        canonicalKey?: string;
        /** The remote `canonicalKey` is of, without credentials. */
        locator?: { remoteUrl?: string };
        /** The user's own fork, when the remote above is the repository it was forked from. */
        origin?: { canonicalKey?: string; remoteUrl?: string };
        owner?: string;
        name?: string;
        displayName?: string;
    } | null;
    projectIcon?: { kind: 'emoji'; emoji: string } | { kind: string } | null;
}

interface Watcher {
    sink: ThreadSink;
    tracker: ThreadTracker;
    cancel?: () => void;
}

/** Loose view of a shell thread; V1 and V2 servers both send these fields. */
interface WireShellThread {
    id: string;
    projectId: string;
    title: string;
    updatedAt: string;
    archivedAt?: string | null;
    session?: { status?: string } | null;
    latestTurn?: { state?: string } | null;
    hasPendingApprovals?: boolean;
    hasPendingUserInput?: boolean;
    /** V2: an approval or question the agent waits on, mid-task. */
    pendingRuntimeRequest?: unknown;
    status?: string;
    branch?: string | null;
    /** The worktree it runs in; null in the project's own checkout. */
    worktreePath?: string | null;
    linkedPullRequest?: { number: number; url: string } | null;
    branchPullRequest?: { number: number; url: string } | null;
    backgroundLiveness?: 'working' | 'monitoring' | null;
    modelSelection?: {
        instanceId?: string;
        provider?: string;
        model?: string;
        options?: unknown;
    } | null;
}

interface Connection {
    token: string;
    /** instanceId → driver, filled lazily for provider icons. */
    drivers?: Map<string, string>;
    icon?: { url: string; expiresAt: number };
    socket: RpcSocket;
    protocol: ProtocolAdapter;
    environmentId: string;
    /** The machine's name in T3 Code, e.g. `officebox`. */
    environmentLabel?: string;
    /** This T3 Code can link machines; without it Tencil never signs in to `/mcp`. */
    peerLinks: boolean;
    project: WireProject;
}

/** A thread on a linked machine; T3 Code only reaches it through `/mcp`, so it's polled. */
interface RemoteWatcher {
    sink: ThreadSink;
    /** Read again now, e.g. right after a message was sent. */
    poke: () => void;
    stop: () => void;
}

interface WireLink {
    environmentId: string;
    label: string;
    status: 'reachable' | 'unreachable' | 'expired';
    lastError?: string | null;
}

/** What a linked machine can start threads on. */
interface RemoteModels {
    /** Undefined when its T3 Code is too old to list them. */
    models: ProviderModel[] | undefined;
    /** The agents that can start one, also when T3 Code's short list has none of their models. */
    agents?: string[];
    /** Picks searched for that it doesn't have. */
    missing?: string[];
    /** What runs when nothing is picked; `own` when it's the default of the project there. */
    fallback?: ModelSelection & { own: boolean };
}

interface WireReadItem {
    position: number;
    itemId: string;
    type: string;
    status: string;
    text: string | null;
    updatedAt: string;
}

interface WireRead {
    thread: { status: string; activeRunId: string | null; pendingRequestCount?: number };
    items: WireReadItem[];
    nextPosition: number | null;
    hasMore: boolean;
}

/** A thread started here, counted as working on its machine until T3 Code lists it. */
interface RecentStart {
    environmentId: string;
    /** Set once it launched; until then it's still being started. */
    threadId?: string;
    at: number;
}

/** Thread states in which an agent is (about to be) changing files. */
const WORKING_STATUSES = ['preparing', 'queued', 'starting', 'running'];
/** A thread just started counts as working this long, until T3 Code lists it as such. */
const START_GRACE_MS = 15_000;

/** Item states that don't change any more. */
const FINISHED_ITEMS = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

const DEFAULT_TIMEOUTS = {
    httpMs: 8_000,
    rpcMs: 30_000,
    retryMinMs: 1_000,
    retryMaxMs: 15_000,
    // A linked machine's thread is polled: quickly while it works, slower once idle.
    remoteBusyMs: 2_000,
    remoteIdleMs: 15_000,
    remoteModelsMs: 60_000,
    remoteDefaultMs: 15 * 60_000,
    // Just under the 5 minutes after which Node's fetch gives up on a silent server itself.
    cloneMs: 290_000,
};

export class T3CodeProvider implements Provider {
    readonly id = 't3code';
    readonly label = 'T3 Code';

    readonly #options: T3CodeProviderOptions;
    readonly #credentials: CredentialStore;
    #baseUrl: string;
    #info: ProviderInfo = { id: 't3code', label: 'T3 Code', state: 'connecting', canPair: true };
    #infoListeners = new Set<(info: ProviderInfo) => void>();
    #connection: Connection | undefined;
    #watchers = new Map<string, Watcher>();
    #remoteWatchers = new Map<string, RemoteWatcher>();
    #mcp: McpClient | undefined;
    /** Linked machine → its project for this repository. */
    #remoteProjects = new Map<string, string>();
    /** Clones under way, by machine: pins that wait for the same one share it. */
    readonly #clones = new Map<string, { folder: string; done: Promise<void> }>();
    /** Cloned there but not added to its T3 Code yet: a retry finds the folder in use, and uses it. */
    readonly #clonedFolders = new Map<string, { folder: string; cwd: string }>();
    /** Auto picks one at a time, so comments sent together see each other's threads. */
    #autoPicks: Promise<unknown> = Promise.resolve();
    /** Threads started lately (or being started), per machine, for until T3 Code lists them. */
    #recentStarts: RecentStart[] = [];
    /** Linked machine → the models it listed and its default, and when. */
    #remoteModelLists = new Map<string, RemoteModels & { at: number }>();
    /** Tool calls being read with `getTurnItem`, and those that had no images. */
    readonly #toolImages = new Map<string, Promise<ProviderMessage | undefined>>();
    readonly #timeouts: typeof DEFAULT_TIMEOUTS;
    #retryDelay: number;
    #retryTimer: ReturnType<typeof setTimeout> | undefined;
    #disposed = false;
    #connecting = false;
    /** Set once a project was resolved; later reconnects never re-create a deleted project. */
    #hadProject = false;
    /** Auto-pairing runs once per server; after that the user pairs explicitly. */
    #autoPaired = new Set<string>();

    constructor(options: T3CodeProviderOptions) {
        this.#options = options;
        this.#timeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
        this.#retryDelay = this.#timeouts.retryMinMs;
        this.#baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_T3_URL);
        this.#credentials = options.credentials ?? new CredentialStore();
    }

    async start(): Promise<void> {
        await this.#connect();
    }

    /**
     * Pair with the local T3 Code: mint a pairing code, exchange it for a token
     * and reconnect. Used automatically on first run and by the overlay's Pair button.
     */
    async pair(): Promise<void> {
        await this.#resolveBaseUrl();
        this.#setInfo({ state: 'connecting', detail: 'Pairing with T3 Code…' });
        const mint = this.#options.createPairingCode ?? createLocalPairingCode;
        const code = await mint(this.#baseUrl).catch(() => undefined);
        if (!code) {
            this.#setInfo({
                state: 'unauthorized',
                detail: "Couldn't pair automatically. Run `npx tencil connect` with a pairing link from T3 Code.",
            });
            // Pairing may still happen elsewhere (setup, connect): keep looking for a token.
            this.#scheduleReconnect();
            return;
        }
        try {
            const credential = await exchangePairingCredential({
                baseUrl: this.#baseUrl,
                credential: code,
            });
            await this.#credentials.set(this.#baseUrl, credential);
            this.#log(`Paired with T3 Code at ${this.#baseUrl}`);
        } catch (error) {
            this.#setInfo({ state: 'unauthorized', detail: errorMessage(error) });
            this.#scheduleReconnect();
            return;
        }
        clearTimeout(this.#retryTimer);
        this.#retryDelay = this.#timeouts.retryMinMs;
        await this.#connect();
    }

    info(): ProviderInfo {
        return this.#info;
    }

    onInfoChange(listener: (info: ProviderInfo) => void): () => void {
        this.#infoListeners.add(listener);
        return () => this.#infoListeners.delete(listener);
    }

    async listThreads(): Promise<{ project: ProviderProject; threads: ProviderThreadSummary[] }> {
        const connection = this.#requireConnection();
        // Asked for each time the comment box opens: a good moment to look at the repository again.
        void this.#refreshWorktreeSupport(connection);
        const [shell, drivers, project] = await Promise.all([
            this.#fetchJson<{ threads: WireShellThread[] }>(
                '/api/orchestration/shell',
                connection.token,
            ),
            this.#drivers(connection),
            this.#projectPresentation(connection),
        ]);
        const threads = shell.threads
            .filter(thread => thread.projectId === connection.project.id && !thread.archivedAt)
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .map((thread): ProviderThreadSummary => {
                const pullRequest = thread.linkedPullRequest ?? thread.branchPullRequest;
                const instance =
                    thread.modelSelection?.instanceId ?? thread.modelSelection?.provider;
                return {
                    id: thread.id,
                    title: thread.title,
                    status: summaryStatus(thread),
                    updatedAt: thread.updatedAt,
                    url: this.#threadUrl(connection, thread.id),
                    ...(thread.branch ? { branch: thread.branch } : {}),
                    ...(pullRequest
                        ? { pullRequest: { number: pullRequest.number, url: pullRequest.url } }
                        : {}),
                    ...(thread.backgroundLiveness ? { background: thread.backgroundLiveness } : {}),
                    ...(instance ? { agent: drivers.get(instance) ?? instance } : {}),
                };
            });
        return { project, threads };
    }

    async #drivers(connection: Connection): Promise<Map<string, string>> {
        if (connection.drivers) return connection.drivers;
        const config = await connection.socket
            .request<{ providers: WireServerProvider[] }>('server.getConfig', {})
            .catch(() => ({ providers: [] }));
        connection.drivers = new Map(
            config.providers.map(provider => [
                provider.instanceId,
                provider.driver ?? provider.instanceId,
            ]),
        );
        return connection.drivers;
    }

    /** Everything that decides a new thread's model, read fresh: settings change while we run. */
    async #modelSources(connection: Connection): Promise<ModelSources> {
        const [config, shell] = await Promise.all([
            connection.socket.request<{
                providers: WireServerProvider[];
                settings?: WireModelSettings;
            }>('server.getConfig', {}),
            this.#fetchJson<{ projects: WireProject[]; threads: WireShellThread[] }>(
                '/api/orchestration/shell',
                connection.token,
            ),
        ]);
        const { id } = connection.project;
        const project = shell.projects.find(candidate => candidate.id === id);
        // Pinned threads are watched; they'd only echo the model Tencil picked itself.
        const recent = shell.threads
            .filter(thread => thread.projectId === id && !this.#watchers.has(thread.id))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .flatMap(thread => selectionOf(thread) ?? []);
        return {
            providers: config.providers,
            settings: config.settings,
            projectId: id,
            projectDefault: (project ?? connection.project).defaultModelSelection,
            recent,
        };
    }

    /** Name like `owner/repo` and the project icon, matching T3 Code's sidebar. */
    async #projectPresentation(connection: Connection): Promise<ProviderProject> {
        const { project } = connection;
        const identity = project.repositoryIdentity;
        const name =
            identity?.owner && identity.name
                ? `${identity.owner}/${identity.name}`
                : (identity?.displayName ?? project.title);
        const override = project.projectIcon;
        if (override && override.kind === 'emoji' && 'emoji' in override) {
            return { name, emoji: override.emoji };
        }
        if (!connection.icon || connection.icon.expiresAt - 30_000 < Date.now()) {
            const signed = await connection.socket
                .request<{ relativeUrl: string; expiresAt: number }>('assets.createUrl', {
                    resource: { _tag: 'project-favicon', cwd: project.workspaceRoot },
                })
                .catch(() => null);
            if (signed) {
                // Older servers report seconds, newer ones milliseconds.
                const expiresAt =
                    signed.expiresAt < 1e12 ? signed.expiresAt * 1000 : signed.expiresAt;
                connection.icon = {
                    url: new URL(signed.relativeUrl, this.#baseUrl).toString(),
                    expiresAt,
                };
            }
        }
        return connection.icon ? { name, iconUrl: connection.icon.url } : { name };
    }

    threadUrl(providerThreadId: string): string | undefined {
        return this.#connection ? this.#threadUrl(this.#connection, providerThreadId) : undefined;
    }

    async listModels(machine?: string, picked?: string): Promise<ProviderModels> {
        const connection = this.#requireConnection();
        // Auto balance may pick this machine, so it offers this one's.
        if (machine && machine !== AUTO_MACHINE && machine !== connection.environmentId) {
            try {
                const link = (await this.#links()).find(known => known.environmentId === machine);
                if (!link) return { models: [] };
                const read = await this.#readRemoteModels(connection, link);
                const { models, fallback } = await this.#withRemotePick(link, read, picked).catch(
                    (error: unknown) => {
                        // The launch looks again, and starts nothing when it still can't.
                        this.#log(`No picked model for ${link.label}: ${errorMessage(error)}`);
                        return read;
                    },
                );
                return {
                    models: models ?? [],
                    ...(fallback ? { defaultModel: modelId(fallback) } : {}),
                };
            } catch (error) {
                this.#log(`No models for a linked machine: ${errorMessage(error)}`);
                return { models: [] };
            }
        }
        const sources = await this.#modelSources(connection);
        const fallback = this.#options.modelSelection ?? resolveModelSelection(sources);
        return {
            models: modelOptions(sources.providers),
            ...(fallback ? { defaultModel: modelId(fallback) } : {}),
        };
    }

    async threadModels(providerThreadId: string): Promise<ProviderModels> {
        const connection = this.#requireConnection();
        // A thread on a linked machine isn't switched from here: T3 Code's MCP has no way to.
        if (parseRemoteId(providerThreadId)) return { models: [] };
        const [config, shell] = await Promise.all([
            connection.socket.request<{ providers: WireServerProvider[] }>('server.getConfig', {}),
            this.#fetchJson<{ threads: WireShellThread[] }>(
                '/api/orchestration/shell',
                connection.token,
            ),
        ]);
        const thread = shell.threads.find(candidate => candidate.id === providerThreadId);
        const current = thread && selectionOf(thread);
        const models = modelOptions(config.providers);
        return {
            models: connection.protocol.switchesAgents
                ? models
                : // An agent we can't tell leaves nothing safe to offer.
                  models.filter(model => current && model.id.startsWith(`${current.instanceId}/`)),
            ...(current ? { defaultModel: modelId(current) } : {}),
        };
    }

    /**
     * This machine, plus the machines T3 Code links to (Settings → Labs →
     * Linked environments). Only this machine when linking is off or unreachable.
     */
    async listMachines(): Promise<ProviderMachines> {
        const connection = this.#requireConnection();
        const here = {
            id: connection.environmentId,
            label: connection.environmentLabel ?? 'This machine',
            reachable: true,
        };
        const links = connection.peerLinks
            ? await this.#links().catch((error: unknown) => {
                  this.#log(`No linked machines: ${errorMessage(error)}`);
                  return [];
              })
            : [];
        return {
            machines: [
                here,
                ...links.map(link => ({
                    id: link.environmentId,
                    label: link.label,
                    reachable: link.status === 'reachable',
                    ...(link.status === 'reachable' ? {} : { detail: linkDetail(link) }),
                })),
            ],
            defaultMachine: here.id,
            // Offered where T3 Code offers its Auto balance: turned on, with machines to pick.
            ...(links.some(link => link.status === 'reachable') &&
            (await this.#loadBalancing()).enabled
                ? { auto: true }
                : {}),
        };
    }

    async createThread(input: CreateThreadInput): Promise<CreatedThread> {
        const connection = this.#requireConnection();
        if (input.machine === AUTO_MACHINE) {
            // One pick at a time, each counting the ones before it; launching runs alongside.
            const picked = this.#autoPicks.then(async () => {
                const link = await this.#pickMachine(this.#requireConnection()).catch(
                    (error: unknown) => {
                        // Auto promised no machine in particular: this one will do.
                        this.#log(`Auto balance keeps this thread here: ${errorMessage(error)}`);
                        return undefined;
                    },
                );
                const current = this.#requireConnection();
                return {
                    link,
                    connection: current,
                    start: this.#reserve(link?.environmentId ?? current.environmentId),
                };
            });
            this.#autoPicks = picked.catch(() => undefined);
            const { link, connection: current, start } = await picked;
            // A launch that failed there may still have started (a reply lost on the way), so
            // it's never retried here: that could put two agents on the same comment.
            return this.#started(
                start,
                link
                    ? this.#createRemoteThread(current, link, input)
                    : this.#createLocalThread(current, input),
            );
        }
        if (input.machine && input.machine !== connection.environmentId) {
            // Never quietly run somewhere else than the machine the user picked.
            const links = await this.#links().catch((error: unknown) => {
                throw new Error(
                    `Couldn't reach the machine picked for new threads (${errorMessage(error)}). Pick another one in the composer.`,
                );
            });
            const link = links.find(candidate => candidate.environmentId === input.machine);
            if (!link) {
                throw new Error(
                    'The machine picked for new threads is no longer linked in T3 Code. Pick another one in the composer.',
                );
            }
            return this.#started(
                this.#reserve(link.environmentId),
                this.#createRemoteThread(connection, link, input),
            );
        }
        return this.#started(
            this.#reserve(connection.environmentId),
            this.#createLocalThread(connection, input),
        );
    }

    /** Counts a thread being started as working on its machine, so Auto balance sees it. */
    #reserve(environmentId: string): RecentStart {
        const start: RecentStart = { environmentId, at: Date.now() };
        this.#recentStarts.push(start);
        return start;
    }

    async #started(start: RecentStart, creating: Promise<CreatedThread>): Promise<CreatedThread> {
        try {
            const created = await creating;
            start.threadId =
                parseRemoteId(created.providerThreadId)?.threadId ?? created.providerThreadId;
            start.at = Date.now();
            return created;
        } catch (error) {
            this.#recentStarts = this.#recentStarts.filter(other => other !== start);
            throw error;
        }
    }

    async #createLocalThread(
        connection: Connection,
        input: CreateThreadInput,
    ): Promise<CreatedThread> {
        const sources = await this.#modelSources(connection);
        // A pick made for a linked machine may be a model this one doesn't list.
        const listed = modelOptions(sources.providers).some(model => model.id === input.model);
        const modelSelection =
            (listed ? pickedSelection(sources.providers, input.model) : undefined) ??
            this.#options.modelSelection ??
            resolveModelSelection(sources);
        if (!modelSelection) {
            throw new Error(
                'T3 Code has no usable provider. Set one up, or sign in to one, in T3 Code → Settings → Providers.',
            );
        }
        const workspace: WorkspaceStrategy =
            input.workspace === 'worktree'
                ? {
                      type: 'worktree',
                      baseRef: await currentRef(this.#options.projectRoot),
                      // From the branch the page is served from, pushed or not.
                      startFromOrigin: false,
                  }
                : { type: 'root' };
        const threadId = randomUUID();
        this.#log(
            `New thread on ${modelId(modelSelection)}${workspace.type === 'worktree' ? ` in a new worktree from ${workspace.baseRef}` : ''}`,
        );
        await connection.protocol.startThread(connection.socket, {
            threadId,
            projectId: connection.project.id,
            title: input.title,
            text: input.text,
            attachments: input.attachments,
            modelSelection,
            runtimeMode: this.#runtimeMode(),
            interactionMode: this.#options.interactionMode ?? 'default',
            workspace,
        });
        return { providerThreadId: threadId, url: this.#threadUrl(connection, threadId) };
    }

    async sendMessage(input: SendMessageInput): Promise<void> {
        const remote = parseRemoteId(input.providerThreadId);
        if (remote) {
            this.#requireConnection();
            await this.#requireMcp().call('t3_thread_send', {
                environmentId: remote.environmentId,
                threadId: remote.threadId,
                // A reply is shown as sent, so no note; screenshots just stay here.
                message: input.text,
                mode: 'auto',
            });
            this.#remoteWatchers.get(input.providerThreadId)?.poke();
            return;
        }
        const connection = this.#requireConnection();
        const tracker = this.#watchers.get(input.providerThreadId)?.tracker;
        // A model whose agent went away leaves the thread on the one it has.
        const modelSelection = input.model
            ? pickedSelection(
                  (
                      await connection.socket.request<{ providers: WireServerProvider[] }>(
                          'server.getConfig',
                          {},
                      )
                  ).providers,
                  input.model,
              )
            : undefined;
        await connection.protocol.sendMessage(connection.socket, {
            threadId: input.providerThreadId,
            text: input.text,
            attachments: input.attachments,
            ...(modelSelection ? { modelSelection } : {}),
            busy: tracker?.status().status === 'working',
            runtimeMode: this.#runtimeMode(),
            interactionMode: this.#options.interactionMode ?? 'default',
        });
    }

    async interrupt(providerThreadId: string): Promise<void> {
        const remote = parseRemoteId(providerThreadId);
        if (remote) {
            this.#requireConnection();
            await this.#requireMcp().call('t3_thread_interrupt', {
                environmentId: remote.environmentId,
                threadId: remote.threadId,
            });
            this.#remoteWatchers.get(providerThreadId)?.poke();
            return;
        }
        const connection = this.#requireConnection();
        const turnId = this.#watchers.get(providerThreadId)?.tracker.activeTurnId();
        if (!turnId) return;
        await connection.protocol.interrupt(connection.socket, providerThreadId, turnId);
    }

    watch(providerThreadId: string, sink: ThreadSink): () => void {
        const remote = parseRemoteId(providerThreadId);
        if (remote) return this.#watchRemote(providerThreadId, remote, sink);
        this.#watchers.get(providerThreadId)?.cancel?.();
        const watcher: Watcher = {
            sink,
            tracker: (this.#connection?.protocol ?? v1).createTracker(),
        };
        this.#watchers.set(providerThreadId, watcher);
        if (this.#connection) this.#subscribe(this.#connection, providerThreadId, watcher);
        return () => {
            watcher.cancel?.();
            if (this.#watchers.get(providerThreadId) === watcher)
                this.#watchers.delete(providerThreadId);
        };
    }

    async dispose(): Promise<void> {
        this.#disposed = true;
        clearTimeout(this.#retryTimer);
        for (const watcher of this.#watchers.values()) watcher.cancel?.();
        this.#watchers.clear();
        for (const watcher of this.#remoteWatchers.values()) watcher.stop();
        this.#remoteWatchers.clear();
        this.#connection?.socket.close();
        this.#connection = undefined;
    }

    /* -------------------------------- connection ------------------------------- */

    async #connect(): Promise<void> {
        if (this.#disposed || this.#connecting) return;
        this.#connecting = true;
        let unauthorized = false;
        try {
            const connection = await this.#establish();
            this.#connection = connection;
            this.#retryDelay = this.#timeouts.retryMinMs;
            this.#setInfo({
                state: 'ready',
                target: connection.project.title,
                worktree: await this.#worktreeSupport(connection),
            });
            this.#log(
                `Connected to T3 Code at ${this.#baseUrl} · project "${connection.project.title}" · protocol v${connection.protocol.version}`,
            );
            for (const [threadId, watcher] of this.#watchers) {
                this.#subscribe(connection, threadId, watcher);
            }
        } catch (error) {
            unauthorized = error instanceof UnauthorizedError;
            if (unauthorized) {
                this.#setInfo({ state: 'unauthorized', detail: (error as Error).message });
            } else {
                this.#setInfo({ state: 'unavailable', detail: errorMessage(error) });
            }
        } finally {
            this.#connecting = false;
        }
        if (this.#connection || this.#disposed) return;
        if (
            unauthorized &&
            (this.#options.autoPair ?? true) &&
            !this.#autoPaired.has(this.#baseUrl)
        ) {
            this.#autoPaired.add(this.#baseUrl);
            await this.pair();
            return;
        }
        this.#scheduleReconnect();
    }

    /** Re-resolved on every attempt: T3 Code may start, or be paired, after Tencil. */
    async #resolveBaseUrl(): Promise<void> {
        if (this.#options.baseUrl) return;
        this.#baseUrl = await resolveT3Url({ credentials: this.#credentials });
    }

    async #establish(): Promise<Connection> {
        await this.#resolveBaseUrl();
        const environment = await this.#fetchJson<{
            environmentId: string;
            label?: string;
            orchestrationProtocolVersion?: number;
            capabilities?: { peerLinks?: boolean };
        }>(
            '/.well-known/t3/environment',
            undefined,
            `T3 Code isn't running at ${this.#baseUrl}. Open T3 Code and Tencil connects on its own.`,
        );
        const protocol = environment.orchestrationProtocolVersion === 2 ? v2 : v1;

        const token = this.#options.token ?? (await this.#credentials.get(this.#baseUrl))?.token;
        if (!token) {
            throw new UnauthorizedError(
                'Not paired with T3 Code yet. Press Pair, or run `npx tencil connect`.',
            );
        }

        const ticket = await requestWebSocketTicket(this.#baseUrl, token, this.#timeouts.httpMs);
        const wsUrl = new URL('/ws', this.#baseUrl);
        wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
        if (protocol.version === 2) wsUrl.searchParams.set('orchestrationProtocol', '2');
        wsUrl.searchParams.set('wsTicket', ticket);
        const socket = await RpcSocket.open(wsUrl.toString());
        socket.requestTimeoutMs = this.#timeouts.rpcMs;

        try {
            const project = await this.#resolveProject(socket, protocol, token);

            socket.onClose(reason => {
                if (this.#connection?.socket !== socket) return;
                this.#connection = undefined;
                for (const watcher of this.#watchers.values()) watcher.cancel = undefined;
                this.#setInfo({ state: 'connecting', detail: `Reconnecting (${reason})` });
                this.#scheduleReconnect();
            });
            return {
                token,
                socket,
                protocol,
                environmentId: environment.environmentId,
                ...(environment.label ? { environmentLabel: environment.label } : {}),
                peerLinks: environment.capabilities?.peerLinks === true,
                project,
            };
        } catch (error) {
            socket.close();
            throw error;
        }
    }

    #scheduleReconnect(): void {
        if (this.#disposed) return;
        clearTimeout(this.#retryTimer);
        this.#retryTimer = setTimeout(() => void this.#connect(), this.#retryDelay);
        this.#retryDelay = Math.min(this.#retryDelay * 2, this.#timeouts.retryMaxMs);
    }

    async #resolveProject(
        socket: RpcSocket,
        protocol: ProtocolAdapter,
        token: string,
    ): Promise<WireProject> {
        const root = await realpath(this.#options.projectRoot).catch(
            () => this.#options.projectRoot,
        );
        const shell = await this.#fetchJson<{ projects: WireProject[] }>(
            '/api/orchestration/shell',
            token,
        );
        // Deepest workspace root containing the dev project wins, so a package in a
        // monorepo maps to the repo-level project when it has none of its own. A
        // project above the repository (say ~/Code) is someone else's scope.
        const repository = await repositoryRoot(root);
        let match: WireProject | undefined;
        for (const project of shell.projects) {
            const projectRoot = await realpath(project.workspaceRoot).catch(
                () => project.workspaceRoot,
            );
            const contains =
                isInside(root, projectRoot) && (!repository || isInside(projectRoot, repository));
            if (contains && (!match || projectRoot.length > match.workspaceRoot.length)) {
                match = { ...project, workspaceRoot: projectRoot };
            }
        }
        if (match) {
            this.#hadProject = true;
            return match;
        }

        if (!this.#options.createProjectIfMissing || this.#hadProject) {
            throw new Error(`No T3 Code project for ${root}. Add the folder in T3 Code first.`);
        }
        const workspaceRoot = repository ?? root;
        const project: WireProject = {
            id: randomUUID(),
            title: basename(workspaceRoot),
            workspaceRoot,
            defaultModelSelection: null,
        };
        await protocol.createProject(socket, {
            projectId: project.id,
            title: project.title,
            workspaceRoot: project.workspaceRoot,
        });
        this.#log(`Added ${workspaceRoot} to T3 Code as project "${project.title}"`);
        this.#hadProject = true;
        return project;
    }

    /* --------------------------------- threads --------------------------------- */

    #subscribe(connection: Connection, threadId: string, watcher: Watcher): void {
        watcher.cancel?.();
        // Each subscription replays a full snapshot, so start from a clean slate.
        watcher.tracker = connection.protocol.createTracker();
        const stream = connection.socket.stream<unknown>(
            'orchestration.subscribeThread',
            { threadId },
            item => {
                const update = watcher.tracker.apply(item);
                for (const message of update.messages) watcher.sink.message(message);
                for (const tool of update.toolItems ?? []) {
                    void this.#toolImage(connection, threadId, tool).then(message => {
                        if (message && this.#watchers.get(threadId) === watcher) {
                            watcher.sink.message(message);
                        }
                    });
                }
                for (const step of update.steps ?? []) watcher.sink.step?.(step);
                if (update.status) watcher.sink.status(update.status.status, update.status.detail);
                if (update.gone) watcher.sink.gone();
            },
        );
        watcher.cancel = stream.cancel;
        stream.done.catch((error: unknown) => {
            if (error instanceof RpcError && /not.?found/i.test(`${error.tag} ${error.message}`)) {
                watcher.sink.gone();
            }
        });
    }

    /** The images in a tool call T3 Code sent without its output; read once per call. */
    #toolImage(
        connection: Connection,
        threadId: string,
        tool: { id: string; createdAt: string },
    ): Promise<ProviderMessage | undefined> {
        let pending = this.#toolImages.get(tool.id);
        if (!pending) {
            pending = connection.socket
                .request<{ item: { output?: unknown } | null }>('orchestration.getTurnItem', {
                    threadId,
                    itemId: tool.id,
                })
                .then(
                    ({ item }) => {
                        const message = toolImageMessage(tool.id, item?.output, tool.createdAt);
                        // Remember only the calls without images; images aren't kept here.
                        if (message) this.#toolImages.delete(tool.id);
                        return message;
                    },
                    (error: unknown) => {
                        // Try again on the next replay.
                        this.#toolImages.delete(tool.id);
                        this.#log(`Couldn't read tool call ${tool.id}: ${String(error)}`);
                        return undefined;
                    },
                );
            this.#toolImages.set(tool.id, pending);
        }
        return pending;
    }

    /* ----------------------------- linked machines ----------------------------- */

    #requireMcp(): McpClient {
        // Same server as the WebSocket; rebuilt if pairing moved to another one.
        if (this.#mcp?.baseUrl !== this.#baseUrl) {
            this.#remoteProjects.clear();
            this.#clonedFolders.clear();
            this.#remoteModelLists.clear();
            this.#mcp = new McpClient({
                baseUrl: this.#baseUrl,
                credentials: this.#credentials,
                createPairingCode: this.#options.createPairingCode ?? createLocalPairingCode,
                timeoutMs: this.#timeouts.rpcMs,
                log: message => this.#log(message),
            });
        }
        return this.#mcp;
    }

    async #links(): Promise<WireLink[]> {
        const result = await this.#requireMcp().call<{ links: WireLink[] }>(
            't3_environment_links',
            {},
        );
        return result.links;
    }

    async #createRemoteThread(
        connection: Connection,
        link: WireLink,
        input: CreateThreadInput,
    ): Promise<CreatedThread> {
        if (link.status !== 'reachable') {
            throw new Error(`${link.label} can't be reached: ${linkDetail(link)}`);
        }
        const projectId = await this.#remoteProject(connection, link);
        // A list or search that fails now fails a pick rather than run another model; without a
        // pick there is nothing to check, and T3 Code chooses.
        const { models, fallback } = await this.#remoteModels(
            connection,
            link,
            input.model ? this.#timeouts.remoteModelsMs : this.#timeouts.remoteDefaultMs,
        )
            .then(read => this.#withRemotePick(link, read, input.model))
            .catch((error: unknown): RemoteModels => {
                if (input.model) {
                    throw new Error(
                        `Couldn't check that ${link.label} has the picked model, so no thread was started: ${errorMessage(error)}`,
                    );
                }
                this.#log(
                    `No models for ${link.label}, so T3 Code chooses: ${errorMessage(error)}`,
                );
                return { models: undefined };
            });
        // The pick is per provider, not per machine: one this machine doesn't have runs its
        // default. So does every pick on a T3 Code too old to list its models, where the
        // composer offers none.
        const picked = models?.find(model => model.id === input.model)?.id;
        let modelSelection = picked ? parseModelId(picked) : undefined;
        // The project's own default is left to T3 Code, which adds its options to it.
        if (!modelSelection && fallback && !fallback.own) {
            const { own: _, ...selection } = fallback;
            modelSelection = selection;
        }
        this.#log(
            `New thread on ${link.label}${modelSelection ? `, ${modelId(modelSelection)}` : ''}`,
        );
        const launch = (projectId: string) =>
            this.#requireMcp().call<{ threadId: string }>('t3_thread_launch', {
                environmentId: link.environmentId,
                projectId,
                title: input.title,
                // T3 Code can't send attachments to another machine yet.
                message: withoutScreenshotNote(input.text, input.attachments.length),
                runtimeMode: this.#runtimeMode(),
                interactionMode: this.#options.interactionMode ?? 'default',
                ...(modelSelection ? { modelSelection } : {}),
                // Always said: a project there can default to worktrees. A worktree starts from
                // what that machine's checkout has, whatever branch this one is on.
                workspaceStrategy:
                    input.workspace === 'worktree'
                        ? { type: 'worktree', baseRef: 'HEAD', startFromOrigin: false }
                        : { type: 'root' },
            });
        const launched = await launch(projectId).catch(async (error: unknown) => {
            if (!isProjectGone(error)) throw error;
            // Removed there since Tencil last looked: find it again, or offer to clone it.
            this.#remoteProjects.delete(link.environmentId);
            return launch(await this.#remoteProject(connection, link));
        });
        const providerThreadId = remoteId(link.environmentId, launched.threadId);
        return {
            providerThreadId,
            url: this.#remoteThreadUrl(link.environmentId, launched.threadId),
            machine: link.label,
        };
    }

    /**
     * Auto balance: the linked machine T3 Code's own Auto balance would pick, or undefined for
     * this one. Its chooser and the user's weights from T3 Code decide, among the machines
     * where no agent works in this repository yet (two agents editing the same files get in
     * each other's way). Here, threads in a worktree of their own don't count, as they don't
     * share files. When none of those can be picked, it picks among all machines.
     */
    async #pickMachine(connection: Connection): Promise<WireLink | undefined> {
        if (!connection.peerLinks) {
            this.#log("This T3 Code can't link machines; starting here");
            return undefined;
        }
        const settings = await this.#loadBalancing();
        if (!settings.enabled) {
            this.#log('Auto balance is off in T3 Code; starting here');
            return undefined;
        }
        const links = (await this.#links()).filter(link => link.status === 'reachable');
        const [here, ...there] = await Promise.all([
            Promise.all([this.#workingHere(connection), this.#resources()]).then(
                ([working, resources]) => ({ link: undefined, working, resources }),
            ),
            ...links.map(async link => {
                try {
                    const projectId = await this.#remoteProject(connection, link);
                    const [working, resources] = await Promise.all([
                        this.#workingThere(link, projectId),
                        this.#resources(link),
                    ]);
                    return { link, working, resources };
                } catch (error) {
                    this.#log(`Auto balance skips ${link.label}: ${errorMessage(error)}`);
                    return undefined;
                }
            }),
        ]);
        const candidates = [here!, ...there.flatMap(candidate => candidate ?? [])];
        const now = Date.now();
        const environmentId = (candidate: (typeof candidates)[number]) =>
            candidate.link?.environmentId ?? connection.environmentId;
        const choose = (pool: typeof candidates) => {
            const picked = chooseLoadBalancedEnvironment(
                pool.map(candidate => ({
                    environmentId: environmentId(candidate),
                    resources: candidate.resources,
                    receivedAt: now,
                    weight: settings.weights[environmentId(candidate)] ?? DEFAULT_WEIGHT,
                })),
                now,
            );
            return pool.find(candidate => environmentId(candidate) === picked);
        };
        const free = choose(candidates.filter(candidate => candidate.working === 0));
        const picked = free ?? choose(candidates);
        this.#log(
            `Auto balance: ${picked?.link?.label ?? 'this machine'}${free ? '' : ' (no free machine it can pick)'}`,
        );
        return picked?.link;
    }

    /** Agents working in this machine's checkout of the project, not in worktrees of it. */
    async #workingHere(connection: Connection): Promise<number> {
        const shell = await this.#fetchJson<{ threads: WireShellThread[] }>(
            '/api/orchestration/shell',
            connection.token,
        );
        const { id, workspaceRoot } = connection.project;
        const working = shell.threads
            .filter(
                thread =>
                    thread.projectId === id &&
                    !thread.archivedAt &&
                    (!thread.worktreePath ||
                        resolve(thread.worktreePath) === resolve(workspaceRoot)) &&
                    isWorking(thread),
            )
            .map(thread => thread.id);
        return this.#workingCount(
            connection.environmentId,
            working,
            shell.threads.map(thread => thread.id),
        );
    }

    /** A machine's CPU and memory, as T3 Code's Auto balance weighs them; this one without a link. */
    async #resources(link?: WireLink) {
        const read = await this.#requireMcp()
            .call<{ machine?: WireMachine }>(
                't3_environment_read',
                link ? { environmentId: link.environmentId } : {},
            )
            .catch(() => undefined);
        return hostResources(read?.machine);
    }

    #loadBalancing(): Promise<LoadBalancingSettings> {
        return readLoadBalancingSettings(this.#options.t3Home);
    }

    /** Agents working in a linked machine's project. T3 Code doesn't say which in a worktree. */
    async #workingThere(link: WireLink, projectId: string): Promise<number> {
        const listed = await this.#requireMcp().call<{
            threads: Array<{ threadId: string; status?: string; waitingForInput?: boolean }>;
        }>('t3_thread_list', {
            environmentId: link.environmentId,
            projectId,
            // Every status, newest first: a thread started here that's listed is T3 Code's to judge.
            limit: 50,
        });
        return this.#workingCount(
            link.environmentId,
            listed.threads
                .filter(
                    thread =>
                        WORKING_STATUSES.includes(thread.status ?? '') ||
                        // `waiting` is mostly idle (watching a pull request); only one waiting on an answer counts.
                        thread.waitingForInput === true,
                )
                .map(thread => thread.threadId),
            listed.threads.map(thread => thread.threadId),
        );
    }

    /** The threads T3 Code lists as working, plus those started there that it doesn't list yet. */
    #workingCount(environmentId: string, working: string[], known: string[]): number {
        const now = Date.now();
        // Still launching: kept however long that takes.
        this.#recentStarts = this.#recentStarts.filter(
            started => !started.threadId || now - started.at < START_GRACE_MS,
        );
        const listed = new Set(known);
        const starting = this.#recentStarts.filter(
            started =>
                started.environmentId === environmentId &&
                !(started.threadId && listed.has(started.threadId)),
        );
        return working.length + starting.length;
    }

    /** For a launch: what the composer read less than `maxAge` ago, else a fresh read. */
    async #remoteModels(
        connection: Connection,
        link: WireLink,
        maxAge: number,
    ): Promise<RemoteModels> {
        const known = this.#remoteModelLists.get(link.environmentId);
        if (known && Date.now() - known.at < maxAge) return known;
        return this.#readRemoteModels(connection, link);
    }

    /**
     * The models a linked machine can start threads on and its default, kept for the launch that
     * follows, so that runs what the composer showed. No models when its T3 Code is too old to
     * list them; throws when it can't now.
     */
    async #readRemoteModels(connection: Connection, link: WireLink): Promise<RemoteModels> {
        const { environmentId } = link;
        // What was read before no longer holds, also when this read fails.
        this.#remoteModelLists.delete(environmentId);
        let providers: WireCapabilityProvider[];
        try {
            providers = await this.#remoteCapabilities(environmentId);
        } catch (error) {
            if (!isTooOld(error, 'orchestrator_capabilities', 'environmentId')) throw error;
            this.#log(
                `T3 Code is too old to list a linked machine's models: ${errorMessage(error)}`,
            );
            const read: RemoteModels = { models: undefined };
            this.#remoteModelLists.set(environmentId, { ...read, at: Date.now() });
            return read;
        }
        try {
            const read = await this.#withRemoteDefault(connection, link, providers);
            this.#remoteModelLists.set(environmentId, { ...read, at: Date.now() });
            return read;
        } catch (error) {
            // Not kept: the launch tries again.
            this.#log(`No default model for ${link.label}: ${errorMessage(error)}`);
            return { models: remoteModelOptions(providers), agents: remoteAgents(providers) };
        }
    }

    async #remoteCapabilities(
        environmentId: string,
        search?: string,
    ): Promise<WireCapabilityProvider[]> {
        const result = await this.#requireMcp().call<{ providers?: WireCapabilityProvider[] }>(
            'orchestrator_capabilities',
            { environmentId, ...(search ? { search } : {}) },
        );
        return result.providers ?? [];
    }

    /**
     * What a new thread on a linked machine runs on when nothing is picked: its project's own
     * default, else this machine's default when it has that model, else the first one it lists.
     * T3 Code doesn't tell the machine-wide default over MCP, and starts nothing without one,
     * so Tencil chooses. Throws when a default can't be read: there may be one.
     */
    async #withRemoteDefault(
        connection: Connection,
        link: WireLink,
        providers: WireCapabilityProvider[],
    ): Promise<RemoteModels> {
        const models = remoteModelOptions(providers);
        const agents = remoteAgents(providers);
        /** The list with `selection` in it, which is the default; undefined when it's not there. */
        const having = async (
            selection: ModelSelection,
            own: boolean,
        ): Promise<RemoteModels | undefined> => {
            if (models.some(model => model.id === modelId(selection))) {
                return {
                    models,
                    agents,
                    fallback: { own, ...remoteSelection(providers, selection) },
                };
            }
            const unlisted = await this.#unlistedModel(link, agents, selection);
            return (
                unlisted && {
                    models: [...models, unlisted.model],
                    agents,
                    fallback: { own, ...remoteSelection(unlisted.found, selection) },
                }
            );
        };
        const own = await this.#remoteProjectDefault(connection, link);
        if (own) return (await having(own, true)) ?? { models, agents };
        const here =
            this.#options.modelSelection ??
            resolveModelSelection(await this.#modelSources(connection));
        const first = models[0] && parseModelId(models[0].id);
        return (
            (here && (await having(here, false))) ?? {
                models,
                agents,
                ...(first ? { fallback: { own: false, ...first } } : {}),
            }
        );
    }

    /**
     * The list with the picked model in it, when the machine has it but T3 Code left it off;
     * the list as it is otherwise. Throws when that can't be read now.
     */
    async #withRemotePick(
        link: WireLink,
        read: RemoteModels,
        picked: string | undefined,
    ): Promise<RemoteModels> {
        const { models, agents, missing = [] } = read;
        const selection = picked ? parseModelId(picked) : undefined;
        if (!picked || !models || !agents || !selection) return read;
        if (missing.includes(picked) || models.some(model => model.id === picked)) return read;
        const unlisted = await this.#unlistedModel(link, agents, selection);
        const searched: RemoteModels = unlisted
            ? { ...read, models: [...models, unlisted.model] }
            : { ...read, missing: [...missing, picked] };
        // Kept with the list it belongs to: the launch runs what the composer showed, and
        // doesn't search again.
        const known = this.#remoteModelLists.get(link.environmentId);
        if (known?.models === models) {
            this.#remoteModelLists.set(link.environmentId, { ...searched, at: known.at });
        }
        return searched;
    }

    /**
     * A model T3 Code left off a linked machine's list, which is a short one: an agent's other
     * models are found by name. Undefined when it isn't there, or its agent can't run.
     */
    async #unlistedModel(
        link: WireLink,
        agents: string[],
        selection: ModelSelection,
    ): Promise<{ model: ProviderModel; found: WireCapabilityProvider[] } | undefined> {
        if (!agents.includes(selection.instanceId)) return undefined;
        const found = await this.#remoteCapabilities(link.environmentId, selection.model);
        const model = remoteModelOptions(found).find(({ id }) => id === modelId(selection));
        return model && { model, found };
    }

    /** The default model of a linked machine's project; none when it isn't there yet. */
    async #remoteProjectDefault(
        connection: Connection,
        link: WireLink,
    ): Promise<ModelSelection | undefined> {
        const { environmentId } = link;
        // Read each time: the id is kept, but the default can change.
        const read = async () =>
            this.#requireMcp().call<WireProject>('t3_project_read', {
                environmentId,
                projectId: await this.#remoteProject(connection, link),
            });
        try {
            const project = await read().catch((error: unknown) => {
                if (!isProjectGone(error)) throw error;
                // Removed there since Tencil last looked, and maybe added again.
                this.#remoteProjects.delete(environmentId);
                return read();
            });
            return project.defaultModelSelection ?? undefined;
        } catch (error) {
            if (error instanceof MissingProjectError) return undefined;
            throw error;
        }
    }

    cloneProject({ machine, folder }: CloneProjectInput): Promise<void> {
        const running = this.#clones.get(machine);
        if (running?.folder === folder) return running.done;
        if (running) {
            return Promise.reject(
                new Error(`The project is being cloned to ${running.folder} there already.`),
            );
        }
        const done = this.#cloneTo(machine, folder).finally(() => this.#clones.delete(machine));
        this.#clones.set(machine, { folder, done });
        return done;
    }

    async #cloneTo(environmentId: string, folder: string): Promise<void> {
        if (!isWholePath(folder)) {
            throw new Error('Give the whole path of the new folder, e.g. /home/me/code/app.');
        }
        const connection = this.#requireConnection();
        const link = (await this.#links()).find(known => known.environmentId === environmentId);
        if (!link) throw new Error('That machine is no longer linked in T3 Code.');
        if (link.status !== 'reachable') {
            throw new Error(`${link.label} can't be reached: ${linkDetail(link)}`);
        }
        // Another pin, or the user on that machine, may have added it since.
        const found = await this.#remoteProject(connection, link).catch((error: unknown) => {
            if (error instanceof MissingProjectError) return undefined;
            throw error;
        });
        if (found) return;
        const identity = connection.project.repositoryIdentity;
        const remoteUrl = cloneUrl(connection.project);
        if (!remoteUrl) throw new Error(`"${connection.project.title}" has no git remote to clone`);

        this.#log(`Cloning ${repositoryKey(connection.project)} to ${folder} on ${link.label}`);
        const { cwd } = await this.#requireMcp()
            .call<{ cwd: string }>(
                't3_project_clone',
                { environmentId, remoteUrl, destinationPath: folder },
                { timeoutMs: this.#timeouts.cloneMs },
            )
            .catch((error: unknown) => {
                // Full of the clone from an earlier try, when only adding it failed.
                const before = this.#clonedFolders.get(environmentId);
                if (before?.folder === folder && /is not empty/i.test(errorMessage(error))) {
                    return before;
                }
                throw cloneFailure(error, link);
            });
        this.#clonedFolders.set(environmentId, { folder, cwd });
        const project = await this.#requireMcp().call<{ id: string }>('t3_project_create', {
            environmentId,
            title: identity?.name ?? connection.project.title,
            workspaceRoot: cwd,
        });
        // Its id, not another look in the list: T3 Code may not have read the git remote yet.
        this.#remoteProjects.set(environmentId, project.id);
        this.#clonedFolders.delete(environmentId);
    }

    /** The linked machine's project for the same repository as this one. */
    async #remoteProject(connection: Connection, link: WireLink): Promise<string> {
        const known = this.#remoteProjects.get(link.environmentId);
        if (known) return known;
        const key = await this.#repositoryKey(connection);
        if (!key) {
            throw new Error(
                `"${connection.project.title}" has no git remote, so Tencil can't find it on ${link.label}.`,
            );
        }
        const folders: string[] = [];
        for (let cursor: number | null = 0; cursor !== null; ) {
            const page: { projects: WireProject[]; nextCursor: number | null } =
                await this.#requireMcp().call('t3_project_list', {
                    environmentId: link.environmentId,
                    limit: 100,
                    cursor,
                });
            const match = page.projects.find(project => repositoryKey(project) === key);
            if (match) {
                this.#remoteProjects.set(link.environmentId, match.id);
                return match.id;
            }
            folders.push(
                ...page.projects
                    .filter(project => repositoryKey(project))
                    .map(project => project.workspaceRoot),
            );
            cursor = page.nextCursor ?? null;
        }
        const missing = `${link.label} has no T3 Code project for ${key}.`;
        if (!cloneUrl(connection.project)) throw new Error(`${missing} Add it there first.`);
        throw new MissingProjectError(missing, {
            machine: { id: link.environmentId, label: link.label },
            repository: key,
            folder: suggestFolder(folders, key.slice(key.lastIndexOf('/') + 1)),
        });
    }

    /** The repository of this machine's project, as T3 Code reads it from the git remote. */
    async #repositoryKey(connection: Connection): Promise<string | undefined> {
        const known = repositoryKey(connection.project);
        if (known) return known;
        // A project Tencil added itself has none yet; T3 Code's own copy does.
        const shell = await this.#fetchJson<{ projects: WireProject[] }>(
            '/api/orchestration/shell',
            connection.token,
        );
        const { repositoryIdentity } =
            shell.projects.find(project => project.id === connection.project.id) ?? {};
        if (repositoryIdentity) connection.project = { ...connection.project, repositoryIdentity };
        return repositoryKey(connection.project);
    }

    /**
     * Polls a linked machine's thread: T3 Code forwards reads to it, but no
     * subscription. Fast while it works, slower when idle, again fast after a send.
     */
    #watchRemote(
        providerThreadId: string,
        remote: { environmentId: string; threadId: string },
        sink: ThreadSink,
    ): () => void {
        this.#remoteWatchers.get(providerThreadId)?.stop();
        const sent = new Map<string, string>();
        let lastStatus = '';
        /** Reads start after this position: before the oldest open item, else after the newest. */
        let cursor = -1;
        let failing = false;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let delay = this.#timeouts.remoteBusyMs;
        /** Counts sends, so a read can tell one happened while it was under way. */
        let pokes = 0;
        /** How long after a send the thread is read. */
        const soon = Math.min(500, this.#timeouts.remoteBusyMs);

        const read = (args: Record<string, unknown>) =>
            this.#requireMcp().call<WireRead>('t3_thread_read', {
                environmentId: remote.environmentId,
                threadId: remote.threadId,
                view: 'messages',
                limit: 100,
                maxCharsPerItem: 20_000,
                ...args,
            });

        const tick = async () => {
            timer = undefined;
            if (stopped) return;
            const pokesBefore = pokes;
            try {
                if (!this.#connection) throw new Error('T3 Code is not connected yet');
                // Pages come oldest first; the first read starts at the beginning.
                const items: WireReadItem[] = [];
                let result: WireRead;
                let position = cursor;
                do {
                    result = await read({ afterPosition: position });
                    items.push(...result.items);
                    if (result.nextPosition === null) break;
                    position = result.nextPosition;
                } while (result.hasMore);
                if (stopped) return;
                failing = false;
                // A reply still being written is read again next time; finished ones aren't.
                const open = items.filter(item => !FINISHED_ITEMS.has(item.status));
                const newest = items.reduce((max, item) => Math.max(max, item.position), cursor);
                cursor = open.length ? Math.min(...open.map(item => item.position)) - 1 : newest;
                const working = result.thread.activeRunId !== null;
                for (const item of items.sort((a, b) => a.position - b.position)) {
                    const message = remoteMessage(item, working);
                    if (!message) continue;
                    const fingerprint = `${message.text}\u0000${message.streaming}`;
                    if (sent.get(message.id) === fingerprint) continue;
                    sent.set(message.id, fingerprint);
                    sink.message(message);
                }
                // A read that a send overtook may show the thread from before it: read again.
                if (pokes === pokesBefore) {
                    const status = remoteStatus(result.thread);
                    if (status !== lastStatus) {
                        lastStatus = status;
                        sink.status(status);
                    }
                    delay =
                        status === 'idle'
                            ? this.#timeouts.remoteIdleMs
                            : this.#timeouts.remoteBusyMs;
                }
            } catch (error) {
                if (error instanceof McpToolError && error.code === 'thread_not_found') {
                    stopped = true;
                    sink.gone();
                    return;
                }
                // Once per outage, not on every retry of a machine that's asleep.
                if (!failing) {
                    this.#log(`Couldn't read a thread on another machine: ${errorMessage(error)}`);
                }
                failing = true;
                delay = Math.min(delay * 2, this.#timeouts.retryMaxMs);
            }
            if (!stopped) {
                timer = setTimeout(() => void tick(), pokes === pokesBefore ? delay : soon);
            }
        };

        const watcher: RemoteWatcher = {
            sink,
            poke: () => {
                pokes++;
                // A pin shows as working once it's answered, so the next read says where it is.
                lastStatus = '';
                delay = this.#timeouts.remoteBusyMs;
                if (timer) {
                    clearTimeout(timer);
                    timer = setTimeout(() => void tick(), soon);
                }
            },
            stop: () => {
                stopped = true;
                clearTimeout(timer);
            },
        };
        this.#remoteWatchers.set(providerThreadId, watcher);
        void tick();
        return () => {
            watcher.stop();
            if (this.#remoteWatchers.get(providerThreadId) === watcher) {
                this.#remoteWatchers.delete(providerThreadId);
            }
        };
    }

    #remoteThreadUrl(environmentId: string, threadId: string): string {
        return threadDeepLink(encodeURIComponent(environmentId), encodeURIComponent(threadId));
    }

    /* --------------------------------- helpers --------------------------------- */

    #threadUrl(connection: Connection, threadId: string): string {
        const remote = parseRemoteId(threadId);
        if (remote) return this.#remoteThreadUrl(remote.environmentId, remote.threadId);
        return threadDeepLink(connection.environmentId, threadId);
    }

    /** Whether new threads here can start in a new worktree, and why not when they can't. */
    async #worktreeSupport(connection: Connection): Promise<NonNullable<ProviderInfo['worktree']>> {
        if (!connection.protocol.worktrees) {
            return {
                available: false,
                detail: 'Update T3 Code to start threads in a new worktree.',
            };
        }
        if (!(await repositoryRoot(this.#options.projectRoot))) {
            return { available: false, detail: "This project isn't a Git repository." };
        }
        if (!(await git(this.#options.projectRoot, ['rev-parse', '--verify', '--quiet', 'HEAD']))) {
            return {
                available: false,
                detail: 'Commit something first: a worktree starts from a commit.',
            };
        }
        return { available: true };
    }

    /** A repository made or committed to since T3 Code connected changes what the picker offers. */
    async #refreshWorktreeSupport(connection: Connection): Promise<void> {
        const worktree = await this.#worktreeSupport(connection);
        if (this.#connection === connection) this.#setInfo({ ...this.#info, worktree });
    }

    #runtimeMode(): RuntimeMode {
        return this.#options.runtimeMode ?? 'full-access';
    }

    #requireConnection(): Connection {
        if (!this.#connection) {
            throw new Error(this.#info.detail ?? 'T3 Code is not connected yet');
        }
        return this.#connection;
    }

    async #fetchJson<T>(path: string, token?: string, unreachableMessage?: string): Promise<T> {
        let response: Response;
        try {
            response = await fetch(new URL(path, this.#baseUrl), {
                // A server mid-restart can accept the connection and never answer.
                signal: AbortSignal.timeout(this.#timeouts.httpMs),
                headers: {
                    'x-t3-orchestration-protocol': '2',
                    ...(token ? { authorization: `Bearer ${token}` } : {}),
                },
            });
        } catch {
            throw new Error(unreachableMessage ?? `Request to ${path} failed`);
        }
        if (response.status === 401 || response.status === 403) throw new UnauthorizedError();
        if (!response.ok) throw new Error(`${path} returned ${response.status}`);
        return (await response.json()) as T;
    }

    #setInfo(next: Omit<ProviderInfo, 'id' | 'label'>): void {
        // What a reconnect can't change stays, so the composer doesn't lose its choice meanwhile.
        const worktree = next.worktree ?? this.#info.worktree;
        const info: ProviderInfo = {
            id: this.id,
            label: this.label,
            canPair: true,
            ...next,
            ...(worktree && { worktree }),
        };
        if (
            info.state === this.#info.state &&
            info.detail === this.#info.detail &&
            info.target === this.#info.target &&
            info.worktree?.available === this.#info.worktree?.available &&
            info.worktree?.detail === this.#info.worktree?.detail
        ) {
            return;
        }
        this.#info = info;
        for (const listener of this.#infoListeners) listener(info);
    }

    #log(message: string): void {
        this.#options.log?.(message);
    }
}

/** The model a shell thread runs on; older servers name the agent `provider`. */
function selectionOf(thread: WireShellThread): ModelSelection | undefined {
    const selection = thread.modelSelection;
    const instanceId = selection?.instanceId ?? selection?.provider;
    if (!instanceId || !selection?.model) return undefined;
    const { model, options } = selection;
    return { instanceId, model, ...(options ? { options } : {}) };
}

/**
 * A thread on a linked machine is `<environmentId>/<threadId>`; this machine's
 * stay bare, so existing pins keep working. Pins only store this id, so it
 * routes them after a restart too.
 */
export function remoteId(environmentId: string, threadId: string): string {
    return `${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

export function parseRemoteId(
    providerThreadId: string,
): { environmentId: string; threadId: string } | undefined {
    const slash = providerThreadId.indexOf('/');
    if (slash <= 0) return undefined;
    return {
        environmentId: decodeURIComponent(providerThreadId.slice(0, slash)),
        threadId: decodeURIComponent(providerThreadId.slice(slash + 1)),
    };
}

/** Forks share the upstream's key, as T3 Code groups them. */
function repositoryKey(project: WireProject): string | undefined {
    const identity = project.repositoryIdentity;
    return identity?.origin?.canonicalKey ?? identity?.canonicalKey;
}

/** The URL of the remote `repositoryKey` is of: a fork's own, not the one it came from. */
function cloneUrl(project: WireProject): string | undefined {
    const identity = project.repositoryIdentity;
    return identity?.origin ? identity.origin.remoteUrl : identity?.locator?.remoteUrl;
}

/** A new folder next to most of that machine's repositories, else in its home folder. */
export function suggestFolder(folders: string[], name: string): string {
    const counts = new Map<string, number>();
    for (const folder of folders) {
        const end = Math.max(folder.lastIndexOf('/'), folder.lastIndexOf('\\'));
        // With its separator: that machine may run Windows.
        const parent = folder.slice(0, end + 1);
        if (parent) counts.set(parent, (counts.get(parent) ?? 0) + 1);
    }
    const [most] = [...counts].sort(([, a], [, b]) => b - a);
    return `${most?.[0] ?? '~/'}${name}`;
}

/** On the other machine, so by shape alone: `/…`, `~/…`, or Windows' `C:\…` and `\\…`. */
function isWholePath(folder: string): boolean {
    return /^(~?\/|[a-z]:[\\/]|\\\\)./i.test(folder);
}

/** T3 Code's answer about a project that was removed. */
function isProjectGone(error: unknown): boolean {
    return /project was not found/i.test(errorMessage(error));
}

function cloneFailure(error: unknown, link: WireLink): Error {
    if (isTooOld(error, 't3_project_clone', 'environmentId')) {
        return new Error(
            `T3 Code is too old to clone onto ${link.label}. Update it, or add the project there yourself.`,
        );
    }
    if (error instanceof Error && error.name === 'TimeoutError') {
        return new Error(
            `Cloning onto ${link.label} took too long. Clone it there yourself, then add it in T3 Code.`,
        );
    }
    return new Error(`Couldn't clone onto ${link.label}: ${errorMessage(error)}`);
}

function linkDetail(link: WireLink): string {
    if (link.status === 'expired') return 'The link expired. Link it again in T3 Code.';
    return link.lastError ?? 'It does not answer right now.';
}

/** The prompt says when a screenshot didn't come along, so the agent doesn't look for it. */
function withoutScreenshotNote(text: string, attachments: number): string {
    if (attachments === 0) return text;
    return `${text}\n\n(Screenshots can't be sent to this machine, so none are attached.)`;
}

function remoteMessage(item: WireReadItem, working: boolean): ProviderMessage | undefined {
    if (item.text === null) return undefined;
    const role = item.type === 'user_message' ? 'user' : 'assistant';
    const open = item.status === 'running' || item.status === 'pending';
    return {
        id: item.itemId,
        role,
        text: item.text,
        streaming: role === 'assistant' && working && open,
        createdAt: item.updatedAt,
    };
}

function remoteStatus(thread: WireRead['thread']): 'working' | 'waiting' | 'idle' | 'error' {
    // T3 Code reports a finished turn as `waiting` too; only open requests need the user.
    if ((thread.pendingRequestCount ?? 0) > 0) return 'waiting';
    if (thread.activeRunId !== null) return 'working';
    if (thread.status === 'failed') return 'error';
    return 'idle';
}

/** An agent is changing files in this thread, or waits on an answer to go on; as on other machines. */
function isWorking(thread: WireShellThread): boolean {
    if (WORKING_STATUSES.includes(thread.status ?? '')) return true;
    if (thread.pendingRuntimeRequest) return true;
    const status = summaryStatus(thread);
    return status === 'working' || status === 'waiting';
}

function summaryStatus(thread: WireShellThread): ProviderThreadSummary['status'] {
    if (thread.hasPendingApprovals || thread.hasPendingUserInput) return 'waiting';
    const session = thread.session?.status ?? thread.status;
    if (session === 'running' || session === 'starting') return 'working';
    if (thread.latestTurn?.state === 'running') return 'working';
    if (session === 'error' || thread.latestTurn?.state === 'error') return 'error';
    return 'idle';
}

/** The nearest folder at or above `dir` with a `.git` entry, if any. */
export async function repositoryRoot(dir: string): Promise<string | undefined> {
    for (let current = dir; ; current = dirname(current)) {
        if (await exists(join(current, '.git'))) return current;
        if (dirname(current) === current) return undefined;
    }
}

/** The branch checked out in `dir`, else its commit: where a new worktree starts from. */
async function currentRef(dir: string): Promise<string> {
    // A branch with no commit yet has a name, but nothing a worktree can start from.
    const commit = await git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    const ref =
        commit && ((await git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD'])) ?? commit);
    if (!ref) {
        throw new Error(
            "Couldn't read the project's current branch for the new worktree. Pick Current checkout, or commit something first.",
        );
    }
    return ref;
}

/** A git command's trimmed output; undefined when it fails or prints nothing. */
function git(cwd: string, args: string[]): Promise<string | undefined> {
    return new Promise(resolve => {
        execFile('git', args, { cwd, timeout: 5000 }, (error, stdout) => {
            resolve(error ? undefined : stdout.trim() || undefined);
        });
    });
}

const exists = (path: string) =>
    access(path).then(
        () => true,
        () => false,
    );

/** Whether `path` is `parent` or inside it, on any platform's separators. */
export function isInside(path: string, parent: string): boolean {
    const rel = relative(parent, path);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Opens the thread in the T3 Code desktop app, on this machine or a linked one. */
function threadDeepLink(environmentId: string, threadId: string): string {
    return `t3code://threads/${environmentId}/${threadId}`;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
