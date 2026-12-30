// @vitest-environment node
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const cwd = process.cwd();
const eslint = new ESLint({ cwd });
/** The first test loads the whole TypeScript project, which is slow on a busy computer. */
const LINT_TIMEOUT_MS = 60_000;

async function lintSnippet(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  const messages = result?.messages ?? [];
  expect(messages.every((m) => !m.fatal)).toBe(true);
  return messages;
}

describe('ESLint architectural, hooks, and chrome global boundaries', () => {
  it('blocks IO/browser/node imports, traversed paths, dynamic import(), and chrome globals in src/core/', async () => {
    const msgs = await lintSnippet(
      [
        `import { openDB } from 'idb';`,
        `import { readFileSync } from 'node:fs';`,
        `import { createWorkspaceController } from '../../src/background/store';`,
        `import { hasRelevantTabUpdate } from '../core/../background/store';`,
        `export const a = () => openDB('db', 1);`,
        `export const b = () => readFileSync('x');`,
        `export const c = createWorkspaceController;`,
        `export const d = hasRelevantTabUpdate;`,
        `export const e = () => import('idb');`,
        `export const f = () => chrome.tabs.query({});`,
      ].join('\n'),
      'src/core/lis.ts',
    );
    const restrictedImports = msgs.filter((m) => m.ruleId === 'no-restricted-imports');
    expect(restrictedImports.length).toBeGreaterThanOrEqual(4);
    expect(msgs.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(true);
    expect(msgs.some((m) => m.ruleId === 'no-restricted-globals')).toBe(true);
  }, LINT_TIMEOUT_MS);

  it('blocks background/node imports and chrome/globalThis.chrome/window.chrome/self.chrome in UI modules', async () => {
    for (const filePath of ['src/popup/main.tsx', 'src/options/main.tsx', 'src/ui/density.ts']) {
      const msgs = await lintSnippet(
        [
          `import { createWorkspaceController } from '../background/store';`,
          `import { createWorkspaceController as c2 } from '../../src/background/store';`,
          `import { readFileSync } from 'node:fs';`,
          `export const a = createWorkspaceController;`,
          `export const b = c2;`,
          `export const c = readFileSync;`,
          `export const d = () => chrome.tabs;`,
          `export const e = () => globalThis.chrome?.tabs;`,
          `export const f = () => window.chrome?.tabs;`,
          `export const g = () => self.chrome?.tabs;`,
        ].join('\n'),
        filePath,
      );
      const restrictedImports = msgs.filter((m) => m.ruleId === 'no-restricted-imports');
      expect(restrictedImports.length).toBeGreaterThanOrEqual(3);
      expect(msgs.some((m) => m.ruleId === 'no-restricted-globals')).toBe(true);
      const restrictedProps = msgs.filter((m) => m.ruleId === 'no-restricted-properties');
      expect(restrictedProps.length).toBeGreaterThanOrEqual(3);
    }
  }, LINT_TIMEOUT_MS);

  it('blocks UI/node imports, dynamic import(), and non-exempt chrome access in Service Worker modules', async () => {
    const msgs = await lintSnippet(
      [
        `import React from 'react';`,
        `import { DENSITY_CONFIG } from '../../src/ui/density';`,
        `import { readFileSync } from 'node:fs';`,
        `export const a = React.createElement('div');`,
        `export const b = DENSITY_CONFIG;`,
        `export const c = readFileSync;`,
        `export const d = () => import('./persistence');`,
        `export const e = () => chrome.tabs.query({});`,
      ].join('\n'),
      'src/background/store.ts',
    );
    const restrictedImports = msgs.filter((m) => m.ruleId === 'no-restricted-imports');
    expect(restrictedImports.length).toBeGreaterThanOrEqual(3);
    expect(msgs.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(true);
    expect(msgs.some((m) => m.ruleId === 'no-restricted-globals')).toBe(true);
  });

  it('enforces react-hooks rules on custom hooks in .ts files', async () => {
    const msgs = await lintSnippet(
      [
        `import { useState } from 'react';`,
        `export function useBadHook(flag: boolean) {`,
        `  if (flag) {`,
        `    return useState(0);`,
        `  }`,
        `  return null;`,
        `}`,
      ].join('\n'),
      'src/ui/client-store.ts',
    );
    expect(msgs.some((m) => m.ruleId === 'react-hooks/rules-of-hooks')).toBe(true);
  });

  it('allows chrome access inside all 3 exempt adapter/entrypoint/bridge files', async () => {
    for (const filePath of [
      'src/background/chrome-adapter.ts',
      'src/background/index.ts',
      'src/ui/client-store.ts',
    ]) {
      const msgs = await lintSnippet(
        `export const getTabs = () => chrome.tabs.query({});\nexport const getGlobal = () => globalThis.chrome?.tabs;\n`,
        filePath,
      );
      expect(msgs.some((m) => m.ruleId === 'no-restricted-globals')).toBe(false);
      expect(msgs.some((m) => m.ruleId === 'no-restricted-properties')).toBe(false);
    }
  });

  it('lints root *.ts configuration files instead of ignoring them', async () => {
    const msgs = await lintSnippet(`const unusedRootCfg = 123;\nexport {};\n`, 'vite.config.ts');
    expect(msgs.some((m) => m.ruleId === '@typescript-eslint/no-unused-vars')).toBe(true);
  });
});
