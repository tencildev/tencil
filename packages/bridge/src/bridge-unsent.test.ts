import {
    isUnsent,
    type ServerMessage,
    type Thread,
    UNSENT_NOTE,
    type Viewer,
} from '@tencildev/protocol';
import { FakeAgentProvider } from '@tencildev/testing';
import { describe, expect, it } from 'vitest';
import { Bridge, type BridgeClient, mergeMessage } from './bridge.ts';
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
const image = (name: string) => ({
    name,
    mimeType: 'image/png' as const,
    dataUrl: 'data:image/png;base64,aGk=',
    pasted: true,
});
const ada: Viewer = { name: 'Ada', login: 'ada', access: 'write' };
const at = '2026-10-07T10:00:00.000Z';
const NOT_SENT = "Couldn't send this to the agent";

/** A pin the agent is done with, unless `status` says otherwise. */
async function setup(options: { comments?: boolean; archivable?: boolean } = {}) {
    const provider = new FakeAgentProvider({ archivable: options.archivable });
    const store = new MemoryThreadStore();
    const bridge = new Bridge({
        providers: ProjectProviders.of(provider),
        store,
        project: { name: 'x', root: '/x' },
        version: '0',
        comments: options.comments,
    });
    const received: ServerMessage[] = [];
    const client: BridgeClient = {
        send: m => received.push(m),
        ...(options.comments && { viewer: ada }),
    };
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
    const reply = (text: string, extra = {}) =>
        send({ type: 'thread.reply', threadId: 'p1', text, ...extra });
    const thread = (id = 'p1') => store.get(id) as Thread;
    const said = (id = 'p1') => thread(id).messages.map(m => [m.role, m.text]);
    const sink = () => provider.sinks.get('fake-1')!;
    /** The provider's own copy of the last message it got. */
    const confirm = () =>
        sink().message({
            id: `copy-${provider.sent.length}`,
            role: 'user',
            text: provider.sent.at(-1)!.text,
            streaming: false,
            createdAt: new Date(Date.now() + 1000).toISOString(),
        });

    await pin('p1', options.comments ? '@tencil Make it red' : 'Make it red');
    sink().status('idle');
    return { provider, send, pin, reply, thread, said, sink, confirm, received };
}

describe('a reply the agent does not take', () => {
    it('says so on the pin and keeps the words', async () => {
        const { provider, reply, thread, said } = await setup();
        provider.failSend = true;
        await reply('Bigger');
        expect(thread()).toMatchObject({ status: 'error', statusDetail: 'Agent offline' });
        expect(said()).toEqual([
            ['user', 'Make it red'],
            ['user', 'Bigger'],
            ['system', `${NOT_SENT}: Agent offline`],
        ]);
    });

    it('sends the words and images along with the next reply', async () => {
        const { provider, reply, thread, said, confirm } = await setup();
        provider.failSend = true;
        await reply('Bigger', { attachments: [image('a.png')] });
        await reply('And bold', { attachments: [image('b.png')] });
        expect(said().filter(([role]) => role === 'system')).toHaveLength(2);

        provider.failSend = false;
        await reply('Try again', { attachments: [image('c.png')] });
        const sent = provider.sent.at(-1)!;
        expect(sent.text).toMatch(/^Try again\n/);
        expect(sent.text).toContain('The user: Bigger\nThe user: And bold');
        expect(sent.attachments.map(a => a.name)).toEqual(['a.png', 'b.png', 'c.png']);
        confirm();
        expect(thread()).toMatchObject({ status: 'working', statusDetail: undefined });
        expect(said()).toEqual([
            ['user', 'Make it red'],
            ['user', 'Bigger'],
            ['user', 'And bold'],
            ['user', 'Try again'],
        ]);

        // Once: the agent has them now.
        await reply('Thanks');
        expect(provider.sent.at(-1)).toMatchObject({ text: 'Thanks', attachments: [] });
    });

    it('shows the same words once when they are sent again', async () => {
        const { provider, reply, said, confirm } = await setup();
        provider.failSend = true;
        await reply('Bigger');
        provider.failSend = false;
        await reply('Bigger');
        expect(provider.sent.at(-1)!.text).toBe('Bigger');
        confirm();
        expect(said()).toEqual([
            ['user', 'Make it red'],
            ['user', 'Bigger'],
        ]);
    });

    it('keeps the first try in its place when the same words are sent after it went along', async () => {
        const { provider, reply, thread, confirm } = await setup();
        const bigger = () => thread().messages.flatMap(m => (m.text === 'Bigger' ? [m.id] : []));
        provider.failSend = true;
        await reply('Bigger');
        const [first] = bigger();
        provider.failSend = false;
        await reply('Try again');
        confirm();
        await reply('Bigger');
        confirm();
        expect(bigger()).toEqual([first, 'copy-2']);
    });

    it('is not taken for an earlier message in the same words', async () => {
        const { provider, reply, said, sink, confirm } = await setup();
        await reply('Try again');
        confirm();
        provider.failSend = true;
        await reply('Try again');
        // The agent sends the conversation anew, as after a reconnect.
        sink().message({
            id: 'copy-1',
            role: 'user',
            text: 'Try again',
            streaming: false,
            createdAt: new Date().toISOString(),
        });
        expect(said().filter(([, text]) => text === 'Try again')).toHaveLength(2);
        expect(said()).toContainEqual(['system', `${NOT_SENT}: Agent offline`]);
    });

    it('leaves out an earlier image the agent can not take', async () => {
        const { provider, reply, thread, said } = await setup();
        const { sendMessage } = provider;
        provider.sendMessage = async input => {
            if (input.attachments.some(a => a.name === 'huge.png')) throw new Error('Too large');
            await sendMessage.call(provider, input);
        };
        await reply('Like this', { attachments: [image('huge.png')] });
        expect(thread()).toMatchObject({ status: 'error', statusDetail: 'Too large' });

        await reply('Try again', { attachments: [image('small.png')] });
        const sent = provider.sent.at(-1)!;
        expect(sent.text).toContain('The user: Like this');
        expect(sent.attachments.map(a => a.name)).toEqual(['small.png']);
        expect(thread().status).toBe('working');
        expect(said().filter(([role]) => role === 'system')).toEqual([
            ['system', 'Sent without the earlier images: Too large'],
        ]);

        await reply('Thanks');
        expect(provider.sent.at(-1)).toMatchObject({ text: 'Thanks', attachments: [] });
    });

    it('keeps what the last turn did', async () => {
        const { provider, reply, thread, sink } = await setup();
        sink().step?.({ id: 's1', label: 'Read', status: 'done', startedAt: at, endedAt: at });
        provider.failSend = true;
        await reply('Bigger');
        expect(thread().steps?.map(s => s.id)).toEqual(['s1']);
    });

    it('leaves a running turn as it is, with the reason under the reply', async () => {
        const { provider, reply, thread, said, sink } = await setup();
        const step = { id: 's1', label: 'Reading', status: 'running' as const, startedAt: at };
        sink().status('working', 'Retrying');
        sink().step?.(step);
        provider.sendMessage = async () => {
            sink().step?.({ ...step, id: 's2' });
            throw new Error('Still working');
        };
        await reply('Bigger', { attachments: [image('a.png')] });
        expect(thread()).toMatchObject({ status: 'working', statusDetail: 'Retrying' });
        expect(thread().steps?.map(s => s.id)).toEqual(['s1', 's2']);
        expect(said().slice(-2)).toEqual([
            ['user', 'Bigger'],
            ['system', `${NOT_SENT}: Still working`],
        ]);
    });

    it('keeps waiting for what the agent asked', async () => {
        const { provider, reply, thread, sink } = await setup();
        sink().status('waiting', 'Needs your approval');
        provider.failSend = true;
        await reply('Bigger');
        expect(thread()).toMatchObject({
            status: 'waiting',
            statusDetail: 'Needs your approval',
        });
    });

    it('does not take a reply still on its way for a running turn', async () => {
        const { provider, reply, thread } = await setup();
        provider.failSend = true;
        await Promise.all([reply('Bigger'), reply('And bold')]);
        expect(thread()).toMatchObject({ status: 'error', statusDetail: 'Agent offline' });

        provider.failSend = false;
        await reply('Try again');
        expect(provider.sent.at(-1)!.text).toContain('The user: Bigger\nThe user: And bold');
    });

    it('keeps the status the agent reports itself', async () => {
        const { provider, reply, thread, said, sink } = await setup();
        provider.sendMessage = async () => {
            sink().status('working');
            sink().status('error', 'Out of tokens');
            throw new Error('Request failed');
        };
        await reply('Bigger');
        expect(thread()).toMatchObject({ status: 'error', statusDetail: 'Out of tokens' });
        expect(said().at(-1)).toEqual(['system', `${NOT_SENT}: Request failed`]);

        // A turn someone started elsewhere, while this one was refused.
        provider.sendMessage = async () => {
            sink().status('working');
            throw new Error('Busy');
        };
        await reply('Bigger');
        expect(thread().status).toBe('working');

        // The turn before it ended meanwhile: nothing runs, so the pin says what went wrong.
        provider.sendMessage = async () => {
            sink().status('idle');
            throw new Error('Busy');
        };
        await reply('Bigger');
        expect(thread()).toMatchObject({ status: 'error', statusDetail: 'Busy' });
    });

    it('keeps the words when its archived thread does not come back', async () => {
        const { provider, send, reply, thread, said } = await setup({ archivable: true });
        await send({ type: 'thread.resolve', threadId: 'p1', resolved: true });
        const { reopen } = provider;
        provider.reopen = async () => {
            throw new Error('Agent offline');
        };
        await reply('Bigger');
        expect(thread()).toMatchObject({ status: 'error', statusDetail: 'Agent offline' });
        expect(said()).toContainEqual(['user', 'Bigger']);

        provider.reopen = reopen;
        await reply('Bigger');
        expect(thread()).toMatchObject({ status: 'working', resolved: false });
        expect(provider.sent).toMatchObject([{ text: 'Bigger' }]);
    });

    it('says so when the agent of the pin is gone', async () => {
        const store = new MemoryThreadStore();
        const now = new Date().toISOString();
        store.upsert({
            id: 'p1',
            title: 'Pin',
            status: 'idle',
            resolved: false,
            messages: [],
            provider: { id: 'gone', threadId: 'gone-1' },
            createdAt: now,
            updatedAt: now,
        });
        const bridge = new Bridge({
            providers: ProjectProviders.of(new FakeAgentProvider()),
            store,
            project: { name: 'x', root: '/x' },
            version: '0',
        });
        await bridge.handle(
            { send: () => {} },
            { type: 'thread.reply', threadId: 'p1', text: 'Bigger' },
        );
        expect(store.get('p1')).toMatchObject({
            status: 'error',
            statusDetail: "This pin's agent (gone) isn't available",
        });
    });

    it('takes the note away when the message got there after all', async () => {
        const { provider, reply, said, sink } = await setup();
        provider.failSend = true;
        await reply('Bigger');
        sink().message({
            id: 'late',
            role: 'user',
            text: 'Bigger',
            streaming: false,
            createdAt: new Date(Date.now() + 1000).toISOString(),
        });
        expect(said()).toEqual([
            ['user', 'Make it red'],
            ['user', 'Bigger'],
        ]);
    });

    it('stays with its message when the agent shows its own copy first', async () => {
        const { provider, reply, thread, said, sink } = await setup();
        provider.sendMessage = async () => {
            const createdAt = new Date(Date.now() + 1000).toISOString();
            sink().message({
                id: 'copy',
                role: 'user',
                text: 'Bigger',
                streaming: false,
                createdAt,
            });
            throw new Error('Refused');
        };
        await reply('Bigger');
        expect(said().slice(-2)).toEqual([
            ['user', 'Bigger'],
            ['system', `${NOT_SENT}: Refused`],
        ]);
        expect(isUnsent(thread().messages, 1)).toBe(true);
    });

    it('stays with its message where a store keeps whole seconds', () => {
        const message = (id: string, role: 'user' | 'system' | 'assistant', text = id) => ({
            id,
            role,
            text,
            streaming: false,
            createdAt: at,
        });
        const merged = mergeMessage(
            {
                id: 'p1',
                title: 'Pin',
                status: 'error',
                resolved: false,
                messages: [message('local:1', 'user'), message(`${UNSENT_NOTE}1`, 'system')],
                provider: { id: 'fake', threadId: 'fake-1' },
                createdAt: at,
                updatedAt: at,
            },
            message('a1', 'assistant'),
        );
        expect(merged.messages.map(m => m.id)).toEqual(['a1', 'local:1', `${UNSENT_NOTE}1`]);
    });

    it('leaves it out of another pin on the thread', async () => {
        const { provider, pin, reply, said } = await setup();
        provider.failSend = true;
        await reply('Bigger');
        provider.failSend = false;
        await pin('p2', 'Make it big', { providerThreadId: 'fake-1' });
        expect(said('p2')).toEqual([
            ['user', 'Make it red'],
            ['user', 'Make it big'],
        ]);
    });

    it('leaves the other pins of a batch alone', async () => {
        const { provider, send, pin, thread, said } = await setup();
        await pin('b1', 'Make it blue', { draft: true });
        await pin('b2', 'Make it big', { draft: true });
        const drafts = [
            { threadId: 'b1', number: 2 },
            { threadId: 'b2', number: 3 },
        ];
        await send({ type: 'drafts.send', drafts });
        provider.sinks.get('fake-2')!.status('idle');
        const before = said('b2');
        provider.failSend = true;
        await send({ type: 'thread.reply', threadId: 'b1', text: 'Bluer' });
        expect(thread('b1').status).toBe('error');
        expect(thread('b2').status).toBe('idle');
        expect(said('b2')).toEqual(before);
    });

    it('forgets what a deleted pin had to send', async () => {
        const { provider, send, pin, reply } = await setup();
        await pin('p2', 'Make it big', { providerThreadId: 'fake-1' });
        provider.sendMessage = async () => {
            await send({ type: 'thread.delete', threadId: 'p1' });
            throw new Error('Agent offline');
        };
        await reply('Bigger', { attachments: [image('a.png')] });
        await pin('p1', 'New pin', { draft: true });
        await send({ type: 'drafts.send', drafts: [{ threadId: 'p1', number: 1 }] });
        expect(provider.created.at(-1)).toMatchObject({ attachments: [] });
    });
});

describe('a hand-over on @tencil the agent does not take', () => {
    it('tells the agent what the team said before it, with the next one', async () => {
        const { provider, reply, said } = await setup({ comments: true });
        await reply('I like it');
        const comment = said().at(-1);
        expect(comment).toEqual(['comment', 'I like it']);
        provider.failSend = true;
        await reply('@tencil Bigger', { attachments: [image('a.png')] });
        await reply('Is it stuck?');

        provider.failSend = false;
        await reply('@tencil Try again');
        const sent = provider.sent.at(-1)!;
        expect(sent.text).toContain('Ada: I like it\nAda: @tencil Bigger\nAda: Is it stuck?');
        expect(sent.attachments.map(a => a.name)).toEqual(['a.png']);
    });

    it('does so too when the agent was busy and has answered since', async () => {
        const { provider, reply, sink } = await setup({ comments: true });
        sink().status('working');
        // A comment comes after the message before it, never in the same millisecond.
        await new Promise(resolve => setTimeout(resolve, 5));
        await reply('The margin too');
        provider.failSend = true;
        await reply('@tencil Do that');
        sink().message({
            id: 'a1',
            role: 'assistant',
            text: 'It is red',
            streaming: false,
            createdAt: new Date(Date.now() + 1000).toISOString(),
        });
        sink().status('idle');
        provider.failSend = false;
        await reply('@tencil Now');
        expect(provider.sent.at(-1)!.text).toContain('Ada: The margin too\nAda: @tencil Do that');

        // Heard now.
        await reply('@tencil Thanks');
        expect(provider.sent.at(-1)!.text).toBe('@tencil Thanks');
    });
});

describe('a comment for an existing thread the agent does not take', () => {
    it('brings its element and images along with the next reply', async () => {
        const { provider, pin, send, thread, said } = await setup();
        provider.failSend = true;
        await pin('p2', 'Make it big', {
            providerThreadId: 'fake-1',
            attachments: [{ ...image('element.png'), pasted: undefined }],
        });
        expect(thread('p2')).toMatchObject({ status: 'error', statusDetail: 'Agent offline' });
        expect(said('p2').slice(-2)).toEqual([
            ['user', 'Make it big'],
            ['system', `${NOT_SENT}: Agent offline`],
        ]);

        provider.failSend = false;
        await send({ type: 'thread.reply', threadId: 'p2', text: 'Try again' });
        const sent = provider.sent.at(-1)!;
        expect(sent.text).toMatch(/^Try again\n/);
        expect(sent.text).toContain('The user: Make it big');
        expect(sent.text).toContain('- Selector: `h1`');
        expect(sent.text).toContain('- A screenshot of the element is attached.');
        expect(sent.attachments).toHaveLength(1);
    });

    it('still does after a restart', async () => {
        const { provider, pin, thread } = await setup();
        provider.failSend = true;
        await pin('p2', 'Make it big', { providerThreadId: 'fake-1' });

        const later = new FakeAgentProvider();
        const store = new MemoryThreadStore();
        store.upsert(thread('p2'));
        const bridge = new Bridge({
            providers: ProjectProviders.of(later),
            store,
            project: { name: 'x', root: '/x' },
            version: '0',
        });
        const reply = (text: string) =>
            bridge.handle({ send: () => {} }, { type: 'thread.reply', threadId: 'p2', text });
        await reply('Try again');
        expect(later.sent[0]!.text).toContain('- Selector: `h1`');

        // Once: the thread knows it now.
        await reply('Thanks');
        expect(later.sent[1]!.text).toBe('Thanks');
    });

    it('leaves a running turn as it is', async () => {
        const { provider, pin, thread, sink } = await setup();
        sink().status('working');
        provider.failSend = true;
        await pin('p2', 'Make it big', { providerThreadId: 'fake-1' });
        expect(thread('p1').status).toBe('working');
        expect(thread('p2').status).toBe('working');
    });
});

describe('a comment for an existing thread whose model can not be switched', () => {
    it('stays on its pin, and goes along on the model the thread is on', async () => {
        const { provider, send, pin, thread, said, received } = await setup();
        const { threadModels } = provider;
        const offline = async () => {
            throw new Error('Agent offline');
        };
        Object.assign(provider, { threadModels: offline });
        await pin('p2', 'Make it big', {
            providerThreadId: 'fake-1',
            model: 'fake/smart',
            attachments: [image('a.png')],
        });
        const reason = "Couldn't switch the model: Agent offline";
        expect(thread('p2')).toMatchObject({ status: 'error', statusDetail: reason });
        expect(said('p2')).toEqual([
            ['user', 'Make it red'],
            ['user', 'Make it big'],
            ['system', `${NOT_SENT}: ${reason}`],
        ]);
        expect(received.filter(m => m.type === 'error')).toEqual([]);
        expect(provider.sent).toEqual([]);

        // Back online, the pick isn't tried again behind anyone's back.
        Object.assign(provider, { threadModels });
        await send({ type: 'thread.reply', threadId: 'p2', text: 'Try again' });
        const sent = provider.sent.at(-1)!;
        expect(sent.model).toBeUndefined();
        expect(sent.text).toContain('The user: Make it big');
        expect(sent.text).toContain('- Selector: `h1`');
        expect(sent.attachments.map(a => a.name)).toEqual(['a.png']);
        expect(thread('p2').status).toBe('working');
    });

    it('leaves the thread and its pins on the model picked before', async () => {
        const { provider, send, pin, thread, said } = await setup();
        await send({ type: 'thread.model', threadId: 'p1', model: 'fake/smart' });
        const before = said();
        await pin('p2', 'Make it big', { providerThreadId: 'fake-1', model: 'fake/gone' });
        expect(thread('p2')).toMatchObject({
            status: 'error',
            statusDetail: "Couldn't switch the model: this thread doesn't offer fake/gone",
            model: 'fake/smart',
        });
        expect(thread().model).toBe('fake/smart');
        expect(said()).toEqual(before);

        await send({ type: 'thread.reply', threadId: 'p2', text: 'Try again' });
        expect(provider.sent.map(input => input.model)).toEqual(['fake/smart']);
    });

    it('sends nothing for a pin deleted while its models were asked for', async () => {
        const { provider, send, pin, thread } = await setup();
        const { threadModels } = provider;
        Object.assign(provider, {
            threadModels: async (id: string) => {
                await send({ type: 'thread.delete', threadId: 'p2' });
                return threadModels!(id);
            },
        });
        await pin('p2', 'Make it big', { providerThreadId: 'fake-1', model: 'fake/smart' });
        expect(provider.sent).toEqual([]);
        expect(thread().model).toBeUndefined();
    });

    it('sends nothing for a pin resolved while its models were asked for', async () => {
        const { provider, send, pin, thread } = await setup();
        const { threadModels } = provider;
        Object.assign(provider, {
            threadModels: async (id: string) => {
                await send({ type: 'thread.resolve', threadId: 'p2', resolved: true });
                return threadModels!(id);
            },
        });
        await pin('p2', 'Make it big', { providerThreadId: 'fake-1', model: 'fake/smart' });
        expect(provider.sent).toEqual([]);
        expect(thread().model).toBeUndefined();

        // Reopened, it goes along with the next reply.
        Object.assign(provider, { threadModels });
        await send({ type: 'thread.resolve', threadId: 'p2', resolved: false });
        await send({ type: 'thread.reply', threadId: 'p2', text: 'Go on' });
        expect(provider.sent.at(-1)!.text).toContain('Make it big');
        expect(thread('p2').status).toBe('working');
    });
});
