const path = require('path');
const { defineConfig, devices } = require('@playwright/test');

const buildRunId = () => {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(
    now.getHours()
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
};

process.env.GLSOOP_SNAPSHOT_RUN_ID = process.env.GLSOOP_SNAPSHOT_RUN_ID || buildRunId();

const e2eDbRelativePath =
  process.env.DB_PATH ||
  path.posix.join('tmp', `e2e_playwright_${process.env.GLSOOP_SNAPSHOT_RUN_ID}.sqlite`);

process.env.DB_PATH = e2eDbRelativePath;

module.exports = defineConfig({
  testDir: './tests',
  // E2E specs seed and inspect one SQLite file. Parallel workers can overlap
  // transactions and make otherwise valid tests fail nondeterministically.
  workers: 1,
  timeout: 60 * 1000,
  expect: {
    timeout: 12 * 1000,
  },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
  ],
  use: {
    baseURL: 'http://127.0.0.1:3100',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node scripts/ensure-e2e-dirs.mjs && node server.js',
    port: 3100,
    reuseExistingServer: false,
    timeout: 120 * 1000,
    env: {
      PORT: '3100',
      NODE_ENV: 'development',
      DB_PATH: e2eDbRelativePath,
      DB_AUTOINIT: 'false',
      OPS_API_ENABLED: 'true',
      JWT_SECRET: 'devsecret',
      JWT_ISSUER: 'glsoop',
      JWT_AUDIENCE: 'glsoop-client',
      RESET_TOKEN_HMAC_SECRET: 'devsecret',
      AUTH_SIGNUP_EMAIL_DRY_RUN: 'true',
      PUSH_DISPATCH_ENABLED: 'false',
      MARKETING_PUSH_REMINDER_ENABLED: 'false',
      WRITING_PROJECT_PUSH_REMINDER_ENABLED: 'false',
      PHOTO_SAVE_ADS_ENABLED: 'true',
      PHOTO_SAVE_FREE_DAILY_LIMIT: '1',
      PHOTO_SAVE_REWARDED_GRANT_TTL_MINUTES: '30',
      PHOTO_SAVE_ADMOB_ANDROID_REWARDED_UNIT_ID: 'ca-app-pub-test/android-rewarded',
      PHOTO_SAVE_ADMOB_IOS_REWARDED_UNIT_ID: 'ca-app-pub-test/ios-rewarded',
      PROFILE_PHOTO_PREMIUM_ENTITLEMENT_KEY: 'premium:glsoop',
      PROFILE_PHOTO_UPLOAD_PREMIUM_REQUIRED: 'true',
      PROFILE_PHOTO_UPLOAD_DIR: path.posix.join('tmp', 'e2e-profile-photos'),
      WRITING_EVENT_TEST_NOW: '2026-06-20T03:00:00.000Z',
      IOS_APP_STORE_URL:
        'https://apps.apple.com/kr/app/%EA%B8%80%EC%88%B2/id6761228925',
      IG_UPLOAD_STAGING_DIR: path.posix.join('tmp', 'e2e-ig-upload-staging'),
      IG_UPLOAD_STAGING_MAX_AGE_SECONDS: '3600',
      IG_CLOUD_STAGING_API_KEY: 'd'.repeat(64), // synthetic local E2E key only
      MONETIZATION_WEBHOOK_SECRET: 'e2e-webhook-secret',
    },
  },
  projects: [
    {
      name: 'desktop-chrome',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
      },
    },
    {
      name: 'mobile-chrome',
      use: {
        ...devices['Pixel 5'],
        viewport: { width: 390, height: 844 },
      },
    },
    {
      name: 'mobile-webkit',
      use: {
        ...devices['iPhone 13'],
      },
    },
  ],
});
