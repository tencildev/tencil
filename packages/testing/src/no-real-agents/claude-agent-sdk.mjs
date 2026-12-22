import { refuse } from './refuse.mjs';

/**
 * Stands in for `@anthropic-ai/claude-agent-sdk`: Claude Code is there to pick, without
 * models or sessions, and refuses the first message it gets.
 */
export function query({ prompt }) {
    const run = (async function* () {
        for await (const _ of prompt) yield refuse('Claude Code');
    })();
    return Object.assign(run, {
        interrupt: async () => {},
        close: () => {},
        setModel: async () => {},
        supportedModels: async () => [],
    });
}

export const listSessions = async () => [];
export const getSessionMessages = async () => [];
export const getSessionInfo = async () => undefined;
export const resolveSettings = async () => ({ effective: {}, provenance: {}, sources: [] });
