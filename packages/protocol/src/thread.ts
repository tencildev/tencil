import { z } from 'zod';
import { Anchor, ElementContext } from './context.ts';

/**
 * Provider-agnostic run state.
 * - `draft`: a comment queued in a batch, not sent to the agent yet
 * - `starting`: thread is being created on the provider
 * - `working`: the agent is producing a turn
 * - `waiting`: the agent needs approval/input inside the provider UI
 * - `idle`: last turn finished, ready for a follow-up
 * - `error`: last turn or the thread itself failed
 * - `discussion`: people commented, nobody handed it to the agent yet (no `provider.threadId`)
 */
export const ThreadStatus = z.enum([
    'draft',
    'starting',
    'working',
    'waiting',
    'idle',
    'error',
    'discussion',
]);
export type ThreadStatus = z.infer<typeof ThreadStatus>;

/**
 * - `user`: sent to the agent
 * - `assistant` / `system`: from the agent or the provider
 * - `comment`: among people on the pin (Tencil Cloud), never sent to the agent
 */
export const MessageRole = z.enum(['user', 'assistant', 'system', 'comment']);
export type MessageRole = z.infer<typeof MessageRole>;

/**
 * An image the agent took or looked at (a screenshot, an image file it read),
 * by reference: the bridge keeps the bytes, the overlay asks for them with `image.get`.
 */
export const MessageImage = z.object({
    /** Hash of the image, so the same one is stored once. */
    id: z.string().regex(/^[a-f0-9]{32}$/),
    mimeType: z.string(),
    name: z.string().optional(),
});
export type MessageImage = z.infer<typeof MessageImage>;

/** Who wrote a message, when the host knows (Tencil Cloud's signed-in viewer). */
export const MessageAuthor = z.object({
    /** The viewer's id at the host. */
    id: z.string().optional(),
    name: z.string(),
    /** GitHub login. */
    login: z.string().optional(),
    avatarUrl: z.string().optional(),
});
export type MessageAuthor = z.infer<typeof MessageAuthor>;

export const ThreadMessage = z.object({
    id: z.string(),
    role: MessageRole,
    /** Cumulative text; replaces the previous value on every update. */
    text: z.string(),
    /** Images the agent showed in this message, in order; may come with empty `text`. */
    images: z.array(MessageImage).optional(),
    streaming: z.boolean().default(false),
    createdAt: z.string(),
    author: MessageAuthor.optional(),
    /** Its author changed the text after sending it. */
    edited: z.boolean().optional(),
});
export type ThreadMessage = z.infer<typeof ThreadMessage>;

/**
 * Where a Tencil Cloud run's change is once the agent is done: Tencil Cloud
 * commits and pushes it, the host redeploys the preview. The local daemon
 * never sets it; there the dev server reloads.
 * - `queued`: waiting for earlier runs on the same branch
 * - `pushed`: committed and pushed (to the branch's pull request, or a new one);
 *   `detail` says why it isn't live yet, such as a host that never reports deploys
 * - `deploying` / `live` / `deploy-failed`: the preview of that commit
 * - `no-changes`: the agent changed nothing, so nothing was pushed
 * - `failed`: couldn't commit or push (e.g. a conflict); see `detail`
 */
export const DeliveryStatus = z.enum([
    'queued',
    'pushed',
    'deploying',
    'live',
    'deploy-failed',
    'no-changes',
    'failed',
]);
export type DeliveryStatus = z.infer<typeof DeliveryStatus>;

export const Delivery = z.object({
    status: DeliveryStatus,
    detail: z.string().optional(),
    /** Runs ahead of this one on the branch, while queued. */
    queuePosition: z.number().int().nonnegative().optional(),
    commit: z.object({ sha: z.string(), url: z.string() }).optional(),
    /** `opened`: Tencil Cloud opened it for this run (the branch had none). */
    pullRequest: z
        .object({ number: z.number().int(), url: z.string(), opened: z.boolean().default(false) })
        .optional(),
    /** The redeployed preview, once live. */
    previewUrl: z.string().optional(),
    /** Deploy logs, when the deploy failed. */
    logsUrl: z.string().optional(),
});
export type Delivery = z.infer<typeof Delivery>;

export const StepStatus = z.enum(['running', 'done', 'failed', 'skipped']);
export type StepStatus = z.infer<typeof StepStatus>;

/** What sort of tool call a step is, for its icon. */
export const StepKind = z.enum(['read', 'search', 'edit', 'command', 'web', 'agent', 'tool']);
export type StepKind = z.infer<typeof StepKind>;

/**
 * One thing a provider did during the current turn, for the overlay to show
 * under "Working…": Tencil Cloud starting a sandbox, cloning, installing, then
 * the agent's tool calls (nested under the agent step through `parentId`).
 */
export const ThreadStep = z.object({
    id: z.string(),
    label: z.string(),
    status: StepStatus,
    kind: StepKind.optional(),
    /** A second line: the command, a file, why it failed. */
    detail: z.string().optional(),
    parentId: z.string().optional(),
    startedAt: z.string(),
    endedAt: z.string().optional(),
});
export type ThreadStep = z.infer<typeof ThreadStep>;

/** Starts the `ThreadStep.id` of the bridge's own step: cloning the project (`project.clone`). */
export const CLONE_STEP = 'clone:';

/**
 * Starts the `ThreadMessage.id` of the bridge's own note (`system`) right after a message that
 * didn't reach the agent. The next message that does takes the notes away.
 */
export const UNSENT_NOTE = 'unsent:';

/** Whether the message at `index` is one to the agent that didn't reach it. */
export function isUnsent(
    messages: ReadonlyArray<Pick<ThreadMessage, 'id' | 'role'>>,
    index: number,
): boolean {
    return (
        messages[index]?.role === 'user' && messages[index + 1]?.id.startsWith(UNSENT_NOTE) === true
    );
}

/** Why a pin couldn't start: the machine it was meant for doesn't have the project yet. */
export const MissingProject = z.object({
    machine: z.object({ id: z.string(), label: z.string() }),
    /** The repository it lacks, e.g. `github.com/owner/name`. */
    repository: z.string(),
    /** Where the project could go there; the user can change it. */
    folder: z.string().optional(),
    /** Set while it's cloned for a queued comment: that goes back in the queue if it's cut short. */
    queued: z.boolean().optional(),
});
export type MissingProject = z.infer<typeof MissingProject>;

/** `Provider.createThread` throws this when `Provider.cloneProject` can fix it. */
export class MissingProjectError extends Error {
    readonly missing: MissingProject;

    constructor(message: string, missing: MissingProject) {
        super(message);
        this.name = 'MissingProjectError';
        this.missing = missing;
    }
}

/**
 * A conversation Tencil tracks, backed by one provider thread. Owned and
 * persisted by the bridge. Pinned threads sit on an element of a page;
 * threads opened from the provider's list have no anchor and live in the dock.
 * Several pins may continue the same provider thread.
 */
export const Thread = z.object({
    id: z.string(),
    title: z.string(),
    pageUrl: z.string().optional(),
    anchor: Anchor.optional(),
    context: ElementContext.optional(),
    status: ThreadStatus,
    statusDetail: z.string().optional(),
    /** It couldn't start for want of the project on its machine; `project.clone` puts it there. */
    missingProject: MissingProject.optional(),
    resolved: z.boolean().default(false),
    messages: z.array(ThreadMessage),
    provider: z.object({
        id: z.string(),
        threadId: z.string().optional(),
        /** Deep link into the provider UI, when it has one. */
        url: z.string().optional(),
        /** Started for these pins: archived once they're all resolved (`Provider.archive`). */
        archivable: z.boolean().optional(),
        /** The machine it runs on, when that isn't this one (e.g. a computer T3 Code links to). */
        machine: z.string().optional(),
    }),
    /** A model picked in Tencil for the rest of the thread (`ProviderModel.id`); sent with every follow-up. */
    model: z.string().optional(),
    /** Tencil Cloud only: the run's commit, pull request and preview. */
    delivery: Delivery.optional(),
    /** What the provider did during the latest turn, when it reports steps. */
    steps: z.array(ThreadStep).optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
});
export type Thread = z.infer<typeof Thread>;

/** A thread as listed by the provider (e.g. every T3 Code thread in the project). */
export const ProviderThreadSummary = z.object({
    id: z.string(),
    title: z.string(),
    status: z.enum(['working', 'waiting', 'idle', 'error']),
    updatedAt: z.string(),
    url: z.string().optional(),
    branch: z.string().optional(),
    pullRequest: z.object({ number: z.number(), url: z.string() }).optional(),
    /** Work still running after the turn settled (subagents, watch loops). */
    background: z.enum(['working', 'monitoring']).optional(),
    /** Agent driver, e.g. `codex` or `claudeAgent`, for the provider icon. */
    agent: z.string().optional(),
});
export type ProviderThreadSummary = z.infer<typeof ProviderThreadSummary>;

/** A model a provider can start threads on, e.g. T3 Code's Claude Opus. */
export const ProviderModel = z.object({
    /** Opaque to the overlay; the provider parses it back. */
    id: z.string(),
    label: z.string(),
    /** The agent it belongs to, e.g. "Claude" or "Codex". */
    group: z.string(),
    /** Agent kind for its icon (`codex`, `claudeAgent`). */
    agent: z.string().optional(),
});
export type ProviderModel = z.infer<typeof ProviderModel>;

/**
 * `CreateThreadInput.machine` that lets the provider pick the machine for each new thread,
 * e.g. T3 Code's Auto balance: by spare room and the user's weights, leaving out machines
 * where an agent already works in the repository.
 */
export const AUTO_MACHINE = 'auto';

/** A machine a provider can start threads on, e.g. a computer T3 Code links to. */
export const ProviderMachine = z.object({
    /** Opaque to the overlay; the provider parses it back. */
    id: z.string(),
    label: z.string(),
    /** Answers right now; threads can't start on a machine that doesn't. */
    reachable: z.boolean(),
    /** Why it can't be used, e.g. an expired link. */
    detail: z.string().optional(),
});
export type ProviderMachine = z.infer<typeof ProviderMachine>;

/** How the provider presents the project the threads belong to. */
export const ProviderProject = z.object({
    name: z.string(),
    /** Absolute URL of the project's favicon, if it has one. */
    iconUrl: z.string().optional(),
    emoji: z.string().optional(),
});
export type ProviderProject = z.infer<typeof ProviderProject>;
