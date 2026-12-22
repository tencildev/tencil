import type { ServerMessage, Thread, Viewer } from '@tencildev/protocol';
import { FakeAgentProvider } from '@tencildev/testing';
import { describe, expect, it } from 'vitest';
import { Bridge, type BridgeClient } from './bridge.ts';
import { ProjectProviders } from './project-providers.ts';
import { MemoryThreadStore } from './thread-store.ts';

const context = {
    tagName: 'h1',
    selector: 'h1',
    html: '<h1>Hi</h1>',
    components: [],
    rect: { x: 0, y: 0, width: 10, height: 10 },
    viewport: { width: 100, height: 100, dpr: 1 },
};
const screenshot = {
    name: 'element.png',
    mimeType: 'image/png' as const,
    dataUrl: 'data:image/png;base64,aGk=',
};

function setup(options: { retry?: boolean; viewer?: Viewer; threads?: Thread[] } = {}) {
    const provider = new FakeAgentProvider();
    const other = new FakeAgentProvider({ id: 'other' });
    const store = new MemoryThreadStore(options.threads);
    const bridge = new Bridge({
        providers: ProjectProviders.of([provider, other]),
        store,
        project: { name: 'x', root: '/x' },
        version: '0',
        retry: options.retry ?? true,
    });
    const received: ServerMessage[] = [];
    const client: BridgeClient = { send: m => received.push(m), viewer: options.viewer };
    bridge.connect(client);
    const send = (message: unknown) => bridge.handle(client, message);
    const pin = (id: string, prompt: string, extra = {}) =>
        send({
            type: 'thread.create',
            id,
            pageUrl: 'http://localhost:3000/',
            prompt,
            anchor: { selector: 'h1', offsetX: 0.5, offsetY: 0.5 },
            context,
            ...extra,
        });
    const retry = (threadId = 'p1') => send({ type: 'thread.retry', threadId });
    const thread = (id = 'p1') => store.get(id) as Thread;
    const errors = () => received.flatMap(m => (m.type === 'error' ? [m.message] : []));
    return { provider, other, store, received, send, pin, retry, thread, errors };
}

describe('trying a pin again whose agent never started', () => {
    it('says in ready whether it can', async () => {
        const hello = { type: 'hello', protocol: 1, pageUrl: 'http://localhost:3000/' };
        const able = setup();
        await able.send(hello);
        expect(able.received[0]).toMatchObject({ type: 'ready', retry: true });

        const unable = setup({ retry: false });
        await unable.send(hello);
        expect(unable.received[0]).not.toHaveProperty('retry');
        unable.provider.failCreate = true;
        await unable.pin('p1', 'Make it red');
        await unable.retry();
        expect(unable.errors()).toEqual(["Pins can't be tried again here"]);
        expect(unable.thread().status).toBe('error');
    });

    it('sends the agent what a new pin would, images included, however often it fails', async () => {
        const { provider, pin, retry, thread } = setup();
        await pin('fresh', 'Make it red', { attachments: [screenshot] });
        provider.failCreate = true;
        await pin('p1', 'Make it red', { attachments: [screenshot] });
        await retry();
        expect(thread()).toMatchObject({ status: 'error', statusDetail: 'Agent offline' });
        const { messages } = thread();

        provider.failCreate = false;
        await retry();
        expect(provider.created).toHaveLength(2);
        expect(provider.created[1]).toEqual(provider.created[0]);
        expect(thread()).toMatchObject({ status: 'working', messages });
        expect(thread().statusDetail).toBeUndefined();
    });

    it('goes to the agent, model and machine picked now', async () => {
        const { provider, other, send, pin, retry, thread } = setup();
        provider.missingProject = {
            machine: { id: 'env-mini', label: 'Mini' },
            repository: 'github.com/acme/site',
        };
        await send({ type: 'machine.select', machine: 'env-mini' });
        await pin('p1', 'Make it red');
        expect(thread().missingProject).toBeDefined();

        await send({ type: 'settings.update', provider: 'other' });
        await send({ type: 'model.select', model: 'other/smart' });
        await send({ type: 'machine.select', machine: 'env-studio' });
        await retry();
        expect(provider.created).toHaveLength(0);
        expect(other.created).toMatchObject([{ model: 'other/smart', machine: 'env-studio' }]);
        expect(thread().provider).toMatchObject({ id: 'other', threadId: 'other-1' });
        expect(thread().missingProject).toBeUndefined();
    });

    it('starts one agent when asked twice, and none for a pin that has one', async () => {
        const { provider, pin, retry, thread, errors } = setup();
        provider.failCreate = true;
        await pin('p1', 'Make it red');
        provider.failCreate = false;
        await Promise.all([retry(), retry()]);
        await retry();
        expect(provider.created).toHaveLength(1);
        expect(thread().status).toBe('working');

        // Its turn failed, but the agent did start: a reply goes on from there.
        provider.sinks.get('fake-1')?.status('error', 'Out of tokens');
        await retry();
        expect(provider.created).toHaveLength(1);
        expect(errors()).toEqual([]);
    });

    it('reopens a pin that was resolved', async () => {
        const { provider, send, pin, retry, thread } = setup();
        provider.failCreate = true;
        await pin('p1', 'Make it red');
        await send({ type: 'thread.resolve', threadId: 'p1', resolved: true });
        provider.failCreate = false;
        await retry();
        expect(thread()).toMatchObject({ status: 'working', resolved: false });
    });

    it('starts nothing for who can only read, also without comments', async () => {
        const { provider, pin, retry, errors } = setup({ viewer: { name: 'Ada', access: 'read' } });
        provider.failCreate = true;
        await pin('p1', 'Make it red');
        provider.failCreate = false;
        await retry();
        expect(errors()).toEqual([expect.stringContaining('write access')]);
        expect(provider.created).toHaveLength(0);
    });

    it('starts nothing for one pin of a batch that was cut short', async () => {
        const at = '2026-01-01T00:00:00.000Z';
        const cutShort = (id: string): Thread => ({
            id,
            title: 'h1: Make it red',
            pageUrl: 'http://localhost:3000/',
            context,
            status: 'starting',
            resolved: false,
            messages: [
                {
                    id: 'local:1',
                    role: 'user',
                    text: '#1 Make it red\n\n#2 Make it big',
                    streaming: false,
                    createdAt: at,
                },
            ],
            provider: { id: 'fake' },
            createdAt: at,
            updatedAt: at,
        });
        const { provider, retry, thread, errors } = setup({
            threads: [cutShort('p1'), cutShort('p2')],
        });
        await retry();
        expect(errors()).toEqual([expect.stringContaining('sent together with others')]);
        expect(provider.created).toHaveLength(0);
        expect(thread().status).toBe('error');
    });
});
