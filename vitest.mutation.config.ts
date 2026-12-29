import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: [
      'tests/unit/lis-and-dnd.test.ts',
      'tests/unit/focus-and-palette.test.ts',
      'tests/unit/invariants.test.ts',
    ],
    exclude: ['node_modules/**', 'dist/**'],
  },
});
