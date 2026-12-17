import type {
    ImageAttachment,
    ProviderMessage,
    ThreadStatus,
    ThreadStep,
} from '@tencildev/protocol';
import type { RpcSocket } from '../rpc-socket.ts';

export type RuntimeMode = 'approval-required' | 'auto-accept-edits' | 'auto' | 'full-access';

export interface ModelSelection {
    instanceId: string;
    model: string;
    /** Per-model options such as reasoning effort, passed through as T3 Code stored them. */
    options?: unknown;
}

export interface TrackerUpdate {
    messages: ProviderMessage[];
    /**
     * Finished tool calls whose output T3 Code left off the stream; images in it
     * show once read with `orchestration.getTurnItem` (V2 only).
     */
    toolItems?: Array<{ id: string; createdAt: string }>;
    status?: {
        status: Exclude<ThreadStatus, 'starting' | 'draft' | 'discussion'>;
        detail?: string;
    };
    /** Tool calls of the latest turn that started or changed (V2 only). */
    steps?: ThreadStep[];
    gone?: boolean;
}

/** Folds one protocol's thread stream into Tencil messages + status. */
export interface ThreadTracker {
    apply(item: unknown): TrackerUpdate;
    status(): {
        status: Exclude<ThreadStatus, 'starting' | 'draft' | 'discussion'>;
        detail?: string;
    };
    /** What an interrupt should target (run id in V2, turn id in V1). */
    activeTurnId(): string | undefined;
}

/**
 * Where a new thread works (V2's `workspaceStrategy`): the project's checkout, or a new
 * worktree T3 Code makes from `baseRef`, with a branch of its own.
 */
export type WorkspaceStrategy =
    | { type: 'root' }
    | { type: 'worktree'; baseRef: string; startFromOrigin: false };

export interface StartThreadInput {
    threadId: string;
    projectId: string;
    title: string;
    text: string;
    attachments: ImageAttachment[];
    modelSelection: ModelSelection;
    runtimeMode: RuntimeMode;
    interactionMode: 'default' | 'plan';
    workspace: WorkspaceStrategy;
}

export interface SendInput {
    threadId: string;
    text: string;
    attachments: ImageAttachment[];
    /** Switch the thread to this model from this turn on. */
    modelSelection?: ModelSelection;
    busy: boolean;
    runtimeMode: RuntimeMode;
    interactionMode: 'default' | 'plan';
}

/**
 * T3 Code has two orchestration protocols on the wire:
 * - V1: every released build so far (`thread.turn.start`, `thread.message-sent`)
 * - V2: newer builds advertising `orchestrationProtocolVersion: 2`
 *   (`orchestration.launchThread`, runs, turn items)
 */
export interface ProtocolAdapter {
    readonly version: 1 | 2;
    /** A thread can move to another agent (Codex → Claude), not just another model of its own. */
    readonly switchesAgents: boolean;
    /** A new thread can start in a new worktree. */
    readonly worktrees: boolean;
    createProject(
        socket: RpcSocket,
        input: { projectId: string; title: string; workspaceRoot: string },
    ): Promise<void>;
    startThread(socket: RpcSocket, input: StartThreadInput): Promise<void>;
    sendMessage(socket: RpcSocket, input: SendInput): Promise<void>;
    interrupt(socket: RpcSocket, threadId: string, turnId: string): Promise<void>;
    createTracker(): ThreadTracker;
}

export function decodedSize(dataUrl: string): number {
    return Buffer.from(dataUrl.split(',', 2)[1] ?? '', 'base64').byteLength;
}
