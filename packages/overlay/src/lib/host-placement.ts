/**
 * Keeps the overlay's host where the page lets it be used.
 *
 * Frameworks occasionally wipe <body> children during hydration; the host goes back.
 * A native modal dialog (`showModal()`) makes everything outside it inert, the host
 * included, so while one is open the host lives inside the topmost one and returns to
 * <body> once it closes.
 *
 * An element that moves loses the focus, so what had it in the overlay gets it back.
 */
export function keepHostPlaced(host: HTMLElement): () => void {
    // Open modal dialogs in the order they opened; the last one is on top.
    let opened: Element[] = [];
    let focused: HTMLElement | null = null;
    let forget: ReturnType<typeof setTimeout> | undefined;

    const onFocusIn = (event: Event) => {
        clearTimeout(forget);
        focused = event.target instanceof HTMLElement ? event.target : null;
    };
    // Some browsers send this for a move too, right before `place` hears of it.
    const onFocusOut = () => {
        clearTimeout(forget);
        forget = setTimeout(() => {
            focused = null;
        });
    };

    const place = () => {
        const modals = openModals();
        opened = opened.filter(dialog => modals.includes(dialog));
        for (const dialog of modals) if (!opened.includes(dialog)) opened.push(dialog);
        const parent = opened.at(-1) ?? document.body;
        if (!parent || host.parentNode === parent) return;
        parent.append(host);
        // Not when the page has put the focus somewhere itself, as a dialog that opens does.
        if (document.activeElement === document.body) focused?.focus({ preventScroll: true });
    };

    const observer = new MutationObserver(place);
    observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['open'],
    });
    host.shadowRoot?.addEventListener('focusin', onFocusIn);
    host.shadowRoot?.addEventListener('focusout', onFocusOut);
    place();
    return () => {
        observer.disconnect();
        clearTimeout(forget);
        host.shadowRoot?.removeEventListener('focusin', onFocusIn);
        host.shadowRoot?.removeEventListener('focusout', onFocusOut);
    };
}

function openModals(): Element[] {
    try {
        return [...document.querySelectorAll('dialog:modal')];
    } catch {
        // Browsers without `:modal` keep the host on <body>.
        return [];
    }
}
