import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_PORT } from '../daemon/server.ts';
import { stopDaemon } from './background.ts';
import { type DaemonCommand, daemonArgs } from './daemon-command.ts';

/**
 * What the service is called on each platform. A daemon on another port (a
 * second setup, a test run) gets its own, so it never replaces the default one.
 */
export interface ServiceNames {
    label: string;
    unit: string;
    task: string;
}

export function serviceNames(port = DEFAULT_PORT): ServiceNames {
    const own = port !== DEFAULT_PORT;
    return {
        label: own ? `dev.tencil.daemon.${port}` : 'dev.tencil.daemon',
        unit: own ? `tencil-${port}.service` : 'tencil.service',
        task: own ? `Tencil ${port}` : 'Tencil',
    };
}

/**
 * What the daemon needs from the shell that installed it. launchd and systemd
 * start it with a bare PATH (`/usr/bin:/bin`), where nvm's npm and npx, which
 * it runs to pair and to install the Claude Agent SDK, can't be found; and a
 * custom XDG_CONFIG_HOME or T3CODE_HOME must reach it, or it reads another
 * data folder than the CLI. npx's and npm's own folders (anything in node_modules) are left out of PATH.
 */
export function serviceEnvironment(
    command: DaemonCommand,
    env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
    const separator = process.platform === 'win32' ? ';' : ':';
    const entries = [dirname(command.node), ...(env.PATH ?? '').split(separator)].filter(
        entry => entry && !/[\\/](?:_npx|node_modules)[\\/]/.test(entry),
    );
    const environment: Record<string, string> = { PATH: [...new Set(entries)].join(separator) };
    if (env.XDG_CONFIG_HOME) environment.XDG_CONFIG_HOME = env.XDG_CONFIG_HOME;
    if (env.T3CODE_HOME) environment.T3CODE_HOME = env.T3CODE_HOME;
    return environment;
}

export function launchdPlist(
    command: DaemonCommand,
    logPath: string,
    environment: Record<string, string> = {},
): string {
    const args = [command.node, ...daemonArgs(command)]
        .map(arg => `    <string>${escapeXml(arg)}</string>`)
        .join('\n');
    const variables = Object.entries(environment)
        .map(
            ([key, value]) =>
                `    <key>${escapeXml(key)}</key>\n    <string>${escapeXml(value)}</string>`,
        )
        .join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${serviceNames(command.port).label}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${variables}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;
}

export function systemdUnit(
    command: DaemonCommand,
    environment: Record<string, string> = {},
): string {
    const variables = Object.entries(environment)
        .map(([key, value]) => `Environment="${key}=${value}"\n`)
        .join('');
    return `[Unit]
Description=Tencil daemon

[Service]
${variables}ExecStart=${[command.node, ...daemonArgs(command)].map(arg => `"${arg}"`).join(' ')}
Restart=on-failure

[Install]
WantedBy=default.target
`;
}

export function windowsTaskCommand(command: DaemonCommand): string {
    return [command.node, ...daemonArgs(command)].map(arg => `"${arg}"`).join(' ');
}

const launchAgent = (names: ServiceNames) =>
    join(homedir(), 'Library', 'LaunchAgents', `${names.label}.plist`);
const systemdUnitPath = (names: ServiceNames) =>
    join(homedir(), '.config', 'systemd', 'user', names.unit);
const launchdDomain = () => `gui/${process.getuid?.() ?? 501}`;

/** Whether Tencil is set up to start at login, serving `port`. */
export function isServiceInstalled(port = DEFAULT_PORT): boolean {
    return servicePort(readServiceDefinition(serviceNames(port))) === port;
}

/** The daemon port in a launchd plist, systemd unit or scheduled task definition. */
export function servicePort(definition: string | undefined): number | undefined {
    const match = definition?.match(/--port(?:<\/string>\s*<string>|"?\s+"?|&quot;\s*&quot;)(\d+)/);
    return match?.[1] ? Number(match[1]) : undefined;
}

/**
 * How long Windows may take to look up a scheduled task, normally a fraction of
 * a second. Every `start` and `stop` asks, so without a limit a Task Scheduler
 * that doesn't answer would hang them forever. Out of time counts as "not
 * installed": the daemon is then started or stopped directly.
 */
const TASK_QUERY_TIMEOUT_MS = 5_000;

/** The launchd plist, systemd unit or scheduled task behind `names`, if installed. */
export function readServiceDefinition(names: ServiceNames): string | undefined {
    try {
        switch (process.platform) {
            case 'darwin':
                return readFileSync(launchAgent(names), 'utf8');
            case 'linux':
                return readFileSync(systemdUnitPath(names), 'utf8');
            case 'win32':
                return execFileSync('schtasks', ['/Query', '/TN', names.task, '/XML'], {
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'ignore'],
                    timeout: TASK_QUERY_TIMEOUT_MS,
                });
            default:
                return undefined;
        }
    } catch {
        return undefined;
    }
}

/** Install (or replace) the login service and start the daemon through it. */
export async function installService(command: DaemonCommand, dataDir: string): Promise<string> {
    const logPath = join(dataDir, 'daemon.log');
    const names = serviceNames(command.port);
    const { unit: unitName, task } = names;
    mkdirSync(dataDir, { recursive: true });

    // Stop the old service first (launchd would restart its daemon), then any
    // daemon started by hand, so the new one gets the port.
    switch (process.platform) {
        case 'darwin': {
            const plist = launchAgent(names);
            quietly('launchctl', ['bootout', launchdDomain(), plist]);
            await stopDaemon(command.port);
            mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
            writeFileSync(plist, launchdPlist(command, logPath, serviceEnvironment(command)));
            execFileSync('launchctl', ['bootstrap', launchdDomain(), plist]);
            return plist;
        }
        case 'linux': {
            const unit = systemdUnitPath(names);
            quietly('systemctl', ['--user', 'stop', unitName]);
            await stopDaemon(command.port);
            mkdirSync(join(homedir(), '.config', 'systemd', 'user'), { recursive: true });
            writeFileSync(unit, systemdUnit(command, serviceEnvironment(command)));
            execFileSync('systemctl', ['--user', 'daemon-reload']);
            // Keep systemd's "Created symlink…" out of the output; errors still throw.
            execFileSync('systemctl', ['--user', 'enable', '--now', unitName], {
                stdio: ['ignore', 'ignore', 'pipe'],
            });
            return unit;
        }
        case 'win32':
            quietly('schtasks', ['/End', '/TN', task]);
            await stopDaemon(command.port);
            execFileSync('schtasks', [
                '/Create',
                '/F',
                '/SC',
                'ONLOGON',
                '/TN',
                task,
                '/TR',
                windowsTaskCommand(command),
            ]);
            execFileSync('schtasks', ['/Run', '/TN', task]);
            return `Task Scheduler: ${task}`;
        default:
            throw new Error(
                `Login service isn't supported on ${process.platform}; use \`tencil start\`.`,
            );
    }
}

/** Stop the service's daemon until the next login, without uninstalling it. */
export async function stopService(port = DEFAULT_PORT): Promise<void> {
    const names = serviceNames(port);
    const { unit, task } = names;
    switch (process.platform) {
        case 'darwin':
            quietly('launchctl', ['bootout', launchdDomain(), launchAgent(names)]);
            break;
        case 'linux':
            quietly('systemctl', ['--user', 'stop', unit]);
            break;
        case 'win32':
            quietly('schtasks', ['/End', '/TN', task]);
            break;
    }
    await stopDaemon(port);
}

export async function uninstallService(port = DEFAULT_PORT): Promise<void> {
    removeService(serviceNames(port));
    await stopDaemon(port);
}

/** Unload and delete the service behind `names`, wherever it is in its life. */
export function removeService(names: ServiceNames): void {
    switch (process.platform) {
        case 'darwin':
            quietly('launchctl', ['bootout', launchdDomain(), launchAgent(names)]);
            rmSync(launchAgent(names), { force: true });
            break;
        case 'linux':
            quietly('systemctl', ['--user', 'disable', '--now', names.unit]);
            rmSync(systemdUnitPath(names), { force: true });
            quietly('systemctl', ['--user', 'daemon-reload']);
            break;
        case 'win32':
            quietly('schtasks', ['/End', '/TN', names.task]);
            quietly('schtasks', ['/Delete', '/F', '/TN', names.task]);
            break;
    }
}

/** Run a command whose failure only means "nothing to do" (not loaded, already gone). */
function quietly(command: string, args: string[]): void {
    try {
        execFileSync(command, args, { stdio: 'ignore' });
    } catch {
        // Nothing to stop or remove.
    }
}

function escapeXml(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
