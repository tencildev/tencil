import {
    type CloneProjectInput,
    type CreateThreadInput,
    type MissingProject,
    MissingProjectError,
    type Provider,
    type ProviderInfo,
    type ProviderModels,
    type ProviderProject,
    type ProviderThreadSummary,
    type SendMessageInput,
    type ThreadSink,
} from '@tencildev/protocol';

export interface FakeAgentProviderOptions {
    id?: string;
    label?: string;
    /** The project `listThreads` reports; named after the label by default. */
    project?: ProviderProject;
    /** Threads `listThreads` reports for the project. */
    threads?: ProviderThreadSummary[];
    /** Deep links into the provider; none by default. */
    threadUrl?: (providerThreadId: string) => string | undefined;
    /** Mark every thread it starts `archivable`, as a provider that starts one per pin. */
    archivable?: boolean;
    /** Leave out `threadModels`, as a provider that can't change a thread's model. */
    fixedModels?: boolean;
    /** Say new threads can (or now can't) start in a new worktree; left out by default. */
    worktree?: ProviderInfo['worktree'];
}

/**
 * A `Provider` (the agent behind pins) that answers instantly and records
 * every call. Push updates into a watched thread through `sinks`.
 */
export class FakeAgentProvider implements Provider {
    readonly id: string;
    readonly label: string;
    started = 0;
    /** Every `createThread` input, in order. */
    readonly created: CreateThreadInput[] = [];
    /** Every `sendMessage` input, in order. */
    readonly sent: SendMessageInput[] = [];
    readonly interrupted: string[] = [];
    readonly archived: string[] = [];
    readonly reopened: string[] = [];
    /** The sink of each watched provider thread. */
    readonly sinks = new Map<string, ThreadSink>();
    watchCount = 0;
    /** Make `createThread` throw, as if the agent were offline. */
    failCreate = false;
    /** Make `sendMessage` throw, as if the agent refused the message. */
    failSend = false;
    /** The machine new threads report running on, as a provider does for another machine. */
    machine: string | undefined;
    /** A machine that lacks the project: threads can't start there until `cloneProject` ran. */
    missingProject: MissingProject | undefined;
    /** Every `cloneProject` input, in order. */
    readonly clones: CloneProjectInput[] = [];
    /** Runs inside `cloneProject`: hold it back, or throw to make it fail. */
    onClone?: () => Promise<void> | void;
    readonly #options: FakeAgentProviderOptions;

    constructor(options: FakeAgentProviderOptions = {}) {
        this.#options = options;
        this.id = options.id ?? 'fake';
        this.label = options.label ?? 'Fake';
        if (!options.fixedModels) {
            this.threadModels = async () => ({
                models: [
                    { id: `${this.id}/fast`, label: 'Fast', group: this.label },
                    { id: `${this.id}/smart`, label: 'Smart', group: this.label },
                ],
                defaultModel: `${this.id}/fast`,
            });
        }
    }

    async start(): Promise<void> {
        this.started++;
    }

    info(): ProviderInfo {
        const { worktree } = this.#options;
        return { id: this.id, label: this.label, state: 'ready', ...(worktree && { worktree }) };
    }

    onInfoChange(): () => void {
        return () => {};
    }

    async listThreads(): Promise<{
        project: ProviderProject;
        threads: ProviderThreadSummary[];
    }> {
        return {
            project: this.#options.project ?? { name: this.label },
            threads: this.#options.threads ?? [],
        };
    }

    /** `<id>/fast` here; on another machine its one model is `<id>/on-<machine>`. */
    async listModels(machine?: string): Promise<ProviderModels> {
        if (machine) {
            return {
                models: [{ id: `${this.id}/on-${machine}`, label: machine, group: this.label }],
            };
        }
        return {
            models: [{ id: `${this.id}/fast`, label: 'Fast', group: this.label }],
            defaultModel: `${this.id}/fast`,
        };
    }

    /** Threads run on `<id>/fast` and can switch to `<id>/smart`. */
    readonly threadModels?: (providerThreadId: string) => Promise<ProviderModels>;

    threadUrl(providerThreadId: string): string | undefined {
        return this.#options.threadUrl?.(providerThreadId);
    }

    /** New provider threads are numbered per provider: `fake-1`, `fake-2`, … */
    async createThread(input: CreateThreadInput) {
        if (this.failCreate) throw new Error('Agent offline');
        const missing = this.missingProject;
        if (missing && input.machine === missing.machine.id) {
            throw new MissingProjectError(`${missing.machine.label} lacks the project`, missing);
        }
        this.created.push(input);
        return {
            providerThreadId: `${this.id}-${this.created.length}`,
            archivable: this.#options.archivable,
            ...(this.machine ? { machine: this.machine } : {}),
        };
    }

    async cloneProject(input: CloneProjectInput): Promise<void> {
        this.clones.push(input);
        await this.onClone?.();
        this.missingProject = undefined;
    }

    async sendMessage(input: SendMessageInput): Promise<void> {
        if (this.failSend) throw new Error('Agent offline');
        this.sent.push(input);
    }

    async interrupt(providerThreadId: string): Promise<void> {
        this.interrupted.push(providerThreadId);
    }

    async archive(providerThreadId: string): Promise<void> {
        this.archived.push(providerThreadId);
    }

    async reopen(providerThreadId: string): Promise<void> {
        this.reopened.push(providerThreadId);
    }

    watch(providerThreadId: string, sink: ThreadSink): () => void {
        this.watchCount++;
        this.sinks.set(providerThreadId, sink);
        return () => this.sinks.delete(providerThreadId);
    }

    async dispose(): Promise<void> {}
}
