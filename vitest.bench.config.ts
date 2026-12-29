import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/bench/**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**'],
    globals: true,
    fileParallelism: false,
  },
});
