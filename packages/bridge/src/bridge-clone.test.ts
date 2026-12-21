import type { ServerMessage, Thread, Viewer } from '@tencildev/protocol';
import { FakeAgentProvider, waitFor } from '@tencildev/testing';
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
const pasted = {
    name: 'pasted.png',
    mimeType: 'image/png' as const,
    dataUrl: 'data:image/png;base64,aGk=',
    pasted: true,
};
const missing = {
    machine: { id: 'env-mini', label: 'Mini' },
    repository: 'github.com/acme/site',
    folder: '/home/me/Code/site',
};

async function setup(
    options: { comments?: boolean; viewer?: Viewer; other?: FakeAgentProvider } = {},
) {
    const provider = new FakeAgentProvider();
    provider.missingProject = missing;
    const store = new MemoryThreadStore();
    const bridge = new Bridge({
        providers: ProjectProviders.of(options.other ? [provider, options.other] : provider),
        store,
        project: { name: 'x', root: '/x' },
        version: '0',
        comments: options.comments,
    });
    const received: ServerMessage[] = [];
    const client: BridgeClient = { send: m => received.push(m), viewer: options.viewer };
    bridge.connect(client);
    await bridge.handle(client, { type: 'machine.select', machine: 'env-mini' });
    const pin = (id: string, prompt: string, extra = {}) =>
        bridge.handle(client, {
            type: 'thread.create',
            id,
            pageUrl: 'http://localhost:3000/',
            prompt,
            anchor: { selector: 'h1', offsetX: 0.5, offsetY: 0.5 },
            context,
            ...extra,
        });
    const clone = (threadId: string, extra = {}) =>
        bridge.handle(client, {
            type: 'project.clone',
            threadId,
            folder: '/home/me/Code/site',
            ...extra,
        });
    const thread = (id: string) => store.get(id) as Thread;
    const errors = () => received.flatMap(m => (m.type === 'error' ? [m.message] : []));
    return { provider, bridge, client, pin, clone, thread, errors };
}

describe('cloning the project onto a machine that lacks it', () => {
    it('clones it, then starts the pin there with its images', async () => {
        const { provider, bridge, client, pin, clone, thread } = await setup();
        await pin('p1', 'Make it red', { attachments: [pasted] });
        expect(thread('p1')).toMatchObject({
            status: 'error',
            statusDetail: 'Mini lacks the project',
            missingProject: missing,
        });

        // Another machine picked since: the pin still goes where it was meant to.
        await bridge.handle(client, { type: 'machine.select', machine: null });
        let release = () => {};
        provider.onClone = () => new Promise(resolve => (release = resolve));
        await clone('p1');
        expect(provider.clones).toEqual([{ machine: 'env-mini', folder: '/home/me/Code/site' }]);
        expect(thread('p1')).toMatchObject({
            status: 'starting',
            statusDetail: undefined,
            steps: [{ label: 'Cloning site onto Mini', status: 'running' }],
        });

        release();
        await waitFor(() => thread('p1').status === 'working');
        expect(provider.created).toHaveLength(1);
        expect(provider.created[0]).toMatchObject({
            machine: 'env-mini',
            attachments: [pasted],
            text: expect.stringMatching(/^Make it red\n/),
        });
        expect(thread('p1').missingProject).toBeUndefined();
        expect(thread('p1').steps).toMatchObject([{ status: 'done' }]);
        expect(thread('p1').messages).toHaveLength(1);
    });

    it('clones once for a double click, and not for a pin that needs none', async () => {
        const { provider, pin, clone, thread, errors } = await setup();
        await pin('p1', 'Make it red');
        await Promise.all([clone('p1'), clone('p1')]);
        await waitFor(() => thread('p1').status === 'working');
        expect(provider.clones).toHaveLength(1);
        expect(provider.created).toHaveLength(1);
        expect(errors()).toEqual(['The project is being cloned already']);

        await clone('p1');
        await waitFor(() => errors().length === 2);
        expect(errors()[1]).toMatch(/isn't waiting for a project/);
        expect(provider.clones).toHaveLength(1);
    });

    it('keeps the folder and the offer when cloning fails', async () => {
        const { provider, pin, clone, thread } = await setup();
        await pin('p1', 'Make it red');
        provider.onClone = () => {
            throw new Error('Destination path already exists and is not empty.');
        };
        await clone('p1', { folder: '/srv/site' });
        await waitFor(() => thread('p1').status === 'error');
        expect(thread('p1')).toMatchObject({
            statusDetail: 'Destination path already exists and is not empty.',
            missingProject: { ...missing, folder: '/srv/site' },
        });
        expect(thread('p1').steps).toBeUndefined();
        expect(provider.created).toHaveLength(0);

        provider.onClone = undefined;
        await clone('p1');
        await waitFor(() => thread('p1').status === 'working');
    });

    it('no longer offers a clone when the agent fails to start after it', async () => {
        const { provider, pin, clone, thread } = await setup();
        await pin('p1', 'Make it red');
        provider.onClone = () => {
            provider.failCreate = true;
        };
        await clone('p1');
        await waitFor(() => thread('p1').status === 'error');
        expect(thread('p1').statusDetail).toBe('Agent offline');
        expect(thread('p1').missingProject).toBeUndefined();
    });

    it('starts nothing for a pin deleted while cloning', async () => {
        const { provider, bridge, client, pin, clone } = await setup();
        await pin('p1', 'Make it red');
        let release = () => {};
        provider.onClone = () => new Promise(resolve => (release = resolve));
        await clone('p1');
        await bridge.handle(client, { type: 'thread.delete', threadId: 'p1' });
        release();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(provider.created).toHaveLength(0);
    });

    it('sends the whole batch once the project is there', async () => {
        const { provider, bridge, client, pin, clone, thread } = await setup();
        await pin('p1', 'Make it red', { draft: true });
        await pin('p2', 'Make it big', { draft: true });
        const drafts = [
            { threadId: 'p1', number: 1 },
            { threadId: 'p2', number: 2 },
        ];
        await bridge.handle(client, { type: 'drafts.send', drafts });
        for (const id of ['p1', 'p2']) {
            expect(thread(id)).toMatchObject({ status: 'draft', missingProject: missing });
        }

        await clone('p2', { drafts });
        await waitFor(() => thread('p1').status === 'working' && thread('p2').status === 'working');
        expect(provider.clones).toHaveLength(1);
        expect(provider.created).toHaveLength(1);
        expect(provider.created[0]?.text).toContain('Make it red');
        expect(provider.created[0]?.text).toContain('Make it big');
        expect(thread('p1').provider.threadId).toBe(thread('p2').provider.threadId);
        expect(thread('p1').missingProject).toBeUndefined();
    });

    it('sends the batch with the agent it was cloned for, whatever is picked since', async () => {
        const other = new FakeAgentProvider({ id: 'other' });
        const { provider, bridge, client, pin, clone, thread } = await setup({ other });
        await pin('p1', 'Make it red', { draft: true });
        const drafts = [{ threadId: 'p1', number: 1 }];
        await bridge.handle(client, { type: 'drafts.send', drafts });
        await bridge.handle(client, { type: 'provider.select', provider: 'other' });
        await clone('p1', { drafts });
        await waitFor(() => thread('p1').status === 'working');
        expect(provider.created).toMatchObject([{ machine: 'env-mini' }]);
        expect(other.created).toHaveLength(0);
    });

    it('starts no agent for what was resolved while cloning', async () => {
        const { provider, bridge, client, pin, clone, thread } = await setup();
        const resolve = (threadId: string, resolved: boolean) =>
            bridge.handle(client, { type: 'thread.resolve', threadId, resolved });
        await pin('p1', 'Make it red');
        let release = () => {};
        provider.onClone = () => new Promise(done => (release = done));
        await clone('p1');
        await resolve('p1', true);
        release();
        await waitFor(() => thread('p1').status === 'error');
        expect(provider.created).toHaveLength(0);

        // Reopened, the offer is still there and starts it.
        provider.onClone = undefined;
        await resolve('p1', false);
        await clone('p1');
        await waitFor(() => thread('p1').status === 'working');

        provider.missingProject = missing;
        await pin('p2', 'Make it big', { draft: true });
        await pin('p3', 'Make it bold', { draft: true });
        const drafts = [
            { threadId: 'p2', number: 2 },
            { threadId: 'p3', number: 3 },
        ];
        await bridge.handle(client, { type: 'drafts.send', drafts });
        provider.onClone = () => new Promise(done => (release = done));
        await clone('p2', { drafts });
        expect(thread('p2').missingProject?.queued).toBe(true);
        await resolve('p2', true);
        release();
        await waitFor(() => thread('p3').status === 'working');
        expect(thread('p2').status).toBe('draft');
        expect(provider.created.at(-1)?.text).toContain('Make it bold');
        expect(provider.created.at(-1)?.text).not.toContain('Make it big');
    });

    it('keeps an image a teammate adds while the pin tries to start', async () => {
        const ada: Viewer = { name: 'Ada', access: 'write' };
        const { provider, bridge, client, pin, clone, thread } = await setup({
            comments: true,
            viewer: ada,
        });
        const reply = (text: string, attachments = [pasted]) =>
            bridge.handle(client, { type: 'thread.reply', threadId: 'p1', text, attachments });
        await pin('p1', 'This looks off');
        const create = provider.createThread.bind(provider);
        const extra = { ...pasted, name: 'extra.png' };
        provider.createThread = async input => {
            provider.createThread = create;
            await reply('Like this', [extra]);
            return create(input);
        };
        await reply('@tencil make it red');
        expect(thread('p1').missingProject).toEqual(missing);
        await clone('p1');
        await waitFor(() => thread('p1').status === 'working');
        expect(provider.created[0]?.attachments).toEqual([pasted, extra]);
    });

    it('hands over the discussion too, and only for who can start the agent', async () => {
        const ada: Viewer = { name: 'Ada', access: 'write' };
        const { provider, bridge, client, pin, clone, thread, errors } = await setup({
            comments: true,
            viewer: ada,
        });
        await pin('p1', 'This looks off');
        await bridge.handle(client, {
            type: 'thread.reply',
            threadId: 'p1',
            text: '@tencil make it red',
        });
        expect(thread('p1').missingProject).toEqual(missing);

        client.viewer = { ...ada, access: 'read' };
        await clone('p1');
        await waitFor(() => errors().length === 1);
        expect(errors()[0]).toMatch(/write access/);
        expect(provider.clones).toHaveLength(0);

        client.viewer = ada;
        await clone('p1');
        await waitFor(() => thread('p1').status === 'working');
        expect(provider.created[0]?.text).toMatch(/make it red/);
        expect(provider.created[0]?.text).toContain('Ada: This looks off');
    });
});
