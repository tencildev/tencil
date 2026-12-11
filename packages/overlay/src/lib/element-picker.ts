import type { Anchor } from '@tencildev/protocol';
import { threads } from './connection.ts';
import { buildSelector, captureContext, quickLabel } from './element-context.ts';
import { offsetsIn } from './position.ts';
import { holding, matches, recording, shortcuts } from './shortcuts.ts';
import {
    currentPage,
    dockHidden,
    draft,
    hidden,
    hovered,
    inboxOpen,
    layoutTick,
    measuring,
    mode,
    openThreadId,
    pageKey,
    rulerAnchor,
    rulerAvailable,
    rulerOn,
    setDockHidden,
    settingsOpen,
    startPicking,
    stopPicking,
    toggleRuler,
} from './state.ts';

const BLOCKED_WHILE_PICKING = [
    'pointerdown',
    'pointerup',
    'mousedown',
    'mouseup',
    'dblclick',
    'contextmenu',
    'auxclick',
] as const;

/**
 * Global listeners: hover tracking + click capture in comment mode, the
 * shortcuts from `shortcuts.ts` (comment, ruler, hide pins, hide the dock),
 * the held key to measure (with the ruler on, anywhere on the page), and
 * layout invalidation for anchored UI. Everything is attached in the capture
 * phase so the page never sees comment-mode or measuring clicks.
 */
export function installPicker(host: HTMLElement): () => void {
    const isOurs = (event: Event) => event.composedPath().includes(host);

    const elementAt = (x: number, y: number): Element | null => {
        for (const element of document.elementsFromPoint(x, y)) {
            if (element === host || host.contains(element)) return null;
            if (element === document.documentElement) continue;
            return element;
        }
        return null;
    };

    // With the ruler on, hovering with the measure key held measures, comment open or not.
    const capturing = () => mode.value === 'picking' || (measuring.value && rulerOn.value);

    let pointer: { x: number; y: number; ours: boolean } | null = null;
    /** The element last measured against the ruler's anchor; `C` sends the spacing to it. */
    let measuredFromAnchor: Element | null = null;
    const track = () => {
        if (!capturing()) {
            if (hovered.value) hovered.value = null;
            return;
        }
        hovered.value = !pointer || pointer.ours ? null : elementAt(pointer.x, pointer.y);
        const anchor = rulerAnchor.value?.element;
        if (anchor && hovered.value && hovered.value !== anchor) {
            measuredFromAnchor = hovered.value;
        }
    };

    const openDraft = (
        element: Element,
        offsets: Pick<Anchor, 'offsetX' | 'offsetY'>,
        measuredTo?: { element: Element; parent: boolean },
    ) => {
        stopPicking();
        rulerAnchor.value = null;
        draft.value = {
            element,
            label: quickLabel(element),
            anchor: {
                // The live element drives layout; the selector finds the node a page left in
                // its place when it built that part again.
                selector: buildSelector(element),
                ...offsets,
            },
            context: captureContext(element),
            ...(measuredTo
                ? { measuredTo: { ...measuredTo, label: quickLabel(measuredTo.element) } }
                : {}),
        };
    };

    const onPointerMove = (event: PointerEvent) => {
        pointer = { x: event.clientX, y: event.clientY, ours: isOurs(event) };
        measuring.value = holding(shortcuts.value.measure, event);
        track();
    };

    // Pressing or releasing the measure key redraws right away, without moving the mouse.
    const onMeasureKey = (event: KeyboardEvent) => {
        if (recording.value || event.key !== shortcuts.value.measure) return;
        measuring.value = event.type === 'keydown';
        // Windows browsers focus their menu bar when Alt is released.
        if (rulerOn.value) event.preventDefault();
        track();
    };
    const onBlur = () => {
        measuring.value = false;
        track();
    };

    const block = (event: Event) => {
        // Clicking the page dismisses an open pin (the page still gets the click).
        if (!capturing() && event.type === 'pointerdown' && !isOurs(event)) {
            settingsOpen.value = false;
            // Docked (unpinned) threads stay open while you use the page.
            const open = openThreadId.value ? threads.value.get(openThreadId.value) : undefined;
            if (open?.anchor) openThreadId.value = null;
            return;
        }
        if (!capturing() || isOurs(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        // Browsers send no click to a disabled control: pick it on the pointer's release.
        if (
            event.type === 'pointerup' &&
            (event as PointerEvent).button === 0 &&
            onDisabled(event)
        ) {
            pick(event as PointerEvent);
        }
    };

    const onClick = (event: MouseEvent) => {
        if (!capturing() || isOurs(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        pick(event);
    };

    const pick = (event: MouseEvent) => {
        const element = elementAt(event.clientX, event.clientY);
        if (!element) return;
        const offsets = offsetsIn(element, { x: event.clientX, y: event.clientY });
        if (mode.value !== 'picking') {
            const open = draft.value;
            if (open) {
                // Measure-click: measure the open comment's element against this one.
                draft.value = {
                    ...open,
                    measuredTo:
                        element === open.element
                            ? undefined
                            : { element, label: quickLabel(element), parent: false },
                };
            } else {
                // Measure-click: measure from this element; again to let go of it.
                const same = rulerAnchor.value?.element === element;
                rulerAnchor.value = same ? null : { element, offsets };
                measuredFromAnchor = null;
                // The blocked click can't take focus off the toolbar; do it so `C` works.
                const focused = host.shadowRoot?.activeElement;
                if (focused instanceof HTMLElement) focused.blur();
            }
            return;
        }
        const parent = element.parentElement;
        // Measure-click while picking: measure against the parent, as the guides showed.
        const measureParent =
            holding(shortcuts.value.measure, event) &&
            rulerOn.value &&
            parent &&
            parent !== document.documentElement;
        openDraft(element, offsets, measureParent ? { element: parent, parent: true } : undefined);
    };

    const onKeyDown = (event: KeyboardEvent) => {
        if (recording.value) return;
        const keys = shortcuts.value;
        if (matches(keys.hideDock, event) && !isTyping(event)) {
            event.preventDefault();
            setDockHidden(!dockHidden.value);
            return;
        }
        // Panels handle their own keys; a focused button (after a click, or closing
        // settings) shouldn't turn the shortcuts off.
        if ((isOurs(event) && !onButton(event, host)) || dockHidden.value) return;
        if (event.key === 'Escape') {
            if (mode.value === 'picking') stopPicking();
            else if (draft.value) draft.value = null;
            else if (rulerAnchor.value) rulerAnchor.value = null;
            else if (openThreadId.value) openThreadId.value = null;
            else if (inboxOpen.value) inboxOpen.value = false;
            else return;
            event.preventDefault();
            return;
        }
        if (isTyping(event)) return;
        if (matches(keys.ruler, event) && rulerAvailable.value) {
            event.preventDefault();
            toggleRuler();
            return;
        }
        if (matches(keys.hidePins, event)) {
            event.preventDefault();
            hidden.value = !hidden.value;
            if (hidden.value) stopPicking();
            return;
        }
        if (matches(keys.comment, event)) {
            event.preventDefault();
            hidden.value = false;
            const anchor = rulerAnchor.value;
            if (mode.value === 'picking') stopPicking();
            else if (anchor?.element.isConnected && !draft.value) {
                // Comment on what the ruler selected, with the spacing it last measured.
                const other = measuredFromAnchor?.isConnected ? measuredFromAnchor : null;
                openDraft(
                    anchor.element,
                    anchor.offsets,
                    other ? { element: other, parent: false } : undefined,
                );
            } else startPicking();
        }
    };

    let frame = 0;
    const invalidate = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            layoutTick.value++;
        });
    };
    const mutations = new MutationObserver(records => {
        if (records.every(record => host.contains(record.target) || record.target === host)) return;
        invalidate();
    });
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true });

    // SPA navigations don't fire an event we can rely on everywhere; poll cheaply.
    const navigation = setInterval(() => {
        const key = pageKey(location.href);
        if (key !== currentPage.value) {
            currentPage.value = key;
            draft.value = null;
            rulerAnchor.value = null;
            openThreadId.value = null;
        }
    }, 400);

    window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
    for (const type of BLOCKED_WHILE_PICKING) window.addEventListener(type, block, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keydown', onMeasureKey, true);
    window.addEventListener('keyup', onMeasureKey, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('scroll', invalidate, { capture: true, passive: true });
    window.addEventListener('resize', invalidate, { passive: true });

    return () => {
        window.removeEventListener('pointermove', onPointerMove, true);
        for (const type of BLOCKED_WHILE_PICKING) window.removeEventListener(type, block, true);
        window.removeEventListener('click', onClick, true);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('keydown', onMeasureKey, true);
        window.removeEventListener('keyup', onMeasureKey, true);
        window.removeEventListener('blur', onBlur);
        window.removeEventListener('scroll', invalidate, true);
        window.removeEventListener('resize', invalidate);
        mutations.disconnect();
        clearInterval(navigation);
        cancelAnimationFrame(frame);
    };
}

/** Whether the event landed on (or inside) a disabled form control, which never gets a click. */
function onDisabled(event: Event): boolean {
    return event
        .composedPath()
        .some(
            node =>
                node instanceof Element &&
                node.matches('button, input, select, textarea') &&
                node.matches(':disabled'),
        );
}

/**
 * Whether the key was pressed on something that only keeps focus after a click: a
 * button of the toolbar, or a button, link or pin of the inbox, a thread or a peek card.
 * Not a field, which is typed into. Not while one of our menus is open, whose keys are
 * its own, or while a comment is being written, which a stray key would drop.
 */
function onButton(event: KeyboardEvent, host: HTMLElement): boolean {
    const target = event.composedPath()[0];
    if (!(target instanceof Element)) return false;
    if (target.closest('.toolbar')) return true;
    return (
        !isTyping(event) &&
        draft.value === null &&
        target.closest('.inbox, .thread, .peek, .pin') !== null &&
        !host.shadowRoot?.querySelector('[role="listbox"], [role="menu"]')
    );
}

function isTyping(event: KeyboardEvent): boolean {
    const target = event.composedPath()[0];
    if (!(target instanceof HTMLElement)) return false;
    return (
        target.isContentEditable ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
    );
}
