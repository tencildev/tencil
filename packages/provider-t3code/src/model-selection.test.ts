import { describe, expect, it } from 'vitest';
import {
    type ModelSources,
    modelOptions,
    pickedSelection,
    remoteModelOptions,
    resolveModelSelection,
    type WireServerProvider,
} from './model-selection.ts';

const codex: WireServerProvider = {
    instanceId: 'codex',
    driver: 'codex',
    displayName: 'Codex',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'gpt-6-astra', name: 'GPT-6 Astra', isDefault: true }],
};
const claude: WireServerProvider = {
    instanceId: 'claudeAgent',
    driver: 'claudeAgent',
    displayName: 'Claude',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [
        { slug: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
        { slug: 'claude-fable-5-1', name: 'Claude Fable 5.1', isDefault: true },
    ],
};
const cursor: WireServerProvider = {
    instanceId: 'cursor',
    driver: 'cursor',
    enabled: false,
    installed: false,
    status: 'disabled',
    models: [],
};

/** Signed out, which T3 Code doesn't always report as an error. */
const signedOut: WireServerProvider = {
    instanceId: 'antigravity',
    driver: 'antigravity',
    displayName: 'Antigravity',
    enabled: true,
    installed: true,
    status: 'warning',
    auth: { status: 'unauthenticated' },
    models: [{ slug: 'gemini-4-pro', name: 'Gemini 4 Pro', isDefault: true }],
};

const sources = (overrides: Partial<ModelSources> = {}): ModelSources => ({
    providers: [codex, claude, cursor],
    projectId: 'p1',
    recent: [],
    ...overrides,
});

describe('resolveModelSelection', () => {
    it("uses the project's own default once settings are folded", () => {
        expect(
            resolveModelSelection(
                sources({
                    settings: {
                        projectSettingsFolded: true,
                        projectSettingsOverrides: {
                            p1: {
                                defaultModelSelection: {
                                    instanceId: 'claudeAgent',
                                    model: 'claude-opus-5-5',
                                },
                            },
                        },
                        defaultModelSelection: { instanceId: 'codex', model: 'gpt-6-astra' },
                    },
                    // Stale once folded.
                    projectDefault: { instanceId: 'codex', model: 'gpt-6-astra' },
                }),
            ),
        ).toEqual({ instanceId: 'claudeAgent', model: 'claude-opus-5-5' });
    });

    it('uses the project record before settings are folded', () => {
        expect(
            resolveModelSelection(
                sources({
                    settings: { projectSettingsFolded: false },
                    projectDefault: { instanceId: 'claudeAgent', model: 'claude-opus-5-5' },
                }),
            ),
        ).toEqual({ instanceId: 'claudeAgent', model: 'claude-opus-5-5' });
    });

    it("falls back to the environment's default", () => {
        expect(
            resolveModelSelection(
                sources({
                    settings: {
                        projectSettingsFolded: true,
                        defaultModelSelection: {
                            instanceId: 'claudeAgent',
                            model: 'claude-fable-5-1',
                            options: [{ id: 'effort', value: 'high' }],
                        },
                    },
                }),
            ),
        ).toEqual({
            instanceId: 'claudeAgent',
            model: 'claude-fable-5-1',
            options: [{ id: 'effort', value: 'high' }],
        });
    });

    it('reuses the model of the newest thread when nothing is set', () => {
        expect(
            resolveModelSelection(
                sources({
                    settings: { projectSettingsFolded: true, defaultModelSelection: null },
                    recent: [
                        { instanceId: 'claudeAgent', model: 'claude-opus-5-5' },
                        { instanceId: 'codex', model: 'gpt-6-astra' },
                    ],
                }),
            ),
        ).toEqual({ instanceId: 'claudeAgent', model: 'claude-opus-5-5' });
    });

    it('skips defaults whose agent is turned off', () => {
        expect(
            resolveModelSelection(
                sources({
                    settings: { defaultModelSelection: { instanceId: 'cursor', model: 'auto' } },
                    recent: [{ instanceId: 'claudeAgent', model: 'claude-opus-5-5' }],
                }),
            ),
        ).toEqual({ instanceId: 'claudeAgent', model: 'claude-opus-5-5' });
    });

    it('skips defaults whose agent is signed out', () => {
        const selection = { instanceId: 'antigravity', model: 'gemini-4-pro' };
        const resolve = (provider: WireServerProvider) =>
            resolveModelSelection(
                sources({
                    providers: [provider, codex],
                    projectDefault: selection,
                    settings: { defaultModelSelection: selection },
                    recent: [selection],
                }),
            );
        expect(resolve(signedOut)).toEqual({ instanceId: 'codex', model: 'gpt-6-astra' });
        expect(resolve({ ...signedOut, auth: { status: 'authenticated' } })).toEqual(selection);
    });

    it('has none when every agent is signed out', () => {
        const providers = [signedOut, { ...codex, auth: { status: 'unauthenticated' } }];
        expect(resolveModelSelection(sources({ providers }))).toBeUndefined();
    });

    it("ends with the first ready agent's default model", () => {
        expect(resolveModelSelection(sources())).toEqual({
            instanceId: 'codex',
            model: 'gpt-6-astra',
        });
        expect(resolveModelSelection(sources({ providers: [cursor] }))).toBeUndefined();
    });
});

describe('modelOptions', () => {
    it('lists the models of agents that can start threads', () => {
        expect(modelOptions([codex, claude, cursor])).toEqual([
            { id: 'codex/gpt-6-astra', label: 'GPT-6 Astra', group: 'Codex', agent: 'codex' },
            {
                id: 'claudeAgent/claude-opus-5-5',
                label: 'Claude Opus 5.5',
                group: 'Claude',
                agent: 'claudeAgent',
            },
            {
                id: 'claudeAgent/claude-fable-5-1',
                label: 'Claude Fable 5.1',
                group: 'Claude',
                agent: 'claudeAgent',
            },
        ]);
    });
});

describe('models of a signed-out agent', () => {
    it('are left out', () => {
        expect(modelOptions([signedOut, codex]).map(model => model.id)).toEqual([
            'codex/gpt-6-astra',
        ]);
        expect(modelOptions([signedOut])).toEqual([]);
    });

    it.each([
        ['signed in', { status: 'authenticated' }],
        ['not checked yet', { status: 'unknown' }],
        ['a state this version does not know', { status: 'expiring' }],
        ['no state in it', {}],
        ['not sent, as by an older T3 Code', undefined],
    ])('stay when its sign-in is %s', (_, auth) => {
        const provider = { ...signedOut, auth };
        expect(modelOptions([provider]).map(model => model.id)).toEqual([
            'antigravity/gemini-4-pro',
        ]);
        expect(pickedSelection([provider], 'antigravity/gemini-4-pro')).toEqual({
            instanceId: 'antigravity',
            model: 'gemini-4-pro',
        });
    });
});

describe('pickedSelection', () => {
    it('parses a picked model, keeping slashes in its slug', () => {
        const openrouter = { ...codex, instanceId: 'opencode', driver: 'opencode' };
        expect(pickedSelection([openrouter], 'opencode/anthropic/claude')).toEqual({
            instanceId: 'opencode',
            model: 'anthropic/claude',
        });
    });

    it('drops picks whose agent is gone or signed out, and malformed ones', () => {
        expect(pickedSelection([codex, cursor], 'cursor/auto')).toBeUndefined();
        expect(pickedSelection([codex, signedOut], 'antigravity/gemini-4-pro')).toBeUndefined();
        expect(pickedSelection([codex], 'gpt-6-astra')).toBeUndefined();
        expect(pickedSelection([codex], undefined)).toBeUndefined();
    });
});

describe('remoteModelOptions', () => {
    const agent = (providerInstanceId: string, constraints?: string[]) => ({
        providerInstanceId,
        driverKind: 'codex',
        displayName: providerInstanceId,
        models: [{ id: 'gpt-6-astra', label: 'GPT-6 Astra' }],
        ...(constraints ? { constraints } : {}),
    });

    it('lists only agents with no constraints, the ones T3 Code says can run a task', () => {
        const models = remoteModelOptions([
            agent('ready', []),
            agent('older'),
            agent('disabled', ['Provider instance is disabled.']),
            agent('missing', ['Provider executable is not installed.']),
            agent('failing', ['Codex CLI exited with code 1.']),
            agent('signed-out', ['Provider is not authenticated.']),
            agent('no-driver', ['Provider driver is unavailable.']),
            agent('v1', ['No V2 provider adapter is registered.']),
        ]);
        expect(models.map(model => model.id)).toEqual(['ready/gpt-6-astra', 'older/gpt-6-astra']);
        expect(models[0]).toEqual({
            id: 'ready/gpt-6-astra',
            label: 'GPT-6 Astra',
            group: 'ready',
            agent: 'codex',
        });
    });
});
