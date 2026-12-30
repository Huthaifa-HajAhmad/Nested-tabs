import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** Runs the data safety tests in the installed Microsoft Edge. */
process.env.NT_E2E_CHANNEL = 'msedge';

export default defineConfig({
  ...base,
  testMatch: 'data-safety.spec.ts',
  // On the CI machines, Playwright sometimes never connects to an Edge that is reopening its tabs.
  // That happens before the extension is loaded. A test that needs a retry is reported as flaky.
  retries: process.env.CI ? 2 : 0,
  // Shows the step at which a test stopped.
  reporter: [['list', { printSteps: true }]],
});
