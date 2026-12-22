import { batch, computed, signal } from '@preact/signals';
import type {
    BuildInfo,
    ClientMessageInput,
    Member,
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
    Viewer,
} from '@tencildev/protocol';
import { forgetToken, relaySetup, signInRequired, storedToken, viewer } from './cloud-auth.ts';
import { type CommentScope, commentsOn, members } from './comments.ts';
import { newId } from './id.ts';
import { postRelay } from './relay.ts';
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
    /** The machine picked for new threads when these were listed; none for the default one. */
    machine?: string;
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
    /** The provider can pick the machine itself (`AUTO_MACHINE`). */
    auto?: boolean;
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
/** The bridge can start a pin whose agent never started again (`ready.retry`). */
const retries = signal(false);
/** Why the agent can't start for this viewer right now (`ready.agentUnavailable`). */
const agentUnavailable = signal<string | null>(null);
export const lastError = signal<{ message: string; threadId?: string; at: number } | null>(null);

/** Where a comment runs: the daemon on this machine, or Tencil Cloud next to it. */
export type RunSide = 'local' | 'cloud';

/**
 * Tencil Cloud next to the daemon, through the extension's relay. `idle`: not asked for
 * yet. `setup`: the extension's window needs the user. `open`: it serves this page.
 * `gone`: the extension was updated, and only a refresh of the page brings it back.
 */
export interface CloudSide {
    state: 'idle' | 'connecting' | 'setup' | 'open' | 'closed' | 'gone';
    /** The repository and branch this site is linked to there. */
    link: { repo: string; branch: string } | null;
    provider: ProviderInfo | null;
    viewer: Viewer | null;
    /** Its pins are conversations: without `@tencil` a message is a comment. */
    comments: boolean;
    /** Who can be mentioned on its pins. */
    members: Member[];
    /** It can start a pin again, and the extension's relay passes that on. */
    retry: boolean;
    /** Why its agent can't start for the viewer right now. */
    agentUnavailable: string | null;
}

/**
 * Set on a page with a daemon where the Tencil extension also offers Tencil Cloud
 * (`window.__TENCIL_CLOUD__`): each comment then picks where it runs. Null everywhere else.
 */
export const cloudSide = signal<CloudSide | null>(null);
/** Where the next comment runs. Only ever `cloud` while `cloudSide` is offered. */
export const runOn = signal<RunSide>('local');
/** The pins Tencil Cloud sent, or that were sent to it. Every other pin is the daemon's. */
const cloudThreads = signal<ReadonlySet<string>>(new Set());

/** What the page shows once the extension was updated under it. */
export const REFRESH = 'Tencil was updated. Refresh this page.';
/** The same, on a page where the extension's relay is the only connection. */
export const relayGone = signal(false);

/** Why a comment can't go to Tencil Cloud right now, if it can't. */
export const cloudBlocked = computed(() => {
    const side = cloudSide.value;
    if (!side) return 'Tencil Cloud is not on this page';
    switch (side.state) {
        case 'idle':
        case 'connecting':
            return 'Connecting to Tencil Cloud…';
        case 'setup':
            return 'Set up Tencil Cloud to comment from here';
        case 'closed':
            return "Can't reach Tencil Cloud";
        case 'gone':
            return REFRESH;
    }
    // With comments, talking takes neither write access nor the agent; handing over does.
    if (side.comments) return null;
    if (side.viewer?.access === 'read') {
        return 'View only: you need write access to the repository to pin';
    }
    if (side.provider?.state !== 'ready') {
        return side.provider?.detail ?? 'Waiting for Tencil Cloud…';
    }
    return null;
});

/** The pin is Tencil Cloud's, on a page that has the daemon too. */
export function isCloudThread(id: string): boolean {
    return cloudThreads.value.has(id);
}

/** The comments of the side a pin is on, or a new one goes to. */
export function commentScope(side: RunSide): CommentScope {
    const cloud = cloudSide.value;
    if (side === 'cloud' && cloud) {
        return {
            on: cloud.comments,
            members: cloud.members,
            viewer: cloud.viewer,
            agentUnavailable: cloud.agentUnavailable,
        };
    }
    return {
        on: commentsOn.value,
        members: members.value,
        viewer: viewer.value,
        agentUnavailable: agentUnavailable.value,
    };
}

/**
 * Whether "Try again" can start this pin: its agent never started, its side can start it
 * again, and the viewer may put the agent to work. A resolved pin is reopened first.
 */
export function canRetry(thread: Thread): boolean {
    const cloud = isCloudThread(thread.id);
    if (!(cloud ? cloudSide.value?.retry : retries.value)) return false;
    if (thread.status !== 'error' || thread.provider.threadId || thread.resolved) return false;
    if (commentScope(cloud ? 'cloud' : 'local').viewer?.access === 'read') return false;
    if (!thread.context || !thread.pageUrl) return false;
    return thread.messages.some(message => message.role === 'user');
}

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

/** The relay's socket to Tencil Cloud, next to the daemon's (`cloudSide`). */
let cloudSocket: RelaySocket | undefined;
let cloudRetry = 500;
let cloudRetryTimer: ReturnType<typeof setTimeout> | undefined;
/** The relay answered nothing: it leaves a question it doesn't trust unanswered. */
let cloudWaitTimer: ReturnType<typeof setTimeout> | undefined;
/** When "Tencil Cloud" was last picked in the switch, for the window that may follow. */
let cloudPickedAt = Number.NEGATIVE_INFINITY;
/** Which side each image was asked on: the same one is asked again after it comes back. */
const imageSides = new Map<string, RunSide>();

const RUN_ON_KEY = 'tencil:run-on';
/** The extension set or took away `window.__TENCIL_CLOUD__` on a page the overlay is on. */
const CLOUD_MARK_EVENT = 'tencil:cloud';
/** The relay asks Tencil Cloud where to connect, which takes 5 seconds at most. */
const CLOUD_WAIT_MS = 12_000;
/** A setup that shows up this soon after the pick opens the extension's window by itself. */
const CLOUD_PICK_MS = 4000;

export function connect(url: string, build?: BuildInfo, root?: string): void {
    bridgeUrl = url;
    pageBuild = build;
    relay = build === undefined && window.__TENCIL_RELAY__?.version === 1;
    // Tencil Cloud finds a page without a build by its origin, not by a folder.
    pageRoot = relay ? undefined : root;
    offerCloud();
    // Starting the daemon or allowing the site happens in a terminal or another tab:
    // try again as soon as the developer is back, rather than on the next retry.
    const comeBack = () => {
        if (document.visibilityState === 'hidden') return;
        if (originBlocked.value || (bridgeState.value === 'closed' && !relayGone.value)) {
            reconnect();
        }
        if (cloudSide.value?.state === 'closed') openCloudSide();
    };
    window.addEventListener('focus', comeBack);
    document.addEventListener('visibilitychange', comeBack);
    // The extension can put its relay on a page whose overlay was there first (a site with
    // Tencil built in), and take it away again: it says so each time it changes its mark.
    window.addEventListener(CLOUD_MARK_EVENT, offerCloud);
    stopComingBack = () => {
        window.removeEventListener('focus', comeBack);
        document.removeEventListener('visibilitychange', comeBack);
        window.removeEventListener(CLOUD_MARK_EVENT, offerCloud);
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
    closeCloudSide();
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

/**
 * A message about a pin goes to the side that pin is on. A new pin (`thread.create`)
 * goes where the caller says (`side`). Everything else is the daemon's: settings,
 * preferences, the provider's lists, the project, the batch.
 */
function sideOf(message: ClientMessageInput): RunSide {
    const threadId = (message as { threadId?: unknown }).threadId;
    return typeof threadId === 'string' && isCloudThread(threadId) ? 'cloud' : 'local';
}

/** The socket of a side, once it can take a message. Tencil Cloud: once it serves this page. */
function openSocket(side: RunSide): Socket | undefined {
    if (side === 'cloud') return cloudSide.value?.state === 'open' ? cloudSocket : undefined;
    return socket?.readyState === WebSocket.OPEN ? socket : undefined;
}

export function send(message: ClientMessageInput, side: RunSide = sideOf(message)): boolean {
    const target = openSocket(side);
    if (!target) {
        lastError.value = {
            message:
                side === 'cloud'
                    ? 'Not connected to Tencil Cloud'
                    : 'Not connected to the Tencil bridge',
            at: Date.now(),
        };
        return false;
    }
    target.send(JSON.stringify(message));
    return true;
}

/**
 * Ask for something the overlay only shows, over whatever holds the connection: the
 * browser's socket or the extension's relay. Without one nothing is sent and nothing is
 * said, unlike `send`: what is asked for is asked for again later.
 */
function ask(message: ClientMessageInput, side: RunSide = 'local'): void {
    openSocket(side)?.send(JSON.stringify(message));
}

/** An image that could not be asked for is asked for again on its side's next `ready`. */
function askForImage(id: string): void {
    ask({ type: 'image.get', id }, imageSides.get(id));
}

/**
 * Ask the bridge for an image a message shows, once. `threadId`: the pin that shows it,
 * so the question goes to the side that pin is on.
 */
export function requestImage(id: string, threadId?: string): void {
    if (images.value.has(id)) return;
    if (threadId !== undefined && isCloudThread(threadId)) imageSides.set(id, 'cloud');
    images.value = new Map(images.value).set(id, null);
    askForImage(id);
}

/** Ask again for images still on their way when a side's connection dropped. */
function requestPendingImages(side: RunSide): void {
    for (const [id, dataUrl] of images.value) {
        if (dataUrl === null && (imageSides.get(id) ?? 'local') === side) askForImage(id);
    }
}

/**
 * Optimistic insert so a new pin renders before the bridge round-trips. `side`: a pin
 * that was just sent to Tencil Cloud is Tencil Cloud's from here on.
 */
export function upsertLocal(thread: Thread, side?: RunSide): void {
    if (side === 'cloud' && !isCloudThread(thread.id)) {
        cloudThreads.value = new Set(cloudThreads.value).add(thread.id);
    }
    const next = new Map(threads.value);
    next.set(thread.id, thread);
    threads.value = next;
}

/** The pins a side sent with its `ready` take the place of its own, and of no other's. */
function replaceThreads(side: RunSide, list: Thread[]): void {
    const next = new Map<string, Thread>();
    for (const [id, thread] of threads.value) {
        if ((isCloudThread(id) ? 'cloud' : 'local') !== side) next.set(id, thread);
    }
    for (const thread of list) next.set(thread.id, thread);
    if (side === 'cloud') cloudThreads.value = new Set(list.map(thread => thread.id));
    threads.value = next;
}

function removeThread(threadId: string): void {
    const next = new Map(threads.value);
    next.delete(threadId);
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
        relayGone.value = false;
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
        ws.addEventListener('gone', () => {
            clearTimeout(retryTimer);
            batch(() => {
                relayGone.value = true;
                bridgeState.value = 'closed';
            });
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
        agentUnavailable.value = null;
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
                commentsOn.value = message.comments ?? false;
                members.value = message.members ?? [];
                retries.value = message.retry ?? false;
                agentUnavailable.value = message.agentUnavailable ?? null;
                projectChoices.value = null;
                // Sent again right after, when this page is a linked site.
                siteLink.value = null;
                provider.value = message.provider;
                settings.value = message.settings;
                project.value = message.project;
                if (update.value?.state === 'restarting') updatedFrom.value = daemonVersion.value;
                daemonVersion.value = message.version;
                update.value = message.update ?? null;
                replaceThreads('local', message.threads);
            });
            requestPendingImages('local');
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
                agentUnavailable.value = null;
                signInRequired.value = { signIn: message.signIn, reason: message.reason };
            });
            return;
        case 'provider.status':
            provider.value = message.provider;
            return;
        case 'agent.unavailable':
            agentUnavailable.value = message.reason ?? null;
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
        case 'thread.removed':
            removeThread(message.threadId);
            return;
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
            // Lists arrive out of order: one for the provider or machine picked before is stale.
            const current = settings.value;
            if (current && current.provider !== message.provider) return;
            if ((message.machine ?? null) !== (current?.machine ?? null)) return;
            providerModels.value = {
                provider: message.provider,
                ...(message.machine ? { machine: message.machine } : {}),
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
                auto: message.auto,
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

/**
 * The extension put its relay next to the daemon's overlay: Tencil Cloud is offered as a
 * second place to run a comment. Never on a page with a build or without a daemon, where
 * Tencil Cloud is the whole connection already.
 */
function offerCloud(): void {
    const marker = window.__TENCIL_CLOUD__;
    if (pageBuild !== undefined || relay || marker?.version !== 1) {
        closeCloudSide();
        return;
    }
    // The mark this overlay answered already: nothing is new.
    if (marker.taken === true && cloudSide.value) return;
    // The extension reads this back: an overlay from before the switch never sets it.
    marker.taken = true;
    // A new mark beside a switch that is there: the relay is a new one too, as after the
    // extension was updated under the page. What the old one held went with it.
    closeCloudSide();
    // A site that used Tencil Cloud before: its pins are part of this page from the start.
    // The switch is where it was left. Never touched, it starts on Tencil Cloud there: the
    // site was linked while no daemon ran, and is one the daemon may not even know.
    const known = marker.known === true;
    batch(() => {
        cloudSide.value = {
            state: 'idle',
            link: null,
            provider: null,
            viewer: null,
            comments: false,
            members: [],
            retry: false,
            agentUnavailable: null,
        };
        runOn.value = known && storedRunOn() !== 'local' ? 'cloud' : 'local';
    });
    if (known) openCloudSide();
}

/** What the switch was last set to on this site, or null when it never was. */
function storedRunOn(): RunSide | null {
    try {
        const stored = localStorage.getItem(RUN_ON_KEY);
        return stored === 'cloud' || stored === 'local' ? stored : null;
    } catch {
        return null;
    }
}

/**
 * The switch in the comment box. Remembered per site, in this browser. Call it from the
 * user's click: on a site Tencil Cloud doesn't know yet, the relay opens a socket only
 * right after a press on the page.
 */
export function setRunOn(side: RunSide): void {
    const cloud = cloudSide.value;
    if (side === 'cloud' && !cloud) return;
    runOn.value = side;
    try {
        localStorage.setItem(RUN_ON_KEY, side);
    } catch {
        // Storage can be blocked; the choice just won't persist.
    }
    if (side !== 'cloud' || !cloud) return;
    cloudPickedAt = Date.now();
    if (cloud.state === 'idle' || cloud.state === 'closed') openCloudSide();
}

function setCloud(change: Partial<CloudSide>): void {
    const current = cloudSide.value;
    if (current) cloudSide.value = { ...current, ...change };
}

/** Ask the relay for a socket to Tencil Cloud: the first, or a fresh one ("Retry"). */
export function openCloudSide(): void {
    if (!cloudSide.value) return;
    clearTimeout(cloudRetryTimer);
    clearTimeout(cloudWaitTimer);
    // A relay socket that closed still listens, for the relay connecting again on its own.
    cloudSocket?.close();
    setCloud({ state: 'connecting' });
    const ws = new RelaySocket();
    cloudSocket = ws;
    const heard = () => clearTimeout(cloudWaitTimer);
    const closed = () => {
        if (cloudSocket !== ws) return;
        heard();
        setCloud({ state: 'closed' });
        cloudRetryTimer = setTimeout(openCloudSide, cloudRetry);
        cloudRetry = Math.min(cloudRetry * 2, 10_000);
    };
    // No word at all: said like a socket that closed, so "Retry" is there to press.
    cloudWaitTimer = setTimeout(closed, CLOUD_WAIT_MS);
    ws.addEventListener('open', () => {
        // The relay says `hello` itself, with the token: there is nothing to send here.
        heard();
        clearTimeout(cloudRetryTimer);
        cloudRetry = 500;
        // The relay can be back on its own after a close: connecting again until its `ready`.
        if (cloudSide.value?.state === 'closed' || cloudSide.value?.state === 'gone') {
            setCloud({ state: 'connecting' });
        }
    });
    ws.addEventListener('message', event => {
        heard();
        try {
            handleCloud(JSON.parse(String((event as MessageEvent).data)) as ServerMessage);
        } catch (error) {
            console.warn('[tencil] bad message', error);
        }
    });
    ws.addEventListener('close', closed);
    ws.addEventListener('gone', () => {
        heard();
        clearTimeout(cloudRetryTimer);
        setCloud({ state: 'gone' });
    });
    ws.addEventListener('setup', event => {
        heard();
        setUpCloud((event as MessageEvent<boolean>).data);
    });
}

/** The extension's window needs the user before Tencil Cloud serves this site, or (false) it's done. */
function setUpCloud(pending: boolean): void {
    if (!pending) {
        // `ready` came first when the site got linked: only a setup that was called off is left.
        if (cloudSide.value?.state === 'setup') setCloud({ state: 'connecting' });
        return;
    }
    // Who is signed in, if anyone, is the window's to know until the site is linked.
    setCloud({ state: 'setup', link: null, viewer: null, agentUnavailable: null });
    // The user just picked Tencil Cloud: the window comes up without a second click.
    if (Date.now() - cloudPickedAt >= CLOUD_PICK_MS) return;
    cloudPickedAt = Number.NEGATIVE_INFINITY;
    postRelay('up', { kind: 'window' });
}

/**
 * What Tencil Cloud says next to the daemon. Its pins join the daemon's, and the rest
 * stays in `cloudSide`: the provider, the settings, the project and whoever is signed in
 * on this page are the daemon's, and nothing here touches them.
 */
function handleCloud(message: ServerMessage): void {
    switch (message.type) {
        case 'ready':
            batch(() => {
                // The link follows right after (`site.linked`): the one before it stays up
                // meanwhile, so a socket that came back doesn't blink.
                setCloud({
                    state: 'open',
                    provider: message.provider,
                    viewer: message.viewer ?? null,
                    comments: message.comments ?? false,
                    members: message.members ?? [],
                    // An extension from before this drops the message without a word.
                    retry: message.retry === true && window.__TENCIL_CLOUD__?.retry === true,
                    // Nor would one from before this say when the agent can start again.
                    agentUnavailable:
                        (window.__TENCIL_CLOUD__?.agentUnavailable && message.agentUnavailable) ||
                        null,
                });
                replaceThreads('cloud', message.threads);
            });
            requestPendingImages('cloud');
            return;
        case 'site.linked':
            setCloud({ link: { repo: message.repo, branch: message.branch } });
            return;
        case 'provider.status':
            setCloud({ provider: message.provider });
            return;
        case 'agent.unavailable':
            setCloud({ agentUnavailable: message.reason ?? null });
            return;
        case 'thread.upsert':
            upsertLocal(message.thread, 'cloud');
            return;
        case 'thread.removed': {
            removeThread(message.threadId);
            const ids = new Set(cloudThreads.value);
            if (ids.delete(message.threadId)) cloudThreads.value = ids;
            return;
        }
        case 'image':
            images.value = new Map(images.value).set(message.id, message.dataUrl ?? false);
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

/**
 * The overlay is going from a page whose daemon it leaves as it is: Tencil Cloud goes with
 * it, and the extension's next mark is for the overlay that comes after this one.
 */
export function leaveCloudSide(): void {
    window.removeEventListener(CLOUD_MARK_EVENT, offerCloud);
    closeCloudSide();
}

/** Tencil Cloud leaves this page for good, with its pins: the overlay is going. */
export function closeCloudSide(): void {
    clearTimeout(cloudRetryTimer);
    clearTimeout(cloudWaitTimer);
    cloudRetry = 500;
    cloudPickedAt = Number.NEGATIVE_INFINITY;
    const previous = cloudSocket;
    cloudSocket = undefined;
    previous?.close();
    imageSides.clear();
    if (!cloudSide.value && cloudThreads.value.size === 0) return;
    batch(() => {
        const next = new Map(threads.value);
        for (const id of cloudThreads.value) next.delete(id);
        threads.value = next;
        cloudThreads.value = new Set();
        cloudSide.value = null;
        runOn.value = 'local';
    });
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
    // Nor for a pin that is Tencil Cloud's on a page with a daemon: the daemon doesn't know it.
    if ('threadId' in thread && isCloudThread(thread.threadId)) return;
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
