import type { Delivery, MessageImage, Thread, ThreadMessage } from '@tencildev/protocol';
import { mentionsAgent, samePerson } from '@tencildev/protocol/mentions';
import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { pinBlocked } from '../lib/cloud-auth.ts';
import {
    agentBusy,
    COMMENT_PLACEHOLDER,
    type CommentScope,
    declinedHandOffs,
    declineHandOff,
    handOffSuggestion,
    handOffText,
    isOwn,
    mentionParts,
    mentionTitle,
} from '../lib/comments.ts';
import {
    bridgeState,
    canRetry,
    cloudBlocked,
    cloudSide,
    commentScope,
    images,
    isCloudThread,
    providerLabel,
    providerMachines,
    refreshProviderMachines,
    refreshThreadModels,
    requestImage,
    send,
    settings,
    threadModels,
    threadModelsKey,
    threads,
} from '../lib/connection.ts';
import { newThreadTakesImages, onOtherMachine } from '../lib/machine-images.ts';
import { pinLink } from '../lib/pin-link.ts';
import { usePopoverDrag } from '../lib/popover-drag.ts';
import { keepOnScreen, MARGIN, popoverPosition, resolveAnchor } from '../lib/position.ts';
import {
    inboxOpen,
    layoutTick,
    listInFront,
    openThreadId,
    pinDrag,
    queuedThreads,
    viewedImage,
} from '../lib/state.ts';
import { lastAsk, systemText } from '../lib/steps.ts';
import { useHeight } from '../lib/use-height.ts';
import { Activity, Shimmer } from './activity.tsx';
import { Avatar } from './avatar.tsx';
import { CloneProject } from './clone-project.tsx';
import { CommentMenu, type CommentMenuAt } from './comment-menu.tsx';
import {
    CheckIcon,
    CloseIcon,
    CloudIcon,
    CodeIcon,
    EnterIcon,
    ExternalIcon,
    InfoIcon,
    LinkIcon,
    MachineIcon,
    TrashIcon,
    UndoIcon,
} from './icons.tsx';
import { LinkedText } from './linked-text.tsx';
import { Markdown } from './markdown.tsx';
import { type ModelChoices, ModelMenu, ModelToggle } from './model-menu.tsx';
import { pinNumbers, queuedDrafts, sendQueued } from './pins.tsx';
import { PromptInput } from './prompt-input.tsx';

const WIDTH = 380;
/** What the open pins list takes on the right, with the space on both sides of it. */
const LIST_WIDTH = 372;

type HeaderHandle = ReturnType<ReturnType<typeof usePopoverDrag>['headerProps']>;

export function ThreadPanel() {
    layoutTick.value;
    const id = openThreadId.value;
    const thread = id ? threads.value.get(id) : undefined;
    const ref = useRef<HTMLDivElement>(null);
    const height = useHeight(ref, 320);
    const popoverDrag = usePopoverDrag(thread?.id ?? null);

    if (!thread) return null;
    // Pinned threads float beside their pin (also mid-drag); unpinned ones dock to the right edge.
    const drag = pinDrag.value;
    const point =
        drag?.threadId === thread.id
            ? drag.point
            : thread.anchor
              ? resolveAnchor(thread.anchor)
              : null;
    // Narrower on a phone.
    const width = Math.min(WIDTH, window.innerWidth - 24);
    const size = { width, height };
    const besideList = window.innerWidth - LIST_WIDTH - width;
    // Too narrow for both: the thread goes over the list, which is there again once it closes.
    const noRoom = inboxOpen.value && besideList < MARGIN;
    const overList = noRoom && !listInFront.value;
    const docked = inboxOpen.value && !noRoom ? besideList : window.innerWidth - width - 16;
    const placement = point
        ? popoverPosition(point, size)
        : { ...keepOnScreen({ left: docked, top: 16 }, size), origin: 'top right' };
    const { left, top, origin } = popoverDrag.place(placement, size);

    return (
        <div
            ref={ref}
            class={`popover thread${point ? '' : ' thread-docked'}${overList ? ' thread-over-list' : ''}${popoverDrag.dragging ? ' popover-dragging' : ''}`}
            style={{
                left: `${left}px`,
                top: `${top}px`,
                width: `${width}px`,
                '--height': `${height}px`,
                transformOrigin: origin,
            }}
        >
            <Header thread={thread} handle={popoverDrag.headerProps({ left, top }, size)} />
            {thread.status === 'draft' ? (
                <QueuedComment thread={thread} />
            ) : (
                <Conversation key={thread.id} thread={thread} />
            )}
        </div>
    );
}

/** The messages, what the agent is doing, and the reply box with its model. */
function Conversation({ thread }: { thread: Thread }) {
    const [menu, setMenu] = useState(false);
    /** The comment that was right-clicked, and the one being rewritten. */
    const [commentMenu, setCommentMenu] = useState<CommentMenuAt | null>(null);
    const [editing, setEditing] = useState<string | null>(null);
    const providerThreadId = thread.provider.threadId;
    const connected = bridgeState.value === 'open';
    // Tencil Cloud's pin on a page with a daemon: it runs on a model of Tencil Cloud's own.
    const cloud = isCloudThread(thread.id);
    useEffect(() => {
        if (providerThreadId && connected && !cloud) refreshThreadModels({ threadId: thread.id });
    }, [providerThreadId, connected, cloud]);
    const models =
        providerThreadId && !cloud
            ? modelChoices(thread, thread.provider.id, providerThreadId)
            : undefined;
    // Whether a reply can go out is its own side's to say: the daemon's, or Tencil Cloud's.
    const blocked = cloud ? cloudBlocked.value : pinBlocked.value;
    const scope = commentScope(cloud ? 'cloud' : 'local');
    // With comments, people can always talk on a pin; `@tencil` brings the agent in.
    const canReply = scope.on || providerThreadId !== undefined;
    // T3 Code can't send images to another machine yet. A pin without a thread starts one
    // on the machine picked for new threads. With comments on, people still see them.
    const imagesReachAgent =
        cloud ||
        (providerThreadId
            ? !onOtherMachine(thread.provider.id, providerThreadId)
            : newThreadTakesImages(
                  thread.provider.id,
                  settings.value?.machine,
                  providerMachines.value,
              ));
    const suggested = blocked === null && !editing ? handOffSuggestion(thread, scope) : undefined;
    const handOff =
        suggested && !declinedHandOffs.value.includes(suggested.id) ? suggested : undefined;
    const handOver = (comment: ThreadMessage) =>
        send({
            type: 'thread.reply',
            threadId: thread.id,
            text: handOffText(comment.text),
            replaces: comment.id,
        });
    return (
        <>
            <Messages
                thread={thread}
                scope={scope}
                editing={editing}
                onEditEnd={() => setEditing(null)}
                onMenu={blocked === null ? setCommentMenu : undefined}
            />
            {commentMenu && (
                <CommentMenu
                    at={commentMenu}
                    onEdit={() => setEditing(commentMenu.id)}
                    onDelete={() => {
                        const commentId = commentMenu.id;
                        // The last message takes its pin along.
                        if (thread.messages.length === 1) openThreadId.value = null;
                        send({ type: 'comment.delete', threadId: thread.id, commentId });
                    }}
                    onClose={() => setCommentMenu(null)}
                />
            )}
            <RunStatus thread={thread} blocked={blocked} />
            {handOff && (
                <HandOffSuggestion
                    key={handOff.id}
                    onYes={() => handOver(handOff)}
                    onNo={() => declineHandOff(handOff.id)}
                />
            )}
            {menu && models && (
                <ModelMenu
                    choices={models}
                    onPick={model => {
                        if (model && model !== models.current?.id) {
                            send({ type: 'thread.model', threadId: thread.id, model });
                        }
                        setMenu(false);
                    }}
                />
            )}
            <PromptInput
                placeholder={
                    blocked ??
                    (scope.on
                        ? COMMENT_PLACEHOLDER
                        : canReply
                          ? 'Reply…'
                          : 'Waiting for the agent…')
                }
                scope={scope}
                disabled={!canReply || blocked !== null}
                pasteImages={scope.on || imagesReachAgent}
                onSubmit={(text, attachments) =>
                    send({ type: 'thread.reply', threadId: thread.id, text, attachments })
                }
                // Enter with nothing typed answers "Hand this to Tencil?" with Yes.
                onEnterEmpty={handOff ? () => handOver(handOff) : undefined}
                onCancel={() => {
                    openThreadId.value = null;
                }}
            >
                {models && (
                    <ModelToggle
                        choices={models}
                        open={menu}
                        onToggle={() => setMenu(!menu)}
                        title="Model for the rest of this thread"
                    />
                )}
            </PromptInput>
        </>
    );
}

/** Under the viewer's own comment: whether the agent should do it, for who didn't tag it. */
function HandOffSuggestion({ onYes, onNo }: { onYes: () => void; onNo: () => void }) {
    return (
        <div class="status-line hand-off">
            <span>Hand this to Tencil?</span>
            <button
                type="button"
                class="stop hand-off-yes"
                title="Hand it to Tencil (Enter)"
                onClick={onYes}
            >
                Yes
                <EnterIcon />
            </button>
            <button type="button" class="stop" onClick={onNo}>
                No
            </button>
        </div>
    );
}

/** What the thread can switch to; it runs on what was picked here, else what the agent says. */
function modelChoices(
    thread: Thread,
    providerId: string,
    providerThreadId: string,
): ModelChoices | undefined {
    const list = threadModels.value.get(threadModelsKey(providerId, providerThreadId));
    // One model is nothing to switch to.
    if (!list || list.models.length < 2) return undefined;
    const find = (id: string | undefined) => list.models.find(model => model.id === id);
    const current = find(thread.model) ?? find(list.current);
    return { models: list.models, current, picked: current?.id ?? null };
}

/** A comment waiting for its batch: rewrite it here, or send the batch. */
function QueuedComment({ thread }: { thread: Thread }) {
    const comment = thread.messages[0]?.text ?? '';
    const count = queuedThreads.value.length;
    // Whether the picked machine is this one decides if it can take images.
    const picked = settings.value?.machine;
    useEffect(() => {
        if (picked && !providerMachines.value) refreshProviderMachines();
    }, [picked]);
    return (
        <>
            <div class="status-line status-queued">
                {thread.statusDetail ? (
                    <span class="status-error">
                        {thread.missingProject ? '' : "Couldn't send: "}
                        <LinkedText text={thread.statusDetail} />
                    </span>
                ) : (
                    `Queued with ${count === 1 ? 'no other comments' : `${count - 1} other ${count === 2 ? 'comment' : 'comments'}`}`
                )}
                <button type="button" class="stop" onClick={sendQueued}>
                    Send {count === 1 ? 'it' : `all ${count}`} now
                </button>
            </div>
            {thread.missingProject && (
                <CloneProject
                    key={thread.missingProject.machine.id}
                    missing={thread.missingProject}
                    onClone={folder =>
                        send({
                            type: 'project.clone',
                            threadId: thread.id,
                            folder,
                            drafts: queuedDrafts(),
                        })
                    }
                />
            )}
            <PromptInput
                key={`${thread.id}:${comment}`}
                initialText={comment}
                // The batch goes to the agent.
                toAgent
                placeholder="What should change here?"
                // It starts on the machine picked for new threads, which may be another one.
                pasteImages={newThreadTakesImages(
                    thread.provider.id,
                    settings.value?.machine,
                    providerMachines.value,
                )}
                onSubmit={(text, attachments) => {
                    const changed = text !== comment || attachments.length > 0;
                    const saved =
                        !changed ||
                        send({
                            type: 'thread.edit',
                            threadId: thread.id,
                            prompt: text,
                            attachments,
                        });
                    if (saved) openThreadId.value = null;
                    return saved;
                }}
                onCancel={() => {
                    openThreadId.value = null;
                }}
            />
        </>
    );
}

/**
 * Copies the pin's link, which opens this pin on its page. Says so in a word: a check
 * would be the Resolve button's, right next to it.
 */
function CopyLinkButton({ link }: { link: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <button
            type="button"
            class={`icon-button${copied ? ' icon-button-said' : ''}`}
            title={copied ? undefined : 'Copy link to this pin'}
            aria-label={copied ? 'Copied' : 'Copy link to this pin'}
            onClick={() => {
                void navigator.clipboard?.writeText(link).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1_500);
                });
            }}
        >
            {copied ? 'Copied' : <LinkIcon />}
        </button>
    );
}

/**
 * Says a pin is Tencil Cloud's, where pins can be the daemon's too: its change is made using
 * a pull request, not in the files on this computer.
 */
export function SideTag({ threadId }: { threadId: string }) {
    if (!cloudSide.value || !isCloudThread(threadId)) return null;
    return (
        <span
            class="side-tag"
            role="img"
            aria-label="Tencil Cloud"
            title="Runs on Tencil Cloud: changes are made using a pull request"
        >
            <CloudIcon />
        </span>
    );
}

/** Says a pin runs on another machine: its change lands in that machine's checkout. */
export function MachineTag({ thread }: { thread: Thread }) {
    const machine = thread.provider.machine;
    if (!machine) return null;
    return (
        <span class="machine-tag" title={`Runs on ${machine}: changes are made in its checkout`}>
            <MachineIcon />
            <span class="machine-tag-label">{machine}</span>
        </span>
    );
}

function Header({ thread, handle }: { thread: Thread; handle: HeaderHandle }) {
    const context = thread.context;
    const component = context?.components[0];
    const source = component?.source;
    return (
        <div class="thread-header popover-handle" {...handle}>
            <div class="thread-heading">
                {context ? (
                    <>
                        <span class="thread-number">#{pinNumbers.value.get(thread.id)}</span>
                        <span class="chip" title={context.selector}>
                            <CodeIcon />
                            {context.area ? 'Area in ' : ''}
                            {component?.name ?? `<${context.tagName}>`}
                        </span>
                        {source && (
                            <span class="thread-source" title={source.file}>
                                {source.file.split('/').pop()}
                                {source.line ? `:${source.line}` : ''}
                            </span>
                        )}
                    </>
                ) : (
                    <span class="thread-title" title={thread.title}>
                        {thread.title}
                    </span>
                )}
                <SideTag threadId={thread.id} />
                <MachineTag thread={thread} />
            </div>
            <div class="thread-tools">
                {thread.pageUrl && thread.status !== 'draft' && (
                    <CopyLinkButton link={pinLink(thread.pageUrl, thread.id)} />
                )}
                {thread.provider.url && (
                    <a
                        class="icon-button"
                        href={thread.provider.url}
                        target="_blank"
                        rel="noreferrer"
                        title={`Open in ${providerLabel(thread.provider.id)}`}
                    >
                        <ExternalIcon />
                    </a>
                )}
                {thread.status !== 'draft' && (
                    <button
                        type="button"
                        class="icon-button"
                        title={thread.resolved ? 'Reopen' : 'Resolve'}
                        onClick={() => {
                            send({
                                type: 'thread.resolve',
                                threadId: thread.id,
                                resolved: !thread.resolved,
                            });
                            // Resolving is the last step; reopening means more to do here.
                            if (!thread.resolved) openThreadId.value = null;
                        }}
                    >
                        {thread.resolved ? <UndoIcon /> : <CheckIcon />}
                    </button>
                )}
                <button
                    type="button"
                    class="icon-button"
                    title="Delete pin (keeps the agent thread)"
                    onClick={() => {
                        send({ type: 'thread.delete', threadId: thread.id });
                        openThreadId.value = null;
                    }}
                >
                    <TrashIcon />
                </button>
                <button
                    type="button"
                    class="icon-button"
                    title="Close (Esc)"
                    onClick={() => {
                        openThreadId.value = null;
                    }}
                >
                    <CloseIcon />
                </button>
            </div>
        </div>
    );
}

function Messages({
    thread,
    scope,
    editing,
    onEditEnd,
    onMenu,
}: {
    thread: Thread;
    scope: CommentScope;
    editing: string | null;
    onEditEnd: () => void;
    onMenu?: (at: CommentMenuAt) => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    /** Follow new output until the user scrolls up to read. */
    const following = useRef(true);
    const [scrolled, setScrolled] = useState(false);
    const last = thread.messages[thread.messages.length - 1];
    const ask = lastAsk(thread.messages);

    // Sending a reply brings the conversation back to the bottom.
    useLayoutEffect(() => {
        if (last?.role === 'user' || last?.role === 'comment') following.current = true;
    }, [last?.id]);

    // Open at the latest message and stay there while answers stream, render and animate in.
    useLayoutEffect(() => {
        const element = ref.current;
        const list = listRef.current;
        if (!element || !list) return;
        const follow = () => {
            if (following.current) element.scrollTop = element.scrollHeight;
        };
        follow();
        const observer = new ResizeObserver(follow);
        observer.observe(element);
        observer.observe(list);
        return () => observer.disconnect();
    }, []);

    return (
        <div
            ref={ref}
            class="messages"
            data-scrolled={scrolled || undefined}
            onScroll={event => {
                const element = event.currentTarget;
                following.current =
                    element.scrollHeight - element.scrollTop - element.clientHeight < 24;
                setScrolled(element.scrollTop > 4);
            }}
        >
            <div ref={listRef} class="messages-list">
                {thread.messages.map((message, index) =>
                    message.role === 'user' || message.role === 'comment' ? (
                        <Fragment key={message.id}>
                            <PersonMessage
                                threadId={thread.id}
                                editing={message.id === editing}
                                onEditEnd={onEditEnd}
                                onMenu={onMenu}
                                scope={scope}
                                message={message}
                                // One name over consecutive messages by the same person, and
                                // again after the turn's tool calls.
                                showAuthor={
                                    index - 1 === ask ||
                                    !sameAuthor(thread.messages[index - 1], message)
                                }
                                // The hand-off glows like a working pin until the agent is done.
                                working={index === ask && agentBusy(thread)}
                            />
                            {/* The turn's tool calls sit between the ask and the answer. */}
                            {index === ask && <Activity thread={thread} rows={4} />}
                        </Fragment>
                    ) : message.role === 'system' ? (
                        <div key={message.id} class="message message-system">
                            <LinkedText text={systemText(thread, message)} />
                        </div>
                    ) : (
                        <AssistantMessage key={message.id} message={message} threadId={thread.id} />
                    ),
                )}
                {ask === -1 && <Activity thread={thread} rows={4} />}
            </div>
        </div>
    );
}

/**
 * What a person wrote: to the agent (`user`, a blue bubble) or to the team (`comment`,
 * a neutral one), under their name when known. The viewer's own are on the right.
 */
function PersonMessage({
    threadId,
    scope,
    message,
    showAuthor,
    working = false,
    editing,
    onEditEnd,
    onMenu,
}: {
    threadId: string;
    editing: boolean;
    onEditEnd: () => void;
    /** Where the viewer's own comments can be edited and deleted. */
    onMenu?: (at: CommentMenuAt) => void;
    scope: CommentScope;
    message: ThreadMessage;
    showAuthor: boolean;
    working?: boolean;
}) {
    const { author } = message;
    const own = isOwn(message, scope);
    // What went to the agent stays as it read it.
    const changeable = onMenu && scope.on && own && message.role === 'comment';
    const bubble = editing ? (
        <EditComment
            threadId={threadId}
            scope={scope}
            comment={message}
            // Such as while signing in again: what is typed waits for it.
            disabled={!changeable}
            onDone={onEditEnd}
        />
    ) : (
        <div
            class={`message message-${message.role}${working ? ' message-working' : ''}`}
            {...(changeable && {
                tabIndex: 0,
                title: 'Right-click to edit or delete',
                onContextMenu: (event: MouseEvent) => {
                    event.preventDefault();
                    onMenu({ id: message.id, x: event.clientX, y: event.clientY });
                },
            })}
        >
            <MessageText text={message.text} scope={scope} />
            {message.edited && <span class="message-edited">edited</span>}
        </div>
    );
    if (!author) return bubble;
    return (
        <div
            class={`message-group${own ? ' message-group-own' : ''}${showAuthor ? '' : ' message-group-continued'}`}
        >
            {showAuthor && (
                <div class="message-author">
                    <Avatar name={author.name} avatarUrl={author.avatarUrl} />
                    <span class="message-author-name">{author.name}</span>
                </div>
            )}
            {bubble}
        </div>
    );
}

/** Rewriting a comment in its own place: Enter saves, Escape leaves it as it was. */
function EditComment({
    threadId,
    scope,
    comment,
    disabled,
    onDone,
}: {
    threadId: string;
    scope: CommentScope;
    comment: ThreadMessage;
    disabled: boolean;
    onDone: () => void;
}) {
    return (
        <div class="message-edit">
            <PromptInput
                autoFocus
                initialText={comment.text}
                placeholder="Edit your comment"
                pasteImages={false}
                scope={scope}
                disabled={disabled}
                onSubmit={text => {
                    const saved =
                        text === comment.text ||
                        send(
                            // Tagging the agent hands the comment over, as "Yes" does.
                            mentionsAgent(text)
                                ? { type: 'thread.reply', threadId, text, replaces: comment.id }
                                : { type: 'comment.edit', threadId, commentId: comment.id, text },
                        );
                    if (saved) onDone();
                    return saved;
                }}
                onCancel={onDone}
            />
            <p class="hint">Enter to save, Esc to cancel</p>
        </div>
    );
}

/** Plain text, with `@tencil` and members' handles marked when comments are on. */
function MessageText({ text, scope }: { text: string; scope: CommentScope }) {
    if (!scope.on) return <>{text}</>;
    const handles = new Set(scope.members.map(member => member.handle.toLowerCase()));
    return (
        <>
            {mentionParts(text, handles).map((part, index) =>
                part.mention ? (
                    <span
                        key={index}
                        class={`mention mention-${part.mention}`}
                        title={mentionTitle(part.text, part.mention, scope.members)}
                    >
                        {part.text}
                    </span>
                ) : (
                    part.text
                ),
            )}
        </>
    );
}

function sameAuthor(previous: ThreadMessage | undefined, message: ThreadMessage): boolean {
    if (!previous?.author || !message.author) return false;
    return samePerson(previous.author, message.author);
}

/** Only messages that were streaming when they mounted animate; history renders still. */
function AssistantMessage({ message, threadId }: { message: ThreadMessage; threadId: string }) {
    const [animate] = useState(message.streaming);
    return (
        <div class="message message-assistant">
            {message.text.trim() && <Markdown text={message.text} animate={animate} />}
            {message.images?.length ? (
                <div class="message-images">
                    {message.images.map(image => (
                        <AgentImage key={image.id} image={image} threadId={threadId} />
                    ))}
                </div>
            ) : null}
        </div>
    );
}

/** A screenshot the agent took, loaded from the bridge its pin is on; opens full size. */
function AgentImage({ image, threadId }: { image: MessageImage; threadId: string }) {
    useEffect(() => requestImage(image.id, threadId), [image.id, threadId]);
    const src = images.value.get(image.id);
    const alt = image.name ?? 'Screenshot from the agent';
    if (src === false)
        return <div class="message-image message-image-missing">Image not available</div>;
    return (
        <button
            type="button"
            class="message-image"
            aria-label={`Open ${alt} full size`}
            disabled={!src}
            onClick={() => {
                if (src) viewedImage.value = { src, alt };
            }}
        >
            {src && <img src={src} alt={alt} />}
        </button>
    );
}

/** Starting, working and waiting show as the turn's activity; this is what's left. */
function RunStatus({ thread, blocked }: { thread: Thread; blocked: string | null }) {
    return (
        <>
            <StatusLine thread={thread} blocked={blocked} />
            {thread.delivery && thread.status !== 'working' && (
                <DeliveryLine delivery={thread.delivery} />
            )}
        </>
    );
}

function StatusLine({ thread, blocked }: { thread: Thread; blocked: string | null }) {
    if (thread.status === 'error') {
        return (
            <>
                <div class="status-line status-error status-long">
                    <InfoIcon />
                    <span>
                        <LinkedText text={thread.statusDetail ?? 'Something went wrong'} />
                    </span>
                    {canRetry(thread) && (
                        <button
                            type="button"
                            class="stop"
                            title={
                                blocked ??
                                // What's picked on this page is the daemon's.
                                (isCloudThread(thread.id)
                                    ? 'Start the agent on this pin again'
                                    : 'Start it with the model and machine picked now')
                            }
                            disabled={blocked !== null}
                            onClick={() => send({ type: 'thread.retry', threadId: thread.id })}
                        >
                            Try again
                        </button>
                    )}
                </div>
                {thread.missingProject && !isCloudThread(thread.id) && (
                    <CloneProject
                        key={thread.id}
                        missing={thread.missingProject}
                        onClone={folder =>
                            send({ type: 'project.clone', threadId: thread.id, folder })
                        }
                    />
                )}
            </>
        );
    }
    return null;
}

/** Tencil Cloud: where the change is between the agent and the redeployed preview. */
export function DeliveryLine({ delivery }: { delivery: Delivery }) {
    const pr = delivery.pullRequest;
    const prLink = pr && (
        <a href={pr.url} target="_blank" rel="noreferrer">
            {pr.opened ? `Opened #${pr.number}` : `#${pr.number}`}
        </a>
    );
    const commit = delivery.commit && (
        <a class="delivery-commit" href={delivery.commit.url} target="_blank" rel="noreferrer">
            {delivery.commit.sha.slice(0, 7)}
        </a>
    );
    switch (delivery.status) {
        case 'queued':
            return (
                <div class="status-line delivery">
                    <span class="live-dot" />
                    <Shimmer
                        text={
                            delivery.queuePosition
                                ? `Waiting, ${delivery.queuePosition} ahead on this branch`
                                : 'Waiting for the branch…'
                        }
                    />
                </div>
            );
        case 'pushed':
            return (
                <div class="status-line delivery">
                    <span>Pushed {commit}</span>
                    {/* Why it isn't live yet, such as a host that never reports deploys. */}
                    {delivery.detail && (
                        <span
                            class="delivery-info"
                            role="img"
                            aria-label={delivery.detail}
                            title={delivery.detail}
                        >
                            <InfoIcon />
                        </span>
                    )}
                    {prLink}
                </div>
            );
        case 'deploying':
            return (
                <div class="status-line delivery">
                    <span class="live-dot" />
                    <Shimmer text="Deploying the preview…" />
                    {prLink}
                </div>
            );
        case 'live':
            return (
                <div class="status-line delivery delivery-live">
                    <span>Live {commit}</span>
                    {delivery.previewUrl ? (
                        // Same tab: the new preview shows the same pins.
                        <a href={delivery.previewUrl}>Open the new preview</a>
                    ) : (
                        prLink
                    )}
                </div>
            );
        case 'deploy-failed':
            return (
                <div class="status-line delivery status-error">
                    <span>Preview deploy failed {commit}</span>
                    {delivery.logsUrl ? (
                        <a href={delivery.logsUrl} target="_blank" rel="noreferrer">
                            Logs
                        </a>
                    ) : (
                        prLink
                    )}
                </div>
            );
        case 'no-changes':
            return <div class="status-line delivery">No changes needed, nothing pushed</div>;
        case 'failed':
            return (
                <div class="status-line delivery status-error">
                    <span class="delivery-detail" title={delivery.detail}>
                        Couldn't push{delivery.detail ? `: ${delivery.detail}` : ''}
                    </span>
                    {prLink}
                </div>
            );
    }
}
