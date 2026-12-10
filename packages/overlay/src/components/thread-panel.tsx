import type { Delivery, MessageImage, Thread, ThreadMessage } from '@tencildev/protocol';
import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { pinBlocked } from '../lib/cloud-auth.ts';
import {
    bridgeState,
    cloudBlocked,
    cloudSide,
    images,
    isCloudThread,
    providerLabel,
    refreshThreadModels,
    requestImage,
    send,
    threadModels,
    threadModelsKey,
    threads,
} from '../lib/connection.ts';
import { usePopoverDrag } from '../lib/popover-drag.ts';
import { popoverPosition, resolveAnchor } from '../lib/position.ts';
import {
    inboxOpen,
    layoutTick,
    openThreadId,
    pinDrag,
    queuedThreads,
    viewedImage,
} from '../lib/state.ts';
import { useHeight } from '../lib/use-height.ts';
import { Activity, Shimmer } from './activity.tsx';
import {
    CheckIcon,
    CloseIcon,
    CloudIcon,
    CodeIcon,
    ExternalIcon,
    TrashIcon,
    UndoIcon,
} from './icons.tsx';
import { Markdown } from './markdown.tsx';
import { type ModelChoices, ModelMenu, ModelToggle } from './model-menu.tsx';
import { pinNumbers, sendQueued } from './pins.tsx';
import { PromptInput } from './prompt-input.tsx';

const WIDTH = 380;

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
    const size = { width: WIDTH, height };
    const placement = point
        ? popoverPosition(point, size)
        : {
              left: window.innerWidth - WIDTH - (inboxOpen.value ? 372 : 16),
              top: 16,
              origin: 'top right',
          };
    const { left, top, origin } = popoverDrag.place(placement, size);

    return (
        <div
            ref={ref}
            class={`popover thread${point ? '' : ' thread-docked'}${popoverDrag.dragging ? ' popover-dragging' : ''}`}
            style={{
                left: `${left}px`,
                top: `${top}px`,
                width: `${WIDTH}px`,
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
    return (
        <>
            <Messages thread={thread} />
            <RunStatus thread={thread} />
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
                    blocked ?? (thread.provider.threadId ? 'Reply…' : 'Waiting for the agent…')
                }
                disabled={!thread.provider.threadId || blocked !== null}
                onSubmit={(text, attachments) => {
                    send({ type: 'thread.reply', threadId: thread.id, text, attachments });
                }}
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
    return (
        <>
            <div class="status-line status-queued">
                {thread.statusDetail ? (
                    <span class="status-error">Couldn't send: {thread.statusDetail}</span>
                ) : (
                    `Queued with ${count === 1 ? 'no other comments' : `${count - 1} other ${count === 2 ? 'comment' : 'comments'}`}`
                )}
                <button type="button" class="stop" onClick={sendQueued}>
                    Send {count === 1 ? 'it' : `all ${count}`} now
                </button>
            </div>
            <PromptInput
                key={`${thread.id}:${comment}`}
                initialText={comment}
                placeholder="What should change here?"
                onSubmit={(text, attachments) => {
                    if (text !== comment || attachments.length > 0) {
                        send({
                            type: 'thread.edit',
                            threadId: thread.id,
                            prompt: text,
                            attachments,
                        });
                    }
                    openThreadId.value = null;
                }}
                onCancel={() => {
                    openThreadId.value = null;
                }}
            />
        </>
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
            </div>
            <div class="thread-tools">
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

function Messages({ thread }: { thread: Thread }) {
    const ref = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    /** Follow new output until the user scrolls up to read. */
    const following = useRef(true);
    const [scrolled, setScrolled] = useState(false);
    const last = thread.messages[thread.messages.length - 1];
    const lastAsk = thread.messages.findLastIndex(message => message.role === 'user');

    // Sending a reply brings the conversation back to the bottom.
    useLayoutEffect(() => {
        if (last?.role === 'user') following.current = true;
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
                    message.role === 'user' ? (
                        <Fragment key={message.id}>
                            <div class="message message-user">{message.text}</div>
                            {/* The turn's tool calls sit between the ask and the answer. */}
                            {index === lastAsk && <Activity thread={thread} rows={4} />}
                        </Fragment>
                    ) : message.role === 'system' ? (
                        <div key={message.id} class="message message-system">
                            {message.text}
                        </div>
                    ) : (
                        <AssistantMessage key={message.id} message={message} threadId={thread.id} />
                    ),
                )}
                {lastAsk === -1 && <Activity thread={thread} rows={4} />}
            </div>
        </div>
    );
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
function RunStatus({ thread }: { thread: Thread }) {
    return (
        <>
            <StatusLine thread={thread} />
            {thread.delivery && thread.status !== 'working' && (
                <DeliveryLine delivery={thread.delivery} />
            )}
        </>
    );
}

function StatusLine({ thread }: { thread: Thread }) {
    if (thread.status === 'error') {
        return (
            <div class="status-line status-error status-long">
                {thread.statusDetail ?? 'Something went wrong'}
            </div>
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
