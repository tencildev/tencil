import { describe, expect, it } from 'vitest';
import { newThreadTakesImages, onOtherMachine } from './machine-images.ts';

describe('onOtherMachine', () => {
    it('is a T3 Code thread whose id names a linked machine', () => {
        expect(onOtherMachine('t3code', 'env%2F1/thread-1')).toBe(true);
    });

    it("isn't a thread on this machine, or one not started yet", () => {
        expect(onOtherMachine('t3code', 'thread-1')).toBe(false);
        expect(onOtherMachine('t3code', undefined)).toBe(false);
        expect(onOtherMachine('t3code', '/thread-1')).toBe(false);
    });

    it("isn't another provider's thread, whatever its id looks like", () => {
        expect(onOtherMachine('claude-code', 'a/b')).toBe(false);
        expect(onOtherMachine('ensemble', 'project/thread')).toBe(false);
    });
});

describe('newThreadTakesImages', () => {
    const list = { provider: 't3code', defaultMachine: 'here' };

    it('takes images when no machine is picked, without waiting for the list', () => {
        expect(newThreadTakesImages('t3code', undefined, null)).toBe(true);
    });

    it('takes none while the list for a picked machine is still on its way', () => {
        expect(newThreadTakesImages('t3code', 'there', null)).toBe(false);
        expect(newThreadTakesImages('t3code', 'here', null)).toBe(false);
    });

    it("takes none when the list is another provider's", () => {
        expect(newThreadTakesImages('t3code', 'here', { ...list, provider: 'codex' })).toBe(false);
    });

    it('takes images on this machine, and none on another', () => {
        expect(newThreadTakesImages('t3code', 'here', list)).toBe(true);
        expect(newThreadTakesImages('t3code', 'there', list)).toBe(false);
    });

    it('takes none on a picked machine when the provider has no machines to list', () => {
        expect(newThreadTakesImages('t3code', 'there', { provider: 't3code' })).toBe(false);
    });
});
