import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A deployed site, on `https`, that lets its scripts connect: to a daemon on this computer too. */
export const OPEN_PORT = 47393;
/** A dev server: a site on this computer that lets its scripts connect, to the daemon too. */
export const DEV_PORT = 47394;
export const CLOUD_PORT = 47395;
/** A site on this computer, and a deployed one on plain `http`, which Tencil Cloud refuses. */
export const SITE_PORT = 47396;
/** The deployed site as deployed sites are: on `https`. */
export const SECURE_PORT = 47397;
/** A daemon of these tests' own, with a fake T3 Code behind it (`daemon` in `browser.ts`). */
export const DAEMON_PORT = 47398;
export const T3_PORT = 47399;
/** A deployed site: any name that isn't this computer's, pointed at it by the browser. */
export const DEPLOYED_HOST = 'storefront.test';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = 'node_modules/.cache/e2e-extension';
/** The extension as these tests load it. `dist` stays the build for cloud.tencil.dev. */
export const EXTENSION = `${root}${out}`;
/** A certificate nobody trusts, for the deployed site. The test browser is told not to mind. */
export const CERTIFICATE = `${root}node_modules/.cache/e2e-certificate`;

/** Builds the extension with the fake cloud's address compiled in, like a developer would. */
export default function build(): void {
    const options = {
        cwd: root,
        env: { ...process.env, TENCIL_CLOUD_URL: `http://localhost:${CLOUD_PORT}` },
        stdio: 'inherit' as const,
    };
    execFileSync('pnpm', ['exec', 'tsdown', '--out-dir', out, '--logLevel', 'warn'], options);
    execFileSync('node', ['scripts/manifest.mjs', out], options);
    // Playwright can't click the toolbar button, so the click it fakes grants no access
    // to the tab (`activeTab`). On this computer the manifest gives it; the deployed site
    // gets it here, where a user would allow it in Chrome's extensions menu.
    const path = `${EXTENSION}/manifest.json`;
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    manifest.host_permissions.push(`https://${DEPLOYED_HOST}/*`, `http://${DEPLOYED_HOST}/*`);
    writeFileSync(path, JSON.stringify(manifest, null, 4));

    mkdirSync(CERTIFICATE, { recursive: true });
    execFileSync(
        'openssl',
        [
            ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
            ...['-keyout', `${CERTIFICATE}/key.pem`, '-out', `${CERTIFICATE}/cert.pem`],
            ...['-subj', `/CN=${DEPLOYED_HOST}`],
        ],
        { stdio: 'ignore' },
    );
}
