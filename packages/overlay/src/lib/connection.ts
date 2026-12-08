import { batch, signal } from '@preact/signals';
import type {
    BuildInfo,
    ClientMessageInput,
    Preferences,
    ProjectSettings,
    ProjectSource,
    ProviderInfo,
    ProviderMachine,
    ProviderModel,
    ProviderProject,
    ProviderThreadSummary,
    ServerMessage,
    Thread,
    UpdateStatus,
} from '@tencildev/protocol';
import { forgetToken, relaySetup, signInRequired, storedToken, viewer } from './cloud-auth.ts';
import { newId } from './id.ts';
import { RelaySocket } from './relay-socket.ts';

export type BridgeState = 'connecting' | 'open' | 'closed';

export const bridgeState = signal<BridgeState>('connecting');
/** The provider new pins go to. */
export const provider = signal<ProviderInfo | null>(null);
export const settings = signal<ProjectSettings | null>(null);
export const project = signal<{ name: string; root: string } | null>(null);
/** Projects to switch this page to, once asked for with `project.choices`. */
export const switchChoices = signal<Array<{ root: string; title: string }> | null>(null);
/** How the daemon found this page's project (local daemon only). */
export const projectSource = signal<ProjectSource | null>(null);
/** The daemon's Tencil version, from its `ready`. */
export const daemonVersion = signal<string | null>(null);
/** The daemon's updates: a newer version, an update in progress (null on Tencil Cloud). */
export const update = signal<UpdateStatus | null>(null);
/**
 * The theme and shortcuts the daemon saved for this machine. Null until it
 * sends them, and on Tencil Cloud, which doesn't: the browser's copy is used then.
 */
export const preferences = signal<Preferences | null>(null);
/** The version the daemon ran before an update from this page restarted it. */
export const updatedFrom = signal<string | null>(null);
export const threads = signal<ReadonlyMap<string, Thread>>(new Map());
/** The provider's own threads for this project (null until first fetched). */
export const providerThreads = signal<ProviderThreadSummary[] | null>(null);
export const providerProject = signal<ProviderProject | null>(null);
/** Models the default provider can start threads on (null until fetched or unsupported). */
export const providerModels = signal<{
    provider: string;
    models: ProviderModel[];
    defaultModel?: string;
} | null>(null);
/** Models each thread can switch to, by `threadModelsKey`; `current` is what it runs on now. */
export const threadModels = signal<
    ReadonlyMap<string, { models: ProviderModel[]; current?: string }>
>(new Map());
/** Machines the default provider can start threads on (null until fetched or unsupported). */
export const providerMachines = signal<{
    provider: string;
    machines: ProviderMachine[];
    defaultMachine?: string;
} | null>(null);
/** Set when the daemon can't tell which project this page belongs to. */
export const projectChoices = signal<Array<{ root: string; title: string }> | null>(null);
/** Set when the daemon refused this site; the developer can allow it at `approveUrl`. */
export const originBlocked = signal<{ origin: string; approveUrl: string } | null>(null);
/** What to do when there are no project choices. */
export const projectChoicesHint = signal<string | undefined>(undefined);
/** Tencil Cloud, on a page without a build: the repository and branch this site is linked to. */
export const siteLink = signal<{ origin: string; repo: string; branch: string } | null>(null);
/**
 * Images agent messages refer to, by id: a data URL once the bridge sent it,
 * `null` while asked for, `false` when the bridge doesn't have it.
 */
export const images = signal<ReadonlyMap<string, string | null | false>>(new Map());
export const lastError = signal<{ message: string; threadId?: string; at: number } | null>(null);

/** What the connection uses of a socket: the browser's, or the one the relay holds. */
interface Socket extends EventTarget {
    readonly readyState: number;
    send(data: string): void;
    close(): void;
}

let socket: Socket | undefined;
let retry = 500;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let bridgeUrl = '';
/** Set on Tencil Cloud builds, sent with every `hello`. */
let pageBuild: BuildInfo | undefined;
/** Repository root from the Vite or Next loader, so the daemon can find the project. */
let pageRoot: string | undefined;
/**
 * The Tencil extension loaded the overlay on a page without a daemon or a build: its
 * relay holds the socket to Tencil Cloud and the token (see `relay.ts`).
 */
let relay = false;
let stopComingBack: (() => void) | undefined;

export function connect(url: string, build?: BuildInfo, root?: string): void {
    bridgeUrl = url;
    pageBuild = build;
    relay = build === undefined && window.__TENCIL_RELAY__?.version === 1;
    // Tencil Cloud finds a page without a build by its origin, not by a folder.
    pageRoot = relay ? undefined : root;
    // Starting the daemon or allowing the site happens in a terminal or another tab:
    // try again as soon as the developer is back, rather than on the next retry.
    const comeBack = () => {
        if (document.visibilityState === 'hidden') return;
        if (originBlocked.value || bridgeState.value === 'closed') reconnect();
    };
    window.addEventListener('focus', comeBack);
    document.addEventListener('visibilitychange', comeBack);
    stopComingBack = () => {
        window.removeEventListener('focus', comeBack);
        document.removeEventListener('visibilitychange', comeBack);
    };
    open();
}

/** Stop for good: the overlay is leaving the page. */
export function disconnect(): void {
    stopComingBack?.();
    stopComingBack = undefined;
    clearTimeout(retryTimer);
    retry = 500;
    const previous = socket;
    socket = undefined;
    previous?.close();
}

/** Tencil Cloud rather than the daemon on this machine. */
export function isCloud(): boolean {
    return pageBuild !== undefined || relay;
}

/** Tencil Cloud through the extension's relay, on a page without a build. */
export function isRelay(): boolean {
    return relay;
}

export function cloudUrl(): string {
    return bridgeUrl;
}

/** Start over with a fresh `hello`, e.g. after signing in or out. */
export function reconnect(): void {
    const previous = socket;
    socket = undefined;
    previous?.close();
    clearTimeout(retryTimer);
    retry = 500;
    open();
}

/** Try the daemon again now, from the offline hint, showing that it's trying. */
export function retryNow(): void {
    bridgeState.value = 'connecting';
    reconnect();
}

/** The token sent with the last `hello`, to forget it when Tencil Cloud rejects it. */
let sentToken: string | undefined;

/** Where the daemon runs, e.g. `localhost:4747`. */
export function daemonHost(): string {
    try {
        return new URL(bridgeUrl).host;
    } catch {
        return bridgeUrl;
    }
}

export function send(message: ClientMessageInput): boolean {
    if (socket?.readyState !== WebSocket.OPEN) {
        lastError.value = { message: 'Not connected to the Tencil bridge', at: Date.now() };
        return false;
    }
    socket.send(JSON.stringify(message));
    return true;
}

/**
 * Ask for something the overlay only shows, over whatever holds the connection: the
 * browser's socket or the extension's relay. Without one nothing is sent and nothing is
 * said, unlike `send`: what is asked for is asked for again later.
 */
function ask(message: ClientMessageInput): void {
    if (socket?.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(message));
}

/** An image that could not be asked for is asked for again on the next `ready`. */
function askForImage(id: string): void {
    ask({ type: 'image.get', id });
}

/** Ask the bridge for an image a message shows, once. */
export function requestImage(id: string): void {
    if (images.value.has(id)) return;
    images.value = new Map(images.value).set(id, null);
    askForImage(id);
}

/** Ask again for images still on their way when the connection dropped. */
function requestPendingImages(): void {
    for (const [id, dataUrl] of images.value) {
        if (dataUrl === null) askForImage(id);
    }
}

/** Optimistic insert so a new pin renders before the bridge round-trips. */
export function upsertLocal(thread: Thread): void {
    const next = new Map(threads.value);
    next.set(thread.id, thread);
    threads.value = next;
}

function open(): void {
    const wsUrl = new URL('/ws', bridgeUrl);
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    // A retry stays offline until it connects, so the offline hint doesn't blink on every
    // attempt. A daemon restarting on a new version is expected back: show it as connecting.
    if (bridgeState.value !== 'closed' || update.value?.state === 'restarting') {
        bridgeState.value = 'connecting';
    }
    // A relay socket that closed still listens, for the relay connecting again on its own.
    if (relay) socket?.close();
    const ws: Socket = relay ? new RelaySocket() : new WebSocket(wsUrl);
    socket = ws;

    sentToken = pageBuild ? storedToken(bridgeUrl) : undefined;
    ws.addEventListener('open', () => {
        // The relay can be back before our own retry: that one isn't needed then.
        if (relay) clearTimeout(retryTimer);
        retry = 500;
        ws.send(
            JSON.stringify({
                type: 'hello',
                protocol: 1,
                pageUrl: location.href,
                ...(pageRoot && { root: pageRoot }),
                ...(pageBuild && { build: pageBuild }),
                ...(sentToken && { token: sentToken }),
            }),
        );
    });
    ws.addEventListener('message', event => {
        try {
            handle(JSON.parse(String((event as MessageEvent).data)) as ServerMessage);
        } catch (error) {
            console.warn('[tencil] bad message', error);
        }
    });
    ws.addEventListener('close', () => {
        if (socket !== ws) return;
        bridgeState.value = 'closed';
        // Retrying won't help until the site is allowed; coming back to the page will.
        if (originBlocked.value) return;
        // A daemon restarting on a new version is back in seconds: keep trying quickly.
        const restarting = update.value?.state === 'restarting';
        retryTimer = setTimeout(open, restarting ? 500 : retry);
        // The daemon on this machine is cheap to ask and often started by hand: keep it snappy.
        if (!restarting) retry = Math.min(retry * 2, isCloud() ? 10_000 : 2_000);
    });
    if (relay) {
        ws.addEventListener('setup', event => {
            setUp((event as MessageEvent<boolean>).data);
        });
    }
}

/** The extension's window needs the user before this page is served, or (false) it's done. */
function setUp(pending: boolean): void {
    batch(() => {
        relaySetup.value = pending;
        if (!pending) return;
        // Like `auth.required` and `project.unknown`: Tencil Cloud answered and waits for the user.
        bridgeState.value = 'open';
        // Who that is, if anyone, is the window's to know until the site is linked.
        viewer.value = null;
    });
}

function handle(message: ServerMessage): void {
    switch (message.type) {
        case 'ready':
            batch(() => {
                bridgeState.value = 'open';
                originBlocked.value = null;
                signInRequired.value = null;
                relaySetup.value = false;
                viewer.value = message.viewer ?? null;
                projectChoices.value = null;
                // Sent again right after, when this page is a linked site.
                siteLink.value = null;
                provider.value = message.provider;
                settings.value = message.settings;
                project.value = message.project;
                if (update.value?.state === 'restarting') updatedFrom.value = daemonVersion.value;
                daemonVersion.value = message.version;
                update.value = message.update ?? null;
                threads.value = new Map(message.threads.map(thread => [thread.id, thread]));
            });
            requestPendingImages();
            return;
        case 'origin.blocked':
            originBlocked.value = { origin: message.origin, approveUrl: message.approveUrl };
            return;
        case 'project.unknown':
            batch(() => {
                bridgeState.value = 'open';
                originBlocked.value = null;
                projectChoices.value = message.choices;
                projectChoicesHint.value = message.emptyHint;
            });
            return;
        case 'auth.required':
            // A token we sent was refused (expired, revoked, another project): drop it.
            if (sentToken) forgetToken(bridgeUrl);
            batch(() => {
                bridgeState.value = 'open';
                viewer.value = null;
                signInRequired.value = { signIn: message.signIn, reason: message.reason };
            });
            return;
        case 'provider.status':
            provider.value = message.provider;
            return;
        case 'project.choices':
            switchChoices.value = message.choices;
            return;
        case 'project.source':
            projectSource.value = message.source;
            return;
        case 'site.linked':
            siteLink.value = {
                origin: message.origin,
                repo: message.repo,
                branch: message.branch,
            };
            return;
        case 'preferences':
            preferences.value = message.preferences;
            return;
        case 'update':
            update.value = message.update;
            return;
        case 'settings':
            batch(() => {
                const switched = settings.value?.provider !== message.settings.provider;
                settings.value = message.settings;
                if (!switched) return;
                // The lists were the previous provider's.
                providerThreads.value = null;
                providerProject.value = null;
                providerModels.value = null;
                providerMachines.value = null;
            });
            return;
        case 'thread.upsert':
            upsertLocal(message.thread);
            return;
        case 'image':
            images.value = new Map(images.value).set(message.id, message.dataUrl ?? false);
            return;
        case 'thread.removed': {
            const next = new Map(threads.value);
            next.delete(message.threadId);
            threads.value = next;
            return;
        }
        case 'provider.models': {
            if (message.providerThreadId) {
                const next = new Map(threadModels.value);
                next.set(threadModelsKey(message.provider, message.providerThreadId), {
                    models: message.models,
                    current: message.defaultModel,
                });
                threadModels.value = next;
                return;
            }
            providerModels.value = {
                provider: message.provider,
                models: message.models,
                defaultModel: message.defaultModel,
            };
            return;
        }
        case 'provider.machines':
            providerMachines.value = {
                provider: message.provider,
                machines: message.machines,
                defaultMachine: message.defaultMachine,
            };
            return;
        case 'provider.threads':
            batch(() => {
                providerThreads.value = message.threads;
                providerProject.value = message.project;
            });
            return;
        case 'error':
            lastError.value = {
                message: message.message,
                threadId: message.threadId,
                at: Date.now(),
            };
            return;
    }
}

/** A provider's name, e.g. for a pin made with a provider that is no longer the default. */
export function providerLabel(id: string): string {
    return settings.value?.providers.find(option => option.id === id)?.label ?? id;
}

export function refreshProviderThreads(): void {
    ask({ type: 'provider.threads' });
}

export function refreshProviderModels(): void {
    ask({ type: 'provider.models' });
}

export function threadModelsKey(provider: string, providerThreadId: string): string {
    return `${provider}:${providerThreadId}`;
}

/** Ask which models a pin's thread, or a thread of the default provider, can switch to. */
export function refreshThreadModels(
    thread: { threadId: string } | { providerThreadId: string },
): void {
    // Not through the extension's relay: a site picks no model on Tencil Cloud, and the
    // relay passes no `thread.model` on, so a picker there would do nothing.
    if (relay) return;
    if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'provider.models', ...thread }));
    }
}

/**
 * Not through the extension's relay: Tencil Cloud runs on machines of its own, so a
 * site has none to pick, and a Tencil Cloud from before machines would answer the
 * question with an error. The list stays empty there, and with it the picker.
 */
export function refreshProviderMachines(): void {
    if (relay) return;
    ask({ type: 'provider.machines' });
}

/** Open a provider thread in the dock, reusing an existing unpinned record. */
export function openProviderThread(summary: ProviderThreadSummary): string | null {
    for (const thread of threads.value.values()) {
        if (thread.provider.threadId === summary.id && !thread.anchor) return thread.id;
    }
    const id = newId();
    const sent = send({
        type: 'thread.open',
        id,
        providerThreadId: summary.id,
        title: summary.title,
    });
    return sent ? id : null;
}
