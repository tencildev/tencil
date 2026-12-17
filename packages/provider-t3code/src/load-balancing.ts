import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { t3Home } from './auth.ts';

/**
 * T3 Code's Auto balance, so pins land where a new T3 Code thread would. T3 Code picks the
 * machine in its app, not on its server, so there's nothing to call: this copies its
 * `chooseLoadBalancedEnvironment` (`packages/client-runtime/src/load-balancing.ts`) and reads
 * the weights the user set in T3 Code (Settings → Connections → load preference).
 */

/** What T3 Code's `server.getHostResources` reports, as its chooser reads it. */
export interface HostResources {
    /** Share of the CPU in use, 0 to 1; null when the machine doesn't know yet. */
    cpuUtilization: number | null;
    cpuCount: number;
    availableMemoryBytes: number;
    totalMemoryBytes: number;
}

export interface LoadBalancingCandidate {
    environmentId: string;
    resources: HostResources | null;
    /** When the resources were read here; T3 Code avoids comparing two machines' clocks. */
    receivedAt: number;
    weight: number;
}

/** A machine's weight when the user set none, as in T3 Code. */
export const DEFAULT_WEIGHT = 50;

/**
 * Copied from T3 Code: the machine with the most weighted spare CPU and memory. Machines
 * at weight 0, with stale readings, 95% CPU or 5% memory left are never picked.
 */
export function chooseLoadBalancedEnvironment(
    candidates: ReadonlyArray<LoadBalancingCandidate>,
    now: number,
): string | null {
    let selected: string | null = null;
    let bestScore = 0;
    for (const { environmentId, resources, receivedAt, weight } of candidates) {
        if (
            !resources ||
            !Number.isFinite(weight) ||
            weight <= 0 ||
            now - receivedAt > 15_000 ||
            receivedAt > now + 5_000 ||
            resources.cpuUtilization === null ||
            resources.cpuUtilization >= 0.95 ||
            resources.totalMemoryBytes <= 0 ||
            resources.cpuCount <= 0
        ) {
            continue;
        }
        const memoryAvailable = resources.availableMemoryBytes / resources.totalMemoryBytes;
        if (memoryAvailable <= 0.05) continue;
        const score =
            weight * resources.cpuCount * (1 - resources.cpuUtilization) * memoryAvailable;
        if (score > bestScore) {
            selected = environmentId;
            bestScore = score;
        }
    }
    return selected;
}

export interface LoadBalancingSettings {
    /** Auto balance is on in T3 Code; off (its default) unless the user turned it on. */
    enabled: boolean;
    /** Machine (`environmentId`) → weight; a machine left out weighs `DEFAULT_WEIGHT`. */
    weights: Record<string, number>;
}

/**
 * The user's Auto balance settings, from the file T3 Code's desktop app keeps its own
 * settings in. It isn't an API, so anything unexpected reads as off.
 */
export async function readLoadBalancingSettings(
    baseDir = t3Home(),
): Promise<LoadBalancingSettings> {
    const off: LoadBalancingSettings = { enabled: false, weights: {} };
    try {
        const raw = JSON.parse(
            await readFile(join(baseDir, 'userdata', 'client-settings.json'), 'utf8'),
        ) as { loadBalancingEnabled?: unknown; loadBalancingWeights?: unknown };
        if (raw.loadBalancingEnabled !== true) return off;
        const weights: Record<string, number> = {};
        if (raw.loadBalancingWeights && typeof raw.loadBalancingWeights === 'object') {
            for (const [id, weight] of Object.entries(raw.loadBalancingWeights)) {
                if (typeof weight === 'number' && Number.isFinite(weight)) weights[id] = weight;
            }
        }
        return { enabled: true, weights };
    } catch {
        return off;
    }
}

/** A machine as `/mcp`'s `t3_environment_read` describes it. */
export interface WireMachine {
    cpuCount?: number;
    cpuUsedPercent?: number;
    memoryAvailableGb?: number;
    memoryTotalGb?: number;
}

/** The same readings as `server.getHostResources`, rounded the way `/mcp` reports them. */
export function hostResources(machine: WireMachine | undefined): HostResources | null {
    if (
        !machine ||
        typeof machine.cpuCount !== 'number' ||
        typeof machine.memoryAvailableGb !== 'number' ||
        typeof machine.memoryTotalGb !== 'number'
    ) {
        return null;
    }
    const gb = 1024 ** 3;
    return {
        cpuUtilization:
            typeof machine.cpuUsedPercent === 'number' ? machine.cpuUsedPercent / 100 : null,
        cpuCount: machine.cpuCount,
        availableMemoryBytes: machine.memoryAvailableGb * gb,
        totalMemoryBytes: machine.memoryTotalGb * gb,
    };
}
