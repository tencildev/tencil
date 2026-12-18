import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

/**
 * A toggle and the list that floats beside it. While the list is open, a press anywhere
 * else closes it; the toggle counts as inside, so pressing it doesn't open the list again.
 */
export function MenuAnchor({
    open,
    onClose,
    class: className,
    children,
}: {
    open: boolean;
    onClose: () => void;
    class?: string;
    children: ComponentChildren;
}) {
    const ref = useRef<HTMLSpanElement>(null);
    const close = useRef(onClose);
    close.current = onClose;
    useLayoutEffect(() => {
        const anchor = ref.current;
        if (!open || !anchor) return;
        const outside = (event: Event) => {
            if (!event.composedPath().includes(anchor)) close.current();
        };
        // `window` hears presses on the page. Those in the overlay stop there before this
        // can hear them, and come back as a copy inside the shadow root (`isolateEvents`).
        const targets = [window, anchor.getRootNode()];
        for (const target of targets) target.addEventListener('pointerdown', outside, true);
        return () => {
            for (const target of targets) target.removeEventListener('pointerdown', outside, true);
        };
    }, [open]);
    return (
        <span ref={ref} class={`menu-anchor${className ? ` ${className}` : ''}`}>
            {children}
        </span>
    );
}
