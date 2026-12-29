// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const toPosix = (p: string): string => p.replaceAll('\\', '/');

function collectUiFiles(srcDir: string): string[] {
  const dirs = ['ui', 'options', 'popup'];
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(entryPath);
      } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
        found.push(toPosix(relative(srcDir, entryPath)));
      }
    }
  };
  for (const sub of dirs) {
    walk(join(srcDir, sub));
  }
  return found.sort();
}

function extractRelativeUiDeps(
  fullPath: string,
  src: string,
  srcDir: string,
  fileSet: ReadonlySet<string>,
): string[] {
  const deps = new Set<string>();
  const { importedFiles } = ts.preProcessFile(src, true, true);
  for (const { fileName: spec } of importedFiles) {
    if (!spec.startsWith('.')) continue;
    const base = resolve(dirname(fullPath), spec);
    const candidates = [base];
    if (/\.(mjs|js)$/.test(base)) {
      candidates.push(base.replace(/\.(mjs|js)$/, '.ts'));
      if (base.endsWith('.js')) {
        candidates.push(base.replace(/\.js$/, '.tsx'));
      }
    } else if (base.endsWith('.jsx')) {
      candidates.push(base.replace(/\.jsx$/, '.tsx'));
    }
    candidates.push(`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx'));
    for (const candidate of candidates) {
      const rel = relative(srcDir, candidate);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
      const posixRel = toPosix(rel);
      if (fileSet.has(posixRel)) {
        deps.add(posixRel);
        break;
      }
    }
  }
  return [...deps];
}

function validateUiImportGraph(
  files: readonly string[],
  edges: ReadonlyMap<string, readonly string[]>,
): void {
  for (const file of files) {
    const deps = edges.get(file) ?? [];
    for (const dep of deps) {
      if (dep === 'options/OptionsApp.tsx' && file !== 'options/main.tsx') {
        throw new Error(`${file} must not import shell options/OptionsApp.tsx`);
      }
      if (dep === 'popup/PopupApp.tsx' && file !== 'popup/main.tsx') {
        throw new Error(`${file} must not import shell popup/PopupApp.tsx`);
      }
      if (file.startsWith('options/') && dep.startsWith('popup/')) {
        throw new Error(`Cross-surface import forbidden: ${file} -> ${dep}`);
      }
      if (file.startsWith('popup/') && dep.startsWith('options/')) {
        throw new Error(`Cross-surface import forbidden: ${file} -> ${dep}`);
      }
      if (file.startsWith('ui/') && (dep.startsWith('options/') || dep.startsWith('popup/'))) {
        throw new Error(`Shared ui/ must not import surface module: ${file} -> ${dep}`);
      }
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const dfs = (node: string, stack: string[]) => {
    if (visiting.has(node)) {
      throw new Error(`Circular import in UI graph: ${[...stack, node].join(' -> ')}`);
    }
    if (visited.has(node)) return;
    visiting.add(node);
    for (const dep of edges.get(node) ?? []) {
      dfs(dep, [...stack, node]);
    }
    visiting.delete(node);
    visited.add(node);
  };
  for (const file of files) {
    dfs(file, []);
  }
}

describe('UI import graph boundaries (src/ui, src/options, src/popup)', () => {
  const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');

  it('ignores comment decoys, normalizes relative specifiers, and rejects invalid graph shapes', () => {
    const probePath = join(srcDir, 'options/ProbePanel.tsx');
    const probeFiles = new Set([
      'options/OptionsApp.tsx',
      'options/main.tsx',
      'options/ProbePanel.tsx',
      'options/sub/index.ts',
      'popup/PopupApp.tsx',
      'ui/client-store.ts',
    ]);

    expect(
      extractRelativeUiDeps(
        probePath,
        "// import './OptionsApp'\n/* import '../popup/PopupApp' */",
        srcDir,
        probeFiles,
      ),
    ).toEqual([]);
    expect(
      extractRelativeUiDeps(probePath, "import '../options/OptionsApp';", srcDir, probeFiles),
    ).toEqual(['options/OptionsApp.tsx']);
    expect(
      extractRelativeUiDeps(probePath, "import './OptionsApp.js';", srcDir, probeFiles),
    ).toEqual(['options/OptionsApp.tsx']);
    expect(extractRelativeUiDeps(probePath, "export * from './sub';", srcDir, probeFiles)).toEqual([
      'options/sub/index.ts',
    ]);

    expect(() =>
      validateUiImportGraph(
        ['options/a.ts', 'options/b.ts'],
        new Map([
          ['options/a.ts', ['options/b.ts']],
          ['options/b.ts', ['options/a.ts']],
        ]),
      ),
    ).toThrow(/Circular import/);

    expect(() =>
      validateUiImportGraph(
        ['options/Panel.tsx', 'options/OptionsApp.tsx'],
        new Map([
          ['options/Panel.tsx', ['options/OptionsApp.tsx']],
          ['options/OptionsApp.tsx', []],
        ]),
      ),
    ).toThrow(/options\/OptionsApp\.tsx/);

    expect(() =>
      validateUiImportGraph(
        ['options/Panel.tsx', 'popup/Row.tsx'],
        new Map([
          ['options/Panel.tsx', ['popup/Row.tsx']],
          ['popup/Row.tsx', []],
        ]),
      ),
    ).toThrow(/Cross-surface import/);

    expect(() =>
      validateUiImportGraph(
        ['ui/shared.ts', 'options/Panel.tsx'],
        new Map([
          ['ui/shared.ts', ['options/Panel.tsx']],
          ['options/Panel.tsx', []],
        ]),
      ),
    ).toThrow(/Shared ui\/ must not import surface module/);

    expect(() =>
      validateUiImportGraph(
        ['popup/Row.tsx', 'popup/PopupApp.tsx'],
        new Map([
          ['popup/Row.tsx', ['popup/PopupApp.tsx']],
          ['popup/PopupApp.tsx', []],
        ]),
      ),
    ).toThrow(/popup\/PopupApp\.tsx/);

    expect(() =>
      validateUiImportGraph(
        ['popup/Row.tsx', 'options/Panel.tsx'],
        new Map([
          ['popup/Row.tsx', ['options/Panel.tsx']],
          ['options/Panel.tsx', []],
        ]),
      ),
    ).toThrow(/Cross-surface import/);

    expect(() =>
      validateUiImportGraph(
        ['ui/shared.ts', 'popup/Row.tsx'],
        new Map([
          ['ui/shared.ts', ['popup/Row.tsx']],
          ['popup/Row.tsx', []],
        ]),
      ),
    ).toThrow(/Shared ui\/ must not import surface module/);
  });

  it('keeps live src/ui, src/options, and src/popup graphs acyclic and properly layered', () => {
    const files = collectUiFiles(srcDir);
    const knownFiles = new Set(files);
    const edges = new Map<string, string[]>();
    for (const file of files) {
      const fullPath = join(srcDir, file);
      const src = readFileSync(fullPath, 'utf8');
      edges.set(file, extractRelativeUiDeps(fullPath, src, srcDir, knownFiles));
    }
    expect(() => validateUiImportGraph(files, edges)).not.toThrow();
  });
});
