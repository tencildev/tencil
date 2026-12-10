import type { RefObject } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';

/** A popover's height, followed as its contents grow (a longer comment, a pasted image). */
export function useHeight(ref: RefObject<HTMLElement | null>, initial: number): number {
    const [height, setHeight] = useState(initial);
    // Every render: the popover may not have been there on the last one.
    useLayoutEffect(() => {
        const element = ref.current;
        if (!element) return;
        const measure = () => setHeight(element.offsetHeight);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    });
    return height;
}
