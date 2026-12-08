import { randomUUID } from 'node:crypto';
import { testScreenshot } from './test-image.ts';

/** A user message as the Agent SDK receives it on its input stream. */
interface InputMessage {
    message: { role: 'user'; content: string | Array<{ type: string; text?: string }> };
    uuid?: string;
}

export interface FakeSession {
    id: string;
    dir: string;
    title?: string;
    entries: Array<Record<string, unknown>>;
    updatedAt: number;
}

export interface FakeQueryRecord {
    options: Record<string, unknown>;
    closed: boolean;
    interrupts: number;
    /** Every `setModel` call, in order. */
    models: Array<string | undefined>;
}

/** A model as `supportedModels()` lists it. */
export interface FakeModelInfo {
    value: string;
    resolvedModel?: string;
    displayName: string;
    description: string;
}

/**
 * Stands in for `@anthropic-ai/claude-agent-sdk`: each user message gets a
 * scripted, streamed reply, and sessions are kept in memory the way Claude
 * Code keeps transcripts on disk.
 */
export class FakeAgentSdk {
    readonly sessions = new Map<string, FakeSession>();
    readonly queries: FakeQueryRecord[] = [];
    reply: (text: string) => string = text => `Done: ${text}`;
    /** What `supportedModels()` answers; `default` stands for whatever the default is. */
    models: FakeModelInfo[] = [
        {
            value: 'default',
            resolvedModel: 'claude-opus-test',
            displayName: 'Default (recommended)',
            description: '',
        },
        { value: 'opus', resolvedModel: 'claude-opus-test', displayName: 'Opus', description: '' },
        {
            value: 'sonnet',
            resolvedModel: 'claude-sonnet-test',
            displayName: 'Sonnet',
            description: '',
        },
    ];
    /** How many times `supportedModels()` was asked. */
    modelLists = 0;
    /** The `model` of Claude Code's settings files, as `resolveSettings` reports it. */
    settingsModel: string | undefined;
    /** Pause every turn after its first chunk until `release()` (or an interrupt). */
    holdTurns = false;
    /** Make the next turn's process die mid-turn. */
    crashNextTurn = false;
    /** Turns whose prompt this matches take a screenshot first (a tool result with an image). */
    screenshot: (text: string) => boolean = text => /screenshot/i.test(text);
    #gates = new Set<() => void>();

    release(): void {
        for (const open of this.#gates) open();
        this.#gates.clear();
    }

    query = ({
        prompt,
        options,
    }: {
        prompt: AsyncIterable<InputMessage>;
        options: Record<string, unknown>;
    }) => {
        const record: FakeQueryRecord = { options, closed: false, interrupts: 0, models: [] };
        this.queries.push(record);
        const id = (options.sessionId ?? options.resume ?? randomUUID()) as string;
        if (options.resume && !this.sessions.has(id)) {
            throw new Error(`No conversation found with session ID: ${id}`);
        }
        // Saved with its first message, like Claude Code's transcript.
        const session = this.sessions.get(id) ?? {
            id,
            dir: options.cwd as string,
            title: options.title as string | undefined,
            entries: [],
            updatedAt: Date.now(),
        };
        let interrupt: (() => void) | undefined;
        const generator = this.#run(session, prompt, record, open => {
            interrupt = open;
        });
        return Object.assign(generator, {
            interrupt: async () => {
                record.interrupts++;
                interrupt?.();
            },
            close: () => {
                record.closed = true;
                void generator.return(undefined);
            },
            supportedModels: async () => {
                this.modelLists++;
                return this.models;
            },
            setModel: async (model?: string) => {
                record.models.push(model);
            },
        });
    };

    listSessions = async ({ dir }: { dir?: string } = {}) =>
        [...this.sessions.values()]
            .filter(session => !dir || session.dir === dir)
            .map(session => this.#info(session));

    getSessionInfo = async (id: string) => {
        const session = this.sessions.get(id);
        return session ? this.#info(session) : undefined;
    };

    getSessionMessages = async (id: string) => this.sessions.get(id)?.entries ?? [];

    resolveSettings = async () => ({
        effective: this.settingsModel ? { model: this.settingsModel } : {},
        provenance: {},
        sources: [],
    });

    #info(session: FakeSession) {
        const first = session.entries[0] as { message?: { content?: unknown } } | undefined;
        return {
            sessionId: session.id,
            summary: session.title ?? String(first?.message?.content ?? ''),
            customTitle: session.title,
            lastModified: session.updatedAt,
            cwd: session.dir,
            gitBranch: 'main',
        };
    }

    #resolve(model: string | undefined): string {
        const row = this.models.find(candidate => candidate.value === (model ?? 'default'));
        return row?.resolvedModel ?? model ?? 'claude-opus-test';
    }

    async *#run(
        session: FakeSession,
        prompt: AsyncIterable<InputMessage>,
        record: FakeQueryRecord,
        onInterrupt: (open: () => void) => void,
    ): AsyncGenerator<Record<string, unknown>, void> {
        const base = { session_id: session.id, parent_tool_use_id: null };
        for await (const input of prompt) {
            if (record.closed) return;
            const text = textOf(input.message.content);
            this.sessions.set(session.id, session);
            session.entries.push({
                type: 'user',
                uuid: input.uuid ?? randomUUID(),
                session_id: session.id,
                message: input.message,
                parent_tool_use_id: null,
                timestamp: new Date().toISOString(),
            });
            session.updatedAt = Date.now();

            yield { type: 'system', subtype: 'init', ...base, uuid: randomUUID() };
            yield { type: 'system', subtype: 'session_state_changed', state: 'running', ...base };
            if (this.screenshot(text)) {
                const result = {
                    type: 'user',
                    ...base,
                    uuid: randomUUID(),
                    message: {
                        role: 'user',
                        content: [
                            {
                                type: 'tool_result',
                                tool_use_id: `toolu_${randomUUID()}`,
                                content: [
                                    {
                                        type: 'image',
                                        source: {
                                            type: 'base64',
                                            media_type: 'image/png',
                                            data: testScreenshot(),
                                        },
                                    },
                                ],
                            },
                        ],
                    },
                };
                session.entries.push({ ...result, timestamp: new Date().toISOString() });
                yield result;
            }
            const messageId = `msg_${randomUUID()}`;
            const reply = this.reply(text);
            const half = Math.ceil(reply.length / 2);
            yield {
                type: 'stream_event',
                ...base,
                event: { type: 'message_start', message: { id: messageId } },
            };
            yield {
                type: 'stream_event',
                ...base,
                event: {
                    type: 'content_block_start',
                    index: 0,
                    content_block: { type: 'text', text: '' },
                },
            };
            yield {
                type: 'stream_event',
                ...base,
                event: {
                    type: 'content_block_delta',
                    index: 0,
                    delta: { type: 'text_delta', text: reply.slice(0, half) },
                },
            };

            if (this.crashNextTurn) {
                this.crashNextTurn = false;
                throw new Error('Claude Code process exited with code 1');
            }
            let interrupted = false;
            if (this.holdTurns) {
                await new Promise<void>(open => {
                    this.#gates.add(open);
                    onInterrupt(() => {
                        interrupted = true;
                        open();
                    });
                });
            }
            if (record.closed) return;

            const sent = interrupted ? reply.slice(0, half) : reply;
            if (!interrupted) {
                yield {
                    type: 'stream_event',
                    ...base,
                    event: {
                        type: 'content_block_delta',
                        index: 0,
                        delta: { type: 'text_delta', text: reply.slice(half) },
                    },
                };
            }
            const assistant = {
                type: 'assistant',
                ...base,
                uuid: randomUUID(),
                message: {
                    id: messageId,
                    role: 'assistant',
                    // The id the alias or default resolves to, as Claude Code saves it.
                    model: this.#resolve(
                        (record.models.at(-1) ?? record.options.model) as string | undefined,
                    ),
                    content: [{ type: 'text', text: sent }],
                },
                ...(interrupted ? { aborted: true } : {}),
            };
            session.entries.push({ ...assistant, timestamp: new Date().toISOString() });
            session.updatedAt = Date.now();
            yield assistant;
            yield interrupted
                ? {
                      type: 'result',
                      subtype: 'error_during_execution',
                      is_error: true,
                      errors: [],
                      ...base,
                  }
                : { type: 'result', subtype: 'success', is_error: false, result: sent, ...base };
            yield { type: 'system', subtype: 'session_state_changed', state: 'idle', ...base };
        }
    }
}

function textOf(content: InputMessage['message']['content']): string {
    if (typeof content === 'string') return content;
    return content
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('\n\n');
}
