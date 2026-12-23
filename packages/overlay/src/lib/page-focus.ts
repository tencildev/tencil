const FIELDS = 'input, textarea, select, iframe';

/**
 * Whether the user may be typing in the page: one of its fields has the focus, also inside a
 * web component. A frame counts too, as what has the focus in there can't always be seen.
 */
export function pageFieldFocused(): boolean {
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    if (!(focused instanceof HTMLElement)) return false;
    return focused.isContentEditable || focused.matches(FIELDS);
}
