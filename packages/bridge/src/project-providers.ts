import type { Provider, ProviderOption, Workspace } from '@tencildev/protocol';

/** What a project picked in the overlay's settings. */
export interface SavedProjectSettings {
    /** The provider new pins go to; unset means the host's fallback. */
    provider?: string;
    /** Model picked per provider for new threads; unset means the provider's default. */
    models?: Record<string, string>;
    /** Machine picked per provider for new threads; unset means the provider's default. */
    machines?: Record<string, string>;
    /** Queue new comments and send them together; on when unset. */
    batch?: boolean;
    /** Offer the ruler in the overlay's toolbar; on when unset. */
    ruler?: boolean;
    /** Offer a screenshot of the element in the comment box; off when unset. */
    screenshot?: boolean;
    /** Offer other machines for new threads; on when unset. */
    otherMachines?: boolean;
    /** Where new threads work, for providers that can start one in a worktree; the checkout when unset. */
    workspace?: Workspace;
    /** Instructions that go with every pin of this project. */
    context?: string;
}

/**
 * Where a project's settings live: a file next to its pins for the daemon,
 * a database row for a hosted runner.
 */
export interface ProjectSettingsStore {
    /** The saved settings, or undefined when the project has none yet. */
    load(): Promise<SavedProjectSettings | undefined>;
    save(settings: SavedProjectSettings): Promise<void>;
}

export interface ProjectProvidersOptions {
    /** Providers the project can pick from. */
    choices: ProviderOption[];
    /** Used until the project picks one, e.g. the daemon's `--provider`. */
    fallback: string;
    /** Builds a choice's provider; called once per id, on first use. */
    create: (id: string) => Provider;
    /** Where the project's choices are saved; in memory only when absent. */
    settings?: ProjectSettingsStore;
}

/**
 * The providers of one project. New pins go to the project's default, which
 * the overlay's settings change; existing pins keep the provider they were
 * made with. Providers are created and started on first use.
 */
export class ProjectProviders {
    readonly choices: ProviderOption[];
    readonly #options: ProjectProvidersOptions;
    readonly #providers = new Map<string, Provider>();
    readonly #listeners = new Set<() => void>();
    readonly #settingsListeners = new Set<() => void>();
    #chosen: string | undefined;
    #models: Record<string, string> = {};
    #machines: Record<string, string> = {};
    /** On unless the project turns it off. */
    #batch = true;
    /** On unless the project turns it off. */
    #ruler = true;
    /** Off unless the project turns it on. */
    #screenshot = false;
    /** On unless the project turns it off. */
    #otherMachines = true;
    #workspace: Workspace = 'checkout';
    #context = '';

    constructor(options: ProjectProvidersOptions) {
        this.#options = options;
        this.choices = options.choices;
    }

    /**
     * Ready-made providers, the first being the default. Each is started
     * here; `settings` keeps the project's picks (in memory when absent).
     */
    static of(providers: Provider | Provider[], settings?: ProjectSettingsStore): ProjectProviders {
        const list = Array.isArray(providers) ? providers : [providers];
        const [first] = list;
        if (!first) throw new Error('ProjectProviders.of needs at least one provider');
        const result = new ProjectProviders({
            choices: list.map(provider => ({ id: provider.id, label: provider.label })),
            fallback: first.id,
            create: id => list.find(provider => provider.id === id) ?? first,
            settings,
        });
        for (const provider of list) result.get(provider.id);
        return result;
    }

    async load(): Promise<void> {
        const saved = await this.#options.settings?.load();
        if (saved) {
            this.#chosen = saved.provider;
            this.#models = saved.models ?? {};
            this.#machines = saved.machines ?? {};
            this.#batch = saved.batch ?? true;
            this.#ruler = saved.ruler ?? true;
            this.#screenshot = saved.screenshot ?? false;
            this.#otherMachines = saved.otherMachines ?? true;
            this.#workspace = saved.workspace ?? 'checkout';
            this.#context = saved.context ?? '';
        }
    }

    get defaultId(): string {
        const chosen = this.#chosen;
        return chosen && this.choices.some(choice => choice.id === chosen)
            ? chosen
            : this.#options.fallback;
    }

    default(): Provider {
        return this.get(this.defaultId);
    }

    /** Can pins of this provider be served (a choice, or one already running)? */
    has(id: string): boolean {
        return this.#providers.has(id) || this.choices.some(choice => choice.id === id);
    }

    get(id: string): Provider {
        let provider = this.#providers.get(id);
        if (!provider) {
            provider = this.#options.create(id);
            this.#providers.set(id, provider);
            // Pins record the provider's own id; let them find it under that too.
            if (provider.id !== id) this.#providers.set(provider.id, provider);
            void provider.start();
        }
        return provider;
    }

    async setDefault(id: string): Promise<void> {
        if (!this.choices.some(choice => choice.id === id)) {
            throw new Error(`Unknown provider "${id}"`);
        }
        if (id === this.defaultId) return;
        this.#chosen = id;
        await this.#save();
        for (const listener of this.#listeners) listener();
    }

    /** The model picked for a provider's new threads, if any. */
    modelFor(id: string): string | undefined {
        return this.#models[id];
    }

    async setModel(id: string, model: string | null): Promise<void> {
        if ((this.#models[id] ?? null) === model) return;
        const { [id]: _previous, ...rest } = this.#models;
        this.#models = model ? { ...rest, [id]: model } : rest;
        await this.#save();
        for (const listener of this.#settingsListeners) listener();
    }

    /** The machine picked for a provider's new threads, if any (none while other machines are off). */
    machineFor(id: string): string | undefined {
        return this.#otherMachines ? this.#machines[id] : undefined;
    }

    async setMachine(id: string, machine: string | null): Promise<void> {
        if ((this.#machines[id] ?? null) === machine) return;
        const { [id]: _previous, ...rest } = this.#machines;
        this.#machines = machine ? { ...rest, [id]: machine } : rest;
        await this.#save();
        for (const listener of this.#settingsListeners) listener();
    }

    get batch(): boolean {
        return this.#batch;
    }

    async setBatch(on: boolean): Promise<void> {
        if (on === this.#batch) return;
        this.#batch = on;
        await this.#save();
        for (const listener of this.#settingsListeners) listener();
    }

    get ruler(): boolean {
        return this.#ruler;
    }

    async setRuler(on: boolean): Promise<void> {
        if (on === this.#ruler) return;
        this.#ruler = on;
        await this.#save();
        for (const listener of this.#settingsListeners) listener();
    }

    /** The comment box offers to attach a screenshot of the element. */
    get screenshot(): boolean {
        return this.#screenshot;
    }

    async setScreenshot(on: boolean): Promise<void> {
        if (on === this.#screenshot) return;
        this.#screenshot = on;
        await this.#save();
        for (const listener of this.#settingsListeners) listener();
    }

    /** New threads may run on other machines; off keeps them here, and the pick is kept for later. */
    get otherMachines(): boolean {
        return this.#otherMachines;
    }

    async setOtherMachines(on: boolean): Promise<void> {
        if (on === this.#otherMachines) return;
        this.#otherMachines = on;
        await this.#save();
        for (const listener of this.#settingsListeners) listener();
    }

    /**
     * Where new threads work, as picked. Only a provider whose `info().worktree` is
     * available gets `worktree`; see `workspaceFor`.
     */
    get workspace(): Workspace {
        return this.#workspace;
    }

    /** Where a provider's new thread works: the pick, unless the provider can't do it now. */
    workspaceFor(provider: Provider): Workspace {
        return this.#workspace === 'worktree' && provider.info().worktree?.available
            ? 'worktree'
            : 'checkout';
    }

    async setWorkspace(workspace: Workspace): Promise<void> {
        if (workspace === this.#workspace) return;
        this.#workspace = workspace;
        await this.#save();
        for (const listener of this.#settingsListeners) listener();
    }

    /** The project's instructions for every pin, empty when there are none. */
    get context(): string {
        return this.#context;
    }

    async setContext(context: string): Promise<void> {
        if (context === this.#context) return;
        this.#context = context;
        await this.#save();
        for (const listener of this.#settingsListeners) listener();
    }

    /** Fires when a picked model, machine or workspace, batching, the ruler, the screenshot, other machines or the context changes. */
    onSettingsChange(listener: () => void): () => void {
        this.#settingsListeners.add(listener);
        return () => this.#settingsListeners.delete(listener);
    }

    onDefaultChange(listener: () => void): () => void {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }

    async dispose(): Promise<void> {
        await Promise.all([...new Set(this.#providers.values())].map(p => p.dispose()));
        this.#providers.clear();
    }

    async #save(): Promise<void> {
        await this.#options.settings?.save({
            provider: this.#chosen,
            models: this.#models,
            machines: this.#machines,
            batch: this.#batch,
            ruler: this.#ruler,
            screenshot: this.#screenshot,
            otherMachines: this.#otherMachines,
            workspace: this.#workspace,
            ...(this.#context ? { context: this.#context } : {}),
        });
    }
}
