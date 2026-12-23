import type { ProviderProject, ProviderThreadSummary, Thread } from '@tencildev/protocol';
import { useEffect, useState } from 'preact/hooks';
import {
    bridgeState,
    openProviderThread,
    provider,
    providerProject,
    providerThreads,
    refreshProviderThreads,
    send,
    threads,
} from '../lib/connection.ts';
import { PENDING_OPEN_KEY } from '../lib/pin-link.ts';
import { labels } from '../lib/shortcuts.ts';
import {
    currentPage,
    inboxOpen,
    listInFront,
    openThreadId,
    pageKey,
    showResolved,
    sortedThreads,
} from '../lib/state.ts';
import { AgentIcon } from './agent-icons.tsx';
import { CheckIcon, CloseIcon, CodeIcon } from './icons.tsx';
import { pinNumbers, pinVariant } from './pins.tsx';
import { SideTag } from './thread-panel.tsx';

/** Survives the full reload when jumping to a pin on another page. */

type Scope = 'page' | 'all' | 'provider';

export function Inbox() {
    const [scope, setScope] = useState<Scope>('page');
    const label = provider.value?.label ?? 'Agent';

    const ready = bridgeState.value === 'open' && provider.value?.state === 'ready';
    const providerId = provider.value?.id;
    // Re-request once the bridge or provider (re)connects, or the project switches provider.
    useEffect(() => {
        if (ready && inboxOpen.value && scope === 'provider') refreshProviderThreads();
    }, [scope, inboxOpen.value, ready, providerId]);

    if (!inboxOpen.value) return null;

    return (
        <aside class="inbox">
            <header class="inbox-header">
                <div class="segmented">
                    <button
                        type="button"
                        class={scope === 'page' ? 'active' : ''}
                        onClick={() => setScope('page')}
                    >
                        This page
                    </button>
                    <button
                        type="button"
                        class={scope === 'all' ? 'active' : ''}
                        onClick={() => setScope('all')}
                    >
                        All pins
                    </button>
                    <button
                        type="button"
                        class={scope === 'provider' ? 'active' : ''}
                        onClick={() => setScope('provider')}
                    >
                        {label}
                    </button>
                </div>
                <button
                    type="button"
                    class="icon-button"
                    title="Close"
                    onClick={() => {
                        inboxOpen.value = false;
                    }}
                >
                    <CloseIcon />
                </button>
            </header>
            {scope === 'provider' ? <ProviderList label={label} /> : <PinList scope={scope} />}
        </aside>
    );
}

function PinList({ scope }: { scope: 'page' | 'all' }) {
    const list = sortedThreads.value
        .filter(thread => showResolved.value || !thread.resolved)
        .filter(
            thread =>
                scope === 'all' ||
                (thread.anchor && thread.pageUrl && pageKey(thread.pageUrl) === currentPage.value),
        );
    // Done as its pin shows it: finished, nothing to answer, and deployed on the cloud.
    const done = list.filter(thread => pinVariant(thread) === 'done');
    const resolveDone = () => {
        for (const thread of done) {
            send({ type: 'thread.resolve', threadId: thread.id, resolved: true });
        }
        if (done.some(thread => thread.id === openThreadId.value)) openThreadId.value = null;
    };
    return (
        <>
            <div class="inbox-toolbar">
                <label class="inbox-filter">
                    <span class="checkbox">
                        <input
                            type="checkbox"
                            class="checkbox-input"
                            checked={showResolved.value}
                            onChange={event => {
                                showResolved.value = (event.target as HTMLInputElement).checked;
                            }}
                        />
                        <CheckIcon />
                    </span>
                    Show resolved
                </label>
                {done.length > 0 && (
                    <button type="button" class="inbox-resolve" onClick={resolveDone}>
                        <CheckIcon />
                        Resolve {done.length} done
                    </button>
                )}
            </div>
            <div class="inbox-list">
                {list.length === 0 ? (
                    <p class="empty">
                        {labels.value.comment ? (
                            <>
                                No pins yet. Press <kbd>{labels.value.comment}</kbd> and click
                                anything on the page.
                            </>
                        ) : (
                            'No pins yet. Click Comment, then anything on the page.'
                        )}
                    </p>
                ) : (
                    list.map(thread => <InboxItem key={thread.id} thread={thread} />)
                )}
            </div>
        </>
    );
}

/** Every thread the provider has for this project, so existing work can continue here. */
function ProviderList({ label }: { label: string }) {
    const list = providerThreads.value;
    if (!list) {
        return <p class="empty">Loading {label} threads…</p>;
    }
    if (list.length === 0) {
        return <p class="empty">No {label} threads in this project yet.</p>;
    }
    return (
        <div class="inbox-list inbox-list-provider">
            {list.map(summary => (
                <ProviderItem key={summary.id} summary={summary} />
            ))}
        </div>
    );
}

/** Mirrors a row in T3 Code's sidebar: project, title, then branch / PR / agent. */
function ProviderItem({ summary }: { summary: ProviderThreadSummary }) {
    const project = providerProject.value;
    const pins = [...threads.value.values()].filter(
        thread => thread.provider.threadId === summary.id && thread.anchor,
    ).length;
    const open = () => {
        const id = openProviderThread(summary);
        if (id) openThreadId.value = id;
    };
    return (
        <button type="button" class="inbox-item provider-item" onClick={open}>
            <span class="provider-item-project">
                {project && <ProjectIcon project={project} />}
                <span class="provider-item-project-name">{project?.name}</span>
                {summary.status === 'working' || summary.status === 'waiting' ? (
                    <span class={`provider-item-state state-${summary.status}`}>
                        {summaryLabel(summary.status)}
                    </span>
                ) : summary.background === 'monitoring' ? (
                    <span class="provider-item-state state-monitoring">Monitoring</span>
                ) : (
                    <span class="provider-item-time">{timeAgo(summary.updatedAt)}</span>
                )}
            </span>
            <span class="provider-item-title">{summary.title}</span>
            {(summary.branch || summary.pullRequest || summary.agent || pins > 0) && (
                <span class="provider-item-meta">
                    {summary.branch && <span class="provider-item-branch">{summary.branch}</span>}
                    {summary.pullRequest && (
                        <span class="provider-item-pr">#{summary.pullRequest.number}</span>
                    )}
                    {pins > 0 && (
                        <span class="provider-item-pins">
                            {pins} pin{pins === 1 ? '' : 's'}
                        </span>
                    )}
                    <AgentIcon agent={summary.agent} />
                </span>
            )}
        </button>
    );
}

export function ProjectIcon({ project }: { project: ProviderProject }) {
    if (project.emoji) return <span class="project-icon project-icon-emoji">{project.emoji}</span>;
    if (project.iconUrl) return <img class="project-icon" src={project.iconUrl} alt="" />;
    return <span class="project-icon project-icon-letter">{project.name.slice(0, 1)}</span>;
}

function InboxItem({ thread }: { thread: Thread }) {
    const pinned = Boolean(thread.anchor && thread.pageUrl);
    const samePage = !pinned || pageKey(thread.pageUrl!) === currentPage.value;
    // The agent's latest answer, or the latest comment when people talk on the pin.
    const last = [...thread.messages]
        .reverse()
        .find(
            message =>
                (message.role === 'assistant' && message.text.trim()) || message.role === 'comment',
        );
    const open = () => {
        if (!samePage) {
            sessionStorage.setItem(PENDING_OPEN_KEY, thread.id);
            location.href = thread.pageUrl!;
            return;
        }
        openThreadId.value = thread.id;
        // Also when it was open already, under the list.
        listInFront.value = false;
        revealAnchor(thread);
    };
    return (
        <button
            type="button"
            class={`inbox-item${openThreadId.value === thread.id ? ' active' : ''}`}
            onClick={open}
        >
            {pinned ? (
                <span class={`pin pin-static pin-${pinVariant(thread)}`}>
                    <span class="pin-body">{pinNumbers.value.get(thread.id)}</span>
                </span>
            ) : (
                <span class={`thread-dot thread-dot-${thread.status}`} />
            )}
            <span class="inbox-item-body">
                <ThreadTitle thread={thread} />
                <span class="inbox-item-meta">
                    <SideTag threadId={thread.id} />
                    {!pinned && <span>Not pinned · </span>}
                    {pinned && !samePage && <span>{new URL(thread.pageUrl!).pathname} · </span>}
                    {thread.provider.machine && <span>On {thread.provider.machine} · </span>}
                    {statusLabel(thread)} · {timeAgo(thread.updatedAt)}
                </span>
                {last && (
                    <span class="inbox-item-preview">
                        {last.role === 'comment' && last.author ? `${last.author.name}: ` : ''}
                        {last.text.slice(0, 140)}
                    </span>
                )}
            </span>
        </button>
    );
}

export function revealAnchor(thread: Thread): void {
    if (!thread.anchor) return;
    try {
        document
            .querySelector(thread.anchor.selector)
            ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch {
        // Invalid selector from an older page version; the panel still opens.
    }
}

function statusLabel(thread: Thread): string {
    if (thread.resolved) return 'Resolved';
    switch (thread.status) {
        case 'draft':
            return 'Queued';
        case 'starting':
            return 'Starting';
        case 'working':
            return 'Working';
        case 'waiting':
            return 'Needs input';
        case 'error':
            return 'Error';
        case 'discussion':
            return 'Discussion';
        default:
            return 'Done';
    }
}

export function summaryLabel(status: ProviderThreadSummary['status']): string {
    switch (status) {
        case 'working':
            return 'Working';
        case 'waiting':
            return 'Needs input';
        case 'error':
            return 'Error';
        default:
            return 'Idle';
    }
}

export function timeAgo(iso: string): string {
    const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (seconds < 60) return 'just now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
    return `${Math.floor(seconds / 86_400)}d ago`;
}

/**
 * A pin's title is `<element>: what they said` (the bridge's `titleFor`); the
 * element shows as the chip the pin's header uses, the rest as text.
 */
function ThreadTitle({ thread }: { thread: Thread }) {
    const context = thread.context;
    const element = context ? (context.components[0]?.name ?? `<${context.tagName}>`) : undefined;
    const prefix = `${element}: `;
    if (!element || !thread.title.startsWith(prefix)) {
        return <span class="inbox-item-title">{thread.title}</span>;
    }
    return (
        <span class="inbox-item-title inbox-item-title-chip">
            <span class="chip" title={context?.selector}>
                <CodeIcon />
                {element}
            </span>
            <span class="inbox-item-title-text">{thread.title.slice(prefix.length)}</span>
        </span>
    );
}
