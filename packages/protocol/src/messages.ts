import { z } from 'zod';
import { Anchor, ElementContext, ImageAttachment } from './context.ts';
import {
    MessageImage,
    type ProviderMachine,
    type ProviderModel,
    type ProviderProject,
    type ProviderThreadSummary,
    type Thread,
} from './thread.ts';

export const PROTOCOL_VERSION = 1;

/**
 * The code a page was built from, set by Tencil Cloud builds (`TENCIL_CLOUD`).
 * Local pages have none: the daemon finds their project from the dev server.
 */
export const BuildInfo = z.object({
    /** Project key from the Tencil Cloud dashboard. */
    projectKey: z.string().min(1).max(64),
    /** `owner/name` on GitHub. */
    repo: z.string().min(3).max(200),
    branch: z.string().min(1).max(255),
    sha: z.string().min(7).max(64),
});
export type BuildInfo = z.infer<typeof BuildInfo>;

/** How the overlay signs in to Tencil Cloud: OAuth 2.1 authorization code with PKCE. */
export interface CloudSignIn {
    authorizeUrl: string;
    tokenUrl: string;
    clientId: string;
    /** A Tencil Cloud page that posts the code back to the overlay (`tencil:oauth`). */
    redirectUri: string;
    scope?: string;
}

/** Who is signed in to Tencil Cloud, and what they may do on this project. */
export interface Viewer {
    /** Their id at the host: what tells people apart, where it gives one. */
    id?: string;
    name: string;
    /** GitHub login. */
    login?: string;
    avatarUrl?: string;
    /** `read`: can see pins, not make or answer them (no write access to the repository). */
    access: 'write' | 'read';
}

/** Someone who can be mentioned in a pin's comments (`@handle`). */
export interface Member {
    /** What follows the `@`, e.g. the GitHub login. */
    handle: string;
    name: string;
    /** GitHub login. */
    login?: string;
    avatarUrl?: string;
}

/**
 * The daemon's own updates (local only; Tencil Cloud leaves it out). `latest`
 * is set when a newer Tencil is published. `state` walks through an update
 * started from the overlay: installing it, waiting for running threads,
 * restarting on it, or failed (the old version keeps running).
 */
export interface UpdateStatus {
    latest?: string;
    state: 'idle' | 'installing' | 'waiting' | 'restarting' | 'failed';
    /** `waiting`: how many threads are still running. */
    running?: number;
    /** `failed`: what went wrong. */
    error?: string;
}

/* ------------------------------- preferences ------------------------------- */

/** A key combination, matched by key position (`code`) so it works on any layout. */
export const Shortcut = z.object({
    code: z.string().min(1).max(32),
    /** What the layout prints for it, for labels. */
    key: z.string().min(1).max(32),
    alt: z.boolean(),
    ctrl: z.boolean(),
    meta: z.boolean(),
    shift: z.boolean(),
});
export type Shortcut = z.infer<typeof Shortcut>;

export const Shortcuts = z.object({
    comment: Shortcut.nullable(),
    ruler: Shortcut.nullable(),
    hidePins: Shortcut.nullable(),
    /** Never cleared: it's the only way back to a hidden dock. */
    hideDock: Shortcut,
    /** Held, not pressed. */
    measure: z.enum(['Alt', 'Control', 'Meta', 'Shift']).nullable(),
});
export type Shortcuts = z.infer<typeof Shortcuts>;

/**
 * The person's own overlay settings, the same in every project on the machine.
 * Saved by the local daemon; unset ones fall back to the overlay's defaults.
 */
export const Preferences = z.object({
    theme: z.enum(['dark', 'light', 'system']).optional(),
    shortcuts: Shortcuts.optional(),
});
export type Preferences = z.infer<typeof Preferences>;

/**
 * Where a new thread works: the checkout the page is served from, whose edits show on the
 * page straight away, or a new worktree of its own, so threads never edit the same files.
 */
export const Workspace = z.enum(['checkout', 'worktree']);
export type Workspace = z.infer<typeof Workspace>;

/* ----------------------------- overlay → bridge ----------------------------- */

/** The longest instructions a user can save to go with every pin. */
export const CONTEXT_MAX = 10_000;

/** Queued comments in pin order; `number` is the pin's number, which the agent refers to. */
const QueuedDrafts = z
    .array(z.object({ threadId: z.string(), number: z.number().int().positive() }))
    .min(1);

export const ClientMessage = z.discriminatedUnion('type', [
    z.object({
        type: z.literal('hello'),
        protocol: z.literal(PROTOCOL_VERSION),
        pageUrl: z.string(),
        /** Repository root the page's dev server runs in (Vite and Next integrations). */
        root: z.string().max(4096).optional(),
        build: BuildInfo.optional(),
        /** Tencil Cloud access token; the local daemon has no sign-in. */
        token: z.string().min(1).max(4096).optional(),
    }),
    z.object({
        type: z.literal('thread.create'),
        /** Client-generated id so the overlay can render the pin optimistically. */
        id: z.string().min(1).max(64),
        pageUrl: z.string(),
        prompt: z.string().min(1),
        anchor: Anchor,
        context: ElementContext,
        attachments: z.array(ImageAttachment).max(4).default([]),
        /** Continue this existing provider thread instead of starting a new one. */
        providerThreadId: z.string().optional(),
        /** Queue it for a batch (`drafts.send`) instead of sending it now. */
        draft: z.boolean().optional(),
        /** With `providerThreadId`: switch that thread to this model from this message on. */
        model: z.string().min(1).optional(),
    }),
    /** Rewrite a queued comment, and add images to the ones it has. */
    z.object({
        type: z.literal('thread.edit'),
        threadId: z.string(),
        prompt: z.string().min(1),
        attachments: z.array(ImageAttachment).max(4).optional(),
    }),
    /** Send queued comments to the agent together, as one new thread. */
    z.object({ type: z.literal('drafts.send'), drafts: QueuedDrafts }),
    /**
     * Clone the project onto the machine this pin couldn't start on (`Thread.missingProject`),
     * then start the pin there. The machine and the repository are the bridge's to know.
     */
    z.object({
        type: z.literal('project.clone'),
        threadId: z.string(),
        /** The new folder on that machine. */
        folder: z.string().trim().min(1).max(1024),
        /** For a queued comment: the batch to send once the project is there. */
        drafts: QueuedDrafts.optional(),
    }),
    /**
     * Start a pin whose agent never started again (`error`, no `provider.threadId`): the same
     * comment, element and images, with the provider, model and machine picked now. Only
     * where `ready.retry` is set.
     */
    z.object({ type: z.literal('thread.retry'), threadId: z.string() }),
    /** Track an existing provider thread without pinning it to an element. */
    z.object({
        type: z.literal('thread.open'),
        id: z.string().min(1).max(64),
        providerThreadId: z.string(),
        title: z.string().optional(),
    }),
    z.object({ type: z.literal('provider.threads') }),
    /**
     * The models new threads of the default provider can run on. With a pin
     * (`threadId`) or a thread of the default provider (`providerThreadId`):
     * the models that thread can switch to.
     */
    z.object({
        type: z.literal('provider.models'),
        threadId: z.string().optional(),
        providerThreadId: z.string().optional(),
    }),
    /** The machines new threads of the default provider can run on. */
    z.object({ type: z.literal('provider.machines') }),
    /**
     * List the projects this page could belong to, to switch. The local daemon lists
     * folders; Tencil Cloud, on a page without a build, lists repositories.
     */
    z.object({ type: z.literal('project.choices') }),
    /**
     * Attach this page to a project (answer to `project.unknown`, or a switch): a folder
     * on the local daemon, a repository (`owner/name`) on Tencil Cloud, which answers
     * with `branch.choices`.
     */
    z.object({ type: z.literal('project.select'), root: z.string().min(1) }),
    /** Tencil Cloud, on a page without a build: link this site to a branch of a repository. */
    z.object({
        type: z.literal('branch.select'),
        /** `owner/name` on GitHub. */
        repo: z.string().min(3).max(200),
        branch: z.string().min(1).max(255),
    }),
    /** Ask the provider to authorize (e.g. pair with a local T3 Code). */
    z.object({ type: z.literal('provider.pair') }),
    z.object({
        type: z.literal('thread.reply'),
        threadId: z.string(),
        text: z.string().min(1),
        attachments: z.array(ImageAttachment).max(4).default([]),
        /** With `@tencil`: the sender's own comment this takes the place of. */
        replaces: z.string().optional(),
    }),
    /** Rewrite a comment of the sender's own. A hand-off to the agent can't be: it has read it. */
    z.object({
        type: z.literal('comment.edit'),
        threadId: z.string(),
        commentId: z.string(),
        text: z.string().min(1),
    }),
    /** Delete a comment of the sender's own; a pin's only message takes the pin along. */
    z.object({
        type: z.literal('comment.delete'),
        threadId: z.string(),
        commentId: z.string(),
    }),
    z.object({ type: z.literal('thread.interrupt'), threadId: z.string() }),
    /** The bytes of an image a message refers to (`MessageImage`). */
    z.object({ type: z.literal('image.get'), id: MessageImage.shape.id }),
    z.object({ type: z.literal('thread.resolve'), threadId: z.string(), resolved: z.boolean() }),
    z.object({ type: z.literal('thread.delete'), threadId: z.string() }),
    /** Re-anchor a pin that was dragged somewhere else. */
    z.object({ type: z.literal('thread.move'), threadId: z.string(), anchor: Anchor }),
    /** Change the project's settings, e.g. the provider new pins go to. */
    z.object({
        type: z.literal('settings.update'),
        provider: z.string().min(1).optional(),
        batch: z.boolean().optional(),
        ruler: z.boolean().optional(),
        screenshot: z.boolean().optional(),
        otherMachines: z.boolean().optional(),
        /** Where new threads of the default provider work: the checkout, or a new worktree. */
        workspace: Workspace.optional(),
        /** Instructions for every pin of this project; empty clears them. */
        context: z.string().max(CONTEXT_MAX).optional(),
        /** Instructions for every pin of every project (where the host keeps them). */
        globalContext: z.string().max(CONTEXT_MAX).optional(),
    }),
    /** Run new threads of the default provider on this model; null goes back to its default. */
    z.object({ type: z.literal('model.select'), model: z.string().min(1).nullable() }),
    /** Run the rest of this pin's thread on another model, from its next message on. */
    z.object({ type: z.literal('thread.model'), threadId: z.string(), model: z.string().min(1) }),
    /** Run new threads of the default provider on this machine; null goes back to its default. */
    z.object({ type: z.literal('machine.select'), machine: z.string().min(1).nullable() }),
    /** Install the latest Tencil and restart the daemon on it (local daemon only). */
    z.object({ type: z.literal('update.start') }),
    /** Save some preferences on this machine (local daemon only); unnamed ones stay. */
    z.object({ type: z.literal('preferences.update'), preferences: Preferences }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;
export type ClientMessageInput = z.input<typeof ClientMessage>;

/* ----------------------------- bridge → overlay ----------------------------- */

export const ProviderInfo = z.object({
    id: z.string(),
    label: z.string(),
    state: z.enum(['connecting', 'ready', 'unauthorized', 'unavailable']),
    detail: z.string().optional(),
    /** Human label for where threads go, e.g. the T3 Code project name. */
    target: z.string().optional(),
    /** The overlay can fix `unauthorized` itself by sending `provider.pair`. */
    canPair: z.boolean().optional(),
    /**
     * New threads can start in a new worktree (`ProjectSettings.workspace`). Left out by a
     * provider that only works in the checkout; `available: false` says why it can't now.
     */
    worktree: z.object({ available: z.boolean(), detail: z.string().optional() }).optional(),
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;

/** A provider the project can send pins to. */
export const ProviderOption = z.object({ id: z.string(), label: z.string() });
export type ProviderOption = z.infer<typeof ProviderOption>;

/** Per-project settings, as the overlay shows them. */
export const ProjectSettings = z.object({
    /** Provider new pins go to; existing pins keep their own. */
    provider: z.string(),
    providers: z.array(ProviderOption),
    /** Model picked for the provider's new threads; unset means the provider's default. */
    model: z.string().optional(),
    /** Machine picked for the provider's new threads; unset means the provider's default. */
    machine: z.string().optional(),
    /** New comments are queued and sent together. */
    batch: z.boolean(),
    /** The toolbar offers the ruler: spacing while picking, distances with Alt. */
    ruler: z.boolean(),
    /**
     * The comment box offers to attach a screenshot of the element. Off unless the project
     * turns it on; older bridges leave it out, which is off too.
     */
    screenshot: z.boolean().optional(),
    /**
     * New threads can run on other machines the provider links to; off keeps them on this
     * one and leaves the picker out. Older bridges leave it out: treat that as on.
     */
    otherMachines: z.boolean().optional(),
    /**
     * Where new threads work, for a provider with `worktree`: the checkout the page is served
     * from, or a new worktree of their own. Unset (and older bridges) is the checkout.
     */
    workspace: Workspace.optional(),
    /** Instructions that go with every pin of this project; empty when there are none. */
    context: z.string(),
    /**
     * Instructions that go with every pin of every project. Left out where the
     * host has nowhere to keep them; the overlay then doesn't offer them.
     */
    globalContext: z.string().optional(),
});
export type ProjectSettings = z.infer<typeof ProjectSettings>;

/**
 * How the daemon matched the page to its project: an Ensemble thread's dev
 * server, the git root the Vite or Next plugin passed, the dev server listening
 * on the page's port, the Docker container publishing it, or a pick in the overlay.
 */
const DetectedVia = z.enum(['ensemble', 'plugin', 'port', 'docker']);

export const ProjectSource = z.object({
    via: z.enum([...DetectedVia.options, 'picked']),
    port: z.number().int().optional(),
    /** Picked over a project Tencil did detect: that one, to go back to. */
    detected: z
        .object({ root: z.string(), via: DetectedVia, port: z.number().int().optional() })
        .optional(),
});
export type ProjectSource = z.infer<typeof ProjectSource>;

/** Where to install the Tencil Cloud GitHub App, or add a repository to it. */
export interface InstallLink {
    url: string;
}

/**
 * Why Tencil Cloud refused something on a page without a build. `extension_disabled`
 * is fatal (the socket closes); `branch_not_found` answers `branch.select`;
 * `app_not_installed` and `no_write_access` answer `project.select` or `branch.select`;
 * `github_unavailable` means GitHub failed and it's worth trying again.
 */
export type SiteErrorCode =
    | 'extension_disabled'
    | 'branch_not_found'
    | 'app_not_installed'
    | 'no_write_access'
    | 'github_unavailable';

export type ServerMessage =
    | {
          type: 'ready';
          protocol: typeof PROTOCOL_VERSION;
          version: string;
          project: { name: string; root: string };
          /** The provider new pins go to. */
          provider: ProviderInfo;
          settings: ProjectSettings;
          threads: Thread[];
          /** Tencil Cloud only: who is signed in. */
          viewer?: Viewer;
          /**
           * Pins are conversations among people: messages are comments until one
           * mentions `@tencil`, which hands the pin to the agent. Off (absent) locally.
           */
          comments?: boolean;
          /** Who can be mentioned, when `comments` is on. */
          members?: Member[];
          /** Takes `thread.retry`. Older bridges leave it out: the overlay then doesn't offer it. */
          retry?: boolean;
          /**
           * Why the agent can't start for this viewer right now, in plain text that may hold a
           * web address. Left out when it can. `agent.unavailable` changes it later.
           */
          agentUnavailable?: string;
          /** Local daemon only: the latest version and any update in progress. */
          update?: UpdateStatus;
      }
    /** The update status changed: a check found a newer version, or an update moved on. */
    | { type: 'update'; update: UpdateStatus }
    /** The answer to `project.choices`. `install` is Tencil Cloud's, like `project.unknown`'s. */
    | {
          type: 'project.choices';
          choices: Array<{ root: string; title: string }>;
          install?: InstallLink;
      }
    /** Local daemon only: how this page's project was found, after it attaches. */
    | { type: 'project.source'; source: ProjectSource }
    /** Local daemon only: the saved preferences, on connect and whenever they change. */
    | { type: 'preferences'; preferences: Preferences }
    /** Tencil Cloud: sign in first (no token, or one it no longer accepts). */
    | { type: 'auth.required'; signIn: CloudSignIn; reason?: string }
    | { type: 'provider.status'; provider: ProviderInfo }
    /**
     * `ready.agentUnavailable` changed for this viewer; without a `reason` the agent can start
     * again. Only something to show: the bridge still decides when a message comes in.
     */
    | { type: 'agent.unavailable'; reason?: string }
    | { type: 'settings'; settings: ProjectSettings }
    /**
     * Local daemon: this site isn't allowed to connect yet. The developer can allow it
     * at `approveUrl`, a page the daemon serves; the socket closes right after.
     */
    | { type: 'origin.blocked'; origin: string; approveUrl: string }
    /**
     * The host couldn't tell which project this page belongs to; the user picks. On
     * Tencil Cloud, for a page without a build, the choices are the repositories the user
     * can write to and the GitHub App reaches: `root` and `title` are both `owner/name`.
     */
    | {
          type: 'project.unknown';
          pageUrl: string;
          choices: Array<{ root: string; title: string }>;
          /** What to do when there are no choices. */
          emptyHint?: string;
          /** Tencil Cloud: where to install the GitHub App or add a repository to it. */
          install?: InstallLink;
          /** Tencil Cloud: why the site isn't linked anymore, when it was before. */
          reason?: 'branch_gone' | 'repo_unavailable' | 'no_write_access';
          /** Tencil Cloud: the link that stopped working, to preselect. */
          previous?: { repo: string; branch: string };
      }
    /** Tencil Cloud, on a page without a build: the answer to `project.select`. */
    | {
          type: 'branch.choices';
          /** `owner/name` on GitHub. */
          repo: string;
          defaultBranch: string;
          /** Sorted by name, 100 at most. */
          branches: Array<{ name: string; protected: boolean }>;
          /** The repository has more than 100 branches; the user can type another one. */
          truncated: boolean;
          /** Preselected: the branch this user linked last on this repository, else the default. */
          selected: string;
      }
    /** Tencil Cloud, on a page without a build: sent right after every `ready`. */
    | { type: 'site.linked'; origin: string; repo: string; branch: string }
    | { type: 'thread.upsert'; thread: Thread }
    | { type: 'thread.removed'; threadId: string }
    /** The answer to `image.get`; no `dataUrl` when the bridge doesn't have it (any more). */
    | { type: 'image'; id: string; dataUrl?: string }
    | { type: 'provider.threads'; project: ProviderProject; threads: ProviderThreadSummary[] }
    | {
          type: 'provider.models';
          provider: string;
          /** Set when asked for a thread: the models it can switch to. */
          providerThreadId?: string;
          /** For new threads: the machine picked for them, whose models these are. */
          machine?: string;
          models: ProviderModel[];
          /** What new threads run on when no model is picked; for a thread, what it runs on. */
          defaultModel?: string;
      }
    | {
          type: 'provider.machines';
          provider: string;
          machines: ProviderMachine[];
          /** Where new threads run when no machine is picked. */
          defaultMachine?: string;
          /** The provider can pick the machine itself (`AUTO_MACHINE`). */
          auto?: boolean;
      }
    | { type: 'error'; message: string; threadId?: string; code?: SiteErrorCode };
