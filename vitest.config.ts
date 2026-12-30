import { defineConfig } from 'vitest/config';

const shared = { globals: true, exclude: ['tests/e2e/**', 'node_modules/**', 'dist/**'] };

export default defineConfig({
  test: {
    // Leaves processor time free, so tests with a time limit stay reliable on a busy computer.
    maxWorkers: '50%',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text', 'html', 'json-summary', 'lcov'],
      reportsDirectory: 'coverage',
    },
    projects: [
      {
        test: { ...shared, name: 'logic', environment: 'node', include: ['tests/unit/**/*.test.ts'] },
      },
      {
        // Only component tests need jsdom, a simulated browser page that is slow to start.
        test: {
          ...shared,
          name: 'ui',
          environment: 'jsdom',
          setupFiles: ['tests/setup.ts'],
          include: ['tests/unit/**/*.test.tsx'],
        },
      },
    ],
  },
});
