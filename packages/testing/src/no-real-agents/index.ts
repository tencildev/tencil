import { readFileSync, rmSync } from 'node:fs';

/**
 * The environment that keeps a daemon under test away from the agents on this machine:
 * they cost money and would edit the checkout the tests run from. Whatever picks an agent
 * (a saved setting, a test, a slow T3 Code), Claude Code and Codex are stand-ins there.
 * They refuse any work, and note that in the file `refusals` for `takeRefusals`.
 */
export function noRealAgents(refusals: string): Record<string, string> {
    const preload = new URL('preload.mjs', import.meta.url).href;
    return {
        // Not an argument of the daemon's: a daemon it starts itself, to update, gets it too.
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${preload}`.trim(),
        TENCIL_REFUSED_AGENTS: refusals,
        // Ensemble is an app the daemon talks to: nothing answers here.
        TENCIL_ENSEMBLE_URL: 'http://127.0.0.1:9',
    };
}

/** The agents that were refused since the last call, a sentence for each. */
export function takeRefusals(refusals: string): string[] {
    try {
        return readFileSync(refusals, 'utf8').split('\n').filter(Boolean);
    } catch {
        return [];
    } finally {
        rmSync(refusals, { force: true });
    }
}
