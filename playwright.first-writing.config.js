const path = require('path');
const original = require('./playwright.config');

// Real signup/OTP tests need a local outbox instead of the default dry run.
// Unique paths keep these users, posts and mail separate from other test runs.
const runDir = path.resolve('tmp', `first-writing-${process.env.GLSOOP_SNAPSHOT_RUN_ID}`);
process.env.DB_PATH = path.join(runDir, 'users.sqlite');
process.env.MAIL_OUTBOX_PATH = path.join(runDir, 'mail-outbox.jsonl');

module.exports = {
  ...original,
  testMatch: '**/first-writing-signup.spec.js',
  outputDir: path.join(runDir, 'results'),
  reporter: [['list'], ['html', { open: 'never', outputFolder: path.join(runDir, 'report') }]],
  use: { ...original.use, video: 'off' },
  webServer: {
    ...original.webServer,
    env: {
      ...original.webServer.env,
      DB_PATH: process.env.DB_PATH,
      BASE_URL: 'http://127.0.0.1:3100',
      AUTH_COOKIE_DOMAIN: '',
      GMAIL_USER: 'local-test@glsoop.test',
      GMAIL_PASS: 'local-test',
      MAIL_TRANSPORT: 'outbox',
      MAIL_OUTBOX_PATH: process.env.MAIL_OUTBOX_PATH,
      AUTH_SIGNUP_EMAIL_DRY_RUN: 'false',
      PUSH_DISPATCH_ENABLED: 'false',
      MARKETING_PUSH_REMINDER_ENABLED: 'false',
      WRITING_PROJECT_PUSH_REMINDER_ENABLED: 'false',
      PROFILE_PHOTO_UPLOAD_DIR: path.join(runDir, 'profile-photos'),
      IG_UPLOAD_STAGING_DIR: path.join(runDir, 'ig-staging'),
    },
  },
};
