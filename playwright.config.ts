import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests', timeout: 60_000, maxFailures: process.env.CI ? 8 : 0, fullyParallel: true, workers: process.env.CI ? 2 : 3, reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    browserName: (process.env.BROWSER ?? 'chromium') as 'chromium' | 'firefox' | 'webkit', baseURL: 'http://localhost:4173', viewport: { width: 1440, height: 900 }, trace: 'off',
    headless: process.env.BROWSER !== 'firefox', // headless Firefox has no WebGL2 without a GPU
    launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } }, // runners have no GPU
  },
  webServer: { command: 'npx vite build && npx vite preview --port 4173 --strictPort', url: 'http://localhost:4173', reuseExistingServer: !process.env.CI, timeout: 60_000 },
});
