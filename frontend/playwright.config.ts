import { defineConfig, devices } from '@playwright/test';

const localBaseUrl = process.env.RUSH_E2E_BASE_URL || 'http://127.0.0.1:13000';
const strictBaseUrl = process.env.RUSH_E2E_STRICT_URL || '';
const channel = process.env.PW_CHANNEL || undefined;
const ignoreStrictTls = process.env.RUSH_E2E_IGNORE_TLS === 'true';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    ...(channel ? { channel } : {}),
  },
  projects: [
    {
      name: 'local-desktop',
      testDir: './e2e/local',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
        baseURL: localBaseUrl,
        ...(channel ? { channel } : {}),
      },
    },
    {
      name: 'local-mobile',
      testDir: './e2e/mobile',
      use: {
        ...devices['Pixel 7'],
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        baseURL: localBaseUrl,
        ...(channel ? { channel } : {}),
      },
    },
    ...(strictBaseUrl
      ? [
          {
            name: 'strict-edge',
            testDir: './e2e/strict',
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 1280, height: 800 },
              baseURL: strictBaseUrl,
              ignoreHTTPSErrors: ignoreStrictTls,
              ...(channel ? { channel } : {}),
            },
          },
        ]
      : []),
  ],
});
