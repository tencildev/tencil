import type { ProviderModel } from '@tencildev/protocol';
import type { ModelSelection } from './protocols/adapter.ts';

export interface WireServerProvider {
    instanceId: string;
    driver?: string;
    displayName?: string;
    enabled: boolean;
    installed: boolean;
    status: string;
    /** `authenticated`, `unauthenticated` or `unknown`; absent on servers that don't send it. */
    auth?: { status?: string };
    models: Array<{ slug: string; name?: string; isDefault?: boolean; isCustom?: boolean }>;
}

/** The part of T3 Code's server settings that decides which model new threads use. */
export interface WireModelSettings {
    defaultModelSelection?: ModelSelection | null;
    projectSettingsOverrides?: Record<string, { defaultModelSelection?: ModelSelection | null }>;
    /** Once folded, project defaults live in the overrides, not on the project record. */
    projectSettingsFolded?: boolean;
}

export interface ModelSources {
    providers: WireServerProvider[];
    /** Absent on servers that don't send settings with their config. */
    settings?: WireModelSettings;
    projectId: string;
    /** The default stored on the project record (before settings were folded). */
    projectDefault?: ModelSelection | null;
    /** Models of the user's own threads in this project, newest first. */
    recent: ModelSelection[];
}

/**
 * What a new thread runs on when nothing is picked, following T3 Code's
 * composer: the project's default, then the environment's default. T3 Code
 * otherwise reuses the model last used in that window, which only the window
 * knows, so the closest stand-in is the user's most recent thread in this
 * project. Without any of those: the first ready agent and its default model.
 */
export function resolveModelSelection(sources: ModelSources): ModelSelection | undefined {
    const { settings } = sources;
    const usable = usableProviders(sources.providers);
    const candidates = [
        settings?.projectSettingsFolded
            ? settings.projectSettingsOverrides?.[sources.projectId]?.defaultModelSelection
            : sources.projectDefault,
        settings?.defaultModelSelection,
        ...sources.recent,
    ];
    for (const candidate of candidates) {
        if (candidate && runsOn(usable, candidate)) return candidate;
    }
    const provider = usable.find(p => p.status === 'ready') ?? usable[0];
    const model = provider?.models.find(m => m.isDefault) ?? provider?.models[0];
    return provider && model ? { instanceId: provider.instanceId, model: model.slug } : undefined;
}

/** Every model of every agent that can start a thread, in T3 Code's order. */
export function modelOptions(providers: WireServerProvider[]): ProviderModel[] {
    return usableProviders(providers).flatMap(provider =>
        provider.models.map(model => ({
            id: modelId({ instanceId: provider.instanceId, model: model.slug }),
            label: model.name ?? model.slug,
            group: provider.displayName ?? provider.instanceId,
            agent: provider.driver ?? provider.instanceId,
        })),
    );
}

/** One agent in the answer of `orchestrator_capabilities`, which lists a linked machine's models. */
export interface WireCapabilityProvider {
    providerInstanceId: string;
    driverKind?: string;
    displayName?: string;
    /** T3 Code's short list: the agent's main models, not every one it has. */
    models: Array<{
        id: string;
        label?: string;
        /** What can be set on it, such as reasoning effort. */
        options?: Array<{ id: string; values: Array<string | boolean> }>;
    }>;
    /**
     * Why the agent can't run a thread now. T3 Code's `providerConstraints` adds one for an
     * agent that is disabled (or turned off for the project), not installed, in an error or
     * disabled state (its own message), not signed in, whose driver is unavailable, or that
     * has no V2 adapter. Its `canRunChildTask` is just "no constraints", and it refuses to
     * delegate to an agent with any, so any entry hides the agent's models here too.
     */
    constraints?: string[];
}

/** The models of a linked machine's agents that can start a thread, in the same shape as here. */
export function remoteModelOptions(providers: WireCapabilityProvider[]): ProviderModel[] {
    return usableRemotely(providers).flatMap(provider =>
        provider.models.map(model => ({
            id: modelId({ instanceId: provider.providerInstanceId, model: model.id }),
            label: model.label ?? model.id,
            group: provider.displayName ?? provider.providerInstanceId,
            agent: provider.driverKind ?? provider.providerInstanceId,
        })),
    );
}

/** The instance ids of a linked machine's agents that can start a thread. */
export function remoteAgents(providers: WireCapabilityProvider[]): string[] {
    return usableRemotely(providers).map(provider => provider.providerInstanceId);
}

/**
 * A selection from this machine, for a linked one: with only the options its model has there,
 * as T3 Code refuses a thread with any other.
 */
export function remoteSelection(
    providers: WireCapabilityProvider[],
    { instanceId, model, options }: ModelSelection,
): ModelSelection {
    const there = providers
        .find(provider => provider.providerInstanceId === instanceId)
        ?.models.find(candidate => candidate.id === model)?.options;
    const known = (Array.isArray(options) ? options : []).filter(
        (option: { id?: unknown; value?: unknown }) =>
            there?.some(
                ({ id, values }) =>
                    id === option.id && values.some(candidate => candidate === option.value),
            ),
    );
    return { instanceId, model, ...(known.length > 0 ? { options: known } : {}) };
}

/** A picked model, if its agent can still start threads. */
export function pickedSelection(
    providers: WireServerProvider[],
    id: string | undefined,
): ModelSelection | undefined {
    const selection = id ? parseModelId(id) : undefined;
    return selection && runsOn(usableProviders(providers), selection) ? selection : undefined;
}

/** Instance ids never contain a slash; model slugs may (`anthropic/claude-…`). */
export function modelId(selection: ModelSelection): string {
    return `${selection.instanceId}/${selection.model}`;
}

export function parseModelId(id: string): ModelSelection | undefined {
    const slash = id.indexOf('/');
    if (slash <= 0 || slash === id.length - 1) return undefined;
    return { instanceId: id.slice(0, slash), model: id.slice(slash + 1) };
}

function usableRemotely(providers: WireCapabilityProvider[]): WireCapabilityProvider[] {
    return providers.filter(provider => !provider.constraints?.length);
}

/**
 * The agents of this machine that can start a thread. Some are signed out without being in an
 * error state; only a plain `unauthenticated` counts, as `unknown` may just not be checked yet.
 */
function usableProviders(providers: WireServerProvider[]): WireServerProvider[] {
    return providers.filter(
        provider =>
            provider.enabled &&
            provider.installed &&
            provider.status !== 'error' &&
            provider.status !== 'disabled' &&
            provider.auth?.status !== 'unauthenticated',
    );
}

function runsOn(usable: WireServerProvider[], selection: ModelSelection): boolean {
    return Boolean(selection.model) && usable.some(p => p.instanceId === selection.instanceId);
}
