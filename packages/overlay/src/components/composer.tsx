import { batch, signal } from '@preact/signals';
import {
    type Anchor,
    AUTO_MACHINE,
    type ElementContext,
    type ImageAttachment,
    type ProviderMachine,
    type ProviderThreadSummary,
    type Thread,
    type Workspace,
} from '@tencildev/protocol';
import { mentionsAgent } from '@tencildev/protocol/mentions';
import { useEffect, useRef, useState } from 'preact/hooks';
import { COMMENT_PLACEHOLDER } from '../lib/comments.ts';
import {
    cloudBlocked,
    cloudSide,
    commentScope,
    openCloudSide,
    provider,
    providerMachines,
    providerModels,
    providerThreads,
    type RunSide,
    refreshProviderMachines,
    refreshProviderModels,
    refreshProviderThreads,
    refreshThreadModels,
    runOn,
    send,
    setRunOn,
    settings,
    threadModels,
    threadModelsKey,
    threads,
    upsertLocal,
} from '../lib/connection.ts';
import { buildSelector } from '../lib/element-context.ts';
import { newId } from '../lib/id.ts';
import { newThreadTakesImages, onOtherMachine } from '../lib/machine-images.ts';
import { boxOf, measureBetween, toSpacing } from '../lib/measure.ts';
import { getHost } from '../lib/overlay-host.ts';
import type { PastedImage } from '../lib/pasted-image.ts';
import { usePopoverDrag } from '../lib/popover-drag.ts';
import { anchorElement, type Point, popoverPosition, resolveAnchor } from '../lib/position.ts';
import { postRelay } from '../lib/relay.ts';
import { captureArea, captureElement } from '../lib/screenshot.ts';
import {
    batchAvailable,
    batchMode,
    batchToggle,
    composerMenu,
    currentPage,
    type Draft,
    draft,
    layoutTick,
    mode,
    openThreadId,
    otherMachinesAvailable,
    pageKey,
    queuedThreads,
    rulerAnchor,
    rulerOn,
    screenshotAvailable,
    settingsOpen,
    setWorkspace,
    startPicking,
    type WorkspaceChoice,
    workspaceChoice,
} from '../lib/state.ts';
import { useHeight } from '../lib/use-height.ts';
import { AgentIcon } from './agent-icons.tsx';
import { areaBox } from './area-selection.tsx';
import {
    AutoIcon,
    CameraIcon,
    ChevronIcon,
    CloseIcon,
    CloudIcon,
    CodeIcon,
    FolderIcon,
    LayersIcon,
    MachineIcon,
    WorktreeIcon,
} from './icons.tsx';
import { timeAgo } from './inbox.tsx';
import { MenuAnchor } from './menu-anchor.tsx';
import { type ModelChoices, ModelMenu, ModelToggle } from './model-menu.tsx';
import { PromptInput } from './prompt-input.tsx';

const WIDTH = 380;

/**
 * Where new pins go: a fresh thread (null) or an existing one. Sticky across
 * pins so a review session can keep feeding the same conversation.
 */
const composerTarget = signal<ProviderThreadSummary | null>(null);

/**
 * Comments that were closed while they were being sent, and then couldn't be. They open
 * again one by one, once nothing else is open, to be sent again.
 */
const unsentDrafts = signal<Draft[]>([]);

/** Opens the next unsent comment of this page, never over something the user is busy with. */
function reopenUnsent(): void {
    if (draft.value || mode.value !== 'idle' || openThreadId.value || settingsOpen.value) return;
    if (rulerAnchor.value) return;
    const page = currentPage.value;
    // Just gone to another page: noticing that closes the box, and would take the comment along.
    if (page !== pageKey(location.href)) return;
    const next = unsentDrafts.value.find(
        // One for Tencil Cloud must not end up on this computer.
        ({ unsent }) => unsent?.page === page && (unsent.to.side === 'local' || cloudSide.value),
    );
    if (!next?.unsent) return;
    const { to } = next.unsent;
    const focused = document.activeElement;
    const inPage = focused !== null && focused !== document.body && focused !== getHost();
    batch(() => {
        unsentDrafts.value = unsentDrafts.value.filter(other => other !== next);
        runOn.value = to.side;
        if (to.side === 'local') {
            batchToggle.value = to.batch;
            if (!to.batch) composerTarget.value = to.thread;
        }
        draft.value = { ...next, unsent: { ...next.unsent!, leaveFocus: inPage } };
    });
}

export function Composer() {
    layoutTick.value;
    const pending = draft.value;
    const ref = useRef<HTMLDivElement>(null);
    const height = useHeight(ref, 140);
    const [elementShot, setElementShot] = useState(false);
    // The point of dragging a box is often how it looks: attach it unless turned off.
    const [areaShot, setAreaShot] = useState(true);
    /** The comment being sent, by its anchor: another one can be typed and sent meanwhile. */
    const [sending, setSending] = useState<Anchor | null>(null);
    const menu = composerMenu.value;
    const setMenu = (next: typeof menu) => {
        composerMenu.value = next;
    };
    /** A model picked for the continued thread, sent with this comment. */
    const [threadModel, setThreadModel] = useState<string | null>(null);
    // A new pick is a new composer: it starts beside its pin again.
    const drag = usePopoverDrag(pending?.anchor ?? null);
    /** Where this pick last pointed, for while its element is off the page. */
    const lastPoint = useRef<{ anchor: Anchor; point: Point } | null>(null);

    useEffect(reopenUnsent, [
        unsentDrafts.value,
        pending,
        mode.value,
        openThreadId.value,
        settingsOpen.value,
        rulerAnchor.value,
        cloudSide.value,
        currentPage.value,
    ]);

    // The next comment starts with its menus closed. So does this one after a measure-click,
    // a press on the page that only the picker hears.
    useEffect(() => {
        setMenu(null);
    }, [pending]);

    const providerReady = provider.value?.state === 'ready';
    const providerId = provider.value?.id;
    const otherMachines = otherMachinesAvailable.value;
    useEffect(() => {
        if (!pending || !providerReady) return;
        refreshProviderThreads();
    }, [pending, providerReady, providerId]);
    // Each machine has models of its own.
    const machineId = settings.value?.machine;
    useEffect(() => {
        if (pending && providerReady) refreshProviderModels();
    }, [pending, providerReady, providerId, machineId]);
    useEffect(() => {
        if (pending && providerReady && otherMachines) refreshProviderMachines();
    }, [pending, providerReady, providerId, otherMachines]);
    // A thread picked from the previous provider's list can't take the pin.
    useEffect(() => {
        composerTarget.value = null;
    }, [providerId]);
    // Tencil Cloud next to the daemon: this comment runs there, as a pull request.
    const side = cloudSide.value;
    const cloud = side !== null && runOn.value === 'cloud';
    // A batch always starts its own thread, and so does a comment for Tencil Cloud.
    const existing = batchMode.value || cloud ? null : composerTarget.value;
    // Another thread, or the next comment, starts from what that thread runs on.
    useEffect(() => {
        const to = pending?.unsent?.to;
        setThreadModel(existing && to?.thread?.id === existing.id ? to.model : null);
        if (existing && pending && providerReady) {
            refreshThreadModels({ providerThreadId: existing.id });
        }
    }, [existing?.id, pending, providerReady]);

    if (!pending) return null;
    const area = pending.area;
    const withScreenshot = area ? areaShot : elementShot;
    const setWithScreenshot = area ? setAreaShot : setElementShot;
    const pointed = resolveAnchor(pending.anchor, pending.element);
    if (pointed) lastPoint.current = { anchor: pending.anchor, point: pointed };
    // The page took the element away, or hid it: the box stays where it was. Closing it
    // would throw away what is typed in it.
    const point =
        pointed ??
        (lastPoint.current?.anchor === pending.anchor
            ? lastPoint.current.point
            : (pending.unsent?.point ?? null));
    if (!point) return null;
    // A phone-wide window gets the box at its own width, less the margins.
    const width = Math.min(WIDTH, window.innerWidth - 24);
    const size = { width, height };
    const { left, top, origin } = drag.place(popoverPosition(point, size), size);
    const target = cloud ? side.provider : provider.value;
    const blocked = cloud ? cloudBlocked.value : null;
    const ready = cloud ? blocked === null : target?.state === 'ready';
    // The batch is the daemon's: a comment for Tencil Cloud goes out by itself.
    const batching = !cloud && batchMode.value;
    // A continued thread keeps its own machine; only new threads can pick one. Tencil
    // Cloud runs on machines and a model of its own, so there is nothing to pick there.
    const machines = cloud || existing || !otherMachines ? undefined : machineChoices(target?.id);
    // T3 Code can't send images to another machine yet, so none are offered there: not
    // for a thread running on one, nor while it isn't known yet where a new one runs.
    const imagesAllowed =
        cloud ||
        (existing
            ? !onOtherMachine(target?.id, existing.id)
            : newThreadTakesImages(target?.id, settings.value?.machine, providerMachines.value));
    // A continued thread keeps the folder it works in; Tencil Cloud makes a pull request.
    const workspace = cloud || existing ? null : workspaceChoice.value;
    const scope = commentScope(cloud ? 'cloud' : 'local');
    const comments = scope.on;
    const models = cloud
        ? undefined
        : existing
          ? continuedModelChoices(target?.id, existing.id, threadModel)
          : modelChoices(target?.id);
    // Only a change goes with the comment; the thread otherwise keeps its model.
    const switchTo =
        existing &&
        threadModel &&
        threadModel !== continuedModelChoices(target?.id, existing.id, null)?.current?.id
            ? threadModel
            : null;

    const submit = async (prompt: string, images: ImageAttachment[], pasted: PastedImage[]) => {
        setSending(pending.anchor);
        // The page the element was picked on; the user may go to another one meanwhile.
        const pageUrl = location.href;
        try {
            const context = withSpacing(await pending.context, pending);
            const attachments: ImageAttachment[] = [];
            // The element as it is now; one that left the page, or is hidden, has nothing to show.
            const element = resolveAnchor(pending.anchor, pending.element)
                ? anchorElement(pending.anchor, pending.element)
                : null;
            // Turned off in Settings meanwhile: nothing is attached.
            if (withScreenshot && screenshotAvailable.value && imagesAllowed && element) {
                const shot = area
                    ? await captureArea(element, areaBox(element, area.offset), getHost())
                    : await captureElement(element, getHost());
                if (shot) attachments.push(shot);
            }
            // Pasted before another machine was picked: they'd never arrive.
            if (imagesAllowed) attachments.push(...images);
            const id = newId();
            const anchor = { ...pending.anchor, selector: context.selector };
            const runSide: RunSide = cloud ? 'cloud' : 'local';
            const ok = send(
                {
                    type: 'thread.create',
                    id,
                    pageUrl,
                    prompt,
                    anchor,
                    context,
                    attachments,
                    ...(existing ? { providerThreadId: existing.id } : {}),
                    ...(existing && switchTo ? { model: switchTo } : {}),
                    ...(batching ? { draft: true } : {}),
                },
                runSide,
            );
            if (!ok) {
                const page = pageKey(pageUrl);
                // On another page the box is about to close, if it didn't yet.
                const open = draft.value?.anchor === pending.anchor;
                if (open && page === pageKey(location.href)) return false;
                // Closed meanwhile. The box may hold another comment by now: this one waits
                // for its own.
                const unsent = {
                    text: prompt,
                    images: pasted,
                    page,
                    point,
                    to: { side: runSide, batch: batching, thread: existing, model: threadModel },
                };
                unsentDrafts.value = [...unsentDrafts.value, { ...pending, unsent }];
                return true;
            }
            const now = new Date().toISOString();
            // As the bridge does: without `@tencil`, a new pin is a discussion among people.
            const discussion = comments && !batching && !existing && !mentionsAgent(prompt);
            const author = scope.viewer && {
                name: scope.viewer.name,
                login: scope.viewer.login,
                avatarUrl: scope.viewer.avatarUrl,
            };
            const optimistic: Thread = {
                id,
                title: prompt,
                pageUrl,
                anchor,
                context,
                status: batching
                    ? 'draft'
                    : existing
                      ? 'working'
                      : discussion
                        ? 'discussion'
                        : 'starting',
                resolved: false,
                messages: [
                    {
                        id: `local:${id}`,
                        role: discussion ? 'comment' : 'user',
                        text: prompt,
                        streaming: false,
                        createdAt: now,
                        ...(author && { author }),
                    },
                ],
                provider: {
                    id: target?.id ?? 'unknown',
                    ...(existing ? { threadId: existing.id, url: existing.url } : {}),
                },
                createdAt: now,
                updatedAt: now,
            };
            upsertLocal(optimistic, runSide);
            // Closed while it was being sent (Escape), or on to another element already:
            // the comment is on its way, and what the user did since stays as it is.
            if (draft.value?.anchor !== pending.anchor) return true;
            draft.value = null;
            // Queued: straight on to the next element.
            if (batching) startPicking();
            else openThreadId.value = id;
            return true;
        } finally {
            setSending(current => (current === pending.anchor ? null : current));
        }
    };

    return (
        <div
            ref={ref}
            class={`popover composer${drag.dragging ? ' popover-dragging' : ''}`}
            style={{
                left: `${left}px`,
                top: `${top}px`,
                width: `${width}px`,
                transformOrigin: origin,
            }}
            // Before the text field, where Escape cancels the comment. With focus on the
            // page, the picker closes the menu.
            onKeyDownCapture={event => {
                if (event.key !== 'Escape' || !menu) return;
                event.preventDefault();
                event.stopPropagation();
                setMenu(null);
            }}
        >
            <div class="composer-target popover-handle" {...drag.headerProps({ left, top }, size)}>
                <span class="chip" title={area ? `Inside ${pending.label}` : undefined}>
                    <CodeIcon />
                    {area ? areaLabel(area.parts) : pending.label}
                </span>
                {cloud && (
                    // Where the pull request goes; the Tencil window shows the link, with Change.
                    <button
                        type="button"
                        class="composer-provider composer-cloud"
                        onClick={() => postRelay('up', { kind: 'window' })}
                        title={
                            side.link
                                ? `A pull request into ${side.link.branch} of ${side.link.repo}. Change it in the Tencil window.`
                                : 'Runs on Tencil Cloud. Open the Tencil window to set it up.'
                        }
                    >
                        <span class="composer-provider-label">
                            → {side.link ? `PR into ${side.link.branch}` : 'Tencil Cloud'}
                        </span>
                    </button>
                )}
                {!cloud && target && batching && (
                    <span class="composer-provider composer-batch">
                        → Batch · {queuedThreads.value.length} queued
                    </span>
                )}
                {!cloud && target && !batching && (
                    <button
                        type="button"
                        class={`composer-provider${menu === 'target' ? ' open' : ''}`}
                        onClick={() => setMenu(menu === 'target' ? null : 'target')}
                        title="Send to a new thread or continue an existing one"
                    >
                        <span class="composer-provider-label">
                            → {existing ? existing.title : `New ${target.label} thread`}
                        </span>
                        <ChevronIcon />
                    </button>
                )}
            </div>
            {pending.measuredTo && rulerOn.value && <MeasuredTo pending={pending} />}
            {menu === 'target' && !cloud && !batching && (
                <TargetMenu
                    onPick={summary => {
                        composerTarget.value = summary;
                        setMenu(null);
                    }}
                />
            )}
            <PromptInput
                scope={scope}
                // The batch, and a thread that is the agent's already.
                toAgent={batching || existing !== null}
                placeholder={
                    cloud
                        ? (blocked ?? (comments ? COMMENT_PLACEHOLDER : 'What should change here?'))
                        : batching
                          ? 'Add a comment to the batch…'
                          : !ready && !comments
                            ? 'Waiting for the agent connection…'
                            : existing
                              ? `Continue the thread with this ${area ? 'area' : 'element'}…`
                              : comments
                                ? COMMENT_PLACEHOLDER
                                : 'What should change here?'
                }
                autoFocus={!pending.unsent?.leaveFocus}
                initialText={pending.unsent?.text}
                initialImages={pending.unsent?.images}
                busy={sending === pending.anchor}
                pasteImages={imagesAllowed}
                // Queued comments and discussions don't need the agent until it's tagged.
                disabled={cloud ? blocked !== null : !ready && !batching && !comments}
                onSubmit={submit}
                onCancel={() => {
                    draft.value = null;
                }}
            >
                {screenshotAvailable.value && imagesAllowed && (
                    <button
                        type="button"
                        class={`toggle${withScreenshot ? ' toggle-on' : ''}`}
                        onClick={() => setWithScreenshot(!withScreenshot)}
                        title={withScreenshot ? 'Screenshot attached' : 'No screenshot'}
                        aria-pressed={withScreenshot}
                    >
                        <CameraIcon />
                    </button>
                )}
                {!cloud && batchAvailable.value && (
                    <button
                        type="button"
                        class={`toggle${batching ? ' toggle-on' : ''}`}
                        onClick={() => {
                            batchToggle.value = !batching;
                            setMenu(null);
                        }}
                        title={
                            batching
                                ? 'Batch on: comments are queued and sent together'
                                : 'Queue comments and send them together'
                        }
                        aria-label="Batch"
                        aria-pressed={batching}
                    >
                        <LayersIcon />
                    </button>
                )}
                {models && (
                    <ModelToggle
                        choices={models}
                        open={menu === 'model'}
                        onToggle={() => setMenu(menu === 'model' ? null : 'model')}
                        title={
                            existing
                                ? 'Model for the rest of this thread'
                                : 'Agent and model for the new thread'
                        }
                    />
                )}
            </PromptInput>
            {/* In the box, under its toggle: the box grows and stays on screen. */}
            {menu === 'model' && models && (
                <ModelMenu
                    choices={models}
                    withDefault={!existing}
                    onPick={model => {
                        if (existing) setThreadModel(model);
                        else send({ type: 'model.select', model });
                        setMenu(null);
                    }}
                />
            )}
            {/* Under the comment box, as in T3 Code: where the new thread runs and works. The
                box itself keeps what goes along with the comment, and the model. */}
            {(side || machines || workspace) && (
                <div class="composer-footer">
                    {side ? (
                        <RunOnSwitch
                            on={cloud ? 'cloud' : 'local'}
                            machines={machines}
                            machineOpen={menu === 'machine'}
                            onPick={next => {
                                // "This computer" picked already: a press opens its machines.
                                if (next === 'local' && !cloud && machines) {
                                    setMenu(menu === 'machine' ? null : 'machine');
                                    return;
                                }
                                setMenu(null);
                                setRunOn(next);
                            }}
                            onClose={() => setMenu(null)}
                            onMachine={machine => {
                                send({ type: 'machine.select', machine });
                                setMenu(null);
                            }}
                        />
                    ) : (
                        machines && (
                            // Its own popover, beside the toggle: the list never pushes the box around.
                            <MenuAnchor open={menu === 'machine'} onClose={() => setMenu(null)}>
                                <button
                                    type="button"
                                    class={`toggle machine-toggle${menu === 'machine' ? ' open' : ''}`}
                                    onClick={() => setMenu(menu === 'machine' ? null : 'machine')}
                                    title="Machine the new thread runs on"
                                    aria-expanded={menu === 'machine'}
                                >
                                    {machines.current?.id === AUTO_MACHINE ? (
                                        <AutoIcon />
                                    ) : (
                                        <MachineIcon />
                                    )}
                                    <span class="model-toggle-label">
                                        {machines.current?.label ?? 'This machine'}
                                    </span>
                                    <ChevronIcon />
                                </button>
                                {menu === 'machine' && (
                                    <MachineMenu
                                        choices={machines}
                                        onPick={machine => {
                                            send({ type: 'machine.select', machine });
                                            setMenu(null);
                                        }}
                                    />
                                )}
                            </MenuAnchor>
                        )
                    )}
                    {workspace && (
                        <WorkspacePicker
                            choice={workspace}
                            open={menu === 'workspace'}
                            onToggle={() => setMenu(menu === 'workspace' ? null : 'workspace')}
                            onClose={() => setMenu(null)}
                            onPick={next => {
                                setWorkspace(next);
                                setMenu(null);
                            }}
                        />
                    )}
                </div>
            )}
            {cloud && <CloudHint />}
            {!cloud && !ready && target?.detail && <p class="hint">{target.detail}</p>}
        </div>
    );
}

function areaLabel(parts: number): string {
    return parts > 1 ? `Area · ${parts} elements` : 'Area';
}

/**
 * Where this comment runs: Tencil Cloud, as a pull request, or this computer. Two round
 * icons in the toolbar. Picked, "This computer" grows to name the machine the new thread
 * runs on, and a press on it then opens the machine list as a popover of its own.
 */
function RunOnSwitch({
    on,
    machines,
    machineOpen,
    onPick,
    onClose,
    onMachine,
}: {
    on: RunSide;
    machines: MachineChoices | undefined;
    machineOpen: boolean;
    onPick: (side: RunSide) => void;
    onClose: () => void;
    onMachine: (machine: string | null) => void;
}) {
    const local = on === 'local';
    const machine = local ? machines?.current?.label : undefined;
    return (
        // The list sits outside the switch, so the switch's round buttons never shape its rows.
        <MenuAnchor open={machineOpen} onClose={onClose}>
            {/* biome-ignore lint/a11y/useSemanticElements: a fieldset can't be a flex row in every browser. */}
            <div class="segmented run-on" role="group" aria-label="Where this comment runs">
                <button
                    type="button"
                    class={on === 'cloud' ? 'active' : ''}
                    aria-pressed={on === 'cloud'}
                    aria-label="Tencil Cloud"
                    title="Tencil Cloud: changes are made using a pull request on GitHub"
                    onClick={() => onPick('cloud')}
                >
                    <CloudIcon />
                </button>
                <button
                    type="button"
                    class={`${local ? 'active' : ''}${machine ? ' run-on-machine' : ''}${machineOpen ? ' open' : ''}`}
                    aria-pressed={local}
                    aria-label="This computer"
                    aria-expanded={machine ? machineOpen : undefined}
                    title={
                        machine
                            ? `This computer, on ${machine}: pick the machine the new thread runs on`
                            : 'This computer: the agent here changes your files'
                    }
                    onClick={() => onPick('local')}
                >
                    <MachineIcon />
                    {machine && (
                        <>
                            <span class="run-on-label">{machine}</span>
                            <ChevronIcon />
                        </>
                    )}
                </button>
            </div>
            {machineOpen && machines && <MachineMenu choices={machines} onPick={onMachine} />}
        </MenuAnchor>
    );
}

const WORKSPACES: Record<
    Workspace,
    { label: string; detail: string; Icon: () => preact.JSX.Element }
> = {
    checkout: {
        label: 'Current checkout',
        detail: 'Edits show on this page right away',
        Icon: FolderIcon,
    },
    worktree: {
        label: 'New worktree',
        detail: 'Its own branch, from your last commit',
        Icon: WorktreeIcon,
    },
};

/**
 * Under the comment box, as in T3 Code: where the new thread works. The project keeps the
 * pick, so someone who always wants worktrees picks it once.
 */
function WorkspacePicker({
    choice,
    open,
    onToggle,
    onClose,
    onPick,
}: {
    choice: WorkspaceChoice;
    open: boolean;
    onToggle: () => void;
    onClose: () => void;
    onPick: (workspace: Workspace) => void;
}) {
    const { label, Icon } = WORKSPACES[choice.current];
    return (
        <MenuAnchor open={open} onClose={onClose} class="workspace-anchor">
            <button
                type="button"
                class={`toggle workspace-toggle${open ? ' open' : ''}`}
                onClick={onToggle}
                title="Where the agent works on this comment"
                aria-haspopup="listbox"
                aria-expanded={open}
            >
                <Icon />
                <span class="model-toggle-label">{label}</span>
                <ChevronIcon />
            </button>
            {open && <WorkspaceMenu choice={choice} onPick={onPick} />}
        </MenuAnchor>
    );
}

function WorkspaceMenu({
    choice,
    onPick,
}: {
    choice: WorkspaceChoice;
    onPick: (workspace: Workspace) => void;
}) {
    return (
        <div
            class="target-menu menu-float menu-up workspace-menu"
            role="listbox"
            aria-label="Workspace"
        >
            <p class="menu-group">Workspace</p>
            {(['checkout', 'worktree'] as const).map(id => {
                const { label, detail, Icon } = WORKSPACES[id];
                const selected = choice.current === id;
                // The agent can't make one now: say why, where the option would be.
                const blocked = id === 'worktree' && !choice.worktree.available;
                return (
                    <button
                        key={id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={blocked}
                        class={`target-option workspace-option${selected ? ' selected' : ''}`}
                        onClick={() => onPick(id)}
                    >
                        <span class="target-option-icon">
                            <Icon />
                        </span>
                        <span class="workspace-option-text">
                            <span class="target-option-title">{label}</span>
                            <span class="workspace-option-detail">
                                {blocked
                                    ? (choice.worktree.detail ?? "Can't start one now")
                                    : detail}
                            </span>
                        </span>
                    </button>
                );
            })}
        </div>
    );
}

/** Under the comment box, for Tencil Cloud: what is in the way, while something is. */
function CloudHint() {
    const side = cloudSide.value;
    if (!side) return null;
    if (side.state === 'setup') {
        return (
            <p class="hint hint-row">
                Finish setting up Tencil Cloud in the Tencil window.
                <button
                    type="button"
                    class="hint-action"
                    onClick={() => postRelay('up', { kind: 'window' })}
                >
                    Open
                </button>
            </p>
        );
    }
    if (side.state === 'closed') {
        return (
            <p class="hint hint-row">
                Can't reach Tencil Cloud. Retrying…
                <button type="button" class="hint-action" onClick={openCloudSide}>
                    Retry
                </button>
            </p>
        );
    }
    // Anything else in the way is said in the comment box itself, and where the change goes
    // in its header.
    return null;
}

const SIDE_WORDS = { top: 'above', right: 'right', bottom: 'below', left: 'left' };

/** The spacing measured with Alt, shown so it's clear what goes along with the comment. */
function MeasuredTo({ pending }: { pending: Draft }) {
    const measured = pending.measuredTo!;
    const spacing = spacingFor(pending);
    const values = (['top', 'right', 'bottom', 'left'] as const)
        .filter(side => spacing?.[side] !== undefined)
        .map(side => `${spacing![side]} ${SIDE_WORDS[side]}`);
    return (
        <div class="composer-measure">
            <span
                class="composer-measure-label"
                title={`Spacing to ${measured.label}: ${values.join(', ') || 'none'}`}
            >
                ↔ {measured.parent ? 'Parent ' : ''}
                <span class="composer-measure-target">{measured.label}</span>
                {values.length > 0 && ` · ${values.join(', ')}`}
            </span>
            <button
                type="button"
                class="icon-button"
                title="Don't send the spacing"
                aria-label="Remove spacing"
                onClick={() => {
                    if (draft.value) draft.value = { ...draft.value, measuredTo: undefined };
                }}
            >
                <CloseIcon />
            </button>
        </div>
    );
}

/** Measured now, so the agent gets the layout as it is when the comment is sent. */
function spacingFor(pending: Draft): ElementContext['spacing'] {
    const measured = pending.measuredTo;
    // Turning the ruler off drops what was measured.
    if (
        !measured ||
        !rulerOn.value ||
        !pending.element.isConnected ||
        !measured.element.isConnected
    )
        return;
    const guides = measureBetween(
        boxOf(pending.element.getBoundingClientRect()),
        boxOf(measured.element.getBoundingClientRect()),
    );
    return toSpacing(guides, {
        to: measured.label,
        selector: buildSelector(measured.element),
        ...(measured.parent ? { parent: true } : {}),
    });
}

function withSpacing(context: ElementContext, pending: Draft): ElementContext {
    const spacing = spacingFor(pending);
    return spacing ? { ...context, spacing } : context;
}

function modelChoices(providerId: string | undefined): ModelChoices | undefined {
    const list = providerModels.value;
    if (!list || list.provider !== providerId || list.models.length === 0) return undefined;
    // Asked for before the machine changed: another machine's models.
    if ((list.machine ?? null) !== (settings.value?.machine ?? null)) return undefined;
    const find = (id: string | undefined) => list.models.find(model => model.id === id);
    // A pick whose agent went away falls back to the default, here and in the provider.
    const picked = find(settings.value?.model);
    const fallback = find(list.defaultModel);
    return {
        models: list.models,
        current: picked ?? fallback,
        picked: picked?.id ?? null,
        fallback,
    };
}

/** What a continued thread can switch to; it runs on what a pin last picked, else its own. */
function continuedModelChoices(
    providerId: string | undefined,
    providerThreadId: string,
    picked: string | null,
): ModelChoices | undefined {
    if (!providerId) return undefined;
    const list = threadModels.value.get(threadModelsKey(providerId, providerThreadId));
    // One model is nothing to switch to.
    if (!list || list.models.length < 2) return undefined;
    const pinned = [...threads.value.values()].find(
        thread =>
            thread.provider.id === providerId &&
            thread.provider.threadId === providerThreadId &&
            thread.model,
    )?.model;
    const find = (id: string | null | undefined) => list.models.find(model => model.id === id);
    const current = find(picked) ?? find(pinned) ?? find(list.current);
    return { models: list.models, current, picked: current?.id ?? null };
}

interface MachineChoices {
    machines: ProviderMachine[];
    /** The machine new threads run on: the picked one, else the provider's default. */
    current?: ProviderMachine;
    picked: string | null;
    fallback?: ProviderMachine;
    /** Offer Auto: the provider picks the machine per thread. */
    auto: boolean;
}

const AUTO_CHOICE: ProviderMachine = { id: AUTO_MACHINE, label: 'Auto balance', reachable: true };
const AUTO_DETAIL =
    "Picks the machine as T3 Code's Auto balance does, with your machine weights, leaving out machines where an agent is already working in this repository. Elsewhere it runs the picked model if that machine has it, else its default, and without screenshots.";

/**
 * Offered when there's more than one machine, or when a machine is still picked
 * that's gone: new threads fail rather than run elsewhere, so it must stay changeable.
 */
function machineChoices(providerId: string | undefined): MachineChoices | undefined {
    const list = providerMachines.value;
    if (!list || list.provider !== providerId || list.machines.length === 0) return undefined;
    const saved = settings.value?.machine;
    const fallback = list.machines.find(machine => machine.id === list.defaultMachine);
    const pickedId = saved && saved !== fallback?.id ? saved : null;
    // Auto stays changeable after the links are gone: it then just runs here.
    const auto = list.auto === true || pickedId === AUTO_MACHINE;
    const missing =
        pickedId &&
        pickedId !== AUTO_MACHINE &&
        !list.machines.some(machine => machine.id === pickedId);
    const machines = missing
        ? [
              ...list.machines,
              { id: pickedId, label: 'Picked machine', reachable: false, detail: 'Not linked now' },
          ]
        : list.machines;
    // Auto counts as a choice: a saved one stays changeable with only this machine left.
    if (machines.length + (auto ? 1 : 0) < 2) return undefined;
    return {
        machines,
        current:
            (pickedId === AUTO_MACHINE && auto ? AUTO_CHOICE : undefined) ??
            machines.find(machine => machine.id === pickedId) ??
            fallback,
        picked: pickedId,
        fallback,
        auto,
    };
}

function MachineMenu({
    choices,
    onPick,
}: {
    choices: MachineChoices;
    onPick: (machine: string | null) => void;
}) {
    return (
        <div class="target-menu menu-float menu-up" role="listbox">
            {choices.auto && (
                <button
                    type="button"
                    role="option"
                    aria-selected={choices.picked === AUTO_MACHINE}
                    title={AUTO_DETAIL}
                    class={`target-option${choices.picked === AUTO_MACHINE ? ' selected' : ''}`}
                    onClick={() => onPick(AUTO_MACHINE)}
                >
                    <span class="target-option-icon">
                        <AutoIcon />
                    </span>
                    <span class="target-option-title">Auto balance</span>
                </button>
            )}
            {choices.machines.map(machine => {
                const isDefault = machine.id === choices.fallback?.id;
                const selected = isDefault
                    ? choices.picked === null
                    : choices.picked === machine.id;
                return (
                    <button
                        key={machine.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={!machine.reachable}
                        title={machine.detail}
                        class={`target-option${selected ? ' selected' : ''}`}
                        onClick={() => onPick(isDefault ? null : machine.id)}
                    >
                        <span class="target-option-icon">
                            <MachineIcon />
                        </span>
                        <span class="target-option-title">{machine.label}</span>
                        {isDefault && machine.label !== 'This machine' && (
                            <span class="target-option-meta">This machine</span>
                        )}
                        {!machine.reachable && (
                            <span class="target-option-meta">
                                {/expired/i.test(machine.detail ?? '')
                                    ? 'Link expired'
                                    : /not linked/i.test(machine.detail ?? '')
                                      ? 'Not linked'
                                      : 'Offline'}
                            </span>
                        )}
                    </button>
                );
            })}
        </div>
    );
}

function TargetMenu({ onPick }: { onPick: (summary: ProviderThreadSummary | null) => void }) {
    const list = providerThreads.value;
    const current = composerTarget.value?.id ?? null;
    return (
        <div class="target-menu" role="listbox">
            <button
                type="button"
                role="option"
                aria-selected={current === null}
                class={`target-option${current === null ? ' selected' : ''}`}
                onClick={() => onPick(null)}
            >
                <span class="target-option-title">New thread</span>
            </button>
            {list === null && <p class="target-empty">Loading threads…</p>}
            {list?.map(summary => (
                <button
                    key={summary.id}
                    type="button"
                    role="option"
                    aria-selected={current === summary.id}
                    class={`target-option${current === summary.id ? ' selected' : ''}`}
                    onClick={() => onPick(summary)}
                >
                    <span class={`thread-dot thread-dot-${summary.status}`} />
                    <span class="target-option-title">{summary.title}</span>
                    <AgentIcon agent={summary.agent} size={12} />
                    <span class="target-option-meta">{timeAgo(summary.updatedAt)}</span>
                </button>
            ))}
        </div>
    );
}
