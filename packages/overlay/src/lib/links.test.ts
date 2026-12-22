import { describe, expect, it } from 'vitest';
import { linkParts } from './links.ts';

describe('linkParts', () => {
    it('leaves text without an address alone', () => {
        expect(linkParts('Agent offline')).toEqual([{ text: 'Agent offline' }]);
        expect(linkParts('')).toEqual([]);
    });

    it('links an address inside a sentence, without its scheme', () => {
        expect(linkParts('Choose one at https://example.com/billing, then try again.')).toEqual([
            { text: 'Choose one at ' },
            { text: 'example.com/billing', url: 'https://example.com/billing' },
            { text: ', then try again.' },
        ]);
    });

    it('leaves the punctuation after an address to the sentence', () => {
        expect(linkParts('See https://example.com/a?b=1.')).toEqual([
            { text: 'See ' },
            { text: 'example.com/a?b=1', url: 'https://example.com/a?b=1' },
            { text: '.' },
        ]);
        expect(linkParts('(http://localhost:3773/)').map(part => part.url)).toEqual([
            undefined,
            'http://localhost:3773/',
            undefined,
        ]);
    });

    it('keeps a closing bracket the address opened itself', () => {
        const url = 'https://example.com/wiki/Foo_(bar)';
        expect(linkParts(`See ${url}.`)[1]).toEqual({ text: 'example.com/wiki/Foo_(bar)', url });
        expect(linkParts(`(${url})`)[1]?.url).toBe(url);
        expect(linkParts('http://[::1]')[0]?.url).toBe('http://[::1]');
    });

    it('never links another scheme, or a scheme alone', () => {
        expect(linkParts('javascript:alert(1)').some(part => part.url)).toBe(false);
        expect(linkParts('Starts with https://...').some(part => part.url)).toBe(false);
    });
});
