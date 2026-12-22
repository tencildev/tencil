/**
 * The ports of one browser test run, read by the build of the extension under test and
 * its fixtures. `TENCIL_E2E_BASE_PORT` moves them all at once, as it does the
 * playground's (`apps/playground/e2e/ports.ts`): the playground uses that port and the
 * three after it, these tests the seven after those, so both can run at the same time.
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
const first = base === undefined ? 47393 : base + 4;

/** A deployed site, on `https`, that lets its scripts connect: to a daemon on this computer too. */
export const OPEN_PORT = first;
/** A dev server: a site on this computer that lets its scripts connect, to the daemon too. */
export const DEV_PORT = first + 1;
export const CLOUD_PORT = first + 2;
/** A site on this computer, and a deployed one on plain `http`, which Tencil Cloud refuses. */
export const SITE_PORT = first + 3;
/** The deployed site as deployed sites are: on `https`. */
export const SECURE_PORT = first + 4;
/** A daemon of these tests' own, with a fake T3 Code behind it (`daemon` in `browser.ts`). */
export const DAEMON_PORT = first + 5;
export const T3_PORT = first + 6;
