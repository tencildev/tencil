import { fileURLToPath } from 'node:url';
import { defineConfig } from 'tsdown';

export default defineConfig({
    entry: { tencil: 'src/index.ts' },
    format: 'iife',
    globalName: 'Tencil',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    dts: false,
    outExtensions: () => ({ js: '.global.js' }),
    alias: { react: fileURLToPath(new URL('./src/shims/react.ts', import.meta.url)) },
    define: {
        // Only developers point the settings at another Tencil Cloud, like the extension's build.
        __TENCIL_CLOUD_URL__: JSON.stringify(
            process.env.TENCIL_CLOUD_URL || 'https://cloud.tencil.dev',
        ),
    },
    // The overlay ships as one self-contained script tag.
    deps: { alwaysBundle: [/.*/], onlyBundle: false },
    outputOptions: { entryFileNames: '[name].global.js' },
});
