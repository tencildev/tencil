import { defineConfig, type UserConfig } from 'tsdown';

const shared: UserConfig = {
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    dts: false,
    deps: { alwaysBundle: [/.*/], onlyBundle: false },
    outputOptions: { entryFileNames: '[name].js' },
    define: {
        // Only developers point the extension at another Tencil Cloud (see the README).
        __TENCIL_CLOUD_URL__: JSON.stringify(
            process.env.TENCIL_CLOUD_URL || 'https://cloud.tencil.dev',
        ),
    },
};

export default defineConfig([
    {
        ...shared,
        entry: { background: 'src/background.ts' },
        // The overlay as built here: for pages whose CSP won't load the daemon's copy,
        // and for pages without a daemon, which reach Tencil Cloud through the relay.
        copy: [
            'public/*',
            { from: '../../packages/overlay/dist/tencil.global.js', rename: 'overlay.js' },
        ],
    },
    // The relay: a content script, in the extension's own world of the page.
    { ...shared, entry: { relay: 'src/content.ts' }, clean: false },
    // The setup window (`setup.html`): a page of the extension's own, out of any page's reach.
    { ...shared, entry: { setup: 'src/setup.ts' }, clean: false },
]);
