import { signal } from '@preact/signals';
import type { Member, Thread, ThreadMessage, Viewer } from '@tencildev/protocol';
import { AGENT_HANDLE, mentionsAgent, mentionsOf, samePerson } from '@tencildev/protocol/mentions';

/** Pins are conversations among people (Tencil Cloud's `ready.comments`). */
export const commentsOn = signal(false);
/** Who can be mentioned, from `ready`. */
export const members = signal<Member[]>([]);

/**
 * The comments of one side of the page: its own connection, or Tencil Cloud next to the
 * daemon. A page can have both, and only Tencil Cloud's pins are conversations there.
 */
export interface CommentScope {
    on: boolean;
    members: Member[];
    viewer: Viewer | null;
    /** Why the agent can't start for the viewer right now, if the bridge said so. */
    agentUnavailable?: string | null;
}

export const COMMENT_PLACEHOLDER = 'Comment, or @tencil to hand it to the agent';

/** A row of the `@` popup: the agent first, then people. */
export interface Suggestion {
    handle: string;
    name: string;
    avatarUrl?: string;
    agent?: boolean;
}

const MAX_SUGGESTIONS = 6;
const HANDLE_CHAR = /[A-Za-z0-9._-]/;

/**
 * The `@token` the caret is in, if any: where its `@` is and what follows it
 * up to the caret. Like `mentionsOf`, an `@` right after a word character
 * (an email address) doesn't count.
 */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
    let start = caret;
    while (start > 0 && HANDLE_CHAR.test(text[start - 1]!)) start--;
    if (start === 0 || text[start - 1] !== '@') return null;
    const at = start - 1;
    if (at > 0 && /\w/.test(text[at - 1]!)) return null;
    return { start: at, query: text.slice(start, caret) };
}

/** The agent, then the members whose handle or name matches what was typed. */
export function suggestionsFor(query: string, people: Member[]): Suggestion[] {
    const q = query.toLowerCase();
    const matches = (value: string) => value.toLowerCase().includes(q);
    const agent: Suggestion = { handle: AGENT_HANDLE, name: 'Tencil', agent: true };
    const found = people
        .filter(member => member.handle.toLowerCase() !== AGENT_HANDLE)
        .filter(member => matches(member.handle) || matches(member.name))
        // Handles that start with the query first.
        .sort(
            (a, b) =>
                Number(!a.handle.toLowerCase().startsWith(q)) -
                Number(!b.handle.toLowerCase().startsWith(q)),
        )
        .map(({ handle, name, avatarUrl }) => ({ handle, name, avatarUrl }));
    return [...(matches(AGENT_HANDLE) ? [agent] : []), ...found].slice(0, MAX_SUGGESTIONS);
}

/** Replace the `@token` from `start` to the caret with `@handle `. */
export function insertMention(
    text: string,
    start: number,
    caret: number,
    handle: string,
): { text: string; caret: number } {
    let end = caret;
    while (end < text.length && HANDLE_CHAR.test(text[end]!)) end++;
    const inserted = `@${handle} `;
    const rest = text.slice(end).replace(/^ /, '');
    return { text: `${text.slice(0, start)}${inserted}${rest}`, caret: start + inserted.length };
}

/**
 * Text split into plain runs and the mentions of known handles (`@tencil` and
 * the members), for highlighting. Handles compare case-insensitively.
 */
export function mentionParts(
    text: string,
    handles: ReadonlySet<string>,
): Array<{ text: string; mention?: 'agent' | 'member' }> {
    const parts: Array<{ text: string; mention?: 'agent' | 'member' }> = [];
    let last = 0;
    for (const match of text.matchAll(/(?<!\w)@([A-Za-z0-9][A-Za-z0-9._-]*)/g)) {
        const handle = match[1]!.replace(/[.-]+$/, '');
        const lower = handle.toLowerCase();
        const kind = lower === AGENT_HANDLE ? 'agent' : handles.has(lower) ? 'member' : undefined;
        if (!kind) continue;
        const index = match.index;
        if (index > last) parts.push({ text: text.slice(last, index) });
        parts.push({ text: `@${handle}`, mention: kind });
        last = index + handle.length + 1;
    }
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts;
}

/** What a highlighted mention does, for its tooltip. */
export function mentionTitle(mention: string, kind: 'agent' | 'member', people: Member[]): string {
    if (kind === 'agent') return 'Tencil: hands this pin to the agent';
    const handle = mention.slice(1).toLowerCase();
    const member = people.find(person => person.handle.toLowerCase() === handle);
    return `${member?.name ?? mention}: gets an email`;
}

/** Whether the viewer wrote this message: theirs are on the right, everyone else's on the left. */
export function isOwn(message: ThreadMessage, { viewer }: Pick<CommentScope, 'viewer'>): boolean {
    return Boolean(viewer && message.author && samePerson(message.author, viewer));
}

/**
 * The viewer's own comment to offer handing to the agent: the last word on an open pin,
 * from someone who may hand work over. Not while the agent is on it, and not when the
 * comment is for a teammate.
 */
export function handOffSuggestion(
    thread: Pick<Thread, 'messages' | 'status' | 'delivery' | 'resolved'>,
    scope: CommentScope,
): ThreadMessage | undefined {
    const { viewer } = scope;
    const message = thread.messages.at(-1);
    if (!scope.on || viewer?.access !== 'write' || message?.role !== 'comment') return undefined;
    if (thread.resolved || agentBusy(thread)) return undefined;
    const handles = new Set(scope.members.map(member => member.handle.toLowerCase()));
    if (!isOwn(message, scope) || mentionsOf(message.text).some(handle => handles.has(handle)))
        return undefined;
    return message;
}

/**
 * Whether to say, before it is sent, that the agent can't start: only while the text would go
 * to the agent. That is every text without comments, and with them one that mentions
 * `@tencil` or is written where all of it is the agent's (`toAgent`). Never to a reader, who
 * can't hand anything over.
 */
export function warnsUnavailable(text: string, scope: CommentScope, toAgent = false): boolean {
    if (!scope.agentUnavailable || scope.viewer?.access === 'read') return false;
    return !scope.on || toAgent || mentionsAgent(text);
}

/** What "Yes" turns the comment into: its own words, so the agent and the pull request have its words. */
export function handOffText(comment: string): string {
    return `@${AGENT_HANDLE} ${comment.trim()}`;
}

/** The agent is on it: waiting its turn in the branch's queue, starting or working. */
export function agentBusy(thread: Pick<Thread, 'status' | 'delivery'>): boolean {
    if (thread.status === 'starting' || thread.status === 'working') return true;
    return thread.status === 'idle' && thread.delivery?.status === 'queued';
}

const DECLINED_KEY = 'tencil-hand-off-declined';
const MAX_DECLINED = 200;

/** Comments the viewer said "No" to handing over, so they aren't asked again. */
export const declinedHandOffs = signal<readonly string[]>(readDeclined());

function readDeclined(): string[] {
    try {
        const ids: unknown = JSON.parse(localStorage.getItem(DECLINED_KEY) ?? '[]');
        return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
    } catch {
        return [];
    }
}

export function declineHandOff(messageId: string): void {
    declinedHandOffs.value = [...declinedHandOffs.value, messageId].slice(-MAX_DECLINED);
    try {
        localStorage.setItem(DECLINED_KEY, JSON.stringify(declinedHandOffs.value));
    } catch {
        // Storage can be blocked: asked again after a reload.
    }
}

/** Initials for an avatar without a picture: "Ada Lovelace" → "AL". */
export function initials(name: string): string {
    const words = name.trim().split(/\s+/).filter(Boolean);
    const letters = words.length > 1 ? [words[0]!, words.at(-1)!] : words;
    return letters.map(word => [...word][0]!.toUpperCase()).join('') || '?';
}
