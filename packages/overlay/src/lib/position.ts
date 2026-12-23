import type { Anchor } from '@tencildev/protocol';

export interface Point {
    x: number;
    y: number;
}

const cache = new Map<string, WeakRef<Element>>();

/**
 * The element an anchor points at now: the one given while it is on the page, else what
 * the selector finds. A page that builds its nodes again leaves a new one in its place.
 */
export function anchorElement(anchor: Anchor, element?: Element): Element | null {
    if (element?.isConnected) return element;
    const found = findElement(anchor.selector);
    // In the old node's place, but another one: a neighbour that moved up when it left.
    if (found && element && !resembles(found, element)) return null;
    return found;
}

function resembles(found: Element, element: Element): boolean {
    return found.tagName === element.tagName && found.textContent === element.textContent;
}

/** Viewport position of an anchor, or null when its element is gone/hidden. */
export function resolveAnchor(anchor: Anchor, element?: Element): Point | null {
    const target = anchorElement(anchor, element);
    if (!target?.isConnected) return null;
    const rect = target.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return {
        x: rect.left + rect.width * anchor.offsetX,
        y: rect.top + rect.height * anchor.offsetY,
    };
}

/** Where a viewport point sits inside an element, as an anchor's 0..1 offsets. */
export function offsetsIn(element: Element, point: Point): Pick<Anchor, 'offsetX' | 'offsetY'> {
    const rect = element.getBoundingClientRect();
    const offset = (value: number, size: number) => (size > 0 ? clamp(value / size, 0, 1) : 0.5);
    return {
        offsetX: offset(point.x - rect.left, rect.width),
        offsetY: offset(point.y - rect.top, rect.height),
    };
}

function findElement(selector: string): Element | null {
    if (!selector) return null;
    const cached = cache.get(selector)?.deref();
    if (cached?.isConnected && cached.matches(selector)) return cached;
    try {
        const found = document.querySelector(selector);
        if (found) cache.set(selector, new WeakRef(found));
        return found;
    } catch {
        return null;
    }
}

/** Kept between a popover and the edges of the window. */
export const MARGIN = 12;

/** Place a popover beside a point, flipping and clamping to stay on screen. */
export function popoverPosition(
    point: Point,
    size: { width: number; height: number },
    gap = 16,
): { left: number; top: number; origin: string } {
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    let left = point.x + gap;
    if (left + size.width > viewportWidth - MARGIN) left = point.x - gap - size.width;
    left = clamp(left, MARGIN, viewportWidth - size.width - MARGIN);
    const top = clamp(point.y - 24, MARGIN, viewportHeight - size.height - MARGIN);
    // Grow out of the pin rather than the popover's center.
    const origin = `${clamp(point.x - left, 0, size.width)}px ${clamp(point.y - top, 0, size.height)}px`;
    return { left, top, origin };
}

/** Clamp a popover's top-left corner so all of it stays on screen. */
export function keepOnScreen(
    position: { left: number; top: number },
    size: { width: number; height: number },
): { left: number; top: number } {
    return {
        left: clamp(position.left, MARGIN, window.innerWidth - size.width - MARGIN),
        top: clamp(position.top, MARGIN, window.innerHeight - size.height - MARGIN),
    };
}

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}
