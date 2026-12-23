import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { CODEX_PROVIDER, FakeT3Server, type FakeToolCall } from '@tencildev/testing';

const DEMO_TOOLS: FakeToolCall[] = [
    { type: 'file_search', durationMs: 900, fields: { pattern: 'PricingCard' } },
    {
        type: 'command_execution',
        durationMs: 700,
        fields: { input: 'cat src/components/pricing-card.tsx' },
    },
    { type: 'command_execution', durationMs: 600, fields: { input: 'cat src/styles.css' } },
    { type: 'file_search', durationMs: 1200, fields: { pattern: '--accent' } },
    {
        type: 'file_change',
        durationMs: 1800,
        fields: { fileName: 'src/components/pricing-card.tsx' },
    },
    { type: 'file_change', durationMs: 1100, fields: { fileName: 'src/styles.css' } },
    { type: 'command_execution', durationMs: 2600, fields: { input: 'pnpm typecheck' } },
    { type: 'command_execution', durationMs: 1400, fields: { input: 'pnpm test pricing-card' } },
];

const REPO = 'github.com/tencildev/tencil';

/** Fake T3 Code for the browser tests; Playwright starts this as a web server. */
const port = Number(process.env.FAKE_T3_PORT ?? 47390);
/** `FAKE_T3_DEMO=1`: every turn plays a run of tool calls first, to look at the overlay by hand. */
const demo = process.env.FAKE_T3_DEMO === '1';
const server = await FakeT3Server.start({
    port,
    // The orchestration protocol current T3 Code builds speak: it has the agent's screenshots.
    protocol: 2,
    label: 'Studio',
    // Roomier than the MacBook, so Auto balance starts here while no agent works here.
    load: { cpuCount: 16, cpuUsedPercent: 10, memoryAvailableGb: 24, memoryTotalGb: 32 },
    // Set, or new threads would run on the model of the last one, whichever test that was from.
    settings: { defaultModelSelection: { instanceId: 'codex', model: 'gpt-test' } },
    // What the stand-in `t3` CLI prints, so Tencil signs in to `/mcp` as it would for real.
    pairingCode: process.env.FAKE_T3_PAIRING_CODE,
    projects: [
        {
            id: 'tencil',
            title: 'tencil',
            workspaceRoot: realpathSync.native(resolve(import.meta.dirname, '../../..')),
            repositoryIdentity: {
                canonicalKey: REPO,
                locator: { remoteUrl: 'git@github.com:tencildev/tencil.git' },
            },
        },
    ],
    linkedMachines: [
        {
            environmentId: 'env-macbook',
            label: 'MacBook Pro',
            load: { cpuCount: 8, cpuUsedPercent: 40, memoryAvailableGb: 8, memoryTotalGb: 16 },
            projects: [
                {
                    id: 'tencil-mac',
                    title: 'tencil',
                    workspaceRoot: '/Users/me/Code/tencil',
                    repositoryIdentity: { canonicalKey: REPO },
                },
            ],
            agents: [
                {
                    providerInstanceId: 'claudeAgent',
                    driverKind: 'claudeAgent',
                    displayName: 'Claude',
                    models: [
                        { id: 'claude-mac', label: 'Claude on the Mac' },
                        { id: 'claude-mac-mini', label: 'Small Claude on the Mac' },
                    ],
                    unlisted: [{ id: 'claude-test-mini', label: 'Claude Test Mini' }],
                    constraints: [],
                },
            ],
        },
        {
            // Has another repository, but not this one: Tencil offers to clone it there.
            environmentId: 'env-mini',
            label: 'Mac mini',
            projects: [
                {
                    id: 'site-mini',
                    title: 'site',
                    workspaceRoot: '/Users/me/Code/site',
                    repositoryIdentity: { canonicalKey: 'github.com/acme/site' },
                },
            ],
        },
        // No repositories at all; one of its own per test, as a clone stays for the run.
        { environmentId: 'env-workshop', label: 'Workshop', projects: [] },
        { environmentId: 'env-vps', label: 'VPS', status: 'expired', projects: [] },
    ],
    chunkDelayMs: 25,
    // A prompt that says so keeps its agent busy a while, for Auto balance to see it working.
    tools: text =>
        /take your time/i.test(text)
            ? [{ type: 'file_change', durationMs: 3000, fields: { fileName: 'src/app.tsx' } }]
            : [],
    ...(demo ? { protocol: 2 as const, tools: DEMO_TOOLS } : {}),
    // Its first line only: words that didn't get there come along with the next message.
    refuse: text =>
        /^refuse this/i.test(text)
            ? 'Usage limit reached. See https://example.com/usage.'
            : undefined,
    providers: [
        CODEX_PROVIDER,
        {
            instanceId: 'claudeAgent',
            driver: 'claudeAgent',
            displayName: 'Claude',
            enabled: true,
            installed: true,
            status: 'ready',
            models: [
                { slug: 'claude-test', name: 'Claude Test', isDefault: true },
                { slug: 'claude-test-mini', name: 'Claude Test Mini' },
            ],
        },
    ],
    reply: text =>
        `Updated it.\n\n- Changed **${text.split('\n')[0]?.slice(0, 40)}**\n- Kept the rest as is`,
});
// A clone takes a moment, so the pin can be seen waiting for it.
server.holdMcpReply = tool =>
    tool === 't3_project_clone' ? new Promise(resolve => setTimeout(resolve, 2_000)) : undefined;
console.log(`Fake T3 Code listening on ${server.url}`);
process.on('SIGTERM', () => void server.close().then(() => process.exit(0)));
