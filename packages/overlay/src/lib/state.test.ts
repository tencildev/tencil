import type { ProjectSettings, ProviderInfo } from '@tencildev/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The overlay's state reads the page's address as it loads.
vi.hoisted(() => {
    vi.stubGlobal('location', { href: 'http://localhost:3000/' });
});

import { provider, settings } from './connection.ts';
import { workspaceChoice } from './state.ts';

const T3: ProviderInfo = { id: 't3code', label: 'T3 Code', state: 'ready' };
const SETTINGS: ProjectSettings = {
    provider: 't3code',
    providers: [{ id: 't3code', label: 'T3 Code' }],
    batch: false,
    ruler: true,
    context: '',
};

afterEach(() => {
    provider.value = null;
    settings.value = null;
});

describe('workspaceChoice', () => {
    it('offers nothing for an agent that only works in the checkout', () => {
        provider.value = T3;
        settings.value = { ...SETTINGS, workspace: 'worktree' };
        expect(workspaceChoice.value).toBeNull();
    });

    it("starts in the checkout, then follows the project's pick", () => {
        provider.value = { ...T3, worktree: { available: true } };
        settings.value = SETTINGS;
        expect(workspaceChoice.value?.current).toBe('checkout');
        settings.value = { ...SETTINGS, workspace: 'worktree' };
        expect(workspaceChoice.value?.current).toBe('worktree');
    });

    it("shows the checkout, and keeps the pick, while a worktree can't be made", () => {
        const worktree = { available: false, detail: 'Update T3 Code' };
        provider.value = { ...T3, worktree };
        settings.value = { ...SETTINGS, workspace: 'worktree' };
        expect(workspaceChoice.value).toEqual({ current: 'checkout', worktree });
        expect(settings.value.workspace).toBe('worktree');
    });
});
