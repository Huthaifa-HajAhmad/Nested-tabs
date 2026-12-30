import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** Runs the data safety tests in the installed Microsoft Edge. */
process.env.NT_E2E_CHANNEL = 'msedge';

export default defineConfig({
  ...base,
  testMatch: 'data-safety.spec.ts',
  // Shows the step at which a test stopped.
  reporter: [['list', { printSteps: true }]],
});
