import type { ImageAttachment } from './context.ts';
import type { ProviderInfo, Workspace } from './messages.ts';
import type {
    Delivery,
    MessageRole,
    ProviderMachine,
    ProviderModel,
    ProviderProject,
    ProviderThreadSummary,
    ThreadStatus,
    ThreadStep,
} from './thread.ts';

/**
 * A provider is the agent backend a pin is delegated to (T3 Code, Claude Code,
 * …). The bridge owns pins and talks to exactly one provider per process; the
 * provider owns the conversation.
 *
 * Providers only ever see plain text + images: the bridge renders element
 * context into the prompt so every provider gets identical input.
 */
export interface Provider {
    readonly id: string;
    readonly label: string;

    /** Connect/authenticate. Must not throw; report problems through `info()`. */
    start(): Promise<void>;
    info(): ProviderInfo;
    onInfoChange(listener: (info: ProviderInfo) => void): () => void;

    /** Authorize against the provider (e.g. pair with T3 Code). Optional. */
    pair?(): Promise<void>;
    /** Threads that already exist for this project, newest first. */
    listThreads(): Promise<{ project: ProviderProject; threads: ProviderThreadSummary[] }>;
    /**
     * Models new threads can run on, and the one they use by default. Optional. With
     * `machine` (a `ProviderMachine.id`): the models of new threads on that machine. `picked`
     * is the saved pick (a `ProviderModel.id`): a provider that leaves models off its list
     * adds that one when it would run, so the overlay can show it.
     */
    listModels?(machine?: string, picked?: string): Promise<ProviderModels>;
    /**
     * Models an existing thread can switch to, with `defaultModel` the one it runs
     * on now. Only providers that can change a thread's model mid-way have it.
     */
    threadModels?(providerThreadId: string): Promise<ProviderModels>;
    /** Machines new threads can run on, and the one they use by default. Optional. */
    listMachines?(): Promise<ProviderMachines>;
    /**
     * Put the project on a machine that lacks it (`MissingProjectError`), so threads can start
     * there. Resolves at once when it's there by now. Optional.
     */
    cloneProject?(input: CloneProjectInput): Promise<void>;
    /** Deep link into the provider UI for a thread, when it has one. */
    threadUrl(providerThreadId: string): string | undefined;
    createThread(input: CreateThreadInput): Promise<CreatedThread>;
    /**
     * Rejects when the message didn't get there; the bridge says so on the pin. A turn that is
     * running goes on, so don't report an error for that one.
     */
    sendMessage(input: SendMessageInput): Promise<void>;
    interrupt(providerThreadId: string): Promise<void>;
    /** Archive a thread `createThread` marked `archivable`, once its pins are resolved. Optional. */
    archive?(providerThreadId: string): Promise<void>;
    /** Bring an archived thread back, for a pin reopened or replied to. */
    reopen?(providerThreadId: string): Promise<void>;

    /**
     * Stream updates for a thread. Called right after `createThread` and again
     * for every persisted thread when the bridge restarts. The provider should
     * replay current state first, then live updates.
     */
    watch(providerThreadId: string, sink: ThreadSink): () => void;

    dispose(): Promise<void>;
}

export interface CreateThreadInput {
    title: string;
    text: string;
    attachments: ImageAttachment[];
    /** A `ProviderModel.id` the user picked; the provider's default when absent or unknown. */
    model?: string;
    /**
     * A `ProviderMachine.id` the user picked; the provider's default when absent. One that
     * can't be reached fails, so a thread never runs on a machine the user didn't pick.
     * `AUTO_MACHINE` lets the provider pick, where `ProviderMachines.auto` says it can.
     */
    machine?: string;
    /**
     * `worktree` only for a provider whose `info().worktree` is available: start the thread
     * in a new worktree. The checkout when absent.
     */
    workspace?: Workspace;
}

export interface CloneProjectInput {
    /** A `ProviderMachine.id`. */
    machine: string;
    /** The new folder on that machine, as the user gave it. */
    folder: string;
}

export interface ProviderModels {
    models: ProviderModel[];
    /** `ProviderModel.id` new threads use when none is picked. */
    defaultModel?: string;
}

export interface ProviderMachines {
    machines: ProviderMachine[];
    /** `ProviderMachine.id` new threads use when none is picked. */
    defaultMachine?: string;
    /** The provider can pick the machine itself (`AUTO_MACHINE`). */
    auto?: boolean;
}

export interface CreatedThread {
    providerThreadId: string;
    url?: string;
    /** The provider started this thread for the pin alone, so resolving the pin may archive it. */
    archivable?: boolean;
    /** The machine's name, when the thread runs on another one than this. */
    machine?: string;
}

export interface SendMessageInput {
    providerThreadId: string;
    text: string;
    attachments: ImageAttachment[];
    /** A `ProviderModel.id` from `threadModels`: this turn and the next ones run on it. */
    model?: string;
}

export interface ProviderMessage {
    id: string;
    role: MessageRole;
    text: string;
    streaming: boolean;
    createdAt: string;
    /**
     * Images the agent took or read while it worked (a tool's screenshot), sent
     * whole with every update of the message. A message may carry only images.
     */
    images?: ProviderImage[];
}

/** An image as the agent produced it. See `agentImage` for the types the overlay shows. */
export interface ProviderImage {
    /** `data:image/png;base64,…` */
    dataUrl: string;
    name?: string;
}

export interface ThreadSink {
    /** Upsert by `id`; `text` is cumulative. */
    message(message: ProviderMessage): void;
    status(
        status: Exclude<ThreadStatus, 'starting' | 'draft' | 'discussion'>,
        detail?: string,
    ): void;
    /** Provider no longer has this thread (deleted/archived on its side). */
    gone(): void;
    /** Tencil Cloud: where the run's commit is (pushed, deploying, live, …). */
    delivery?(delivery: Delivery): void;
    /** A step of the current turn (sandbox, clone, a tool call…); upsert by `id`. */
    step?(step: ThreadStep): void;
}
