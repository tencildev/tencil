import type { RelayDown, RelayUp } from '@tencildev/overlay/relay';
import { LOOPBACK_NOTE } from '@tencildev/overlay/relay';
import type { ClientMessage, InstallLink, ServerMessage, SiteErrorCode } from '@tencildev/protocol';

/**
 * The relay: what stands between the overlay, in a page without a daemon, and Tencil
 * Cloud. It runs in the extension's own world of that page, holds the socket and adds
 * the token to `hello`. The page can read and forge everything the overlay posts, so
 * nothing the page must not know goes down (the token, the user's repositories and
 * branches, whether anyone is signed in), and only messages a page may send go up.
 *
 * It draws nothing. Signing in, picking the repository and branch, confirming the link
 * and signing out happen in a popup of the extension's own (`setup.ts`), which no page
 * can see, cover or click: the relay says what that window shows, and hears what the
 * user did there, through the service worker.
 *
 * With a daemon on this machine the relay is on the page too, beside the daemon's overlay
 * (`side`): Tencil Cloud is then the second place a comment can go. It opens no socket
 * until the overlay asks for one, and on a site that never used Tencil Cloud only right
 * after a press on the page.
 *
 * Plain logic: the socket, the service worker, the page and the popup come in as `host`.
 */

/**
 * A page may send these on to Tencil Cloud. Picking a repository or a branch is the
 * window's. Machines (`provider.machines`, `machine.select`) are not on it: Tencil Cloud
 * runs on machines of its own, so a site has none to pick, and a Tencil Cloud from before
 * machines would answer either with an error.
 */
const PASSED: ReadonlySet<string> = new Set<ClientMessage['type']>([
    'thread.create',
    'thread.edit',
    'drafts.send',
    'thread.open',
    'thread.reply',
    'thread.retry',
    'comment.edit',
    'comment.delete',
    'thread.interrupt',
    'thread.resolve',
    'thread.delete',
    'thread.move',
    'provider.threads',
    'provider.models',
    'settings.update',
    'model.select',
    'image.get',
]);

/** These start a run of the agent, on the user's repository and the owner's credits. */
const STARTS_A_RUN: ReadonlySet<string> = new Set<ClientMessage['type']>([
    'thread.create',
    'thread.reply',
    'thread.retry',
    'drafts.send',
]);

/**
 * What Tencil Cloud sends for the overlay. Anything else stays here: a message this
 * build doesn't know could name something that is none of the page's business.
 */
const FOR_THE_OVERLAY: ReadonlySet<string> = new Set<ServerMessage['type']>([
    'ready',
    'site.linked',
    'thread.upsert',
    'thread.removed',
    'image',
    'provider.status',
    'agent.unavailable',
    'provider.threads',
    'provider.models',
    'settings',
    'error',
]);

/** How Tencil Cloud names an image a message shows (`MessageImage`): a hash of it. */
const IMAGE_ID = /^[a-f0-9]{32}$/;
/**
 * A picture as the protocol makes them (`agentImage`): a raster type, as a base64 data
 * URL, no larger than a message carries. Written out here, and held to the protocol's own
 * `AGENT_IMAGE_TYPES` and `MAX_AGENT_IMAGE_CHARS` by a test: importing them would put the
 * whole schema library into a script that loads on every page Tencil Cloud is on.
 */
export const PICTURE = /^data:image\/(?:png|jpeg|webp|gif);base64,/;
export const MAX_PICTURE_CHARS = 14_000_000;

/** Tencil Cloud closes with this when the token ran out or was refused during a session. */
const TOKEN_REFUSED = 4401;
const LINKED_MS = 4000;
/** After the install link: how often the repositories are asked for, and how far apart. */
const INSTALL_TRIES = 3;
const INSTALL_GAP_MS = 2500;
/** A page may ask for a socket this often. Each one is a `hello` with the user's token. */
const OPEN_GAP_MS = 2000;
/**
 * A press on the page is good for one comment for this long. The overlay renders its
 * screenshot between the press on Send and the message, and on a heavy page that outlasts
 * what Chrome keeps of a click (about 5 seconds): it waits up to 4 seconds for each image
 * and font it has to fetch. Half a minute covers a handful of those in a row, and is still
 * the same visit to the page.
 */
const PRESS_MS = 30_000;
/**
 * Beside a daemon, on a site that never used Tencil Cloud: the first socket is opened
 * only this soon after a press on the page. The overlay asks at once after the click on
 * its switch, so a few seconds are plenty.
 */
const OPEN_PRESS_MS = 5000;

export const UNREACHABLE = "Can't reach Tencil Cloud from this page.";
export const SIGNED_OUT =
    'You are signed out of Tencil Cloud. Sign in with GitHub to change this site again.';
export const NO_GESTURE =
    'Tencil Cloud only takes a comment right after a click or a key press on this page. Send it again.';
export const NOT_SENT =
    "Tencil Cloud wasn't connected just now, so this comment was not sent. Send it again.";

export const NOT_SENT_REFRESH =
    'Tencil was updated, so this comment was not sent. Refresh this page and send it again.';

/** What the popup shows. Titles and button labels are the popup's; the rest is decided here. */
export type SetupView =
    /** `error`: why the sign-in failed, where Tencil Cloud said so. */
    | { step: 'sign-in'; text?: string; state?: 'waiting' | 'failed'; error?: string }
    | {
          step: 'repository';
          choices: Array<{ root: string; title: string }>;
          /** Shown first and highlighted: the repository this site was linked to. */
          selected?: string;
          /** There is a link to install the GitHub App or add a repository to it. */
          install: boolean;
          notice?: string;
          note?: string;
          /** The one Tencil Cloud is listing the branches of. */
          busy?: string;
      }
    /** The install link was opened: GitHub is in another tab. */
    | { step: 'install' }
    | {
          step: 'branch';
          repo: string;
          branches: Array<{ name: string; protected: boolean }>;
          defaultBranch: string;
          selected: string;
          truncated: boolean;
          error?: string;
      }
    /** The last word before a link is made. The window names the site: it knows the tab. */
    | { step: 'confirm'; repo: string; branch: string; note?: string; busy?: boolean }
    | {
          step: 'error';
          text: string;
          /** `retry` repeats the last pick, `reconnect` opens a new socket. */
          action?: 'install' | 'retry' | 'reconnect';
          /** Offers the repository list again. */
          back?: boolean;
      }
    | { step: 'linked'; repo: string; branch: string; note?: string }
    /** A linked site, opened from the overlay's settings: to change the link or sign out. */
    | { step: 'account'; repo: string; branch: string; login?: string; note?: string };

/**
 * What the user did in the popup, as the service worker passes it on. Signing in and
 * out are the service worker's to do: the relay only hears how they went.
 */
export type SetupAction =
    | { kind: 'sign-in' }
    | { kind: 'signed-in'; ok: boolean; error?: string }
    | { kind: 'signed-out' }
    | { kind: 'repository'; root: string }
    | { kind: 'branch'; name: string }
    | { kind: 'confirm' }
    | { kind: 'install' }
    | { kind: 'refresh' }
    /** From the service worker: the tab the install link opened is back from GitHub. */
    | { kind: 'installed' }
    | { kind: 'back' }
    | { kind: 'retry' }
    | { kind: 'change' }
    /** The popup was opened, and nothing waited to be shown in it. */
    | { kind: 'open' }
    /** The popup was closed. */
    | { kind: 'close' };

/** What the relay asks or tells the service worker. An answer that never comes is `undefined`. */
export type CloudRequest =
    | { type: 'cloud.config' }
    /** `force`: Tencil Cloud refused the token it had, whatever its expiry says. */
    | { type: 'cloud.token'; force?: boolean }
    | { type: 'cloud.open'; url: string }
    /** The repositories changed after the install link: the user can come back and pick. */
    | { type: 'cloud.installed' }
    | { type: 'cloud.linked'; origin: string }
    /** The overlay asked for the popup. The service worker decides whether it opens. */
    | { type: 'cloud.window' };

export interface Wire {
    send(data: string): void;
    close(): void;
}

export interface WireEvents {
    open(): void;
    message(data: string): void;
    close(code: number): void;
}

export interface RelayHost {
    /** Opens a socket. The browser sends the page's origin with it, which names the site. */
    connect(url: string, events: WireEvents): Wire;
    ask(request: CloudRequest): Promise<unknown>;
    /** Posts to the overlay. The page reads along. */
    down(message: RelayDown): void;
    /**
     * What the popup shows, or (null) nothing: it closes. `pending` says Tencil Cloud
     * waits for the user before it serves this page, which the toolbar button shows.
     */
    show(view: SetupView | null, pending: boolean): void;
    page: {
        href(): string;
        origin: string;
        loopback: boolean;
        /**
         * The user clicked or typed on this page a moment ago
         * (`navigator.userActivation.isActive`). A cheap hurdle, no proof: after any
         * real click, a script on the page passes for a few seconds too. A comment has
         * `Relay.input` next to it, which lasts longer.
         */
        active(): boolean;
    };
}

export interface Relay {
    /** A message from the page. Anything may be in it. */
    up(message: RelayUp): void;
    /** From the popup, through the service worker. */
    act(action: SetupAction): void;
    /**
     * The user pressed a key or a button on the page: a trusted event, heard in the
     * extension's own world, where a script of the page can't make one up.
     */
    input(): void;
    /** The tab is in view again. */
    visible(): void;
    /** Tencil was turned off, from the extension's side. Nothing a page posts brings it back. */
    close(): void;
    /** Tencil was turned on again on this page. Without a daemon, until `side` says otherwise. */
    on(): void;
    /**
     * The daemon's overlay is on this page, and Tencil Cloud is the second place a comment
     * can go. From the service worker, never from the page. `known`: this site used Tencil
     * Cloud from this browser before.
     */
    side(known: boolean): void;
}

type Unknown = Extract<ServerMessage, { type: 'project.unknown' }>;
type Image = Extract<ServerMessage, { type: 'image' }>;
type Failure = Extract<ServerMessage, { type: 'error' }>;
type Branches = Extract<SetupView, { step: 'branch' }>;

function notice(message: Unknown): string | undefined {
    const previous = message.previous;
    if (!previous) return undefined;
    switch (message.reason) {
        case 'branch_gone':
            return `The branch ${previous.branch} is gone. Pick the branch again.`;
        case 'repo_unavailable':
            return `Tencil Cloud can't reach ${previous.repo} anymore. Pick the repository again.`;
        case 'no_write_access':
            return `You no longer have write access to ${previous.repo} on GitHub.`;
        default:
            return undefined;
    }
}

function list(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

/** The ids of the images the messages of `threads` show. */
function imageIds(threads: unknown): string[] {
    const ids: string[] = [];
    for (const thread of list(threads)) {
        for (const message of list((thread as { messages?: unknown } | null)?.messages)) {
            for (const image of list((message as { images?: unknown } | null)?.images)) {
                const id = (image as { id?: unknown } | null)?.id;
                if (typeof id === 'string' && IMAGE_ID.test(id)) ids.push(id);
            }
        }
    }
    return ids;
}

function isPicture(dataUrl: unknown): boolean {
    return (
        typeof dataUrl === 'string' && dataUrl.length <= MAX_PICTURE_CHARS && PICTURE.test(dataUrl)
    );
}

/** What a relay that lost its extension answers a comment that still came its way. */
export function lostComment(message: RelayUp): RelayDown | undefined {
    if (message.kind !== 'send' || typeof message.data !== 'string') return undefined;
    let parsed: { type?: unknown; id?: unknown; threadId?: unknown } | null;
    try {
        parsed = JSON.parse(message.data) as typeof parsed;
    } catch {
        return undefined;
    }
    if (typeof parsed?.type !== 'string' || !STARTS_A_RUN.has(parsed.type)) return undefined;
    const threadId = [parsed.id, parsed.threadId].find(
        (id): id is string => typeof id === 'string',
    );
    const error: Failure = {
        type: 'error',
        message: NOT_SENT_REFRESH,
        ...(threadId && { threadId }),
    };
    return { kind: 'message', data: JSON.stringify(error) };
}

export function createRelay(host: RelayHost): Relay {
    let wire: Wire | undefined;
    /** Goes up with every socket we open or drop, so a replaced one is never heard again. */
    let generation = 0;
    /** The relay's own `hello` went out on this socket. Nothing else goes before it. */
    let greeted = false;
    /** Turned off by the extension: the page's messages are not heard. */
    let off = false;
    /** When the last socket was opened, and the page's request that waits for its turn. */
    let openedAt = Number.NEGATIVE_INFINITY;
    let openTimer: ReturnType<typeof setTimeout> | undefined;
    /** What the overlay believes: it was told `open`, and no `close` since. */
    let overlayOpen = false;
    /** `ready` came on this socket: from here on Tencil Cloud's messages are the overlay's. */
    let serving = false;
    /** Tencil Cloud served this page (`ready`) since Tencil was turned on. */
    let reached = false;
    let refusedOnce = false;
    /**
     * The images Tencil Cloud named in the threads it sent this page, since `ready` on
     * this socket. A page may ask for these and no other.
     */
    const offered = new Set<string>();

    /** The last press on the page that no comment went out on yet (`input`). */
    let pressedAt = Number.NEGATIVE_INFINITY;
    /** The last press on the page, whatever went out on it since. */
    let heardAt = Number.NEGATIVE_INFINITY;
    /** Beside a daemon (`side`): the overlay is the daemon's, and has a socket of its own. */
    let beside = false;
    /**
     * Beside a daemon, on a site that never used Tencil Cloud, and no socket was opened
     * yet: Tencil Cloud has not heard of this site, and does not until the user picks it.
     */
    let dormant = false;

    let view: SetupView | null = null;
    /** The overlay was told that setup is going on, since its socket last opened. */
    let told = false;

    /** The repository list as Tencil Cloud last sent it, to go back to. */
    let repositories: Extract<SetupView, { step: 'repository' }> | undefined;
    /** The branch list the user picked from, to go back to from the confirmation. */
    let branches: Branches | undefined;
    let install: InstallLink | undefined;
    let installOpened = false;
    /** The repositories as they were when the install link was opened: others are news. */
    let installFrom: string | undefined;
    /** How often the list is asked for again when GitHub had nothing new to say yet. */
    let installTries = 0;
    let installTimer: ReturnType<typeof setTimeout> | undefined;
    /** The last pick, for "Try again". */
    let lastPick: ClientMessage | undefined;
    /** A pick or a list was asked for: what Tencil Cloud says next is about that. */
    let awaiting = false;
    /** The user confirmed a link here: say so when it is made. */
    let picked = false;
    /** What this site is linked to. The picker is then a "Change", which can be called off. */
    let link: { repo: string; branch: string } | null = null;
    let login: string | undefined;
    let linkedTimer: ReturnType<typeof setTimeout> | undefined;

    const note = (): string | undefined => (host.page.loopback ? LOOPBACK_NOTE : undefined);

    /**
     * Shows `next` in the popup. While the site has no link, the overlay hears that
     * setup is going on: once per socket it knows of, never for which step, so a page
     * can't count its way to whether the user had to sign in.
     */
    function show(next: SetupView, waits = link === null): void {
        clearTimeout(linkedTimer);
        view = next;
        host.show(view, waits);
        if (!waits || told) return;
        told = true;
        host.down({ kind: 'setup', pending: true });
    }

    /** Setup is over, or was called off. */
    function finish(): void {
        clearTimeout(linkedTimer);
        if (told) host.down({ kind: 'setup', pending: false });
        told = false;
        view = null;
        host.show(null, false);
    }

    function toRunner(message: ClientMessage): boolean {
        if (!greeted || !wire) return false;
        wire.send(JSON.stringify(message));
        return true;
    }

    function drop(): void {
        generation++;
        wire?.close();
        wire = undefined;
        greeted = false;
        serving = false;
        awaiting = false;
        offered.clear();
    }

    /**
     * Opens a fresh socket. The one before it goes quietly, and so does this one when
     * the overlay believes it has a socket already (after a sign-in or a token that ran
     * out): what the page hears then says nothing about either.
     */
    async function open(): Promise<void> {
        clearTimeout(openTimer);
        openTimer = undefined;
        openedAt = Date.now();
        drop();
        const mine = generation;
        const config = (await host.ask({ type: 'cloud.config' }).catch(() => undefined)) as
            | { runnerUrl?: unknown }
            | undefined;
        if (mine !== generation) return;
        if (typeof config?.runnerUrl !== 'string') return closed(1006);
        const url = new URL('/ws', config.runnerUrl);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        wire = host.connect(url.href, {
            open() {
                if (mine !== generation) return;
                if (!overlayOpen) {
                    overlayOpen = true;
                    told = false;
                    host.down({ kind: 'open' });
                }
                void hello();
            },
            message(data) {
                if (mine === generation) fromRunner(data);
            },
            close(code) {
                if (mine !== generation) return;
                drop();
                if (code === TOKEN_REFUSED && !refusedOnce) {
                    // Tencil Cloud refused the token mid-session, whatever its expiry says:
                    // get a new one and come straight back, once.
                    refusedOnce = true;
                    void host
                        .ask({ type: 'cloud.token', force: true })
                        .catch(() => undefined)
                        .then(() => {
                            if (generation === mine + 1) void open();
                        });
                    return;
                }
                // Tencil Cloud keeps no socket for someone it doesn't know: one that was only
                // told to sign in is closed after a few seconds. Nothing is lost by it. The
                // sign-in is the popup's, and the socket that follows it is opened here.
                if (view?.step === 'sign-in') return;
                closed(code);
            },
        });
    }

    /** A page may ask for a socket, not for one after the other: early ones wait their turn. */
    function openForPage(): void {
        // The overlay made itself a new socket and waits for its `open`.
        overlayOpen = false;
        if (openTimer !== undefined) return;
        const wait = openedAt + OPEN_GAP_MS - Date.now();
        if (wait <= 0) return void open();
        openTimer = setTimeout(() => void open(), wait);
    }

    /** The socket is gone and nobody replaced it: the overlay retries on its own. */
    function closed(code: number): void {
        overlayOpen = false;
        host.down({ kind: 'close', code });
        // A working site that lost its socket: the overlay's toolbar says so.
        if (!view && reached) return;
        // What Tencil Cloud said before it closed stays up.
        if (view?.step === 'error') return;
        // For the popup, if it is open. Whether Tencil Cloud answers is the socket's to say.
        show({ step: 'error', text: UNREACHABLE, action: 'reconnect' }, false);
    }

    /**
     * Sent here, once per socket, as soon as it opens: never passed on, so a page's own
     * `build`, `root` or `token` never rides along, and a page can't say it twice.
     */
    async function hello(): Promise<void> {
        const mine = generation;
        const answer = (await host.ask({ type: 'cloud.token' }).catch(() => undefined)) as
            | { token?: unknown; unreachable?: unknown }
            | undefined;
        if (mine !== generation) return;
        // No answer about the token is not "signed out": asking to sign in would be wrong.
        if (!answer || answer.unreachable === true) {
            drop();
            return closed(1006);
        }
        const token = typeof answer.token === 'string' && answer.token ? answer.token : undefined;
        // Only from here on does anything else go out on this socket.
        greeted = true;
        toRunner({
            type: 'hello',
            protocol: 1,
            // Before the user is known, Tencil Cloud learns the site and nothing more of
            // the address: paths and queries can hold secrets.
            pageUrl: token ? host.page.href() : `${host.page.origin}/`,
            ...(token && { token }),
        });
    }

    function showRepositories(
        message: Pick<Unknown, 'choices' | 'install' | 'previous'>,
        text?: string,
    ): void {
        install = message.install;
        repositories = {
            step: 'repository',
            choices: Array.isArray(message.choices) ? message.choices : [],
            selected: message.previous?.repo ?? link?.repo,
            install: Boolean(install?.url),
            notice: text,
            note: note(),
        };
        show(repositories);
    }

    const listed = (): string =>
        (repositories?.choices ?? [])
            .map(choice => choice.root)
            .sort()
            .join('\n');

    function askRepositories(): void {
        // Not sent, as while a socket is being replaced: the next return asks again.
        if (!toRunner({ type: 'project.choices' })) return;
        installOpened = false;
        awaiting = true;
    }

    /**
     * A repository list came. After the install link, one that differs from the list before
     * it means GitHub is done: the service worker brings the user back to pick. The same
     * list right after the install is asked for again, a few times: GitHub can take a
     * moment to say what it was just given.
     */
    function afterInstall(): void {
        clearTimeout(installTimer);
        if (installFrom === undefined) return;
        if (listed() !== installFrom) {
            installFrom = undefined;
            installTries = 0;
            void host.ask({ type: 'cloud.installed' }).catch(() => {});
            return;
        }
        if (installTries <= 0) return;
        installTries--;
        installTimer = setTimeout(askRepositories, INSTALL_GAP_MS);
    }

    /** Something Tencil Cloud said about linking the site: the popup's, never the page's. */
    function refused(message: Failure): void {
        picked = false;
        const text = String(message.message);
        const back = Boolean(repositories);
        const code: SiteErrorCode | undefined = message.code;
        if (code === 'branch_not_found' && branches) {
            show({ ...branches, error: text });
        } else if (code === 'no_write_access' && repositories) {
            show({ ...repositories, notice: text });
        } else if (code === 'app_not_installed' && install?.url) {
            show({ step: 'error', text, action: 'install', back });
        } else if (code === 'github_unavailable' && lastPick) {
            show({ step: 'error', text, action: 'retry', back });
        } else {
            show({ step: 'error', text, back });
        }
    }

    /**
     * Signing in and picking are the popup's. True when `message` was about those, and
     * so isn't the overlay's to see.
     */
    function setUp(message: ServerMessage): boolean {
        switch (message.type) {
            case 'auth.required':
                link = null;
                login = undefined;
                picked = false;
                awaiting = false;
                show({ step: 'sign-in', text: message.reason });
                return true;
            case 'project.unknown':
                link = null;
                picked = false;
                awaiting = false;
                showRepositories(message, notice(message));
                afterInstall();
                return true;
            case 'project.choices':
                // A pick waits for its answer: this list was asked for before it (after
                // the install link), and would take the pick's own answer away.
                if (view?.step === 'repository' && view.busy !== undefined) return true;
                if (view?.step === 'confirm' && view.busy) return true;
                // On a linked site the picker is a change the user asked for. Not asked
                // for, or called off by closing the popup: nothing to show.
                if (link && !awaiting) return true;
                awaiting = false;
                showRepositories(message);
                afterInstall();
                return true;
            case 'branch.choices':
                if (link && !awaiting) return true;
                awaiting = false;
                branches = {
                    step: 'branch',
                    repo: message.repo,
                    branches: Array.isArray(message.branches) ? message.branches : [],
                    defaultBranch: message.defaultBranch,
                    selected: message.selected,
                    truncated: Boolean(message.truncated),
                };
                show(branches);
                return true;
            case 'error':
                // Before this page is served, with a code, or while a pick waits for its
                // answer, it is about linking the site, and can name a repository.
                if (serving && !message.code && !awaiting) return false;
                awaiting = false;
                refused(message);
                return true;
            default:
                return false;
        }
    }

    function fromRunner(data: string): void {
        let message: ServerMessage;
        try {
            message = JSON.parse(data) as ServerMessage;
        } catch {
            return;
        }
        if (typeof message?.type !== 'string' || setUp(message)) return;
        if (!FOR_THE_OVERLAY.has(message.type)) return;
        if (message.type === 'ready') serving = true;
        // Nothing but `ready` starts serving a page.
        if (!serving) return;
        if (message.type === 'image') {
            image(message, data);
            return;
        }
        if (message.type === 'ready') {
            offered.clear();
            for (const id of imageIds(message.threads)) offered.add(id);
        }
        if (message.type === 'thread.upsert') {
            for (const id of imageIds([message.thread])) offered.add(id);
        }
        host.down({ kind: 'message', data });
        if (message.type === 'ready') {
            reached = true;
            refusedOnce = false;
            awaiting = false;
            login = message.viewer?.login ?? message.viewer?.name;
            // The link itself follows right after (`site.linked`), and is worth a word.
            if (!picked && view?.step !== 'account') finish();
        }
        if (message.type === 'site.linked') {
            link = { repo: message.repo, branch: message.branch };
            installFrom = undefined;
            // Beside a daemon a site on this computer is said too: not to load Tencil Cloud
            // into it again, but so the next page there has its pins without a press.
            if (!host.page.loopback || beside) {
                void host.ask({ type: 'cloud.linked', origin: host.page.origin }).catch(() => {});
            }
            if (view?.step === 'account') {
                show({ ...view, ...link, login });
                return;
            }
            if (!picked) return;
            picked = false;
            if (told) host.down({ kind: 'setup', pending: false });
            told = false;
            show({ step: 'linked', ...link, note: note() }, false);
            linkedTimer = setTimeout(finish, LINKED_MS);
        }
    }

    /**
     * An image is read, it starts nothing, so it needs no click. It has to be one Tencil
     * Cloud named in a thread it sent this page: a page can't go through ids of its own,
     * and a Tencil Cloud from before images names none, so it never hears a question it
     * would answer with an error. Any other image is answered here, the way Tencil Cloud
     * answers for one it doesn't have, so the overlay stops waiting for it.
     */
    function askForImage(id: unknown): void {
        if (!serving || typeof id !== 'string' || !IMAGE_ID.test(id)) return;
        if (offered.has(id)) return void toRunner({ type: 'image.get', id });
        const missing: Image = { type: 'image', id };
        host.down({ kind: 'message', data: JSON.stringify(missing) });
    }

    /** An image for the overlay: as it came when it is a picture, else as one that is missing. */
    function image(message: Image, data: string): void {
        if (typeof message.id !== 'string' || !IMAGE_ID.test(message.id)) return;
        const missing: Image = { type: 'image', id: message.id };
        host.down({
            kind: 'message',
            data: isPicture(message.dataUrl) ? data : JSON.stringify(missing),
        });
    }

    function pick(message: ClientMessage, busy: SetupView): boolean {
        lastPick = message;
        if (!toRunner(message)) return false;
        awaiting = true;
        show(busy);
        return true;
    }

    /**
     * The overlay inserts a pin before Tencil Cloud answers: tell it this one never left,
     * and why (`text`). Only a page Tencil Cloud served since Tencil was turned on: any
     * other has no comment to send, and learns nothing from asking.
     */
    function refuseRun(message: { id?: unknown; threadId?: unknown }, text: string): void {
        const threadId = [message.id, message.threadId].find(
            (id): id is string => typeof id === 'string',
        );
        const error: Failure = {
            type: 'error',
            message: text,
            ...(threadId && { threadId }),
        };
        if (reached) host.down({ kind: 'message', data: JSON.stringify(error) });
    }

    /**
     * Whether a comment may go out: the user clicked or typed just now, as Chrome tells it,
     * or pressed something on the page in the last half minute. That press is then used
     * up: the longer wait is there for one slow comment, not for a stream behind it.
     */
    function pressed(): boolean {
        const recent = Date.now() - pressedAt < PRESS_MS;
        if (!recent && !host.page.active()) return false;
        pressedAt = Number.NEGATIVE_INFINITY;
        return true;
    }

    /**
     * Whether the first socket beside a daemon may open: the user pressed something on
     * this page just now, as the click on the overlay's switch is. Nothing is used up: the
     * comment that follows has its own press to spend. A low hurdle, like that one: a
     * script on the page can't press, but it can wait for a press and ask behind it.
     */
    function woken(): boolean {
        return Date.now() - heardAt < OPEN_PRESS_MS || host.page.active();
    }

    function reset(): void {
        drop();
        pressedAt = Number.NEGATIVE_INFINITY;
        heardAt = Number.NEGATIVE_INFINITY;
        clearTimeout(linkedTimer);
        clearTimeout(openTimer);
        openTimer = undefined;
        overlayOpen = false;
        view = null;
        told = false;
        reached = false;
        refusedOnce = false;
        link = null;
        login = undefined;
        picked = false;
        installOpened = false;
        installFrom = undefined;
        installTries = 0;
        clearTimeout(installTimer);
        install = undefined;
        repositories = undefined;
        branches = undefined;
        lastPick = undefined;
    }

    return {
        up(message) {
            if (off) return;
            switch (message?.kind) {
                case 'open':
                    // A page can forge this, so the overlay's word that the user picked
                    // Tencil Cloud is not enough: the press is heard here.
                    if (dormant) {
                        if (!woken()) return;
                        dormant = false;
                    }
                    openForPage();
                    return;
                case 'send': {
                    if (typeof message.data !== 'string') return;
                    let parsed: Record<string, unknown> | null;
                    try {
                        parsed = JSON.parse(message.data) as Record<string, unknown> | null;
                    } catch {
                        return;
                    }
                    const type = parsed?.type;
                    // A page's `hello` is not on the list either: the relay says its own.
                    if (!parsed || typeof type !== 'string' || !PASSED.has(type)) return;
                    if (STARTS_A_RUN.has(type)) {
                        if (!pressed()) return refuseRun(parsed, NO_GESTURE);
                        // The relay replaces its socket without a word to the overlay (a
                        // token that ran out), so a comment can come while none serves this
                        // page. It is not kept for later: the overlay hears that it never
                        // left, and the user sends it again.
                        if (!serving) return refuseRun(parsed, NOT_SENT);
                    }
                    if (type === 'image.get') return askForImage(parsed.id);
                    if (type === 'settings.update') {
                        // Standing instructions steer every later run, the honest ones
                        // too, so a page can't set them. Nor whether the project's pins
                        // may run on other machines: that is for whoever runs the agent.
                        const {
                            context: _context,
                            globalContext: _global,
                            otherMachines: _machines,
                            ...rest
                        } = parsed;
                        if (Object.keys(rest).length === 1) return;
                        parsed = rest;
                    }
                    // What was checked is what goes out, not the page's own text.
                    toRunner(parsed as ClientMessage);
                    return;
                }
                case 'window':
                    // The overlay's buttons are in the page's world: this could be forged.
                    // The service worker allows it now and then, and never a second window.
                    if (!host.page.active()) return;
                    if (!view && link) show({ step: 'account', ...link, login, note: note() });
                    if (view) void host.ask({ type: 'cloud.window' }).catch(() => {});
                    return;
                case 'change-link':
                    if (!link || !host.page.active()) return;
                    if (!toRunner({ type: 'project.choices' })) return;
                    awaiting = true;
                    show({ step: 'account', ...link, login, note: note() });
                    void host.ask({ type: 'cloud.window' }).catch(() => {});
                    return;
            }
        },

        act(action) {
            // Nothing was opened here yet: signing out elsewhere is no news for this page.
            if (off || dormant) return;
            // Whatever the user does in the popup: nothing is asked again behind it.
            if (action?.kind !== 'installed') {
                installTries = 0;
                clearTimeout(installTimer);
            }
            switch (action?.kind) {
                case 'sign-in':
                    if (view?.step !== 'sign-in' || view.state === 'waiting') return;
                    show({ ...view, state: 'waiting', error: undefined });
                    return;
                case 'signed-in':
                    if (action.ok === true) return void open();
                    if (view?.step === 'sign-in') {
                        show({ ...view, state: 'failed', error: action.error });
                    }
                    return;
                case 'signed-out':
                    // Nothing more goes out with the old token. The next socket, after a
                    // sign-in or when the overlay asks for one, says `hello` without it.
                    drop();
                    link = null;
                    login = undefined;
                    picked = false;
                    show({ step: 'sign-in', text: SIGNED_OUT });
                    return;
                case 'repository': {
                    if (view?.step !== 'repository' || view.busy !== undefined) return;
                    const root = action.root;
                    if (!view.choices.some(choice => choice.root === root)) return;
                    pick({ type: 'project.select', root }, { ...view, busy: root });
                    return;
                }
                case 'branch':
                    // Nothing is sent yet: the popup asks once more, naming the site.
                    if (view?.step !== 'branch') return;
                    if (typeof action.name !== 'string' || !action.name) return;
                    show({ step: 'confirm', repo: view.repo, branch: action.name, note: note() });
                    return;
                case 'confirm': {
                    if (view?.step !== 'confirm' || view.busy) return;
                    const { repo, branch } = view;
                    picked = pick({ type: 'branch.select', repo, branch }, { ...view, busy: true });
                    return;
                }
                case 'install':
                    if (!install?.url) return;
                    void host.ask({ type: 'cloud.open', url: install.url }).catch(() => {});
                    installOpened = true;
                    installFrom = listed();
                    show({ step: 'install' });
                    return;
                case 'refresh':
                    askRepositories();
                    return;
                case 'installed':
                    if (installFrom === undefined) return;
                    installTries = INSTALL_TRIES - 1;
                    askRepositories();
                    return;
                case 'change':
                    if (view?.step !== 'account') return;
                    if (toRunner({ type: 'project.choices' })) awaiting = true;
                    return;
                case 'back':
                    if (view?.step === 'confirm' && branches && !view.busy) return show(branches);
                    if (repositories) return show({ ...repositories, notice: undefined });
                    if (toRunner({ type: 'project.choices' })) awaiting = true;
                    return;
                case 'retry':
                    if (view?.step !== 'error') return;
                    if (view.action === 'reconnect') return void open();
                    if (view.action === 'retry' && lastPick && toRunner(lastPick)) {
                        awaiting = true;
                        // The link the user confirmed, asked for again: still theirs to hear of.
                        picked = lastPick.type === 'branch.select';
                    }
                    return;
                case 'open':
                    // A linked site: what it is linked to, where the link is changed
                    // and the user signs out. Anything else has its own view already.
                    if (!view && link) show({ step: 'account', ...link, login, note: note() });
                    return;
                case 'close':
                    // The sign-in can be asked for again when the popup comes back. Said
                    // like any other change: that window draws what was last shown.
                    if (view?.step === 'sign-in' && view.state === 'waiting') {
                        show({ ...view, state: undefined });
                    }
                    // A linked site keeps its link: closing the popup calls the change off.
                    if (!link) return;
                    awaiting = false;
                    if (view) finish();
                    return;
            }
        },

        input() {
            pressedAt = Date.now();
            heardAt = pressedAt;
        },

        visible() {
            // Signed in from another tab meanwhile, perhaps: the socket Tencil Cloud closed
            // while it waited for a sign-in is asked for again, and has a token to say then.
            if (view?.step === 'sign-in' && view.state !== 'waiting' && !wire) return void open();
            // Back from GitHub: the repository may be there now. Once, not on every return.
            if (installOpened) askRepositories();
        },

        close() {
            off = true;
            // An overlay that could not be taken off the page hears that its socket is gone:
            // it never looks connected while nothing it sends goes anywhere.
            const open = overlayOpen;
            reset();
            if (open) host.down({ kind: 'close', code: 1000 });
            host.show(null, false);
        },

        on() {
            off = false;
            beside = false;
            dormant = false;
        },

        side(known) {
            if (off) return;
            beside = true;
            dormant = known !== true;
        },
    };
}
