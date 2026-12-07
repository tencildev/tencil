import type { RelayDown, RelayUp, SetupStep } from '@tencildev/overlay/relay';
import { LOOPBACK_NOTE } from '@tencildev/overlay/relay';
import type { ClientMessage, InstallLink, ServerMessage, SiteErrorCode } from '@tencildev/protocol';

/**
 * The relay: what stands between the overlay, in a page without a daemon, and Tencil
 * Cloud. It runs in the extension's own world of that page, holds the socket, adds the
 * token to `hello`, and handles signing in and picking the repository and branch in its
 * panel. The page can read and forge everything the overlay posts, so nothing the page
 * must not know goes down (the token, the user's repositories and branches), and only
 * messages a page may send go up.
 *
 * Plain logic: the socket, the service worker, the page and the panel come in as `host`.
 */

/** A page may send these on to Tencil Cloud. Picking a repository or a branch is the panel's. */
const PASSED: ReadonlySet<string> = new Set<ClientMessage['type']>([
    'thread.create',
    'thread.edit',
    'drafts.send',
    'thread.open',
    'thread.reply',
    'thread.interrupt',
    'thread.resolve',
    'thread.delete',
    'thread.move',
    'provider.threads',
    'provider.models',
    'settings.update',
    'model.select',
]);

const SITE_ERRORS: ReadonlySet<string> = new Set<SiteErrorCode>([
    'extension_disabled',
    'branch_not_found',
    'app_not_installed',
    'no_write_access',
    'github_unavailable',
]);

/** Tencil Cloud closes with this when the token ran out or was refused during a session. */
const TOKEN_REFUSED = 4401;
const LINKED_MS = 4000;

export const UNREACHABLE = "Can't reach Tencil Cloud from this page.";

/** What the panel shows. Titles and button labels are the panel's; the rest is decided here. */
export type PanelView =
    | { step: 'sign-in'; text?: string; state?: 'waiting' | 'failed' }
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
          busy?: string;
      }
    | {
          step: 'error';
          text: string;
          /** `retry` repeats the last pick, `reconnect` opens a new socket. */
          action?: 'install' | 'retry' | 'reconnect';
          /** Offers the repository list again. */
          back?: boolean;
      }
    | { step: 'linked'; text: string; note?: string };

/** What the user did in the panel. The panel only reports clicks the browser vouches for. */
export type PanelAction =
    | { kind: 'sign-in' }
    | { kind: 'repository'; root: string }
    | { kind: 'branch'; name: string }
    | { kind: 'install' }
    | { kind: 'refresh' }
    | { kind: 'back' }
    | { kind: 'retry' }
    | { kind: 'close' };

/** What the relay asks the service worker. An answer that never comes is `undefined`. */
export type CloudRequest =
    | { type: 'cloud.config' }
    | { type: 'cloud.token' }
    | { type: 'cloud.sign-in' }
    | { type: 'cloud.sign-out' }
    | { type: 'cloud.open'; url: string }
    | { type: 'cloud.linked'; origin: string };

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
    /** Draws the panel, or (null) takes it away. */
    panel(view: PanelView | null): void;
    page: { href(): string; origin: string; host: string; loopback: boolean };
}

export interface Relay {
    /** A message from the page. Anything may be in it. */
    up(message: RelayUp): void;
    act(action: PanelAction): void;
    /** The tab is in view again. */
    visible(): void;
}

type Unknown = Extract<ServerMessage, { type: 'project.unknown' }>;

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

export function createRelay(host: RelayHost): Relay {
    let wire: Wire | undefined;
    /** Goes up with every socket we open or drop, so a replaced one is never heard again. */
    let generation = 0;
    let live = false;
    /** Tencil Cloud served this page (`ready`) since Tencil was turned on. */
    let reached = false;
    let refusedOnce = false;

    let view: PanelView | null = null;
    let step: SetupStep | null = null;
    /** The user closed the panel: it stays away until they ask for it. */
    let dismissed = false;

    /** The repository list as Tencil Cloud last sent it, to go back to. */
    let repositories: Extract<PanelView, { step: 'repository' }> | undefined;
    let install: InstallLink | undefined;
    let installOpened = false;
    /** The last pick, for "Try again". */
    let lastPick: ClientMessage | undefined;
    /** The user picked a branch here: say so when the link is made. */
    let picked = false;
    /** What this site is linked to. The picker is then a "Change", which can be called off. */
    let link: { repo: string; branch: string } | null = null;
    let linkedTimer: ReturnType<typeof setTimeout> | undefined;

    function draw(): void {
        host.panel(dismissed ? null : view);
    }

    /** Shows `next` in the panel, and tells the overlay which step waits for the user. */
    function show(next: PanelView, setup: SetupStep): void {
        clearTimeout(linkedTimer);
        view = next;
        step = setup;
        draw();
        // Every time, also for the same step: after a reconnect the overlay waits for it.
        host.down({ kind: 'setup', step });
    }

    /** Setup is over, or was called off. */
    function finish(): void {
        if (step) host.down({ kind: 'setup', step: null });
        step = null;
        view = null;
        draw();
    }

    function toRunner(message: ClientMessage): boolean {
        if (!live || !wire) return false;
        wire.send(JSON.stringify(message));
        return true;
    }

    function drop(): void {
        generation++;
        wire?.close();
        wire = undefined;
        live = false;
    }

    /** Opens a fresh socket. The one before it goes quietly: the overlay only hears `open`. */
    async function open(): Promise<void> {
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
                live = true;
                host.down({ kind: 'open' });
            },
            message(data) {
                if (mine === generation) fromRunner(data);
            },
            close(code) {
                if (mine !== generation) return;
                drop();
                if (code === TOKEN_REFUSED && !refusedOnce) {
                    // The token ran out mid-session: get a new one and come straight back.
                    refusedOnce = true;
                    void host
                        .ask({ type: 'cloud.token' })
                        .catch(() => undefined)
                        .then(() => {
                            if (generation === mine + 1) void open();
                        });
                    return;
                }
                closed(code);
            },
        });
    }

    /** The socket is gone and nobody replaced it: the overlay retries on its own. */
    function closed(code: number): void {
        host.down({ kind: 'close', code });
        // A working site that lost its socket: the overlay's toolbar says so.
        if (!step && reached) return;
        // What Tencil Cloud said before it closed stays up.
        if (view?.step === 'error') return;
        show({ step: 'error', text: UNREACHABLE, action: 'reconnect' }, 'error');
    }

    async function hello(): Promise<void> {
        const mine = generation;
        const answer = (await host.ask({ type: 'cloud.token' }).catch(() => undefined)) as
            | { token?: unknown }
            | undefined;
        if (mine !== generation) return;
        const token = typeof answer?.token === 'string' && answer.token ? answer.token : undefined;
        // Built here, not passed on: a page's own `build`, `root` or `token` never rides along.
        toRunner({
            type: 'hello',
            protocol: 1,
            pageUrl: host.page.href(),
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
            note: host.page.loopback ? LOOPBACK_NOTE : undefined,
        };
        show(repositories, 'repository');
    }

    function siteError(code: SiteErrorCode, text: string): void {
        picked = false;
        const back = Boolean(repositories);
        if (code === 'branch_not_found' && view?.step === 'branch') {
            show({ ...view, error: text, busy: undefined }, 'branch');
        } else if (code === 'no_write_access' && repositories) {
            show({ ...repositories, notice: text }, 'repository');
        } else if (code === 'app_not_installed' && install?.url) {
            show({ step: 'error', text, action: 'install', back }, 'error');
        } else if (code === 'github_unavailable' && lastPick) {
            show({ step: 'error', text, action: 'retry', back }, 'error');
        } else {
            show({ step: 'error', text, back }, 'error');
        }
    }

    /**
     * Signing in and picking are the panel's: the page only hears that a step waits.
     * True when `message` was one of those, and so isn't the overlay's to see.
     */
    function setUp(message: ServerMessage): boolean {
        switch (message.type) {
            case 'auth.required':
                link = null;
                picked = false;
                show({ step: 'sign-in', text: message.reason }, 'sign-in');
                return true;
            case 'project.unknown':
                link = null;
                picked = false;
                showRepositories(message, notice(message));
                return true;
            case 'project.choices':
                showRepositories(message);
                return true;
            case 'branch.choices':
                show(
                    {
                        step: 'branch',
                        repo: message.repo,
                        branches: Array.isArray(message.branches) ? message.branches : [],
                        defaultBranch: message.defaultBranch,
                        selected: message.selected,
                        truncated: Boolean(message.truncated),
                    },
                    'branch',
                );
                return true;
            case 'error':
                // About linking the site, so it can name a repository that is none of the page's business.
                if (!message.code || !SITE_ERRORS.has(message.code)) return false;
                siteError(message.code, String(message.message));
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
        host.down({ kind: 'message', data });
        if (message.type === 'ready') {
            reached = true;
            refusedOnce = false;
            // The link itself follows right after (`site.linked`), and is worth a word.
            if (!picked) finish();
        }
        if (message.type === 'site.linked') {
            link = { repo: message.repo, branch: message.branch };
            if (!host.page.loopback) {
                void host.ask({ type: 'cloud.linked', origin: host.page.origin }).catch(() => {});
            }
            if (!picked) return;
            picked = false;
            if (step) host.down({ kind: 'setup', step: null });
            step = null;
            dismissed = false;
            view = {
                step: 'linked',
                text: `Linked ${host.page.host} to ${message.repo} on ${message.branch}. Changes arrive as pull requests.`,
                note: host.page.loopback ? LOOPBACK_NOTE : undefined,
            };
            draw();
            clearTimeout(linkedTimer);
            linkedTimer = setTimeout(finish, LINKED_MS);
        }
    }

    function pick(message: ClientMessage, busy: PanelView): void {
        lastPick = message;
        if (!toRunner(message)) return;
        view = busy;
        draw();
    }

    return {
        up(message) {
            switch (message?.kind) {
                case 'open':
                    void open();
                    return;
                case 'send': {
                    if (typeof message.data !== 'string') return;
                    let parsed: { type?: unknown } | null;
                    try {
                        parsed = JSON.parse(message.data) as { type?: unknown } | null;
                    } catch {
                        return;
                    }
                    if (parsed?.type === 'hello') return void hello();
                    if (typeof parsed?.type !== 'string' || !PASSED.has(parsed.type)) return;
                    // What was checked is what goes out, not the page's own text.
                    toRunner(parsed as ClientMessage);
                    return;
                }
                case 'close':
                    // Tencil was turned off. Turning it on again posts `open`.
                    drop();
                    clearTimeout(linkedTimer);
                    view = null;
                    step = null;
                    dismissed = false;
                    reached = false;
                    refusedOnce = false;
                    link = null;
                    picked = false;
                    installOpened = false;
                    repositories = undefined;
                    lastPick = undefined;
                    host.panel(null);
                    return;
                case 'panel':
                    dismissed = false;
                    draw();
                    return;
                case 'change-link':
                    dismissed = false;
                    toRunner({ type: 'project.choices' });
                    return;
                case 'sign-out':
                    void host
                        .ask({ type: 'cloud.sign-out' })
                        .catch(() => undefined)
                        .then(() => {
                            dismissed = false;
                            link = null;
                            // The new `hello` has no token, so Tencil Cloud asks to sign in.
                            void open();
                        });
                    return;
            }
        },

        act(action) {
            switch (action.kind) {
                case 'sign-in': {
                    if (view?.step !== 'sign-in' || view.state === 'waiting') return;
                    const asked = view;
                    view = { ...asked, state: 'waiting' };
                    draw();
                    void host
                        .ask({ type: 'cloud.sign-in' })
                        .catch(() => undefined)
                        .then(answer => {
                            if ((answer as { ok?: unknown } | undefined)?.ok === true) {
                                return void open();
                            }
                            if (view?.step !== 'sign-in') return;
                            view = { ...asked, state: 'failed' };
                            draw();
                        });
                    return;
                }
                case 'repository': {
                    if (view?.step !== 'repository') return;
                    if (!view.choices.some(choice => choice.root === action.root)) return;
                    pick(
                        { type: 'project.select', root: action.root },
                        { ...view, busy: action.root },
                    );
                    return;
                }
                case 'branch': {
                    if (view?.step !== 'branch' || !action.name) return;
                    picked = true;
                    pick(
                        { type: 'branch.select', repo: view.repo, branch: action.name },
                        { ...view, error: undefined, busy: action.name },
                    );
                    return;
                }
                case 'install':
                    if (!install?.url) return;
                    void host.ask({ type: 'cloud.open', url: install.url }).catch(() => {});
                    installOpened = true;
                    view = { step: 'install' };
                    draw();
                    return;
                case 'refresh':
                    installOpened = false;
                    toRunner({ type: 'project.choices' });
                    return;
                case 'back':
                    if (repositories)
                        return show({ ...repositories, notice: undefined }, 'repository');
                    toRunner({ type: 'project.choices' });
                    return;
                case 'retry':
                    if (view?.step !== 'error') return;
                    if (view.action === 'reconnect') return void open();
                    if (view.action === 'retry' && lastPick) toRunner(lastPick);
                    return;
                case 'close':
                    // A linked site keeps its link: closing the picker calls the change off.
                    if (link) return finish();
                    dismissed = true;
                    draw();
                    return;
            }
        },

        visible() {
            // Back from GitHub: the repository may be there now. Once, not on every return.
            if (!installOpened) return;
            installOpened = false;
            toRunner({ type: 'project.choices' });
        },
    };
}
