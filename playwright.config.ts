import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 45_000,
  retries: 0,
  // Every test starts its own browser with its own profile, so tests can run side by side.
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  reporter: 'list',
});
