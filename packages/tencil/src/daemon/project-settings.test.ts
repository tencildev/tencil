import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { ProjectProviders } from '@tencildev/bridge';
import { FakeAgentProvider } from '@tencildev/testing';
import { describe, expect, it } from 'vitest';
import { FileProjectSettings, projectSettingsPath } from './project-settings.ts';

function setup(path = join(mkdtempSync(join(tmpdir(), 'tencil-')), 'settings.json')) {
    const providers = new ProjectProviders({
        choices: [
            { id: 't3code', label: 'T3 Code' },
            { id: 'claude-code', label: 'Claude Code' },
        ],
        fallback: 't3code',
        create: id => new FakeAgentProvider({ id }),
        settings: new FileProjectSettings(path),
    });
    return { providers, path };
}

describe('FileProjectSettings', () => {
    it("sits next to the project's pins", () => {
        expect(projectSettingsPath('/Users/me/Code/eyes', '/data').split(sep).at(-1)).toMatch(
            /^eyes-[0-9a-f]{10}\.settings\.json$/,
        );
    });

    it("keeps the project's choices across restarts", async () => {
        const { providers, path } = setup();
        await providers.load();
        await providers.setDefault('claude-code');
        await providers.setModel('t3code', 'claudeAgent/claude-opus-5-5');
        await providers.setMachine('t3code', 'env-mac');
        await providers.setBatch(false);
        await providers.setRuler(false);
        await providers.setScreenshot(true);
        await providers.setOtherMachines(false);
        await providers.setWorkspace('worktree');
        await providers.setContext('Use Tailwind');
        expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
            version: 1,
            provider: 'claude-code',
            models: { t3code: 'claudeAgent/claude-opus-5-5' },
            machines: { t3code: 'env-mac' },
            batch: false,
            ruler: false,
            screenshot: true,
            otherMachines: false,
            workspace: 'worktree',
            context: 'Use Tailwind',
        });

        const reloaded = setup(path).providers;
        await reloaded.load();
        expect(reloaded.defaultId).toBe('claude-code');
        expect(reloaded.modelFor('t3code')).toBe('claudeAgent/claude-opus-5-5');
        expect(reloaded.batch).toBe(false);
        expect(reloaded.ruler).toBe(false);
        expect(reloaded.screenshot).toBe(true);
        expect(reloaded.workspace).toBe('worktree');
        expect(reloaded.otherMachines).toBe(false);
        // Off hides the picked machine; turning it back on brings the pick back.
        expect(reloaded.machineFor('t3code')).toBeUndefined();
        await reloaded.setOtherMachines(true);
        expect(reloaded.machineFor('t3code')).toBe('env-mac');
        expect(reloaded.context).toBe('Use Tailwind');
    });

    it('starts from the defaults without a file', async () => {
        const { providers } = setup();
        await providers.load();
        expect(providers.defaultId).toBe('t3code');
        expect(providers.batch).toBe(true);
        expect(providers.ruler).toBe(true);
        expect(providers.workspace).toBe('checkout');
        expect(providers.context).toBe('');
    });
});
