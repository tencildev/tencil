// Stamps the built manifest.json with the version of `tencil`, so the extension ships
// alongside the daemon and overlay it bundles, and the Web Store sees a higher
// version on every release. Runs after tsdown has copied public/. Takes the folder
// of the build, `dist` unless it's named.
import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(
    readFileSync(new URL('../../../packages/tencil/package.json', import.meta.url), 'utf8'),
);
// Chrome only takes one to four dot-separated integers: no prerelease tags.
if (!/^\d+(\.\d+){0,3}$/.test(version)) {
    throw new Error(`tencil ${version} isn't a version Chrome accepts`);
}

const path = new URL(`../${process.argv[2] ?? 'dist'}/manifest.json`, import.meta.url);
const manifest = { ...JSON.parse(readFileSync(path, 'utf8')), version };

// A Tencil Cloud of your own (`TENCIL_CLOUD_URL`, see the README): the service worker has
// to reach it. This computer and cloud.tencil.dev are in the manifest already.
const cloud = new URL(process.env.TENCIL_CLOUD_URL || 'https://cloud.tencil.dev');
const local = ['localhost', '127.0.0.1', '[::1]'].includes(cloud.hostname);
if (
    !local &&
    !cloud.hostname.endsWith('.localhost') &&
    cloud.origin !== 'https://cloud.tencil.dev'
) {
    manifest.host_permissions = [
        ...manifest.host_permissions,
        `${cloud.protocol}//${cloud.hostname}/*`,
    ];
}
// The store's public key gives an unpacked build the store's id, and with it the
// sign-in redirect that Tencil Cloud knows. Never set for the store build itself.
if (process.env.TENCIL_EXTENSION_KEY) manifest.key = process.env.TENCIL_EXTENSION_KEY;

writeFileSync(path, `${JSON.stringify(manifest, null, 4)}\n`);
