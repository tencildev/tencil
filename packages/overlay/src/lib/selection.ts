import type { Point } from './position.ts';

/**
 * The element holding the text selected on the page, for Comment to open on
 * without picking, and the selection's top right in viewport pixels, where its
 * pin goes. Null without a selection, for one inside the overlay or out of
 * view, or for one so wide only the whole page holds it.
 */
export function selectionTarget(host: HTMLElement): { element: Element; point: Point } | null {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    // Firefox keeps a range per Ctrl-selected piece; the first is the one commented on.
    const range = selection.getRangeAt(0);
    if (!range.toString().trim()) return null;
    const element = holder(range);
    if (!element || element === document.body || element === document.documentElement) return null;
    // The shadow root hides our own text from `contains`.
    if (element === host || host.contains(element) || element.getRootNode() !== document) {
        return null;
    }
    const box = range.getBoundingClientRect();
    const sized = box.width > 0 || box.height > 0;
    // Scrolled out of sight: Comment picks, rather than open on something not in view.
    if (
        sized &&
        (box.bottom < 0 ||
            box.right < 0 ||
            box.top > window.innerHeight ||
            box.left > window.innerWidth)
    ) {
        return null;
    }
    const rect = element.getBoundingClientRect();
    const point = sized
        ? { x: box.right, y: box.top }
        : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    return { element, point };
}

/**
 * The element around every selected character that shows. A triple-click's
 * range ends at the start of the next block, which has nothing selected in it,
 * and a `<style>` or hidden node can sit in between: either would make the
 * holder a parent of what was selected.
 */
function holder(range: Range): Element | null {
    const common = range.commonAncestorContainer;
    if (!(common instanceof Element)) return common.parentElement;
    let first: Node | null = null;
    let last: Node | null = null;
    // From where the range starts, not the top of a parent that may hold the whole page.
    const walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
    walker.currentNode = range.startContainer;
    let node = range.startContainer instanceof Text ? range.startContainer : walker.nextNode();
    for (; node; node = walker.nextNode()) {
        if (range.comparePoint(node, 0) > 0) break;
        if (!range.intersectsNode(node)) continue;
        const text = node.textContent ?? '';
        const start = node === range.startContainer ? range.startOffset : 0;
        const end = node === range.endContainer ? range.endOffset : text.length;
        if (!text.slice(start, end).trim() || !shows(node)) continue;
        first ??= node;
        last = node;
    }
    if (!first || !last) return common;
    const inner = document.createRange();
    inner.setStart(first, 0);
    inner.setEnd(last, 0);
    const around = inner.commonAncestorContainer;
    return around instanceof Element ? around : around.parentElement;
}

/** Whether a text node is drawn: not inside a script, a style or anything hidden. */
function shows(node: Node): boolean {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getClientRects().length > 0;
}
