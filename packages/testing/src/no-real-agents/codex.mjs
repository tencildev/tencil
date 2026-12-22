import { createInterface } from 'node:readline';
import { refuse } from './refuse.mjs';

/**
 * Stands in for `codex app-server`: signed in, without models or threads, and refuses to
 * start one. The daemon also starts Codex only to ask for its projects, which is fine.
 */
const ANSWERS = {
    initialize: {},
    'account/read': { account: { type: 'chatgpt' }, requiresOpenaiAuth: true },
    'config/read': { config: {}, origins: {} },
    'model/list': { data: [], nextCursor: null },
    'thread/list': { data: [], nextCursor: null },
};

function answer(method) {
    return ANSWERS[method] ?? refuse(`Codex (${method})`);
}

createInterface({ input: process.stdin }).on('line', line => {
    const { id, method } = JSON.parse(line);
    if (id === undefined) return;
    let reply;
    try {
        reply = { id, result: answer(method) };
    } catch (error) {
        reply = { id, error: { code: -32603, message: error.message } };
    }
    process.stdout.write(`${JSON.stringify(reply)}\n`);
});
