import { afterEach, describe, expect, it, vi } from 'vitest';
import { isLoopbackHost, postRelay, readRelay } from './relay.ts';

afterEach(() => {
    vi.unstubAllGlobals();
});

function eventFrom(source: unknown, data: unknown): MessageEvent {
    return Object.assign(new Event('message'), { data, source }) as MessageEvent;
}

describe('relay channel', () => {
    it('posts to the page itself, marked with its direction', () => {
        const posted: unknown[] = [];
        vi.stubGlobal('window', { postMessage: (...args: unknown[]) => posted.push(args) });
        vi.stubGlobal('location', { origin: 'https://acme.dev' });

        postRelay('up', { kind: 'send', data: '{}' });
        postRelay('down', { kind: 'setup', pending: false });

        expect(posted).toEqual([
            [{ tencilRelay: 1, dir: 'up', kind: 'send', data: '{}' }, 'https://acme.dev'],
            [{ tencilRelay: 1, dir: 'down', kind: 'setup', pending: false }, 'https://acme.dev'],
        ]);
    });

    it('reads only its own messages, from this window, in the direction asked for', () => {
        const page = {};
        vi.stubGlobal('window', page);
        const up = { tencilRelay: 1, dir: 'up', kind: 'window' };

        expect(readRelay(eventFrom(page, up), 'up')).toEqual(up);
        expect(readRelay(eventFrom(page, up), 'down')).toBeUndefined();
        expect(readRelay(eventFrom({}, up), 'up')).toBeUndefined();
        expect(readRelay(eventFrom(page, { ...up, tencilRelay: 2 }), 'up')).toBeUndefined();
        expect(readRelay(eventFrom(page, { ...up, kind: 1 }), 'up')).toBeUndefined();
        expect(readRelay(eventFrom(page, 'window'), 'up')).toBeUndefined();
        expect(readRelay(eventFrom(page, null), 'up')).toBeUndefined();
    });
});

describe('isLoopbackHost', () => {
    it('knows the pages that run on this computer', () => {
        for (const host of ['localhost', '127.0.0.1', '[::1]', 'app.localhost']) {
            expect(isLoopbackHost(host), host).toBe(true);
        }
        for (const host of ['acme.dev', 'localhost.acme.dev', 'notlocalhost', '192.168.1.4']) {
            expect(isLoopbackHost(host), host).toBe(false);
        }
    });
});
