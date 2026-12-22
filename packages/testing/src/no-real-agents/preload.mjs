import { ChildProcess } from 'node:child_process';
import { registerHooks } from 'node:module';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refuse } from './refuse.mjs';

/**
 * Runs inside a daemon under test before its own code (`noRealAgents`), so that no agent
 * a developer has installed and signed in can start there, whichever one the daemon picks.
 * Claude Code and Codex are replaced by stand-ins that take no work. Any other program has
 * to be one the daemon is known to need.
 */
const CLAUDE_SDK = /@anthropic-ai[\\/]claude-agent-sdk(?:[\\/]|$)/;
const CODEX = fileURLToPath(new URL('codex.mjs', import.meta.url));

/** What the daemon runs to find a page's project, read its repository, pair and update. */
const NEEDED = new Set(
    ['docker', 'git', 'lsof', 'netstat', 'node', 'npm', 'powershell', 'ps', 'ss', 't3'].concat(
        program(process.execPath),
    ),
);

registerHooks({
    resolve(specifier, context, next) {
        return CLAUDE_SDK.test(specifier)
            ? { url: new URL('claude-agent-sdk.mjs', import.meta.url).href, shortCircuit: true }
            : next(specifier, context);
    },
});

// Under `spawn`, `execFile`, `exec` and `fork` alike, however they were imported.
const start = ChildProcess.prototype.spawn;
ChildProcess.prototype.spawn = function (options) {
    const name = program(options.file);
    if (name === 'codex') {
        return start.call(this, {
            ...options,
            file: process.execPath,
            args: [process.execPath, CODEX],
        });
    }
    if (!NEEDED.has(name)) refuse(`"${name}"`);
    return start.call(this, options);
};

function program(file) {
    return basename(file)
        .toLowerCase()
        .replace(/\.(exe|cmd|bat)$/, '');
}
