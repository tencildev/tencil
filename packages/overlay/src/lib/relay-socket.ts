import { postRelay, readRelay } from './relay.ts';

const OPEN = 1;
const CLOSED = 3;

/**
 * The socket to Tencil Cloud as the overlay sees it in relay mode: the extension's relay
 * holds the real one, and this passes messages to it over `postMessage`. It has the part
 * of `WebSocket` the connection uses, with three differences. The relay can be back
 * before the overlay asks, so `open` can fire more than once, even after a `close`.
 * `setup` says the extension's window needs the user. And `close()` only stops
 * listening: the next socket's `open` replaces the relay's, and only the extension
 * closes the relay.
 */
export class RelaySocket extends EventTarget {
    readyState = 0;

    readonly #receive = (event: MessageEvent): void => {
        const message = readRelay(event, 'down');
        switch (message?.kind) {
            case 'open':
                this.readyState = OPEN;
                this.dispatchEvent(new Event('open'));
                return;
            case 'message':
                this.dispatchEvent(new MessageEvent('message', { data: message.data }));
                return;
            case 'close':
                if (this.readyState === CLOSED) return;
                this.readyState = CLOSED;
                this.dispatchEvent(new Event('close'));
                return;
            case 'gone':
                this.readyState = CLOSED;
                this.dispatchEvent(new Event('gone'));
                return;
            case 'setup':
                this.dispatchEvent(new MessageEvent('setup', { data: message.pending === true }));
                return;
        }
    };

    constructor() {
        super();
        window.addEventListener('message', this.#receive);
        postRelay('up', { kind: 'open' });
    }

    send(data: string): void {
        postRelay('up', { kind: 'send', data });
    }

    close(): void {
        this.readyState = CLOSED;
        window.removeEventListener('message', this.#receive);
    }
}
