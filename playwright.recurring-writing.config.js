const original = require('./playwright.first-writing.config');

// Reuse the isolated SQLite/outbox setup, with the real recurring schedule.
module.exports = {
  ...original,
  testMatch: ['**/recurring-writing-prompts.spec.js', '**/first-writing-signup.spec.js'],
  webServer: {
    ...original.webServer,
    env: { ...original.webServer.env, WRITING_EVENT_TEST_NOW: '2026-12-19T03:00:00.000Z' },
  },
};
