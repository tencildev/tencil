import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { noRealAgents, takeRefusals } from './index.ts';

/**
 * Runs a script the way a daemon under test runs. The only `codex` and `claude` on its PATH
 * leave a file behind when they start, so a guard that fails never reaches a real agent.
 */
function run(script: string) {
    const dir = mkdtempSync(join(tmpdir(), 'tencil-no-real-agents-'));
    const started = join(dir, 'started');
    for (const name of ['codex', 'claude', 'other-agent']) {
        writeFileSync(join(dir, name), `#!/bin/sh\ntouch "${started}"\n`);
        chmodSync(join(dir, name), 0o755);
        writeFileSync(join(dir, `${name}.cmd`), `@echo off\r\ntype nul > "${started}"\r\n`);
    }
    const refusals = join(dir, 'refusals.log');
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        encoding: 'utf8',
        env: {
            SystemRoot: process.env.SystemRoot,
            PATH: [dir, '/usr/bin', '/bin'].join(delimiter),
            AGENTS: dir,
            ...noRealAgents(refusals),
        },
    });
    return {
        output: result.stdout + result.stderr,
        refusals: takeRefusals(refusals),
        started: existsSync(started),
    };
}

describe('a daemon without real agents', { timeout: 30_000 }, () => {
    it('gets a Claude Code that refuses its first message', () => {
        const { output, refusals } = run(`
            const sdk = await import('@anthropic-ai/claude-agent-sdk');
            const run = sdk.query({ prompt: (async function* () { yield {}; })() });
            console.log(await run.supportedModels(), await sdk.listSessions());
            await run.next().catch(error => console.log(error.message));
        `);
        const reason = 'Browser tests never start a real agent: refused Claude Code';
        expect(output).toBe(`[] []\n${reason}\n`);
        expect(refusals).toEqual([reason]);
    });

    it('gets a Codex that lists nothing and refuses to start a thread', () => {
        const { output, refusals, started } = run(`
            import { spawn } from 'node:child_process';
            import { join } from 'node:path';
            const codex = spawn(join(process.env.AGENTS, 'codex'), ['app-server']);
            codex.stdout.pipe(process.stdout);
            codex.stdin.write('{"id":1,"method":"thread/list"}\\n');
            codex.stdin.end('{"id":2,"method":"thread/start"}\\n');
        `);
        const reason = 'Browser tests never start a real agent: refused Codex (thread/start)';
        expect(
            output
                .trim()
                .split('\n')
                .map(line => JSON.parse(line)),
        ).toEqual([
            { id: 1, result: { data: [], nextCursor: null } },
            { id: 2, error: { code: -32603, message: reason } },
        ]);
        expect(refusals).toEqual([reason]);
        expect(started).toBe(false);
    });

    it.each(['claude', 'other-agent'])('cannot start %s', name => {
        const { output, refusals, started } = run(`
            import { execFile } from 'node:child_process';
            try { execFile('${name}', []); } catch (error) { console.log(error.message); }
        `);
        const reason = `Browser tests never start a real agent: refused "${name}"`;
        expect(output).toBe(`${reason}\n`);
        expect(refusals).toEqual([reason]);
        expect(started).toBe(false);
    });

    it.each(['spawnSync', 'execFileSync', 'execSync'])('cannot start one with %s', method => {
        const { output, refusals, started } = run(`
            import { ${method} } from 'node:child_process';
            try { ${method}('claude'); } catch (error) { console.log(error.message); }
        `);
        const reason = 'Browser tests never start a real agent: refused "claude"';
        expect(output).toBe(`${reason}\n`);
        expect(refusals).toEqual([reason]);
        expect(started).toBe(false);
    });

    // As the daemon starts npm's `.cmd` files there.
    it.runIf(process.platform === 'win32')('sees what cmd.exe is asked to run', () => {
        const { output, refusals, started } = run(`
            import { spawn } from 'node:child_process';
            import { join } from 'node:path';
            const command = '"' + join(process.env.AGENTS, 'codex.cmd') + '"';
            const codex = spawn(command, ['app-server'], { shell: true });
            codex.stdout.pipe(process.stdout);
            codex.stdin.end('{"id":1,"method":"thread/list"}\\n');
            try { spawn('claude.cmd', [], { shell: true }); } catch {}
        `);
        expect(JSON.parse(output)).toEqual({ id: 1, result: { data: [], nextCursor: null } });
        expect(refusals).toEqual(['Browser tests never start a real agent: refused "claude"']);
        expect(started).toBe(false);
    });

    it('can still run what the daemon needs', () => {
        const { output, refusals } = run(`
            import { execFile } from 'node:child_process';
            execFile(process.execPath, ['-p', '1 + 1'], (_, stdout) => console.log(stdout.trim()));
        `);
        expect(output).toBe('2\n');
        expect(refusals).toEqual([]);
    });
});
