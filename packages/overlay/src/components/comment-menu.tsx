import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { keepOnScreen } from '../lib/position.ts';
import { PencilIcon, TrashIcon } from './icons.tsx';

/** A comment that was right-clicked, and where. */
export interface CommentMenuAt {
    id: string;
    x: number;
    y: number;
}

/**
 * What a right click on your own comment offers. Any press elsewhere closes it. So do Escape
 * and Tab, which put focus back where it was.
 */
export function CommentMenu({
    at,
    onEdit,
    onDelete,
    onClose,
}: {
    at: CommentMenuAt;
    onEdit: () => void;
    onDelete: () => void;
    onClose: () => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    /** What had focus before the menu took it. */
    const before = useRef<HTMLElement | null>(null);
    const [place, setPlace] = useState({ left: at.x, top: at.y });

    useLayoutEffect(() => {
        const menu = ref.current;
        if (!menu) return;
        const size = { width: menu.offsetWidth, height: menu.offsetHeight };
        setPlace(keepOnScreen({ left: at.x, top: at.y }, size));
        const focused = (menu.getRootNode() as ShadowRoot).activeElement;
        if (!menu.contains(focused)) before.current = focused as HTMLElement | null;
        menu.querySelector('button')?.focus({ preventScroll: true });
    }, [at]);

    const close = useRef(onClose);
    close.current = onClose;
    /** For the keyboard only: after a press elsewhere, focus belongs where that was. */
    const closeAndReturn = () => {
        before.current?.focus({ preventScroll: true });
        close.current();
    };
    useLayoutEffect(() => {
        const menu = ref.current;
        if (!menu) return;
        const outside = (event: Event) => {
            if (!event.composedPath().includes(menu)) close.current();
        };
        // Wherever focus is, and before the page or the thread closes on it.
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            closeAndReturn();
        };
        // `window` hears presses on the page. Those in the overlay stop there before this
        // can hear them, and come back as a copy inside the shadow root (`isolateEvents`).
        const targets = [window, menu.getRootNode()];
        for (const target of targets) target.addEventListener('pointerdown', outside, true);
        // A press in an iframe is that frame's own: all this window sees is its focus going.
        const onBlur = () => close.current();
        window.addEventListener('blur', onBlur);
        window.addEventListener('wheel', outside, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            for (const target of targets) target.removeEventListener('pointerdown', outside, true);
            window.removeEventListener('blur', onBlur);
            window.removeEventListener('wheel', outside, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, []);

    const pick = (action: () => void) => () => {
        onClose();
        action();
    };
    return (
        <div
            ref={ref}
            class="target-menu comment-menu"
            role="menu"
            aria-label="Comment"
            style={{ left: `${place.left}px`, top: `${place.top}px` }}
            onContextMenu={event => event.preventDefault()}
            onKeyDown={event => {
                if (event.key === 'Tab') {
                    event.preventDefault();
                    closeAndReturn();
                    return;
                }
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                event.preventDefault();
                const items = [...(ref.current?.querySelectorAll('button') ?? [])];
                items.find(item => !item.matches(':focus'))?.focus();
            }}
        >
            <button type="button" role="menuitem" class="target-option" onClick={pick(onEdit)}>
                <span class="target-option-icon">
                    <PencilIcon />
                </span>
                Edit
            </button>
            <button
                type="button"
                role="menuitem"
                class="target-option comment-menu-delete"
                onClick={pick(onDelete)}
            >
                <span class="target-option-icon">
                    <TrashIcon />
                </span>
                Delete
            </button>
        </div>
    );
}
