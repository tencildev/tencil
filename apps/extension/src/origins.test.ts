import { describe, expect, it } from 'vitest';
import { isLoopback, originOf, takesCloud } from './origins.ts';

describe('originOf', () => {
    it('keeps the port, drops the path', () => {
        expect(originOf('http://localhost:5173/settings?tab=1')).toBe('http://localhost:5173');
        expect(originOf('https://app.localhost/')).toBe('https://app.localhost');
    });

    it('skips pages a script tag cannot go into', () => {
        expect(originOf('chrome://extensions')).toBeUndefined();
        expect(originOf('file:///Users/me/index.html')).toBeUndefined();
        expect(originOf('not a url')).toBeUndefined();
    });
});

describe('takesCloud', () => {
    it('takes https, and http only on this computer', () => {
        for (const origin of [
            'https://shop.example',
            'https://staging.shop.example:8443',
            'http://localhost:5173',
            'http://127.0.0.1:3000',
            'http://app.localhost',
            'http://[::1]:3000',
        ]) {
            expect(takesCloud(origin)).toBe(true);
        }
        for (const origin of [
            'http://shop.example',
            'http://192.168.1.20:3000',
            'http://localhost.shop.example',
            'http://staging.internal',
            'not an origin',
        ]) {
            expect(takesCloud(origin)).toBe(false);
        }
    });

    it('knows a site on this computer, which is never remembered for Tencil Cloud', () => {
        expect(isLoopback('http://localhost:5173')).toBe(true);
        expect(isLoopback('https://app.localhost')).toBe(true);
        expect(isLoopback('https://shop.example')).toBe(false);
    });
});
