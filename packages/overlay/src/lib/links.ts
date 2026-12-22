/**
 * Text split into plain runs and the web addresses in it. Punctuation after an address
 * belongs to the sentence.
 */
export function linkParts(text: string): Array<{ text: string; url?: string }> {
    const parts: Array<{ text: string; url?: string }> = [];
    let last = 0;
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/g)) {
        const url = withoutPunctuation(match[0]);
        if (!isAddress(url)) continue;
        if (match.index > last) parts.push({ text: text.slice(last, match.index) });
        // The scheme says nothing to a reader; where it goes does.
        parts.push({ text: url.replace(/^https?:\/\//, '').replace(/\/$/, ''), url });
        last = match.index + url.length;
    }
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts;
}

const OPENING: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** A closing bracket stays when the address opened it, as in `/wiki/Foo_(bar)`. */
function withoutPunctuation(address: string): string {
    let end = address.length;
    while (end > 0) {
        const last = address.charAt(end - 1);
        const opening = OPENING[last];
        if (opening) {
            const kept = address.slice(0, end);
            if (kept.split(opening).length >= kept.split(last).length) break;
        } else if (!'.,;:!?'.includes(last)) {
            break;
        }
        end--;
    }
    return address.slice(0, end);
}

/** `URL.canParse` is missing in browsers from before 2023. */
function isAddress(url: string): boolean {
    try {
        return new URL(url).hostname !== '';
    } catch {
        return false;
    }
}
