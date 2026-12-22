import type { Thread, ThreadMessage } from '@tencildev/protocol';
import { describe, expect, it } from 'vitest';
import {
    type CommentScope,
    handOffSuggestion,
    handOffText,
    initials,
    insertMention,
    isOwn,
    mentionParts,
    mentionQuery,
    suggestionsFor,
    warnsUnavailable,
} from './comments.ts';

const people = [
    { handle: 'ada', name: 'Ada Lovelace', avatarUrl: 'https://x.dev/ada.png' },
    { handle: 'grace', name: 'Grace Hopper' },
    { handle: 'bada', name: 'Bob Adams' },
];

describe('mentionQuery', () => {
    it('finds the @token the caret is in', () => {
        expect(mentionQuery('hi @ad', 6)).toEqual({ start: 3, query: 'ad' });
        expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
        expect(mentionQuery('(@gr', 4)).toEqual({ start: 1, query: 'gr' });
    });

    it('skips email addresses and text without an @', () => {
        expect(mentionQuery('ann@exa', 7)).toBeNull();
        expect(mentionQuery('hello', 5)).toBeNull();
        expect(mentionQuery('@ada and more', 13)).toBeNull();
    });
});

describe('suggestionsFor', () => {
    it('puts the agent first, then matching people, handles that start with it first', () => {
        expect(suggestionsFor('', people).map(s => s.handle)).toEqual([
            'tencil',
            'ada',
            'grace',
            'bada',
        ]);
        expect(suggestionsFor('ad', people).map(s => s.handle)).toEqual(['ada', 'bada']);
        expect(suggestionsFor('hop', people).map(s => s.handle)).toEqual(['grace']);
        expect(suggestionsFor('ten', people)).toEqual([
            { handle: 'tencil', name: 'Tencil', agent: true },
        ]);
    });
});

describe('insertMention', () => {
    it('replaces the token with the handle and a space', () => {
        expect(insertMention('hi @ad', 3, 6, 'ada')).toEqual({ text: 'hi @ada ', caret: 8 });
        expect(insertMention('@te please', 0, 3, 'tencil')).toEqual({
            text: '@tencil please',
            caret: 8,
        });
    });
});

describe('mentionParts', () => {
    it('marks known handles and the agent, keeping the rest as text', () => {
        expect(
            mentionParts('@Tencil ask @ada. or @nobody, mail a@ada.dev', new Set(['ada'])),
        ).toEqual([
            { text: '@Tencil', mention: 'agent' },
            { text: ' ask ' },
            { text: '@ada', mention: 'member' },
            { text: '. or @nobody, mail a@ada.dev' },
        ]);
    });
});

describe('initials', () => {
    it('takes the first and last word', () => {
        expect(initials('Ada Lovelace')).toBe('AL');
        expect(initials('grace')).toBe('G');
        expect(initials('Mary Ann Smith')).toBe('MS');
        expect(initials(' ')).toBe('?');
    });
});

describe('handOffSuggestion', () => {
    const scope: CommentScope = {
        on: true,
        members: people,
        viewer: { name: 'Ada Lovelace', login: 'ada', access: 'write' },
    };
    const comment = (message: Partial<ThreadMessage> = {}): ThreadMessage => ({
        id: 'comment:1',
        role: 'comment',
        text: 'Make this card primary',
        streaming: false,
        createdAt: '2026-01-01T00:00:00Z',
        author: { name: 'Ada Lovelace', login: 'ada' },
        ...message,
    });
    const pin = (message = comment(), thread: Partial<Thread> = {}) => ({
        status: 'discussion' as const,
        resolved: false,
        messages: [message],
        ...thread,
    });

    it("offers the viewer's own last comment, also after the agent worked on the pin", () => {
        expect(handOffSuggestion(pin(), scope)?.id).toBe('comment:1');
        expect(handOffSuggestion(pin(comment(), { status: 'idle' }), scope)?.id).toBe('comment:1');
    });

    it('does not offer what is not theirs, or not for the agent', () => {
        const other = comment({ author: { name: 'Ada Lovelace', login: 'grace' } });
        expect(handOffSuggestion(pin(other), scope)).toBeUndefined();
        expect(handOffSuggestion(pin(comment({ author: undefined })), scope)).toBeUndefined();
        expect(handOffSuggestion(pin(comment({ role: 'user' })), scope)).toBeUndefined();
        expect(handOffSuggestion(pin(comment({ text: '@grace ok?' })), scope)).toBeUndefined();
    });

    it('waits while the agent is on it, and is gone once the pin is resolved', () => {
        for (const status of ['starting', 'working'] as const) {
            expect(handOffSuggestion(pin(comment(), { status }), scope)).toBeUndefined();
        }
        const queued = pin(comment(), { status: 'idle', delivery: { status: 'queued' } });
        expect(handOffSuggestion(queued, scope)).toBeUndefined();
        expect(handOffSuggestion(pin(comment(), { resolved: true }), scope)).toBeUndefined();
    });

    it('is for who may hand work over, where comments are on', () => {
        const reader = { ...scope, viewer: { ...scope.viewer!, access: 'read' as const } };
        expect(handOffSuggestion(pin(), reader)).toBeUndefined();
        expect(handOffSuggestion(pin(), { ...scope, on: false })).toBeUndefined();
    });

    it('tags the agent and keeps the words', () => {
        expect(handOffText(' Make it blue\n')).toBe('@tencil Make it blue');
    });
});

describe('isOwn', () => {
    const own = (author?: ThreadMessage['author']) =>
        isOwn(
            { id: '1', role: 'user', text: 'Hi', streaming: false, createdAt: '', author },
            { viewer: { name: 'Ada', login: 'ada', access: 'write' } },
        );

    it('goes by the login: anyone can pick a name', () => {
        expect(own({ name: 'Countess', login: 'ada' })).toBe(true);
        expect(own({ name: 'Ada', login: 'other-ada' })).toBe(false);
        expect(own({ name: 'Ada' })).toBe(false);
        expect(own({ name: 'Grace' })).toBe(false);
    });

    it('is nobody without an author or a viewer', () => {
        expect(own(undefined)).toBe(false);
        const message = {
            id: '1',
            role: 'user',
            text: 'Hi',
            streaming: false,
            createdAt: '',
        } as const;
        expect(isOwn({ ...message, author: { name: 'Ada' } }, { viewer: null })).toBe(false);
    });
});

describe('warnsUnavailable', () => {
    const viewer = { name: 'Ada', access: 'write' as const };
    const team: CommentScope = {
        on: true,
        members: people,
        viewer,
        agentUnavailable: 'The agent is paused.',
    };

    it('warns with comments on only while the text is for the agent', () => {
        expect(warnsUnavailable('', team)).toBe(false);
        expect(warnsUnavailable('Looks good @ada', team)).toBe(false);
        expect(warnsUnavailable('mail me@tencil.example.com', team)).toBe(false);
        expect(warnsUnavailable('@tencil make it red', team)).toBe(true);
        // A batch, or a thread that is the agent's already.
        expect(warnsUnavailable('', team, true)).toBe(true);
    });

    it('always warns where every message is for the agent', () => {
        const alone = { ...team, on: false, members: [], viewer: null };
        expect(warnsUnavailable('', alone)).toBe(true);
        expect(warnsUnavailable('Make it red', alone)).toBe(true);
    });

    it('never warns a reader, or when nothing is in the way', () => {
        const reader = { ...viewer, access: 'read' as const };
        for (const on of [true, false]) {
            expect(warnsUnavailable('@tencil hi', { ...team, on, viewer: reader }, true)).toBe(
                false,
            );
            expect(warnsUnavailable('@tencil hi', { ...team, on, agentUnavailable: null })).toBe(
                false,
            );
        }
        const { agentUnavailable: _, ...unsaid } = team;
        expect(warnsUnavailable('@tencil hi', unsaid)).toBe(false);
    });
});
