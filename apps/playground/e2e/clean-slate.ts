import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { ports } from './ports';

/** The project the playground's pages belong to: this checkout. */
const root = realpathSync.native(resolve(import.meta.dirname, '../../..'));

/** What a new project starts with: a test that fails halfway leaves its own picks behind. */
const DEFAULTS = [
    {
        type: 'settings.update',
        provider: 't3code',
        batch: true,
        ruler: true,
        screenshot: false,
        otherMachines: true,
        workspace: 'checkout',
    },
    { type: 'model.select', model: null },
    { type: 'machine.select', machine: null },
];

/**
 * Deletes every pin and puts the project's settings back, so a test never sees what another
 * one left. One daemon serves the whole run: this asks it the way a page does.
 */
export async function cleanSlate(): Promise<void> {
    const ws = new WebSocket(`ws://127.0.0.1:${ports.daemon}/ws`);
    const send = (message: object) => ws.send(JSON.stringify(message));
    await new Promise<void>((done, fail) => {
        ws.onopen = () =>
            send({ type: 'hello', protocol: 1, pageUrl: `http://localhost:${ports.app}/`, root });
        ws.onclose = () => fail(new Error('The daemon closed the connection'));
        ws.onmessage = ({ data }) => {
            const message = JSON.parse(String(data));
            if (message.type === 'error') fail(new Error(message.message));
            if (message.type === 'project.unknown') fail(new Error('The daemon knows no project'));
            // Asked for last, and the daemon answers in order: the rest is done.
            if (message.type === 'project.choices') done();
            if (message.type !== 'ready') return;
            if (message.project.root !== root) {
                fail(new Error(`Connected to ${message.project.root} instead of ${root}`));
                return;
            }
            for (const { id: threadId, status } of message.threads) {
                if (status === 'working') send({ type: 'thread.interrupt', threadId });
                send({ type: 'thread.delete', threadId });
            }
            for (const setting of DEFAULTS) send(setting);
            send({ type: 'project.choices' });
        };
    }).finally(() => ws.close());
}
