// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import type { ChromePlatformAdapter } from '../../src/background/chrome-adapter';
import { canMutateChromeGroup, runChromeTabOpWithRetry } from '../../src/background/chrome-retry';
import { createHydrationEventBuffer } from '../../src/background/event-buffer';
import { createWorkspaceController } from '../../src/background/store';
import { SESSION_BINDINGS_KEY, SESSION_DIAGNOSTICS_KEY } from '../../src/core/protocol';
import type { ChromeTabSnapshot } from '../../src/core/types';

describe('createHydrationEventBuffer', () => {
  it('buffers events in FIFO order until markReady, then dispatches immediately', () => {
    const received: string[] = [];
    const buffer = createHydrationEventBuffer<string>((ev) => received.push(ev));

    expect(buffer.isReady()).toBe(false);
    buffer.push('e1');
    buffer.push('e2');
    buffer.push('e3');
    expect(received).toEqual([]);
    expect(buffer.pendingCount()).toBe(3);

    buffer.markReady();
    expect(buffer.isReady()).toBe(true);
    expect(buffer.pendingCount()).toBe(0);
    expect(received).toEqual(['e1', 'e2', 'e3']);

    buffer.push('e4');
    expect(received).toEqual(['e1', 'e2', 'e3', 'e4']);
  });
});

describe('runChromeTabOpWithRetry', () => {
  it('retries transient drag-lock errors with bounded backoff and succeeds once cleared', async () => {
    const delays: number[] = [];
    let attempt = 0;
    const result = await runChromeTabOpWithRetry(
      async () => {
        attempt++;
        if (attempt < 3) {
          throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
        }
        return 'moved';
      },
      {
        delaysMs: [150, 300, 600, 1200],
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(result).toEqual({ ok: true, value: 'moved' });
    expect(attempt).toBe(3);
    expect(delays).toEqual([150, 300]);
  });

  it('stops after max retries and returns DRAG_LOCK_TIMEOUT instead of looping forever', async () => {
    const sleeps: number[] = [];
    const op = vi.fn(async () => {
      throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
    });

    const result = await runChromeTabOpWithRetry(op, {
      delaysMs: [150, 300, 600, 1200],
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(op).toHaveBeenCalledTimes(5); // initial + 4 bounded retries
    expect(sleeps).toEqual([150, 300, 600, 1200]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('DRAG_LOCK_TIMEOUT');
      expect(result.attempts).toBe(5);
    }
  });

  it('fails fast without retrying on non-transient Chrome errors', async () => {
    const sleep = vi.fn(async () => {});
    const op = vi.fn(async () => {
      throw new Error('No tab with id: 9999.');
    });

    const result = await runChromeTabOpWithRetry(op, {
      delaysMs: [150, 300, 600, 1200],
      sleep,
    });

    expect(op).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      code: 'CHROME_ERROR',
      message: 'No tab with id: 9999.',
      attempts: 1,
    });
  });
});

describe('canMutateChromeGroup', () => {
  it('blocks mutations on shared tab groups and allows regular groups', () => {
    expect(canMutateChromeGroup({ shared: true })).toBe(false);
    expect(canMutateChromeGroup({ shared: false })).toBe(true);
    expect(canMutateChromeGroup({})).toBe(true);
  });
});

function createMinimalControllerFixture(tabId: number, title: string) {
  const local = new Map<string, unknown>();
  const session = new Map<string, unknown>();
  const tabs: ChromeTabSnapshot[] = [
    {
      id: tabId,
      windowId: 1,
      index: 0,
      title,
      url: `https://example.test/${tabId}`,
      pinned: false,
      active: true,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    },
  ];
  let nowMs = 1_800_000_000_000;
  const scheduled: Array<{ fn: () => void; cancelled: boolean }> = [];
  const adapter: ChromePlatformAdapter = {
    async getWindows() {
      return [{ id: 1, focused: true }];
    },
    async getTabs() {
      return tabs.map((t) => ({ ...t }));
    },
    async getTabGroups() {
      return [];
    },
    async getLocalStorage(key) {
      return local.get(key);
    },
    async setLocalStorage(key, value) {
      local.set(key, value);
    },
    async getSessionStorage(key) {
      return session.get(key);
    },
    async setSessionStorage(key, value) {
      session.set(key, value);
    },
    async activateTab() {},
    async toggleMuteTab() {},
    async closeTab() {},
    async updateTabGroup() {},
    now: () => nowMs++,
  };
  return {
    adapter,
    local,
    session,
    scheduled,
    timers: {
      setTimeout(fn: () => void) {
        const entry = { fn, cancelled: false };
        scheduled.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
    },
  };
}

describe('controller isolation, queue recovery, and module graph', () => {
  it('keeps two concurrent createWorkspaceController instances completely isolated', async () => {
    const fA = createMinimalControllerFixture(1, 'Alpha');
    const fB = createMinimalControllerFixture(2, 'Beta');
    let seqA = 0;
    let seqB = 0;
    const cA = createWorkspaceController(fA.adapter, {
      createId: () => `a-${++seqA}`,
      timers: fA.timers,
      retryOptions: { delaysMs: [1], sleep: async () => {} },
    });
    const cB = createWorkspaceController(fB.adapter, {
      createId: () => `b-${++seqB}`,
      timers: fB.timers,
      retryOptions: { delaysMs: [1], sleep: async () => {} },
    });

    await Promise.all([cA.hydrate(), cB.hydrate()]);
    await cA.executeCommand({ type: 'createFolder', windowId: 1, parentId: null, title: 'Only A' });
    cA.handleExternalEvent({ type: 'tabs.created' });

    expect(cA.getState().windows[0]!.ungrouped.some((n) => n.kind === 'folder')).toBe(true);
    expect(cB.getState().windows[0]!.ungrouped.some((n) => n.kind === 'folder')).toBe(false);
    expect(fA.session.get(SESSION_BINDINGS_KEY)).not.toEqual(fB.session.get(SESSION_BINDINGS_KEY));
    expect(fA.scheduled.length).toBeGreaterThan(0);
    expect(fB.scheduled).toHaveLength(0);
    await Promise.resolve();
    expect(fA.session.get(SESSION_DIAGNOSTICS_KEY)).not.toEqual(
      fB.session.get(SESSION_DIAGNOSTICS_KEY),
    );
  });

  it('recovers mutation queue cleanly after a thrown adapter error without wedging subsequent commands', async () => {
    const fix = createMinimalControllerFixture(10, 'Tab');
    let failGetTabs = false;
    const origGetTabs = fix.adapter.getTabs.bind(fix.adapter);
    fix.adapter.getTabs = async () => {
      if (failGetTabs) {
        throw new Error('TABS_QUERY_BOOM');
      }
      return origGetTabs();
    };
    const controller = createWorkspaceController(fix.adapter, {
      createId: (() => {
        let i = 0;
        return () => `q-${++i}`;
      })(),
      timers: fix.timers,
      retryOptions: { delaysMs: [1], sleep: async () => {} },
    });

    await controller.hydrate();
    failGetTabs = true;
    await expect(controller.executeCommand({ type: 'resync' })).rejects.toThrow('TABS_QUERY_BOOM');

    failGetTabs = false;
    const okFolder = await controller.executeCommand({
      type: 'createFolder',
      windowId: 1,
      parentId: null,
      title: 'Recovered',
    });
    expect(okFolder.ok).toBe(true);
    const okResync = await controller.executeCommand({ type: 'resync' });
    expect(okResync.ok).toBe(true);
  });

  it('keeps src/background/ imports strictly acyclic with no internal imports back to ./store', () => {
    const bgDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/background');
    const toPosix = (p: string): string => p.replaceAll('\\', '/');
    const collectBgFiles = (dir: string): string[] => {
      const found: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const entryPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          found.push(...collectBgFiles(entryPath));
        } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
          found.push(toPosix(relative(bgDir, entryPath)));
        }
      }
      return found;
    };
    const extractRelativeBgDeps = (
      fullPath: string,
      src: string,
      fileSet: ReadonlySet<string>,
    ): string[] => {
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
        candidates.push(
          `${base}.ts`,
          `${base}.tsx`,
          join(base, 'index.ts'),
          join(base, 'index.tsx'),
        );
        for (const candidate of candidates) {
          const rel = relative(bgDir, candidate);
          if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
          const posixRel = toPosix(rel);
          if (fileSet.has(posixRel)) {
            deps.add(posixRel);
            break;
          }
        }
      }
      return [...deps];
    };

    const files = collectBgFiles(bgDir);
    const knownFiles = new Set(files);
    const probePath = join(bgDir, 'tree-commands.ts');
    const probeFiles = new Set([...knownFiles, 'sub/index.ts']);
    expect(
      extractRelativeBgDeps(
        probePath,
        "// copied from './store'\n/* import '../background/store' */",
        probeFiles,
      ),
    ).toEqual([]);
    expect(extractRelativeBgDeps(probePath, "import '../background/store';", probeFiles)).toEqual([
      'store.ts',
    ]);
    expect(extractRelativeBgDeps(probePath, "import './store.js';", probeFiles)).toEqual([
      'store.ts',
    ]);
    expect(extractRelativeBgDeps(probePath, "export { x } from './store';", probeFiles)).toEqual([
      'store.ts',
    ]);
    expect(extractRelativeBgDeps(probePath, "import './sub';", probeFiles)).toEqual([
      'sub/index.ts',
    ]);

    const edges = new Map<string, string[]>();
    for (const file of files) {
      const fullPath = join(bgDir, file);
      const src = readFileSync(fullPath, 'utf8');
      const deps = extractRelativeBgDeps(fullPath, src, knownFiles);
      edges.set(file, deps);
      if (file !== 'index.ts' && file !== 'bootstrap.ts') {
        expect(deps, `${file} must not import ./store`).not.toContain('store.ts');
      }
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const dfs = (node: string, stack: string[]) => {
      if (visiting.has(node)) {
        throw new Error(`Circular import in src/background/: ${[...stack, node].join(' -> ')}`);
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
  });
});
