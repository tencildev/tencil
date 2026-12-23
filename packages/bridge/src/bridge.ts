import { createHash } from 'node:crypto';
import {
    CLONE_STEP,
    ClientMessage,
    type CreatedThread,
    dataUrlType,
    type ElementContext,
    type ImageAttachment,
    isUnsent,
    type Member,
    type MessageAuthor,
    type MessageImage,
    MissingProjectError,
    mentionsAgent,
    PROTOCOL_VERSION,
    type ProjectSettings,
    type Provider,
    type ProviderMachines,
    type ProviderMessage,
    type ServerMessage,
    samePerson,
    type Thread,
    type ThreadMessage,
    type ThreadStep,
    UNSENT_NOTE,
    type UpdateStatus,
    type Viewer,
    type Workspace,
} from '@tencildev/protocol';
import type { GlobalContextStore } from './global-context.ts';
import { type ImageStore, MemoryImageStore } from './image-store.ts';
import type { ProjectProviders } from './project-providers.ts';
import {
    batchTitle,
    type PinInstructions,
    renderBatchPrompt,
    renderFollowUp,
    renderPrompt,
    stripContext,
    titleFor,
} from './prompt.ts';
import type { ThreadStore } from './thread-store.ts';

export interface BridgeClient {
    send(message: ServerMessage): void;
    /** Tencil Cloud: who this connection signed in as, echoed in `ready`. */
    viewer?: Viewer;
    /** Who this connection can mention, sent in `ready` (with `comments`). */
    members?: Member[];
    /**
     * Why the agent can't start for this connection right now, sent in `ready`: plain text,
     * which may hold a web address. Change it later with `Bridge.setAgentUnavailable`.
     */
    agentUnavailable?: string;
}

export interface BridgeOptions {
    providers: ProjectProviders;
    store: ThreadStore;
    /** Where images in agent messages go; in memory when the host has nowhere to keep them. */
    images?: ImageStore;
    project: { name: string; root: string };
    version: string;
    /**
     * The host's own updates, sent in `ready`. The local daemon has them (and
     * handles `update.start` itself); Tencil Cloud doesn't.
     */
    update?: () => UpdateStatus;
    /**
     * Instructions for every pin of every project, shared by the host's bridges.
     * Without it the overlay doesn't offer them.
     */
    globalContext?: GlobalContextStore;
    /**
     * Pins are conversations among people (Tencil Cloud): a message is a comment
     * unless it mentions `@tencil`, which hands the pin to the agent. Off by default.
     */
    comments?: boolean;
    /**
     * A pin whose agent never started can be started again (`thread.retry`). Off by default:
     * a host that checks messages by their type has to know this one starts the agent.
     */
    retry?: boolean;
    log?: (message: string) => void;
}

/** Local echo ids, replaced once the provider reports the real user message. */
const LOCAL_PREFIX = 'local:';
/** Comments are the bridge's own: no provider copy ever replaces them. */
const COMMENT_PREFIX = 'comment:';
/** Most screenshots a pin holds for its handoff to the agent. */
const MAX_HELD_ATTACHMENTS = 4;
const NOT_YOUR_COMMENT = 'You can only change your own comments';
const READ_ONLY_HANDOFF =
    'Only people with write access to the repository can hand work to the agent';
/** Tencil's own note that the thread moved to another model; no provider sends these. */
const MODEL_PREFIX = 'model:';
/** Tencil's own word on a message it sent; no provider sends these. */
const NOTICE_PREFIX = 'notice:';
/** An `UNSENT_NOTE` on a pin whose agent thread doesn't know its element yet. */
const UNSENT_ELEMENT = `${UNSENT_NOTE}element:`;
const NOT_SENT = "Couldn't send this to the agent";
const BROADCAST_THROTTLE_MS = 80;

/** What a pin's agent thread is doing, apart from a message still on its way to it. */
type Turn = Pick<Thread, 'status' | 'statusDetail' | 'steps'>;

/**
 * Owns pins and fans provider updates out to every connected overlay. One
 * bridge serves one project; any number of tabs may be connected.
 */
export class Bridge {
    readonly #options: BridgeOptions;
    readonly #clients = new Set<BridgeClient>();
    /** One provider subscription per provider thread, shared by every pin bound to it. */
    readonly #watches = new Map<string, () => void>();
    readonly #pendingBroadcast = new Map<string, ReturnType<typeof setTimeout>>();
    /**
     * Images of queued comments and of discussions, kept in memory until
     * the batch is sent or the discussion is handed to the agent.
     */
    readonly #draftAttachments = new Map<string, ImageAttachment[]>();
    /** Pins with a message on its way to their agent thread. */
    readonly #turns = new Map<string, Turn>();
    readonly #images: ImageStore;
    #offInfo: () => void = () => {};
    readonly #offDefault: () => void;
    readonly #offSettings: () => void;
    readonly #offGlobalContext: () => void;

    constructor(options: BridgeOptions) {
        this.#options = options;
        this.#images = options.images ?? new MemoryImageStore();
        this.#followDefault();
        this.#offDefault = options.providers.onDefaultChange(() => {
            this.#followDefault();
            this.#broadcast({ type: 'settings', settings: this.#settings() });
            this.#broadcast({ type: 'provider.status', provider: this.#provider().info() });
        });
        this.#offSettings = options.providers.onSettingsChange(() =>
            this.#broadcast({ type: 'settings', settings: this.#settings() }),
        );
        this.#offGlobalContext =
            options.globalContext?.onChange(() =>
                this.#broadcast({ type: 'settings', settings: this.#settings() }),
            ) ?? (() => {});
        for (const thread of options.store.list()) {
            if (
                thread.provider.threadId &&
                options.providers.has(thread.provider.id) &&
                !this.#archived(thread.provider)
            ) {
                this.#watch(thread.provider.id, thread.provider.threadId);
            }
        }
    }

    connect(client: BridgeClient): () => void {
        this.#clients.add(client);
        return () => this.#clients.delete(client);
    }

    /**
     * Tell one connection why the agent can't start for it right now, or with no (or an empty)
     * `reason` that it can again. The overlay shows it before a message for the agent is sent.
     * It refuses nothing: a message that comes in anyway goes to the provider as always.
     */
    setAgentUnavailable(client: BridgeClient, reason?: string): void {
        const next = saidReason(reason);
        if (next === saidReason(client.agentUnavailable)) return;
        client.agentUnavailable = next;
        // Not connected (yet): its `ready` brings it.
        if (!this.#clients.has(client)) return;
        client.send({ type: 'agent.unavailable', ...(next && { reason: next }) });
    }

    async handle(client: BridgeClient, raw: unknown): Promise<void> {
        const parsed = ClientMessage.safeParse(raw);
        if (!parsed.success) {
            client.send({
                type: 'error',
                message: `Invalid message: ${parsed.error.issues[0]?.message}`,
            });
            return;
        }
        const message = parsed.data;
        try {
            switch (message.type) {
                case 'hello': {
                    const agentUnavailable = saidReason(client.agentUnavailable);
                    client.send({
                        type: 'ready',
                        protocol: PROTOCOL_VERSION,
                        version: this.#options.version,
                        project: this.#options.project,
                        provider: this.#provider().info(),
                        settings: this.#settings(),
                        threads: this.#options.store.list(),
                        ...(client.viewer && { viewer: client.viewer }),
                        ...(this.#options.comments && { comments: true }),
                        ...(client.members && { members: client.members }),
                        ...(this.#options.retry && { retry: true }),
                        ...(agentUnavailable && { agentUnavailable }),
                        ...(this.#options.update && { update: this.#options.update() }),
                    });
                    return;
                }
                case 'thread.create':
                    if (message.draft) this.#queue(client, message);
                    else if (message.providerThreadId) await this.#continue(client, message);
                    else if (this.#options.comments && !mentionsAgent(message.prompt)) {
                        this.#discuss(client, message);
                    } else {
                        this.#mayHandOff(client, message.prompt);
                        await this.#create(client, message);
                    }
                    return;
                case 'thread.edit': {
                    const draft = this.#require(message.threadId);
                    if (draft.status !== 'draft')
                        throw new Error('Only queued comments can be edited');
                    if (message.attachments?.length) {
                        const own = this.#draftAttachments.get(draft.id) ?? [];
                        this.#draftAttachments.set(draft.id, [...own, ...message.attachments]);
                    }
                    const [first] = draft.messages;
                    this.#update(draft.id, thread => ({
                        ...thread,
                        title: thread.context
                            ? titleFor(message.prompt, thread.context)
                            : message.prompt,
                        messages: first ? [{ ...first, text: message.prompt }] : [],
                    }));
                    return;
                }
                case 'drafts.send':
                    await this.#sendDrafts(message.drafts);
                    return;
                case 'project.clone':
                    // Not waited for: a clone can take minutes, and a comment sent meanwhile
                    // would wait behind it.
                    void this.#cloneProject(client, message).catch((error: unknown) =>
                        client.send({
                            type: 'error',
                            message: error instanceof Error ? error.message : String(error),
                            threadId: message.threadId,
                        }),
                    );
                    return;
                case 'thread.retry':
                    await this.#retry(client, message.threadId);
                    return;
                case 'thread.open':
                    this.#open(message);
                    return;
                case 'provider.pair':
                    await this.#provider().pair?.();
                    return;
                case 'provider.threads':
                    client.send({
                        type: 'provider.threads',
                        ...(await this.#provider().listThreads()),
                    });
                    return;
                case 'settings.update': {
                    const { providers } = this.#options;
                    if (message.provider) await providers.setDefault(message.provider);
                    if (message.batch !== undefined) await providers.setBatch(message.batch);
                    if (message.ruler !== undefined) await providers.setRuler(message.ruler);
                    if (message.screenshot !== undefined) {
                        await providers.setScreenshot(message.screenshot);
                    }
                    if (message.otherMachines !== undefined) {
                        await providers.setOtherMachines(message.otherMachines);
                    }
                    if (message.workspace) await providers.setWorkspace(message.workspace);
                    if (message.context !== undefined) await providers.setContext(message.context);
                    if (message.globalContext !== undefined) {
                        const { globalContext } = this.#options;
                        if (!globalContext) {
                            throw new Error("Instructions for every project aren't saved here");
                        }
                        await globalContext.set(message.globalContext);
                    }
                    return;
                }
                case 'provider.models': {
                    if (message.threadId || message.providerThreadId) {
                        client.send(await this.#models(message));
                        return;
                    }
                    // Not waited for: another machine's models come over T3 Code's MCP, and
                    // a comment sent meanwhile would wait behind them.
                    void this.#models(message).then(
                        answer => client.send(answer),
                        (error: unknown) =>
                            client.send({
                                type: 'error',
                                message: error instanceof Error ? error.message : String(error),
                            }),
                    );
                    return;
                }
                case 'model.select': {
                    const { providers } = this.#options;
                    await providers.setModel(providers.defaultId, message.model);
                    return;
                }
                case 'thread.model':
                    await this.#switchModel(message.threadId, message.model);
                    return;
                case 'provider.machines': {
                    const provider = this.#provider();
                    // Off: don't ask the provider at all (T3 Code would sign in to its MCP for it).
                    const listing = this.#options.providers.otherMachines
                        ? provider.listMachines?.()
                        : undefined;
                    const answer = (listed?: ProviderMachines) =>
                        client.send({
                            type: 'provider.machines',
                            provider: provider.id,
                            ...(listed ?? { machines: [] }),
                        });
                    if (!listing) return answer();
                    // Not waited for: T3 Code signs in for this, and a comment sent meanwhile
                    // would wait behind it.
                    void listing.then(answer, (error: unknown) =>
                        client.send({
                            type: 'error',
                            message: error instanceof Error ? error.message : String(error),
                        }),
                    );
                    return;
                }
                case 'machine.select': {
                    const { providers } = this.#options;
                    await providers.setMachine(providers.defaultId, message.machine);
                    return;
                }
                case 'thread.reply':
                    await this.#reply(client, message);
                    return;
                case 'comment.edit':
                    this.#editComment(client, message);
                    return;
                case 'comment.delete':
                    await this.#deleteComment(client, message);
                    return;
                case 'thread.interrupt': {
                    const thread = this.#require(message.threadId);
                    if (thread.provider.threadId) {
                        await this.#providerOf(thread).interrupt(thread.provider.threadId);
                    }
                    return;
                }
                case 'thread.resolve':
                    await this.#resolve(message.threadId, message.resolved);
                    return;
                case 'thread.move':
                    this.#update(message.threadId, thread => ({
                        ...thread,
                        anchor: message.anchor,
                    }));
                    return;
                case 'image.get': {
                    const dataUrl = await this.#images.get(message.id);
                    client.send({ type: 'image', id: message.id, ...(dataUrl && { dataUrl }) });
                    return;
                }
                case 'thread.delete':
                    await this.#delete(message.threadId);
                    return;
                case 'update.start':
                    throw new Error("Tencil can't update itself here");
                case 'preferences.update':
                    throw new Error("Preferences aren't saved here");
                case 'project.choices':
                    throw new Error("Projects can't be switched here");
                case 'branch.select':
                    throw new Error("Branches can't be switched here");
            }
        } catch (error) {
            const threadId = 'threadId' in message ? message.threadId : undefined;
            client.send({
                type: 'error',
                message: error instanceof Error ? error.message : String(error),
                ...(threadId ? { threadId } : {}),
            });
        }
    }

    async dispose(): Promise<void> {
        this.#offInfo();
        this.#offDefault();
        this.#offSettings();
        this.#offGlobalContext();
        for (const unwatch of this.#watches.values()) unwatch();
        for (const timer of this.#pendingBroadcast.values()) clearTimeout(timer);
        await Promise.all([this.#options.store.flush(), this.#images.flush?.()]);
    }

    /* --------------------------------- actions --------------------------------- */

    async #create(
        client: BridgeClient,
        message: Extract<ClientMessage, { type: 'thread.create' }>,
    ): Promise<void> {
        const { store } = this.#options;
        const provider = this.#provider();
        if (store.get(message.id)) throw new Error(`Thread ${message.id} already exists`);
        const now = new Date().toISOString();
        const thread: Thread = {
            id: message.id,
            title: titleFor(message.prompt, message.context),
            pageUrl: message.pageUrl,
            anchor: message.anchor,
            context: message.context,
            status: 'starting',
            resolved: false,
            messages: [localMessage(message.prompt, now, authorOf(client))],
            provider: { id: provider.id },
            createdAt: now,
            updatedAt: now,
        };
        store.upsert(thread);
        this.#broadcastThread(thread, true);

        await this.#start(thread.id, provider, {
            prompt: message.prompt,
            pageUrl: message.pageUrl,
            context: message.context,
            attachments: message.attachments,
        });
    }

    /** Start the agent thread of a pin and follow it. What goes wrong is told on the pin. */
    async #start(
        threadId: string,
        provider: Provider,
        {
            prompt,
            pageUrl,
            context,
            attachments,
            discussion,
            machine = this.#options.providers.machineFor(provider.id),
        }: {
            prompt: string;
            pageUrl: string;
            context: ElementContext;
            attachments: ImageAttachment[];
            /** What people said on the pin before handing it over. */
            discussion?: Array<{ name: string; text: string }>;
            /** Instead of the one picked for new threads. */
            machine?: string;
        },
    ): Promise<void> {
        const { title } = this.#require(threadId);
        /** Images added to the pin while it was starting. */
        const added = () =>
            (this.#draftAttachments.get(threadId) ?? []).filter(
                image => !attachments.includes(image),
            );
        try {
            const workspace = this.#options.providers.workspaceFor(provider);
            const created = await provider.createThread({
                title,
                text: renderPrompt({
                    prompt,
                    pageUrl,
                    context,
                    ...imageCounts(attachments),
                    ...(discussion && { discussion }),
                    instructions: this.#instructions(workspace, machine),
                }),
                attachments,
                model: this.#options.providers.modelFor(provider.id),
                machine,
                workspace,
            });
            this.#keepImages(threadId, added());
            this.#update(threadId, current => ({
                ...current,
                status: 'working',
                missingProject: undefined,
                provider: {
                    id: provider.id,
                    threadId: created.providerThreadId,
                    url: created.url,
                    archivable: created.archivable,
                    ...(created.machine ? { machine: created.machine } : {}),
                },
            }));
            this.#watch(provider.id, created.providerThreadId);
            this.#options.log?.(`Pin "${title}" → ${provider.label}${onMachine(created)}`);
        } catch (error) {
            const failure = startFailure(error);
            const images = [...attachments, ...added()];
            // It can start after all, with its images: once the project is cloned there, or
            // when someone tries again.
            this.#keepImages(threadId, failure.missingProject ? images : latestImages(images));
            this.#update(threadId, current => ({ ...current, status: 'error', ...failure }));
        }
    }

    /**
     * Clone the project onto the machine a pin couldn't start on, then start the pin there,
     * or the batch it's queued in. The pin shows the clone as its first step.
     */
    async #cloneProject(
        client: BridgeClient,
        message: Extract<ClientMessage, { type: 'project.clone' }>,
    ): Promise<void> {
        const thread = this.#require(message.threadId);
        const provider = this.#providerOf(thread);
        const { missingProject } = thread;
        if (!missingProject || !provider.cloneProject) {
            throw new Error("This pin isn't waiting for a project to be cloned");
        }
        if (thread.status === 'starting') throw new Error('The project is being cloned already');
        this.#mayStartAgent(client);
        const { machine, repository } = missingProject;
        const queued = thread.status === 'draft';
        const drafts = (message.drafts ?? [{ threadId: thread.id, number: 1 }]).filter(
            draft => this.#options.store.get(draft.threadId)?.status === 'draft',
        );
        const pins = queued ? drafts.map(draft => draft.threadId) : [thread.id];
        const step: ThreadStep = {
            id: `${CLONE_STEP}${crypto.randomUUID()}`,
            label: `Cloning ${repository.slice(repository.lastIndexOf('/') + 1)} onto ${machine.label}`,
            status: 'running',
            detail: message.folder,
            startedAt: new Date().toISOString(),
        };
        const all = (change: Partial<Thread>, ids = pins) => {
            for (const id of ids) this.#update(id, current => ({ ...current, ...change }));
        };
        /** Nothing started: back to the offer, with the folder as it was typed. */
        const offerAgain = (statusDetail: string, ids = pins) =>
            all(
                {
                    status: queued ? 'draft' : 'error',
                    statusDetail,
                    missingProject: { ...missingProject, folder: message.folder },
                    steps: undefined,
                },
                ids,
            );
        all({
            status: 'starting',
            statusDetail: undefined,
            missingProject: { ...missingProject, ...(queued && { queued }) },
            steps: [step],
        });

        try {
            await provider.cloneProject({ machine: machine.id, folder: message.folder });
        } catch (error) {
            offerAgain(error instanceof Error ? error.message : String(error));
            return;
        }
        this.#options.log?.(`Cloned ${repository} onto ${machine.label}`);
        // Resolved while it was cloning: no agent, unless it's reopened and asked for again.
        const resolved = pins.filter(id => this.#options.store.get(id)?.resolved);
        offerAgain('Resolved while the project was being cloned, so no agent started', resolved);
        const open = pins.filter(id => !resolved.includes(id));
        if (queued) {
            all({ status: 'draft', missingProject: undefined, steps: undefined }, open);
            await this.#sendDrafts(
                drafts.filter(draft => open.includes(draft.threadId)),
                { provider, machine: machine.id },
            );
            return;
        }
        const done: ThreadStep = { ...step, status: 'done', endedAt: new Date().toISOString() };
        all({ missingProject: undefined, steps: [done] }, open);
        // Deleted while it was cloning: nothing to start either.
        const current = this.#options.store.get(thread.id);
        if (!current || current.resolved) return;
        await this.#start(thread.id, provider, { ...this.#asked(current), machine: machine.id });
    }

    /**
     * Start a pin whose agent never started again, with what's picked for new threads now.
     * Asked twice, the second one finds the agent on it already.
     */
    async #retry(client: BridgeClient, threadId: string): Promise<void> {
        if (!this.#options.retry) throw new Error("Pins can't be tried again here");
        const thread = this.#require(threadId);
        // Whatever the host does with comments: not every host knows this message starts the agent.
        if (client.viewer?.access === 'read') throw new Error(READ_ONLY_HANDOFF);
        if (thread.status !== 'error' || thread.provider.threadId) return;
        const asked = this.#asked(thread);
        const provider = this.#provider();
        // Nothing is awaited before this, so no other message gets in between.
        this.#update(threadId, current => ({
            ...current,
            status: 'starting',
            statusDetail: undefined,
            missingProject: undefined,
            steps: undefined,
            resolved: false,
            provider: { id: provider.id },
        }));
        await this.#start(threadId, provider, asked);
    }

    /** What a pin that never started asks of the agent: its comment, element and images. */
    #asked({ id, context, pageUrl, messages }: Thread) {
        const ask = messages.findLast(m => m.role === 'user');
        if (!ask || !context || !pageUrl) throw new Error('This pin has no element to work on');
        return {
            prompt: ask.text,
            pageUrl,
            context,
            attachments: this.#draftAttachments.get(id) ?? [],
            discussion: teamComments(messages.filter(m => m !== ask)),
        };
    }

    /** Comments on: a pin nobody handed to the agent yet, with its first comment. */
    #discuss(
        client: BridgeClient,
        message: Extract<ClientMessage, { type: 'thread.create' }>,
    ): void {
        const { store } = this.#options;
        if (store.get(message.id)) throw new Error(`Thread ${message.id} already exists`);
        const now = new Date().toISOString();
        store.upsert({
            id: message.id,
            title: titleFor(message.prompt, message.context),
            pageUrl: message.pageUrl,
            anchor: message.anchor,
            context: message.context,
            status: 'discussion',
            resolved: false,
            messages: [commentMessage(message.prompt, now, authorOf(client))],
            provider: { id: this.#provider().id },
            createdAt: now,
            updatedAt: now,
        });
        this.#hold(message.id, message.attachments);
        this.#broadcastThread(store.get(message.id)!, true);
    }

    /** Pin a comment without sending it: it waits for `drafts.send`. */
    #queue(client: BridgeClient, message: Extract<ClientMessage, { type: 'thread.create' }>): void {
        const { store } = this.#options;
        if (store.get(message.id)) throw new Error(`Thread ${message.id} already exists`);
        const now = new Date().toISOString();
        store.upsert({
            id: message.id,
            title: titleFor(message.prompt, message.context),
            pageUrl: message.pageUrl,
            anchor: message.anchor,
            context: message.context,
            status: 'draft',
            resolved: false,
            messages: [localMessage(message.prompt, now, authorOf(client))],
            provider: { id: this.#provider().id },
            createdAt: now,
            updatedAt: now,
        });
        if (message.attachments.length > 0) {
            this.#draftAttachments.set(message.id, message.attachments);
        }
        this.#broadcastThread(store.get(message.id)!, true);
    }

    /**
     * Queued comments go out together: one message, one new provider thread, shared by their
     * pins. `on` is where, instead of what's picked for new threads.
     */
    async #sendDrafts(
        entries: Extract<ClientMessage, { type: 'drafts.send' }>['drafts'],
        on?: { provider: Provider; machine: string },
    ): Promise<void> {
        const drafts = entries.flatMap(({ threadId, number }) => {
            const thread = this.#options.store.get(threadId);
            return thread?.status === 'draft' && thread.context && thread.pageUrl
                ? [{ thread, number, context: thread.context, pageUrl: thread.pageUrl }]
                : [];
        });
        if (drafts.length === 0) return;
        const provider = on?.provider ?? this.#provider();
        const attachments: ImageAttachment[] = [];
        const comments = drafts.map(({ thread, number, context, pageUrl }) => {
            const own = this.#draftAttachments.get(thread.id) ?? [];
            const positions = (pasted: boolean) =>
                own.flatMap((image, index) =>
                    (image.pasted ?? false) === pasted ? [attachments.length + index + 1] : [],
                );
            const screenshots = positions(false);
            const pastedImages = positions(true);
            attachments.push(...own);
            return {
                number,
                prompt: thread.messages[0]?.text ?? thread.title,
                pageUrl,
                context,
                screenshots,
                pastedImages,
            };
        });
        const workspace = this.#options.providers.workspaceFor(provider);
        const machine = on?.machine ?? this.#options.providers.machineFor(provider.id);
        const text =
            drafts.length === 1
                ? renderPrompt({
                      ...comments[0]!,
                      ...imageCounts(attachments),
                      instructions: this.#instructions(workspace, machine),
                  })
                : renderBatchPrompt(comments, this.#instructions(workspace, machine));
        for (const { thread } of drafts) {
            this.#update(thread.id, current => ({
                ...current,
                status: 'starting',
                missingProject: undefined,
                provider: { id: provider.id },
            }));
        }

        try {
            const created = await provider.createThread({
                title:
                    drafts.length === 1
                        ? drafts[0]!.thread.title
                        : batchTitle(drafts.map(({ thread }) => thread.title)),
                text,
                attachments,
                model: this.#options.providers.modelFor(provider.id),
                machine,
                workspace,
            });
            // Every pin shows the shared conversation; the provider's snapshot replaces this echo.
            // Not before it started: cut short, each pin can still be tried again with its own.
            const echo = localMessage(stripContext(text), new Date().toISOString());
            for (const { thread } of drafts) {
                this.#draftAttachments.delete(thread.id);
                this.#update(thread.id, current => ({
                    ...current,
                    status: 'working',
                    missingProject: undefined,
                    // In place of the pin's own words; what people said meanwhile stays.
                    messages: [
                        echo,
                        ...current.messages.filter(
                            m => !thread.messages.some(before => before.id === m.id),
                        ),
                    ],
                    provider: {
                        id: provider.id,
                        threadId: created.providerThreadId,
                        url: created.url,
                        archivable: created.archivable,
                        ...(created.machine ? { machine: created.machine } : {}),
                    },
                }));
            }
            this.#watch(provider.id, created.providerThreadId);
            this.#options.log?.(
                `${drafts.length} queued pins → ${provider.label}${onMachine(created)}`,
            );
        } catch (error) {
            // Back in the queue, so nothing is lost and the batch can be sent again.
            for (const { thread } of drafts) {
                this.#update(thread.id, current => ({
                    ...current,
                    status: 'draft',
                    ...startFailure(error),
                }));
            }
            throw error;
        }
    }

    /** Pin an element onto an existing provider thread: the prompt becomes its next message. */
    async #continue(
        client: BridgeClient,
        message: Extract<ClientMessage, { type: 'thread.create' }>,
    ): Promise<void> {
        const { store } = this.#options;
        // The thread comes from the default provider's list.
        const provider = this.#provider();
        const providerThreadId = message.providerThreadId!;
        if (store.get(message.id)) throw new Error(`Thread ${message.id} already exists`);
        const now = new Date().toISOString();
        const sibling = this.#pinsFor(provider.id, providerThreadId)[0];
        // The thread stays on its own model until the agent agrees to the picked one.
        const picked = message.model !== sibling?.model ? message.model : undefined;
        const echo = localMessage(message.prompt, now, authorOf(client));
        const thread: Thread = {
            id: message.id,
            title: titleFor(message.prompt, message.context),
            pageUrl: message.pageUrl,
            anchor: message.anchor,
            context: message.context,
            status: 'working',
            resolved: false,
            // Show the conversation so far; the provider snapshot replaces it when it arrives.
            messages: [...delivered(sibling), echo],
            ...(sibling?.model ? { model: sibling.model } : {}),
            provider: {
                id: provider.id,
                threadId: providerThreadId,
                url: provider.threadUrl(providerThreadId),
                archivable: sibling?.provider.archivable,
                // Runs where its thread runs.
                ...(sibling?.provider.machine ? { machine: sibling.provider.machine } : {}),
            },
            createdAt: now,
            updatedAt: now,
        };
        this.#rememberTurn(thread.id, sibling);
        store.upsert(thread);
        this.#broadcastThread(thread, true);
        this.#watch(provider.id, providerThreadId, true);

        const sent = await this.#deliver(
            thread.id,
            echo,
            async () => {
                if (picked) {
                    const notice = await this.#modelChange(provider, providerThreadId, picked, now);
                    // Not for a pin that was deleted or resolved meanwhile.
                    if (this.#require(thread.id).resolved) {
                        throw new Error('Resolved before the model was switched');
                    }
                    this.#setModel(provider.id, providerThreadId, picked, notice, echo.id);
                }
                const model = picked ?? sibling?.model;
                await provider.sendMessage({
                    providerThreadId,
                    text: renderPrompt({
                        prompt: message.prompt,
                        pageUrl: message.pageUrl,
                        context: message.context,
                        ...imageCounts(message.attachments),
                        instructions: this.#instructions(),
                    }),
                    attachments: message.attachments,
                    ...(model ? { model } : {}),
                });
            },
            message.attachments,
            true,
        );
        if (sent) this.#options.log?.(`Pin "${thread.title}" → existing ${provider.label} thread`);
    }

    /** Track an existing provider thread without an element, e.g. to continue it from the dock. */
    #open(message: Extract<ClientMessage, { type: 'thread.open' }>): void {
        const { store } = this.#options;
        const provider = this.#provider();
        const pins = this.#pinsFor(provider.id, message.providerThreadId);
        const existing = pins.find(thread => !thread.anchor);
        if (existing) {
            this.#broadcastThread(existing, true);
            return;
        }
        const sibling = pins[0];
        const now = new Date().toISOString();
        const thread: Thread = {
            id: message.id,
            title: message.title ?? sibling?.title ?? 'Thread',
            status: sibling?.status ?? 'idle',
            resolved: false,
            messages: delivered(sibling),
            provider: {
                id: provider.id,
                threadId: message.providerThreadId,
                url: provider.threadUrl(message.providerThreadId),
                archivable: sibling?.provider.archivable,
            },
            createdAt: now,
            updatedAt: now,
        };
        store.upsert(thread);
        this.#broadcastThread(thread, true);
        this.#watch(provider.id, message.providerThreadId, true);
    }

    async #reply(
        client: BridgeClient,
        message: Extract<ClientMessage, { type: 'thread.reply' }>,
    ): Promise<void> {
        const pin = this.#require(message.threadId);
        const { comments } = this.#options;
        if (comments && !mentionsAgent(message.text)) {
            this.#comment(client, pin, message);
            return;
        }
        if (comments) this.#mayHandOff(client, message.text);
        const replaced = comments ? ownComment(client, pin, message.replaces) : undefined;
        const thread = withoutMessage(pin, replaced);
        if (comments && !thread.provider.threadId) {
            if (thread.status === 'starting')
                throw new Error('The agent is already starting on this pin');
            await this.#handOff(client, thread, message, replaced);
            return;
        }
        const { threadId: providerThreadId } = thread.provider;
        if (!providerThreadId) throw new Error('This pin has no agent thread yet');
        const { context, pageUrl } = thread;
        const missed = unheard(thread);
        // Sent again in the same words, it takes the place of the one that didn't get there.
        const again = missed.filter(m => m.role === 'user' && m.text === message.text);
        const discussion = missed
            .filter(m => !again.includes(m))
            .map(({ author, role, text }) => ({
                name: author?.name ?? (role === 'user' ? 'The user' : 'Someone'),
                text,
            }));
        const held = this.#draftAttachments.get(thread.id) ?? [];
        const attachments = [...held, ...message.attachments];
        // The comment that pinned it onto this thread didn't get there, so the element didn't.
        const element =
            context && pageUrl && thread.messages.some(m => m.id.startsWith(UNSENT_ELEMENT))
                ? { context, pageUrl }
                : undefined;
        const post = (images: ImageAttachment[]) =>
            this.#providerOf(thread).sendMessage({
                providerThreadId,
                text: element
                    ? renderPrompt({
                          prompt: message.text,
                          ...element,
                          ...imageCounts(images),
                          discussion,
                          instructions: this.#instructions(),
                      })
                    : renderFollowUp(message.text, discussion),
                attachments: images,
                // Every follow-up, so the thread stays on it even if the provider forgot.
                ...(thread.model ? { model: thread.model } : {}),
            });
        let leftOut: ThreadMessage | undefined;
        const echo = localMessage(message.text, new Date().toISOString(), authorOf(client));
        this.#rememberTurn(thread.id, pin);
        this.#update(thread.id, current => ({
            ...current,
            status: 'working',
            statusDetail: undefined,
            // Steps are per turn; the provider reports this one's afresh.
            steps: undefined,
            messages: [...withoutUnsent(withoutMessage(current, replaced).messages, again), echo],
        }));
        const sent = await this.#deliver(
            thread.id,
            echo,
            async () => {
                await this.#resolve(thread.id, false);
                try {
                    await post(attachments);
                } catch (error) {
                    // An earlier image the agent can't take would hold up every reply after it.
                    if (held.length === 0 || !this.#options.store.get(thread.id)) throw error;
                    await post(message.attachments);
                    leftOut = systemMessage(
                        NOTICE_PREFIX,
                        `Sent without the earlier images: ${reasonOf(error)}`,
                        new Date().toISOString(),
                    );
                }
            },
            attachments,
            element !== undefined,
        );
        if (!sent) return;
        // It brought along what the notes on the pin are about.
        const notes = new Set(thread.messages.filter(isUnsentNote).map(m => m.id));
        if (notes.size === 0 && !leftOut) return;
        this.#update(thread.id, current => ({
            ...current,
            messages: [
                ...current.messages.filter(m => !notes.has(m.id)),
                ...(leftOut ? [leftOut] : []),
            ],
        }));
    }

    /** Before a pin shows `working` for a message: what its thread does without it. */
    #rememberTurn(threadId: string, pin: Thread | undefined): void {
        // `working` can also be for another message still on its way.
        const turn = pin && (this.#turns.get(pin.id) ?? pin);
        this.#turns.set(
            threadId,
            turn && isRunning(turn)
                ? { status: turn.status, statusDetail: turn.statusDetail, steps: turn.steps }
                : { status: 'idle', steps: turn?.steps },
        );
    }

    /**
     * Send a pin's latest message to its agent thread. When it doesn't get there the pin says
     * so, and it goes along with the next one, with its images.
     */
    async #deliver(
        threadId: string,
        { text }: ThreadMessage,
        send: () => Promise<void>,
        attachments: ImageAttachment[],
        /** Whether it tells the agent of the pin's element, which then didn't get there either. */
        withElement: boolean,
    ): Promise<boolean> {
        this.#draftAttachments.delete(threadId);
        try {
            await send();
            this.#turns.delete(threadId);
            return true;
        } catch (error) {
            const turn = this.#turns.get(threadId);
            this.#turns.delete(threadId);
            // Added meanwhile, or by another message that didn't get there.
            const images = this.#draftAttachments.get(threadId) ?? [];
            this.#keepImages(threadId, latestImages([...attachments, ...images]));
            const reason = reasonOf(error);
            this.#update(threadId, current =>
                withUnsentNote(
                    afterUnsent(current, turn, reason),
                    text,
                    `${NOT_SENT}: ${reason}`,
                    withElement ? UNSENT_ELEMENT : UNSENT_NOTE,
                ),
            );
            return false;
        }
    }

    /** A message among people on the pin; the agent hears of it once someone mentions it. */
    #comment(
        client: BridgeClient,
        thread: Thread,
        message: Extract<ClientMessage, { type: 'thread.reply' }>,
    ): void {
        this.#hold(thread.id, message.attachments);
        this.#update(thread.id, current => ({
            ...current,
            messages: [
                ...current.messages,
                commentMessage(message.text, new Date().toISOString(), authorOf(client)),
            ],
        }));
    }

    #editComment(
        client: BridgeClient,
        { threadId, commentId, text }: Extract<ClientMessage, { type: 'comment.edit' }>,
    ): void {
        const thread = this.#require(threadId);
        if (ownComment(client, thread, commentId) === undefined) throw new Error(NOT_YOUR_COMMENT);
        // Handing over starts the agent: a reply that replaces the comment does that.
        if (mentionsAgent(text)) throw new Error('Reply with @tencil to hand this to the agent');
        this.#update(threadId, current =>
            retitled(current, {
                ...current,
                messages: current.messages.map(message =>
                    message.id === commentId && message.text !== text
                        ? { ...message, text, edited: true }
                        : message,
                ),
            }),
        );
    }

    async #deleteComment(
        client: BridgeClient,
        { threadId, commentId }: Extract<ClientMessage, { type: 'comment.delete' }>,
    ): Promise<void> {
        const thread = this.#require(threadId);
        if (ownComment(client, thread, commentId) === undefined) throw new Error(NOT_YOUR_COMMENT);
        // A pin without a word on it says nothing to anyone.
        if (thread.messages.length === 1) return this.#delete(threadId);
        this.#update(threadId, current => retitled(current, withoutMessage(current, commentId)));
    }

    /** Remove a pin; its agent thread is put away once no pin needs it. */
    async #delete(threadId: string): Promise<void> {
        const thread = this.#options.store.get(threadId);
        this.#draftAttachments.delete(threadId);
        if (this.#options.store.delete(threadId)) {
            this.#broadcast({ type: 'thread.removed', threadId });
            if (thread) this.#dropImages(thread);
        }
        if (!thread?.provider.threadId) return;
        // Deleting the last open pin is done with the thread, as resolving it is.
        if (
            !thread.resolved &&
            this.#options.providers.has(thread.provider.id) &&
            this.#archived(thread.provider)
        ) {
            await this.#archive(thread);
        }
        this.#release(thread.provider.id, thread.provider.threadId);
    }

    /** Hand a discussion to the agent: a new provider thread with what the team said. */
    async #handOff(
        client: BridgeClient,
        thread: Thread,
        message: Extract<ClientMessage, { type: 'thread.reply' }>,
        replaced: string | undefined,
    ): Promise<void> {
        const { context, pageUrl } = thread;
        if (!context || !pageUrl) throw new Error('This pin has no element to work on');
        const provider = this.#provider();
        const attachments = [
            ...(this.#draftAttachments.get(thread.id) ?? []),
            ...message.attachments,
        ];
        const discussion = teamComments(thread.messages);
        await this.#resolve(thread.id, false);
        this.#update(thread.id, current => ({
            ...current,
            status: 'starting',
            statusDetail: undefined,
            missingProject: undefined,
            steps: undefined,
            messages: [
                ...withoutMessage(current, replaced).messages,
                localMessage(message.text, new Date().toISOString(), authorOf(client)),
            ],
            provider: { id: provider.id },
        }));

        await this.#start(thread.id, provider, {
            prompt: message.text,
            pageUrl,
            context,
            attachments,
            discussion,
        });
    }

    /** The models new threads can run on, or the ones a thread can switch to. */
    async #models(
        message: Extract<ClientMessage, { type: 'provider.models' }>,
    ): Promise<ServerMessage> {
        const pin = message.threadId ? this.#require(message.threadId) : undefined;
        const provider = pin ? this.#providerOf(pin) : this.#provider();
        const providerThreadId = pin ? pin.provider.threadId : message.providerThreadId;
        if (!providerThreadId) {
            if (pin) throw new Error('This pin has no agent thread yet');
            const { providers } = this.#options;
            const machine = providers.machineFor(provider.id);
            const picked = providers.modelFor(provider.id);
            return {
                type: 'provider.models',
                provider: provider.id,
                ...(machine ? { machine } : {}),
                ...((await provider.listModels?.(machine, picked)) ?? { models: [] }),
            };
        }
        // Opening a pin asks for these; an agent that's offline just offers no switch.
        const models = await provider.threadModels?.(providerThreadId).catch((error: unknown) => {
            this.#options.log?.(
                `Couldn't list models for a ${provider.label} thread: ${error instanceof Error ? error.message : String(error)}`,
            );
            return undefined;
        });
        return {
            type: 'provider.models',
            provider: provider.id,
            providerThreadId,
            ...(models ?? { models: [] }),
        };
    }

    /** Run the rest of a pin's thread on another model; its next message carries it. */
    async #switchModel(threadId: string, model: string): Promise<void> {
        const thread = this.#require(threadId);
        const { id: providerId, threadId: providerThreadId } = thread.provider;
        if (!providerThreadId) throw new Error('This pin has no agent thread yet');
        if (thread.model === model) return;
        const notice = await this.#modelChange(
            this.#providerOf(thread),
            providerThreadId,
            model,
            new Date().toISOString(),
        );
        this.#setModel(providerId, providerThreadId, model, notice);
    }

    /** The system message that shows a thread changed model, once the provider offers it. */
    async #modelChange(
        provider: Provider,
        providerThreadId: string,
        model: string,
        createdAt: string,
    ): Promise<ThreadMessage> {
        if (!provider.threadModels) {
            throw new Error(`${provider.label} can't change the model of a thread`);
        }
        const { models } = await provider.threadModels(providerThreadId).catch(error => {
            throw new Error(`Couldn't switch the model: ${reasonOf(error)}`);
        });
        const picked = models.find(candidate => candidate.id === model);
        if (!picked) {
            throw new Error(`Couldn't switch the model: this thread doesn't offer ${model}`);
        }
        return systemMessage(MODEL_PREFIX, `Switched to ${picked.label}`, createdAt);
    }

    /** Every pin on the provider thread shares its model and shows the change. */
    #setModel(
        providerId: string,
        providerThreadId: string,
        model: string,
        notice: ThreadMessage,
        /** The message that brings the change, for the pin it's on. */
        messageId?: string,
    ): void {
        for (const pin of this.#pinsFor(providerId, providerThreadId)) {
            this.#update(pin.id, current => {
                const index = current.messages.findIndex(m => m.id === messageId);
                const at = index === -1 ? current.messages.length : index;
                return { ...current, model, messages: current.messages.toSpliced(at, 0, notice) };
            });
        }
    }

    /** Comments on: a read-only viewer may talk, not put the agent to work. */
    #mayHandOff(client: BridgeClient, text: string): void {
        if (mentionsAgent(text)) this.#mayStartAgent(client);
    }

    #mayStartAgent(client: BridgeClient): void {
        if (this.#options.comments && client.viewer?.access === 'read') {
            throw new Error(READ_ONLY_HANDOFF);
        }
    }

    /** Keep screenshots for the agent until the pin is handed to it (the latest few). */
    #hold(threadId: string, attachments: ImageAttachment[]): void {
        if (attachments.length === 0) return;
        const held = [...(this.#draftAttachments.get(threadId) ?? []), ...attachments];
        this.#draftAttachments.set(threadId, latestImages(held));
    }

    /** The images a pin still has to send, if it's still there. */
    #keepImages(threadId: string, images: ImageAttachment[]): void {
        if (images.length > 0 && this.#options.store.get(threadId)) {
            this.#draftAttachments.set(threadId, images);
        } else {
            this.#draftAttachments.delete(threadId);
        }
    }

    /**
     * A thread the provider started for its pins is archived once every pin on it is
     * resolved, and reopened when one is reopened. It isn't watched while archived.
     */
    async #resolve(threadId: string, resolved: boolean): Promise<void> {
        const thread = this.#require(threadId);
        if (thread.resolved === resolved) return;
        const { id: providerId, threadId: providerThreadId, archivable } = thread.provider;
        const others = providerThreadId
            ? this.#pinsFor(providerId, providerThreadId).filter(pin => pin.id !== threadId)
            : [];
        if (archivable && providerThreadId && others.every(pin => pin.resolved)) {
            if (resolved) {
                await this.#archive(thread);
            } else {
                await this.#providerOf(thread).reopen?.(providerThreadId);
                this.#watch(providerId, providerThreadId, true);
            }
        }
        this.#update(threadId, current => ({ ...current, resolved }));
    }

    /** Archive the pin's provider thread, which its other pins, if any, are done with. */
    async #archive(thread: Thread): Promise<void> {
        const { id: providerId, threadId: providerThreadId } = thread.provider;
        if (!providerThreadId) return;
        // Unwatched first, so the provider's own archived event doesn't mark the pins gone.
        this.#unwatch(providerId, providerThreadId);
        try {
            await this.#providerOf(thread).archive?.(providerThreadId);
        } catch (error) {
            if (this.#pinsFor(providerId, providerThreadId).length > 0) {
                this.#watch(providerId, providerThreadId);
            }
            throw error;
        }
    }

    /** Whether the provider thread is archived: started for its pins, which are all resolved. */
    #archived(provider: Thread['provider']): boolean {
        return (
            provider.archivable === true &&
            provider.threadId !== undefined &&
            this.#pinsFor(provider.id, provider.threadId).every(pin => pin.resolved)
        );
    }

    /* ------------------------------ provider sink ------------------------------ */

    /**
     * Subscribe once per provider thread and fan updates out to every bound pin.
     * `replay` re-subscribes an existing watch so a newly bound pin receives the
     * provider's snapshot too.
     */
    #watch(providerId: string, providerThreadId: string, replay = false): void {
        const key = watchKey(providerId, providerThreadId);
        if (this.#watches.has(key) && !replay) return;
        this.#watches.get(key)?.();
        const provider = this.#options.providers.get(providerId);
        const each = (change: (thread: Thread) => Thread) => {
            for (const thread of this.#pinsFor(providerId, providerThreadId)) {
                this.#update(thread.id, change);
            }
        };
        const report = (status: Thread['status'], statusDetail?: string) => {
            for (const { id } of this.#pinsFor(providerId, providerThreadId)) {
                const turn = this.#turns.get(id);
                if (turn) this.#turns.set(id, { ...turn, status, statusDetail });
            }
            each(thread => ({ ...thread, status, statusDetail }));
        };
        const unwatch = provider.watch(providerThreadId, {
            message: message => {
                const stored = this.#storeImages(message);
                each(thread => mergeMessage(thread, stored));
            },
            status: report,
            delivery: delivery => each(thread => ({ ...thread, delivery })),
            step: step => each(thread => mergeStep(thread, step)),
            gone: () => report('error', `Thread no longer exists in ${provider.label}`),
        });
        this.#watches.set(key, unwatch);
    }

    #release(providerId: string, providerThreadId: string): void {
        if (this.#pinsFor(providerId, providerThreadId).length === 0) {
            this.#unwatch(providerId, providerThreadId);
        }
    }

    #unwatch(providerId: string, providerThreadId: string): void {
        const key = watchKey(providerId, providerThreadId);
        this.#watches.get(key)?.();
        this.#watches.delete(key);
    }

    #pinsFor(providerId: string, providerThreadId: string): Thread[] {
        return this.#options.store
            .list()
            .filter(
                thread =>
                    thread.provider.id === providerId &&
                    thread.provider.threadId === providerThreadId,
            );
    }

    /* --------------------------------- images ---------------------------------- */

    /** Move a message's images into the image store; the thread keeps their ids. */
    #storeImages({ images, ...message }: ProviderMessage): ThreadMessage {
        if (!images?.length) return message;
        const refs: MessageImage[] = [];
        for (const image of images) {
            const mimeType = dataUrlType(image.dataUrl);
            if (!mimeType) continue;
            const id = createHash('sha256').update(image.dataUrl).digest('hex').slice(0, 32);
            this.#images.put(id, image.dataUrl);
            refs.push({ id, mimeType, ...(image.name && { name: image.name }) });
        }
        return refs.length ? { ...message, images: refs } : message;
    }

    /** A pin was deleted: forget the images no other pin shows. */
    #dropImages(deleted: Thread): void {
        const ids = imageIds(deleted);
        if (ids.size === 0) return;
        for (const thread of this.#options.store.list()) {
            for (const id of imageIds(thread)) ids.delete(id);
        }
        for (const id of ids) this.#images.delete(id);
    }

    /* -------------------------------- providers -------------------------------- */

    /** The provider new pins go to. */
    #provider(): Provider {
        return this.#options.providers.default();
    }

    /** The provider a pin was made with; switching the default doesn't move old pins. */
    #providerOf(thread: Thread): Provider {
        if (!this.#options.providers.has(thread.provider.id)) {
            throw new Error(`This pin's agent (${thread.provider.id}) isn't available`);
        }
        return this.#options.providers.get(thread.provider.id);
    }

    /** Report the default provider's status, and follow it when the project switches. */
    #followDefault(): void {
        this.#offInfo();
        this.#offInfo = this.#provider().onInfoChange(provider =>
            this.#broadcast({ type: 'provider.status', provider }),
        );
    }

    #settings(): ProjectSettings {
        const { providers } = this.#options;
        const model = providers.modelFor(providers.defaultId);
        const machine = providers.machineFor(providers.defaultId);
        return {
            provider: providers.defaultId,
            providers: providers.choices,
            ...(model ? { model } : {}),
            ...(machine ? { machine } : {}),
            batch: providers.batch,
            ruler: providers.ruler,
            screenshot: providers.screenshot,
            otherMachines: providers.otherMachines,
            workspace: providers.workspace,
            context: providers.context,
            ...(this.#options.globalContext && {
                globalContext: this.#options.globalContext.get(),
            }),
        };
    }

    /** What the user's settings say goes with every new pin, and where a new thread works. */
    #instructions(workspace: Workspace = 'checkout', machine?: string): PinInstructions {
        return {
            global: this.#options.globalContext?.get(),
            project: this.#options.providers.context,
            // On another machine the checkout here means nothing: its worktree starts from its own.
            ...(workspace === 'worktree' && !machine && { checkout: this.#options.project.root }),
        };
    }

    /* --------------------------------- helpers --------------------------------- */

    #require(threadId: string): Thread {
        const thread = this.#options.store.get(threadId);
        if (!thread) throw new Error(`Unknown thread ${threadId}`);
        return thread;
    }

    #update(threadId: string, change: (thread: Thread) => Thread): void {
        const current = this.#options.store.get(threadId);
        if (!current) return;
        const next = { ...change(current), updatedAt: new Date().toISOString() };
        this.#options.store.upsert(next);
        this.#broadcastThread(next);
    }

    /** Streaming produces many updates per second; coalesce per thread. */
    #broadcastThread(thread: Thread, immediate = false): void {
        const send = () => {
            this.#pendingBroadcast.delete(thread.id);
            const latest = this.#options.store.get(thread.id);
            if (latest) this.#broadcast({ type: 'thread.upsert', thread: latest });
        };
        if (immediate) {
            clearTimeout(this.#pendingBroadcast.get(thread.id));
            send();
            return;
        }
        if (this.#pendingBroadcast.has(thread.id)) return;
        this.#pendingBroadcast.set(thread.id, setTimeout(send, BROADCAST_THROTTLE_MS));
    }

    #broadcast(message: ServerMessage): void {
        for (const client of this.#clients) client.send(message);
    }
}

/** Why the agent can't start, if there is anything in it to read. */
function saidReason(reason: string | undefined): string | undefined {
    return reason?.trim() || undefined;
}

/** What a pin says when its agent thread didn't start. */
function startFailure(error: unknown): Pick<Thread, 'statusDetail' | 'missingProject'> {
    return {
        statusDetail: reasonOf(error),
        missingProject: error instanceof MissingProjectError ? error.missing : undefined,
    };
}

function reasonOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function isRunning({ status }: Pick<Thread, 'status'>): boolean {
    return status === 'working' || status === 'waiting';
}

/** A pin whose message didn't reach the agent, by what its thread is doing without it. */
function afterUnsent(current: Thread, turn: Turn | undefined, reason: string): Thread {
    // Another message got through meanwhile, or the agent said what went wrong itself.
    if (!turn) return current;
    // What the last turn did stays to be read, unless a new one began meanwhile.
    const steps = current.steps ?? turn.steps;
    if (turn.status === 'error') return { ...current, steps };
    if (!isRunning(turn)) return { ...current, status: 'error', statusDetail: reason, steps };
    return (current.steps ?? []).reduce(mergeStep, { ...current, ...turn });
}

/** With a note right after the message that didn't reach the agent. */
function withUnsentNote(thread: Thread, unsent: string, text: string, prefix: string): Thread {
    // By its words: the provider may have put its own copy in the message's place.
    const index = thread.messages.findLastIndex(
        m => m.role === 'user' && m.text.trim() === unsent.trim(),
    );
    const at = index === -1 ? thread.messages.length - 1 : index;
    const after = Date.parse(thread.messages[at]?.createdAt ?? '') || Date.now();
    // Messages are sorted by time: it stays with the one it's about.
    const note = systemMessage(prefix, text, new Date(after + 1).toISOString());
    return { ...thread, messages: thread.messages.toSpliced(at + 1, 0, note) };
}

function isUnsentNote({ id }: ThreadMessage): boolean {
    return id.startsWith(UNSENT_NOTE);
}

/** The bridge's own copy of a message to the agent, or its note about one. */
function isOwnCopy(message: ThreadMessage): boolean {
    return message.id.startsWith(LOCAL_PREFIX) || isUnsentNote(message);
}

/** Without these messages that didn't reach the agent, and the notes about them. */
function withoutUnsent(messages: ThreadMessage[], unsent: ThreadMessage[]): ThreadMessage[] {
    const ids = new Set(unsent.map(m => m.id));
    return messages.filter((m, index) => {
        const about = isUnsentNote(m) ? messages[index - 1] : m;
        return !about || !ids.has(about.id);
    });
}

/** The conversation another pin on the thread starts from: what the agent did get. */
function delivered(thread: Thread | undefined): ThreadMessage[] {
    const messages = thread?.messages ?? [];
    return withoutUnsent(
        messages,
        messages.filter((_, index) => isUnsent(messages, index)),
    );
}

/** What people wrote on a pin, for the agent to read as the discussion before its task. */
function teamComments(messages: ThreadMessage[]): Array<{ name: string; text: string }> {
    return messages
        .filter(m => m.role === 'comment' || m.role === 'user')
        .map(m => ({ name: m.author?.name ?? 'Someone', text: m.text }));
}

/** For the log: where a new thread runs, when that isn't this machine. */
function onMachine(created: CreatedThread): string {
    return created.machine ? ` on ${created.machine}` : '';
}

function watchKey(providerId: string, providerThreadId: string): string {
    return `${providerId}:${providerThreadId}`;
}

function imageIds(thread: Thread): Set<string> {
    return new Set(
        thread.messages.flatMap(message => message.images?.map(image => image.id) ?? []),
    );
}

function localMessage(text: string, createdAt: string, author?: MessageAuthor): ThreadMessage {
    return {
        id: `${LOCAL_PREFIX}${crypto.randomUUID()}`,
        role: 'user',
        text,
        streaming: false,
        createdAt,
        ...(author && { author }),
    };
}

function systemMessage(prefix: string, text: string, createdAt: string): ThreadMessage {
    return {
        id: `${prefix}${crypto.randomUUID()}`,
        role: 'system',
        text,
        streaming: false,
        createdAt,
    };
}

function commentMessage(text: string, createdAt: string, author?: MessageAuthor): ThreadMessage {
    return {
        id: `${COMMENT_PREFIX}${crypto.randomUUID()}`,
        role: 'comment',
        text,
        streaming: false,
        createdAt,
        ...(author && { author }),
    };
}

/** The viewer as a message's author: who they are, not what they may do. */
function authorOf(client: BridgeClient): MessageAuthor | undefined {
    const { viewer } = client;
    if (!viewer) return undefined;
    return {
        ...(viewer.id && { id: viewer.id }),
        name: viewer.name,
        ...(viewer.login && { login: viewer.login }),
        ...(viewer.avatarUrl && { avatarUrl: viewer.avatarUrl }),
    };
}

/** A comment by its id, if it's the sender's own: nobody changes or removes another's words. */
function ownComment(
    client: BridgeClient,
    thread: Thread,
    id: string | undefined,
): string | undefined {
    const comment = thread.messages.find(m => m.id === id && m.role === 'comment');
    const author = authorOf(client);
    if (!comment?.author || !author) return undefined;
    return samePerson(comment.author, author) ? comment.id : undefined;
}

/** With the title of its first message, where a comment that gave it one changed or went. */
function retitled(before: Thread, after: Thread): Thread {
    const [was] = before.messages;
    const [first] = after.messages;
    if (!after.context || was?.role !== 'comment' || !first) return after;
    if (first.id === was.id && first.text === was.text) return after;
    // The answer to a comment that is gone is no title; the next thing a person said is.
    const said = after.messages.find(m => m.role === 'comment' || m.role === 'user');
    return said ? { ...after, title: titleFor(said.text, after.context) } : after;
}

function withoutMessage(thread: Thread, id: string | undefined): Thread {
    if (id === undefined) return thread;
    return { ...thread, messages: thread.messages.filter(m => m.id !== id) };
}

/**
 * What people said that the agent hasn't heard: messages to it that didn't get there, and the
 * comments after its last answer or the last message it got. Those before its answer too, when
 * the message that would have brought them didn't get there.
 */
function unheard({ messages }: Thread): ThreadMessage[] {
    const got = messages.findLastIndex((m, i) => m.role === 'user' && !isUnsent(messages, i));
    const waiting = messages.some((_, i) => i > got && isUnsent(messages, i));
    const last = waiting
        ? got
        : messages.findLastIndex((m, i) => i === got || m.role === 'assistant');
    return messages.filter((m, i) => isUnsent(messages, i) || (m.role === 'comment' && i > last));
}

export function mergeMessage(thread: Thread, incoming: ThreadMessage): Thread {
    const message: ThreadMessage = {
        ...incoming,
        text: incoming.role === 'user' ? stripContext(incoming.text) : incoming.text,
    };
    let messages = thread.messages;
    // Providers don't know who wrote a message; the bridge's copy does.
    let author: MessageAuthor | undefined;
    // One that's on the pin already is no news about an echo in the same words.
    if (message.role === 'user' && !messages.some(m => m.id === message.id)) {
        // Swap the optimistic echo for the provider's copy: the latest, as earlier ones in these
        // words may have reached the agent inside another message.
        const echo = messages.findLastIndex(
            m => m.id.startsWith(LOCAL_PREFIX) && m.text.trim() === message.text.trim(),
        );
        if (echo !== -1) {
            author = messages[echo]!.author;
            // It got there after all: the note that it didn't goes too.
            messages = withoutUnsent(messages, [messages[echo]!]);
        }
    }
    const index = messages.findIndex(m => m.id === message.id);
    author ??= messages[index]?.author;
    if (author && !message.author) message.author = author;
    if (index === -1) {
        messages = [...messages, message].sort(
            (a, b) =>
                a.createdAt.localeCompare(b.createdAt) ||
                // Keep unconfirmed local echoes after confirmed messages with the same timestamp,
                // and a note after the message it's about (a store may keep whole seconds).
                Number(isOwnCopy(a)) - Number(isOwnCopy(b)),
        );
    } else {
        messages = messages.map((m, i) => (i === index ? message : m));
    }
    return { ...thread, messages };
}

/** Most steps a pin keeps; a long agent turn drops its oldest tool calls first. */
const MAX_STEPS = 200;

export function mergeStep(thread: Thread, step: ThreadStep): Thread {
    const current = thread.steps ?? [];
    const index = current.findIndex(s => s.id === step.id);
    let steps = index === -1 ? [...current, step] : current.map((s, i) => (i === index ? step : s));
    if (steps.length > MAX_STEPS) {
        const drop = steps.findIndex(s => s.parentId !== undefined && s.status !== 'running');
        steps = steps.filter((_, i) => i !== (drop === -1 ? 0 : drop));
    }
    return { ...thread, steps };
}

/** The latest few images to hold for the agent. Pasted ones go before the element's screenshot. */
function latestImages(images: ImageAttachment[]): ImageAttachment[] {
    let extra = images.length - MAX_HELD_ATTACHMENTS;
    return images.filter(image => !image.pasted || extra-- <= 0).slice(-MAX_HELD_ATTACHMENTS);
}

function imageCounts(attachments: ImageAttachment[]) {
    const pastedImages = attachments.filter(image => image.pasted).length;
    return { hasScreenshot: attachments.length > pastedImages, pastedImages };
}
