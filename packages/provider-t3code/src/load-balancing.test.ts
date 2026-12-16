import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    chooseLoadBalancedEnvironment,
    type HostResources,
    hostResources,
    readLoadBalancingSettings,
} from './load-balancing.ts';

const NOW = 1_000_000;
const machine = (cpuUtilization: number | null, free = 8, cpuCount = 8): HostResources => ({
    cpuUtilization,
    cpuCount,
    availableMemoryBytes: free * 2 ** 30,
    totalMemoryBytes: 16 * 2 ** 30,
});
const candidate = (environmentId: string, resources: HostResources | null, weight = 50) => ({
    environmentId,
    resources,
    receivedAt: NOW,
    weight,
});

describe('chooseLoadBalancedEnvironment (as in T3 Code)', () => {
    it('picks the most weighted spare CPU and memory', () => {
        const busy = candidate('busy', machine(0.8));
        const calm = candidate('calm', machine(0.2));
        expect(chooseLoadBalancedEnvironment([busy, calm], NOW)).toBe('calm');
        // A heavier weight outweighs a busier CPU.
        expect(
            chooseLoadBalancedEnvironment(
                [
                    { ...busy, weight: 100 },
                    { ...calm, weight: 10 },
                ],
                NOW,
            ),
        ).toBe('busy');
    });

    it('never picks a machine at weight 0, nearly full, or with stale or missing readings', () => {
        expect(
            chooseLoadBalancedEnvironment(
                [
                    candidate('off', machine(0.1), 0),
                    candidate('cpu', machine(0.95)),
                    candidate('memory', machine(0.1, 0.5)),
                    candidate('unknown', machine(null)),
                    candidate('none', null),
                    { ...candidate('stale', machine(0.1)), receivedAt: NOW - 20_000 },
                ],
                NOW,
            ),
        ).toBeNull();
    });
});

describe('readLoadBalancingSettings', () => {
    const home = (settings?: unknown) => {
        const dir = mkdtempSync(join(tmpdir(), 'tencil-t3-home-'));
        if (settings !== undefined) {
            mkdirSync(join(dir, 'userdata'));
            writeFileSync(
                join(dir, 'userdata', 'client-settings.json'),
                typeof settings === 'string' ? settings : JSON.stringify(settings),
            );
        }
        return dir;
    };

    it("reads T3 Code's switch and weights", async () => {
        const dir = home({
            chatWidth: 'comfortable',
            loadBalancingEnabled: true,
            loadBalancingWeights: { mac: 25, box: 50, odd: 'heavy' },
        });
        await expect(readLoadBalancingSettings(dir)).resolves.toEqual({
            enabled: true,
            weights: { mac: 25, box: 50 },
        });
    });

    it('reads as off when T3 Code has it off, has no settings, or they are broken', async () => {
        const off = { enabled: false, weights: {} };
        await expect(
            readLoadBalancingSettings(home({ loadBalancingEnabled: false })),
        ).resolves.toEqual(off);
        await expect(readLoadBalancingSettings(home())).resolves.toEqual(off);
        await expect(readLoadBalancingSettings(home('{not json'))).resolves.toEqual(off);
    });
});

describe('hostResources', () => {
    it('turns what /mcp reports into what the chooser weighs', () => {
        expect(
            hostResources({
                cpuCount: 10,
                cpuUsedPercent: 58,
                memoryAvailableGb: 5.6,
                memoryTotalGb: 25.8,
            }),
        ).toEqual({
            cpuUtilization: 0.58,
            cpuCount: 10,
            availableMemoryBytes: 5.6 * 2 ** 30,
            totalMemoryBytes: 25.8 * 2 ** 30,
        });
        // An older T3 Code reports no machine.
        expect(hostResources(undefined)).toBeNull();
    });
});
