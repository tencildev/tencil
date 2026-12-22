import { describe, expect, it } from 'vitest';
import { ClientMessage, type ClientMessageInput } from './messages.ts';

const anchor = { selector: 'button', offsetX: 0.5, offsetY: 0.5 };
const context = {
    tagName: 'button',
    selector: 'article > button',
    html: '<button>Choose Pro</button>',
    rect: { x: 10, y: 20, width: 210, height: 42 },
    viewport: { width: 1280, height: 800, dpr: 2 },
};
const shortcut = { code: 'KeyC', key: 'C', alt: false, ctrl: false, meta: false, shift: false };

/** One of every message a published overlay sends. */
const before: ClientMessageInput[] = [
    { type: 'hello', protocol: 1, pageUrl: 'http://localhost:3000/' },
    { type: 'hello', protocol: 1, pageUrl: 'http://localhost:3000/', root: '/projects/acme' },
    {
        type: 'hello',
        protocol: 1,
        pageUrl: 'https://acme.vercel.app/',
        build: { projectKey: 'key', repo: 'acme/site', branch: 'main', sha: '0123456' },
        token: 'token',
    },
    {
        type: 'thread.create',
        id: 'pin1',
        pageUrl: 'http://localhost:3000/',
        prompt: 'Make it red',
        anchor,
        context,
    },
    { type: 'thread.edit', threadId: 'pin1', prompt: 'Make it blue' },
    { type: 'drafts.send', drafts: [{ threadId: 'pin1', number: 1 }] },
    { type: 'thread.open', id: 'pin2', providerThreadId: 'thread-1', title: 'Earlier' },
    { type: 'provider.threads' },
    { type: 'provider.models' },
    { type: 'project.choices' },
    { type: 'project.select', root: '/projects/acme' },
    { type: 'provider.pair' },
    { type: 'thread.reply', threadId: 'pin1', text: 'Smaller' },
    { type: 'thread.interrupt', threadId: 'pin1' },
    { type: 'thread.resolve', threadId: 'pin1', resolved: true },
    { type: 'thread.delete', threadId: 'pin1' },
    { type: 'thread.move', threadId: 'pin1', anchor },
    { type: 'settings.update', provider: 'claude-code', batch: true, ruler: false, context: '' },
    { type: 'model.select', model: null },
    { type: 'update.start' },
    {
        type: 'preferences.update',
        preferences: {
            theme: 'dark',
            shortcuts: {
                comment: shortcut,
                ruler: null,
                hidePins: null,
                hideDock: shortcut,
                measure: 'Alt',
            },
        },
    },
];

describe('ClientMessage', () => {
    it('still takes every message a published overlay sends', () => {
        for (const message of before) {
            expect(ClientMessage.safeParse(message).success, message.type).toBe(true);
        }
    });

    it('links a site to a branch of a repository', () => {
        const message = { type: 'branch.select', repo: 'acme/site', branch: 'feature/pricing' };
        expect(ClientMessage.parse(message)).toEqual(message);
    });

    it('refuses a branch pick without a repository or a branch', () => {
        const pick = (repo: string, branch: string) =>
            ClientMessage.safeParse({ type: 'branch.select', repo, branch }).success;
        expect(pick('', 'main')).toBe(false);
        expect(pick('a/', 'main')).toBe(false);
        expect(pick('acme/site', '')).toBe(false);
        expect(pick('acme/site', 'x'.repeat(256))).toBe(false);
    });

    it("does not let a page say why the agent can't start: that is the host's", () => {
        const message = { type: 'agent.unavailable', reason: 'The agent is paused.' };
        expect(ClientMessage.safeParse(message).success).toBe(false);
        const hello = { type: 'hello', protocol: 1, pageUrl: 'https://acme.dev/' };
        expect(ClientMessage.parse({ ...hello, agentUnavailable: 'Paused' })).toEqual(hello);
    });

    it('drops what it does not know from a hello', () => {
        const hello = { type: 'hello', protocol: 1, pageUrl: 'https://acme.dev/' };
        expect(ClientMessage.parse({ ...hello, site: 'https://acme.dev' })).toEqual(hello);
    });
});
