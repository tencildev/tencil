/**
 * The ports of one browser test run, read by the Playwright config and the specs.
 * Set `TENCIL_E2E_BASE_PORT` to move them all at once (for example when something
 * else holds one of the defaults): the run then uses that port and the three after it.
 * The extension's browser tests use the seven after those (`apps/extension/e2e/ports.ts`),
 * so two runs at once on one machine need bases at least eleven apart.
 */
function readBase(): number | undefined {
    const raw = process.env.TENCIL_E2E_BASE_PORT;
    if (!raw) return undefined;
    const base = Number(raw);
    if (!Number.isInteger(base) || base < 1 || base > 65_525) {
        throw new Error(`TENCIL_E2E_BASE_PORT must be a port between 1 and 65525, got "${raw}"`);
    }
    return base;
}

const base = readBase();

// The defaults, the extension's too, are below 32768: from there on Linux hands ports out
// to outgoing connections, so any program can hold one.
export const ports =
    base === undefined
        ? { fakeT3: 27390, daemon: 27391, fakeRegistry: 27392, app: 5190 }
        : { fakeT3: base, daemon: base + 1, fakeRegistry: base + 2, app: base + 3 };
