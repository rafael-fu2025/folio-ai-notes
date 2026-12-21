import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.FOLIO_TEST_BASE_URL || 'http://127.0.0.1:3000',
    channel: 'chromium',
    trace: 'retain-on-failure',
  },
  webServer: process.env.FOLIO_E2E_NO_SERVER
    ? undefined
    : {
        command: 'npm run dev',
        url: process.env.FOLIO_TEST_BASE_URL || 'http://127.0.0.1:3000',
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: {
          ...process.env,
          NEXT_TELEMETRY_DISABLED: '1',
        },
      },
});
