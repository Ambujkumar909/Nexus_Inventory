import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests run against a running stack (docker compose or the dev servers).
 *   E2E_BASE_URL   where the app is served (default http://localhost:8080)
 *   E2E_ROOT_EMAIL / E2E_ROOT_PASSWORD   a Root admin made with the seed-root script
 * The API must run with RATE_LIMIT_ENABLED=false, because the tests sign in and send
 * many requests from one address. See README "Browser tests".
 */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  timeout: 30_000,
  expect: { timeout: 7_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8080',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    timezoneId: 'Asia/Kolkata',
    // E2E_CHANNEL=chrome runs on the installed Chrome instead of Playwright's own build.
    channel: process.env.E2E_CHANNEL,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
