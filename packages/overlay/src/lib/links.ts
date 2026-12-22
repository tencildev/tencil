/**
 * Text split into plain runs and the web addresses in it. Punctuation after an address
 * belongs to the sentence.
 */
export function linkParts(text: string): Array<{ text: string; url?: string }> {
    const parts: Array<{ text: string; url?: string }> = [];
    let last = 0;
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/g)) {
        const url = match[0].replace(/[.,;:!?)\]}]+$/, '');
        if (!URL.canParse(url)) continue;
        if (match.index > last) parts.push({ text: text.slice(last, match.index) });
        // The scheme says nothing to a reader; where it goes does.
        parts.push({ text: url.replace(/^https?:\/\//, '').replace(/\/$/, ''), url });
        last = match.index + url.length;
    }
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts;
}
