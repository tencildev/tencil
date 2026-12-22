import type { ServerMessage } from '@tencildev/protocol';
import { FakeAgentProvider } from '@tencildev/testing';
import { describe, expect, it } from 'vitest';
import { Bridge, type BridgeClient } from './bridge.ts';
import { ProjectProviders } from './project-providers.ts';
import { MemoryThreadStore } from './thread-store.ts';

const PAUSED = 'The agent is paused. See https://example.com/status.';
const hello = { type: 'hello', protocol: 1, pageUrl: 'http://localhost:3000/' };

function setup() {
    const provider = new FakeAgentProvider();
    const store = new MemoryThreadStore();
    const bridge = new Bridge({
        providers: ProjectProviders.of([provider]),
        store,
        project: { name: 'x', root: '/x' },
        version: '0',
    });
    const connect = (fields: Partial<BridgeClient> = {}) => {
        const received: ServerMessage[] = [];
        const client: BridgeClient = { send: m => received.push(m), ...fields };
        return { client, received, disconnect: bridge.connect(client) };
    };
    return { bridge, store, connect };
}

describe("saying why the agent can't start", () => {
    it('comes with ready, for that connection only', async () => {
        const { bridge, connect } = setup();
        const ada = connect({ agentUnavailable: PAUSED });
        const grace = connect();
        await bridge.handle(ada.client, hello);
        await bridge.handle(grace.client, hello);

        expect(ada.received[0]).toMatchObject({ type: 'ready', agentUnavailable: PAUSED });
        expect(grace.received[0]).not.toHaveProperty('agentUnavailable');
    });

    it('takes a blank reason for none, also in what the host set itself', async () => {
        const { bridge, connect } = setup();
        const ada = connect({ agentUnavailable: ' ' });
        await bridge.handle(ada.client, hello);
        expect(ada.received[0]).not.toHaveProperty('agentUnavailable');

        const grace = connect({ agentUnavailable: `${PAUSED}\n` });
        await bridge.handle(grace.client, hello);
        expect(grace.received[0]).toMatchObject({ agentUnavailable: PAUSED });
        bridge.setAgentUnavailable(grace.client, PAUSED);
        expect(grace.received).toHaveLength(1);
    });

    it('changes and goes away while the page is open, said once each time', async () => {
        const { bridge, connect } = setup();
        const ada = connect();
        const grace = connect();
        await bridge.handle(ada.client, hello);
        ada.received.length = 0;

        bridge.setAgentUnavailable(ada.client, PAUSED);
        bridge.setAgentUnavailable(ada.client, ` ${PAUSED}\n`);
        bridge.setAgentUnavailable(ada.client, 'The agent is being updated.');
        bridge.setAgentUnavailable(ada.client, ' ');
        bridge.setAgentUnavailable(ada.client);

        expect(ada.received).toEqual([
            { type: 'agent.unavailable', reason: PAUSED },
            { type: 'agent.unavailable', reason: 'The agent is being updated.' },
            { type: 'agent.unavailable' },
        ]);
        expect(grace.received).toEqual([]);

        // Said again on a page that starts over on the same connection.
        bridge.setAgentUnavailable(ada.client, PAUSED);
        await bridge.handle(ada.client, hello);
        expect(ada.received.at(-1)).toMatchObject({ type: 'ready', agentUnavailable: PAUSED });
    });

    it('sends nothing to a connection that is not there, and keeps it for its ready', async () => {
        const { bridge, connect } = setup();
        const ada = connect();
        ada.disconnect();
        bridge.setAgentUnavailable(ada.client, PAUSED);
        expect(ada.received).toEqual([]);

        bridge.connect(ada.client);
        await bridge.handle(ada.client, hello);
        expect(ada.received).toHaveLength(1);
        expect(ada.received[0]).toMatchObject({ type: 'ready', agentUnavailable: PAUSED });
    });

    it('refuses nothing: a pin still goes to the agent', async () => {
        const { bridge, store, connect } = setup();
        const ada = connect({ agentUnavailable: PAUSED });
        await bridge.handle(ada.client, {
            type: 'thread.create',
            id: 'p1',
            pageUrl: 'http://localhost:3000/',
            prompt: 'Make it red',
            anchor: { selector: 'h1', offsetX: 0.5, offsetY: 0.5 },
            context: {
                tagName: 'h1',
                selector: 'h1',
                html: '<h1>Hi</h1>',
                components: [],
                rect: { x: 0, y: 0, width: 10, height: 10 },
                viewport: { width: 100, height: 100, dpr: 1 },
            },
        });
        expect(store.get('p1')?.provider.threadId).toBeDefined();
    });
});
