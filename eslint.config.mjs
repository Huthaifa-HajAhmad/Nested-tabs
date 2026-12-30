import js from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import { sizeLimits } from './eslint-size-limits.mjs';

const CHROME_GLOBAL_ERROR =
  'Use ChromePlatformAdapter or ExtensionClientBridge instead of direct chrome.* access.';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'release/**',
      'node_modules/**',
      'test-results/**',
      'playwright-report/**',
      'mockups/**',
      'public/**',
      'coverage/**',
      'reports/**',
      '.stryker-tmp/**',
    ],
  },
  {
    files: ['src/**/*.{ts,tsx}', 'tests/**/*.{ts,tsx}', '*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  {
    files: ['src/**/*.tsx'],
    ...jsxA11y.flatConfigs.recommended,
  },
  {
    files: ['src/core/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/background',
                '**/background/**',
                '**/ui',
                '**/ui/**',
                '**/popup',
                '**/popup/**',
                '**/options',
                '**/options/**',
                'node:*',
                'idb',
                'tldts',
                'react',
                'react-dom',
                '@atlaskit/*',
                '@tanstack/*',
                'lucide-react',
              ],
              message: 'src/core/ must remain pure domain TypeScript with zero IO/UI/browser deps.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message: 'Dynamic import() is disallowed in src/core/.',
        },
      ],
    },
  },
  {
    files: ['src/ui/**/*.{ts,tsx}', 'src/popup/**/*.{ts,tsx}', 'src/options/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/background', '**/background/**', 'node:*', 'idb', 'tldts'],
              message:
                'UI bundles must not import background modules, Node builtins, idb, or tldts.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/background/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/ui',
                '**/ui/**',
                '**/popup',
                '**/popup/**',
                '**/options',
                '**/options/**',
                'node:*',
                'react',
                'react-dom',
                '@atlaskit/*',
                '@tanstack/*',
                'lucide-react',
              ],
              message:
                'Service Worker modules must not import UI layers, Node builtins, or UI libraries.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message: 'Dynamic import() is disallowed in MV3 Service Worker modules.',
        },
      ],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/background/index.ts',
      'src/background/chrome-adapter.ts',
      'src/ui/client-store.ts',
    ],
    rules: {
      'no-restricted-globals': ['error', { name: 'chrome', message: CHROME_GLOBAL_ERROR }],
      'no-restricted-properties': [
        'error',
        { object: 'globalThis', property: 'chrome', message: CHROME_GLOBAL_ERROR },
        { object: 'window', property: 'chrome', message: CHROME_GLOBAL_ERROR },
        { object: 'self', property: 'chrome', message: CHROME_GLOBAL_ERROR },
      ],
    },
  },
  {
    files: ['scripts/**/*.mjs', 'eslint*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        console: 'readonly',
        process: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  ...sizeLimits,
  eslintConfigPrettier,
);
