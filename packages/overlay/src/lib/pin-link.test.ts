import { afterEach, describe, expect, it, vi } from 'vitest';
import { PENDING_OPEN_KEY, pinLink, takePinFromUrl } from './pin-link.ts';

describe('pinLink', () => {
    it("adds the pin to its page's URL, keeping the rest", () => {
        expect(pinLink('https://web-acme.vercel.app/pricing?plan=pro#faq', 'abc123')).toBe(
            'https://web-acme.vercel.app/pricing?plan=pro&tencil-pin=abc123#faq',
        );
    });

    it('replaces a pin the page URL already carried', () => {
        expect(pinLink('https://web-acme.vercel.app/?tencil-pin=old', 'new')).toBe(
            'https://web-acme.vercel.app/?tencil-pin=new',
        );
    });
});

describe('takePinFromUrl', () => {
    afterEach(() => vi.unstubAllGlobals());

    function page(href: string) {
        const storage = new Map<string, string>();
        const replaced: string[] = [];
        vi.stubGlobal('location', { href });
        vi.stubGlobal('sessionStorage', {
            setItem: (key: string, value: string) => storage.set(key, value),
        });
        vi.stubGlobal('history', {
            state: null,
            replaceState: (_: unknown, __: string, url: string) => replaced.push(url),
        });
        return { storage, replaced };
    }

    it('remembers the pin to open and takes it out of the address', () => {
        const { storage, replaced } = page(
            'https://web-acme.vercel.app/pricing?plan=pro&tencil-pin=abc123#faq',
        );

        takePinFromUrl();

        expect(storage.get(PENDING_OPEN_KEY)).toBe('abc123');
        expect(replaced).toEqual(['https://web-acme.vercel.app/pricing?plan=pro#faq']);
    });

    it('leaves a page without a pin link alone', () => {
        const { storage, replaced } = page('https://web-acme.vercel.app/pricing');

        takePinFromUrl();

        expect(storage.size).toBe(0);
        expect(replaced).toEqual([]);
    });
});
