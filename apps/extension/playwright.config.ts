import { defineConfig } from '@playwright/test';

export default defineConfig({
    testDir: 'e2e',
    // Builds the extension against the fake Tencil Cloud of these tests.
    globalSetup: './e2e/build.ts',
    fullyParallel: false,
    workers: 1,
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
    use: { trace: 'retain-on-failure' },
});
