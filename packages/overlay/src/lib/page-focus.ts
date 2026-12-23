/** What letters go into. A frame counts, as what has the focus in there can't always be seen. */
const TYPED_IN = [
    'input:not([type=button], [type=checkbox], [type=color], [type=file], [type=image], [type=radio], [type=range], [type=reset], [type=submit])',
    'textarea',
    'select',
    'iframe',
    '[role=textbox]',
    '[role=searchbox]',
    '[role=combobox]',
].join(', ');

/** The element with the focus, also inside web components and the overlay itself. */
export function focusedElement(): Element | null {
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    return focused;
}

/** Whether the user may be typing somewhere, so that taking the focus would interrupt them. */
export function isTypingSomewhere(): boolean {
    // In a frame, the page around it may have the keyboard.
    if (window !== window.top && !document.hasFocus()) return true;
    const focused = focusedElement();
    if (!(focused instanceof HTMLElement)) return false;
    // A web component that keeps its inside closed may hold a field.
    const closed = focused.localName.includes('-') && !focused.shadowRoot;
    return closed || focused.isContentEditable || focused.matches(TYPED_IN);
}
