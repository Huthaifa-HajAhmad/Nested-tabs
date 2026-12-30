import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChromePlatformAdapter } from '../../src/background/chrome-adapter';
import {
  createWorkspacePersistence,
  type WorkspacePersistenceDriver,
} from '../../src/background/persistence';
import { createWorkspaceController, type ControllerTimers } from '../../src/background/store';
import { parseDiagnosticBuffer } from '../../src/core/diagnostics';
import { assertWorkspaceInvariants } from '../../src/core/invariants';
import {
  IDLE_DISCARD_ALARM_NAME,
  SESSION_BINDINGS_KEY,
  SESSION_DIAGNOSTICS_KEY,
} from '../../src/core/protocol';
import {
  recoverWorkspaceAfterRestart,
  type PersistedWorkspaceSnapshot,
  type StoredRecoverySnapshot,
} from '../../src/core/recovery';
import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  TreeNode,
  WindowTreeSnapshot,
} from '../../src/core/types';
import type { PersistedUndoJournal } from '../../src/core/undo';

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function createDeterministicIdFactory(prefix: string): () => string {
  let seq = 0;
  return () => {
    seq += 1;
    return `${prefix}-${seq}`;
  };
}

interface TimerEntry {
  id: number;
  dueAt: number;
  fn: () => void;
  cancelled: boolean;
}

function createVirtualClock(startMs = 1_800_000_000_000) {
  let currentMs = startMs;
  let nextTimerId = 1;
  const queue: TimerEntry[] = [];

  const timers: ControllerTimers = {
    setTimeout(fn, ms) {
      const entry: TimerEntry = {
        id: nextTimerId++,
        dueAt: currentMs + Math.max(0, ms),
        fn,
        cancelled: false,
      };
      queue.push(entry);
      return () => {
        entry.cancelled = true;
        const idx = queue.indexOf(entry);
        if (idx !== -1) {
          queue.splice(idx, 1);
        }
      };
    },
  };

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      timers.setTimeout(resolve, ms);
    });

  const flushMicrotasks = async (turns = 12): Promise<void> => {
    for (let i = 0; i < turns; i++) {
      await Promise.resolve();
    }
  };

  const popNextReady = (limitMs: number): TimerEntry | null => {
    let bestIdx = -1;
    let bestDue = Number.POSITIVE_INFINITY;
    let bestId = Number.POSITIVE_INFINITY;
    for (let i = 0; i < queue.length; i++) {
      const entry = queue[i]!;
      if (entry.cancelled || entry.dueAt > limitMs) continue;
      if (entry.dueAt < bestDue || (entry.dueAt === bestDue && entry.id < bestId)) {
        bestIdx = i;
        bestDue = entry.dueAt;
        bestId = entry.id;
      }
    }
    if (bestIdx === -1) return null;
    const [picked] = queue.splice(bestIdx, 1);
    return picked ?? null;
  };

  const advanceBy = async (ms: number, maxSteps = 200): Promise<void> => {
    const targetMs = currentMs + Math.max(0, ms);
    let steps = 0;
    while (steps < maxSteps) {
      await flushMicrotasks();
      const next = popNextReady(targetMs);
      if (!next) break;
      currentMs = Math.max(currentMs, next.dueAt);
      steps += 1;
      next.fn();
    }
    if (steps >= maxSteps) {
      throw new Error(`Virtual clock exceeded ${maxSteps} timer firings in advanceBy(${ms})`);
    }
    currentMs = targetMs;
    await flushMicrotasks();
  };

  const drainAll = async (maxSteps = 400): Promise<void> => {
    let steps = 0;
    while (steps < maxSteps) {
      await flushMicrotasks();
      const next = popNextReady(Number.POSITIVE_INFINITY);
      if (!next) break;
      currentMs = Math.max(currentMs, next.dueAt);
      steps += 1;
      next.fn();
    }
    if (steps >= maxSteps) {
      throw new Error(`Virtual clock exceeded ${maxSteps} timer firings in drainAll()`);
    }
    await flushMicrotasks();
  };

  return {
    now: () => currentMs,
    timers,
    sleep,
    advanceBy,
    drainAll,
    flushMicrotasks,
    pendingCount: () => queue.filter((entry) => !entry.cancelled).length,
  };
}

function cloneJson<T>(value: T): T {
  return structuredClone(value);
}

function createMemoryPersistenceDriver() {
  let latest: PersistedWorkspaceSnapshot | null = null;
  const recovery = new Map<string, StoredRecoverySnapshot>();
  let undoJournal: PersistedUndoJournal | null = null;

  const driver: WorkspacePersistenceDriver = {
    async getLatest() {
      return latest ? cloneJson(latest) : null;
    },
    async putLatest(snapshot) {
      latest = cloneJson(snapshot);
    },
    async listRecovery() {
      return Array.from(recovery.values()).map((entry) => cloneJson(entry));
    },
    async getRecoveryById(id) {
      const hit = recovery.get(id);
      return hit ? cloneJson(hit) : null;
    },
    async putRecovery(entry) {
      recovery.set(entry.meta.id, cloneJson(entry));
    },
    async deleteRecovery(id) {
      recovery.delete(id);
    },
    async getUndoJournal() {
      return undoJournal ? cloneJson(undoJournal) : null;
    },
    async putUndoJournal(journal) {
      undoJournal = cloneJson(journal);
    },
  };

  return {
    driver,
    persistence: createWorkspacePersistence(driver),
    snapshot: () => ({
      latest: latest ? cloneJson(latest) : null,
      recovery: Array.from(recovery.values())
        .map((entry) => cloneJson(entry))
        .sort((a, b) => a.meta.id.localeCompare(b.meta.id)),
      undoJournal: undoJournal ? cloneJson(undoJournal) : null,
    }),
  };
}

function createSimulatedChromeEnv(clock: ReturnType<typeof createVirtualClock>) {
  const windows = [
    { id: 1, focused: true },
    { id: 2, focused: false },
  ];
  const tabs: ChromeTabSnapshot[] = [
    {
      id: 101,
      windowId: 1,
      index: 0,
      title: 'Pinned Home',
      url: 'https://pinned.example.test/',
      pinned: true,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    },
    {
      id: 102,
      windowId: 1,
      index: 1,
      title: 'Dev PR #1 nested-tabs',
      url: 'https://github.com/acme/nested-tabs/pull/1',
      pinned: false,
      active: true,
      groupId: 10,
      audible: false,
      muted: false,
      discarded: false,
    },
    {
      id: 103,
      windowId: 1,
      index: 2,
      title: 'Dev Issue #2 nested-tabs',
      url: 'https://github.com/acme/nested-tabs/issues/2',
      pinned: false,
      active: false,
      groupId: 10,
      audible: false,
      muted: false,
      discarded: false,
    },
    {
      id: 104,
      windowId: 1,
      index: 3,
      title: 'Shared Spec',
      url: 'https://shared.example.test/spec',
      pinned: false,
      active: false,
      groupId: 11,
      audible: false,
      muted: false,
      discarded: false,
    },
    {
      id: 105,
      windowId: 1,
      index: 4,
      title: 'Ungrouped Notes',
      url: 'https://notes.example.test/a',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    },
    {
      id: 201,
      windowId: 2,
      index: 0,
      title: 'Docs Index',
      url: 'https://docs.example.test/index',
      pinned: false,
      active: true,
      groupId: 20,
      audible: false,
      muted: false,
      discarded: false,
    },
    {
      id: 202,
      windowId: 2,
      index: 1,
      title: 'Split Pair A',
      url: 'https://split.example.test/a',
      pinned: false,
      active: false,
      groupId: 21,
      audible: false,
      muted: false,
      discarded: false,
      splitViewId: 77,
    },
    {
      id: 203,
      windowId: 2,
      index: 2,
      title: 'Backlog Tab',
      url: 'https://backlog.example.test/item',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    },
  ];
  const groups: ChromeGroupSnapshot[] = [
    { id: 10, windowId: 1, title: 'Dev', color: 'blue', collapsed: false, shared: false },
    { id: 11, windowId: 1, title: 'Shared', color: 'purple', collapsed: false, shared: true },
    { id: 20, windowId: 2, title: 'Docs', color: 'green', collapsed: false, shared: false },
    { id: 21, windowId: 2, title: 'Split', color: 'orange', collapsed: false, shared: false },
  ];

  const local = new Map<string, unknown>();
  const session = new Map<string, unknown>();
  const alarms = new Map<string, number>();
  let nextTabId = 300;
  let nextGroupId = 30;
  let remainingDragLocks = 0;
  let dragLockHits = 0;

  const renumberWindow = (windowId: number) => {
    const winTabs = tabs.filter((t) => t.windowId === windowId).sort((a, b) => a.index - b.index);
    winTabs.forEach((t, idx) => {
      t.index = idx;
    });
  };

  const pruneEmptyGroups = () => {
    for (let i = groups.length - 1; i >= 0; i--) {
      const g = groups[i]!;
      if (!tabs.some((t) => t.groupId === g.id)) {
        groups.splice(i, 1);
      }
    }
  };

  const maybeInjectDragLock = () => {
    if (remainingDragLocks > 0) {
      remainingDragLocks -= 1;
      dragLockHits += 1;
      throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
    }
  };

  const adapter: ChromePlatformAdapter = {
    async getWindows() {
      return windows.map((w) => ({ ...w }));
    },
    async getTabs() {
      return tabs
        .slice()
        .sort((a, b) => (a.windowId !== b.windowId ? a.windowId - b.windowId : a.index - b.index))
        .map((t) => ({ ...t }));
    },
    async getTabGroups() {
      return groups.map((g) => ({ ...g }));
    },
    async getTabGroup(groupId) {
      const hit = groups.find((g) => g.id === groupId);
      return hit ? { ...hit } : null;
    },
    async getLocalStorage(key) {
      return local.has(key) ? cloneJson(local.get(key)) : undefined;
    },
    async setLocalStorage(key, value) {
      local.set(key, cloneJson(value));
    },
    async getSessionStorage(key) {
      return session.has(key) ? cloneJson(session.get(key)) : undefined;
    },
    async setSessionStorage(key, value) {
      session.set(key, cloneJson(value));
    },
    async activateTab(tabId, windowId) {
      maybeInjectDragLock();
      for (const w of windows) w.focused = w.id === windowId;
      for (const t of tabs) {
        if (t.windowId === windowId) t.active = t.id === tabId;
      }
    },
    async toggleMuteTab(tabId) {
      maybeInjectDragLock();
      const t = tabs.find((x) => x.id === tabId);
      if (t) t.muted = !t.muted;
    },
    async closeTab(tabId) {
      maybeInjectDragLock();
      const idx = tabs.findIndex((x) => x.id === tabId);
      if (idx === -1) return;
      const [removed] = tabs.splice(idx, 1);
      if (removed) renumberWindow(removed.windowId);
      pruneEmptyGroups();
    },
    async closeTabs(tabIds) {
      maybeInjectDragLock();
      const idSet = new Set(tabIds);
      const affected = new Set<number>();
      for (let i = tabs.length - 1; i >= 0; i--) {
        if (idSet.has(tabs[i]!.id)) {
          affected.add(tabs[i]!.windowId);
          tabs.splice(i, 1);
        }
      }
      for (const wid of affected) renumberWindow(wid);
      pruneEmptyGroups();
    },
    async moveTab(tabId, index) {
      maybeInjectDragLock();
      const t = tabs.find((x) => x.id === tabId);
      if (!t) return;
      const winTabs = tabs
        .filter((x) => x.windowId === t.windowId)
        .sort((a, b) => a.index - b.index);
      const from = winTabs.findIndex((x) => x.id === tabId);
      if (from === -1) return;
      const [item] = winTabs.splice(from, 1);
      const clamped = Math.max(0, Math.min(index, winTabs.length));
      winTabs.splice(clamped, 0, item!);
      winTabs.forEach((x, idx) => {
        x.index = idx;
      });
    },
    async moveTabsToWindow(tabIds, windowId, index) {
      maybeInjectDragLock();
      const movingSet = new Set(tabIds);
      const affected = new Set<number>([windowId]);
      const moving = tabs
        .filter((t) => movingSet.has(t.id))
        .sort((a, b) => (a.windowId !== b.windowId ? a.windowId - b.windowId : a.index - b.index));
      for (const t of moving) {
        affected.add(t.windowId);
        t.windowId = windowId;
        t.groupId = -1;
        t.active = false;
      }
      const destRest = tabs
        .filter((t) => t.windowId === windowId && !movingSet.has(t.id))
        .sort((a, b) => a.index - b.index);
      const insertAt =
        index === undefined || index < 0 ? destRest.length : Math.min(index, destRest.length);
      destRest.splice(insertAt, 0, ...moving);
      destRest.forEach((x, idx) => {
        x.index = idx;
      });
      for (const wid of affected) renumberWindow(wid);
      pruneEmptyGroups();
    },
    async groupTabs(tabIds, groupId) {
      maybeInjectDragLock();
      const movingSet = new Set(tabIds);
      const firstTab = tabs.find((t) => movingSet.has(t.id));
      const targetWindowId = firstTab?.windowId ?? 1;
      let targetGroupId = groupId;
      if (targetGroupId === undefined) {
        targetGroupId = nextGroupId++;
        groups.push({
          id: targetGroupId,
          windowId: targetWindowId,
          title: '',
          color: 'grey',
          collapsed: false,
          shared: false,
        });
      }
      for (const t of tabs) {
        if (movingSet.has(t.id)) {
          t.groupId = targetGroupId;
        }
      }
      pruneEmptyGroups();
      return targetGroupId;
    },
    async ungroupTabs(tabIds) {
      maybeInjectDragLock();
      const idSet = new Set(tabIds);
      for (const t of tabs) {
        if (idSet.has(t.id)) t.groupId = -1;
      }
      pruneEmptyGroups();
    },
    async createTab(props) {
      maybeInjectDragLock();
      const windowId = props.windowId ?? 1;
      if (props.active) {
        for (const t of tabs) {
          if (t.windowId === windowId) t.active = false;
        }
      }
      const winTabs = tabs.filter((t) => t.windowId === windowId);
      const created: ChromeTabSnapshot = {
        id: nextTabId++,
        windowId,
        index: winTabs.length,
        title: `Tab ${props.url}`,
        url: props.url,
        pinned: false,
        active: Boolean(props.active),
        groupId: -1,
        audible: false,
        muted: false,
        discarded: false,
      };
      tabs.push(created);
      renumberWindow(windowId);
      return { ...created };
    },
    async updateTabGroup(groupId, props) {
      maybeInjectDragLock();
      const g = groups.find((x) => x.id === groupId);
      if (g) g.collapsed = props.collapsed;
    },
    async updateTabGroupMeta(groupId, props) {
      maybeInjectDragLock();
      const g = groups.find((x) => x.id === groupId);
      if (!g) return;
      if (props.title !== undefined) g.title = props.title;
      if (props.color !== undefined) g.color = props.color;
      if (props.collapsed !== undefined) g.collapsed = props.collapsed;
    },
    async discardTab(tabId) {
      maybeInjectDragLock();
      const t = tabs.find((x) => x.id === tabId);
      if (t) t.discarded = true;
    },
    async setPeriodicAlarm(name, periodMinutes) {
      alarms.set(name, periodMinutes);
    },
    async clearAlarm(name) {
      alarms.delete(name);
    },
    now: clock.now,
  };

  return {
    adapter,
    tabs,
    groups,
    local,
    session,
    alarms,
    injectDragLocks(count: number) {
      remainingDragLocks = count;
    },
    getDragLockHits: () => dragLockHits,
    allocateTabId: () => nextTabId++,
    clearSessionForColdRestart() {
      session.clear();
    },
    remapChromeIdsForColdRestart() {
      const tabIdMap = new Map<number, number>();
      const groupIdMap = new Map<number, number>();
      for (const g of groups) {
        const nextId = nextGroupId++;
        groupIdMap.set(g.id, nextId);
        g.id = nextId;
      }
      for (const t of tabs) {
        const nextId = nextTabId++;
        tabIdMap.set(t.id, nextId);
        t.id = nextId;
      }
      for (const t of tabs) {
        if (t.groupId !== -1) {
          t.groupId = groupIdMap.get(t.groupId) ?? -1;
        }
        if (t.openerTabId !== undefined) {
          const mappedOpener = tabIdMap.get(t.openerTabId);
          if (mappedOpener !== undefined) {
            t.openerTabId = mappedOpener;
          } else {
            delete t.openerTabId;
          }
        }
      }
    },
    renumberWindow,
    pruneEmptyGroups,
    snapshotLive: () => ({
      tabs: tabs
        .slice()
        .sort((a, b) => (a.windowId !== b.windowId ? a.windowId - b.windowId : a.index - b.index))
        .map((t) => ({ ...t })),
      groups: groups
        .slice()
        .sort((a, b) => a.id - b.id)
        .map((g) => ({ ...g })),
      local: Object.fromEntries(Array.from(local.entries()).sort(([a], [b]) => a.localeCompare(b))),
      sessionDiagnostics: cloneJson(session.get(SESSION_DIAGNOSTICS_KEY) ?? null),
    }),
  };
}

function collectNodes(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const node of nodes) {
    out.push(node);
    collectNodes(node.children, out);
  }
  return out;
}

function findProtectedState(windows: WindowTreeSnapshot[], tabs: ChromeTabSnapshot[]) {
  const pinned = tabs.find((t) => t.url === 'https://pinned.example.test/');
  const split = tabs.find((t) => t.url === 'https://split.example.test/a');
  const shared = windows.flatMap((w) => w.groups).find((g) => g.shared);
  return {
    pinnedWindowId: pinned?.windowId,
    pinnedFlag: pinned?.pinned,
    splitViewId: split?.splitViewId,
    splitWindowId: split?.windowId,
    sharedTitle: shared?.title,
    sharedTabCount: shared
      ? collectNodes(shared.children).filter((n) => n.kind === 'tab').length
      : 0,
  };
}

function isLiveBindingMap(raw: unknown): raw is {
  tabToNodeId: Record<string, string>;
  groupToNodeId: Record<string, string>;
} {
  if (!raw || typeof raw !== 'object') return false;
  return 'tabToNodeId' in raw && 'groupToNodeId' in raw;
}

function assertControllerInvariants(
  controller: ReturnType<typeof createWorkspaceController>,
  env: ReturnType<typeof createSimulatedChromeEnv>,
  baselineProtected: ReturnType<typeof findProtectedState>,
) {
  const state = controller.getState();
  const rawBindings = env.session.get(SESSION_BINDINGS_KEY);
  const bindings = isLiveBindingMap(rawBindings)
    ? rawBindings
    : { tabToNodeId: {}, groupToNodeId: {} };
  assertWorkspaceInvariants(state, bindings, { tabs: env.tabs, groups: env.groups });
  expect(findProtectedState(state.windows, env.tabs)).toEqual(baselineProtected);
}

describe('deterministic SW simulation & injectable runtime dependencies (Phase 3C.1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('recoverWorkspaceAfterRestart produces identical IDs with zero crypto.randomUUID or Date.now calls when createId is injected', () => {
    const uuidSpy = vi.spyOn(globalThis.crypto, 'randomUUID');
    const nowSpy = vi.spyOn(Date, 'now');

    const persisted: PersistedWorkspaceSnapshot = {
      version: 1,
      savedAt: 1_700_000_000_000,
      collapsedNodeIds: [],
      windows: [
        {
          pinnedUrls: ['https://persisted-pin.example.test/'],
          groups: [
            {
              nodeId: 'pg-1',
              title: 'Alpha',
              color: 'blue',
              collapsed: false,
              shared: false,
              children: [
                {
                  nodeId: 'pf-1',
                  kind: 'folder',
                  title: 'Specs',
                  collapsed: false,
                  children: [
                    {
                      nodeId: 'pt-1',
                      kind: 'tab',
                      normalizedUrl: 'https://alpha.example.test/spec',
                      rawUrl: 'https://alpha.example.test/spec',
                      title: 'Spec',
                      collapsed: false,
                      children: [],
                    },
                  ],
                },
              ],
            },
          ],
          ungrouped: [
            {
              nodeId: 'pt-2',
              kind: 'tab',
              normalizedUrl: 'https://ungrouped.example.test/1',
              rawUrl: 'https://ungrouped.example.test/1',
              title: 'U1',
              collapsed: false,
              children: [],
            },
          ],
        },
      ],
    };

    const liveWindows = [
      {
        windowId: 10,
        focused: true,
        groups: [
          {
            id: 1,
            windowId: 10,
            title: 'Alpha',
            color: 'blue' as const,
            collapsed: false,
            shared: false,
          },
          {
            id: 2,
            windowId: 10,
            title: 'NewGroup',
            color: 'green' as const,
            collapsed: false,
            shared: false,
          },
        ],
        tabs: [
          {
            id: 1,
            windowId: 10,
            index: 0,
            title: 'Pinned',
            url: 'https://persisted-pin.example.test/',
            pinned: true,
            active: false,
            groupId: -1,
            audible: false,
            muted: false,
            discarded: false,
          },
          {
            id: 2,
            windowId: 10,
            index: 1,
            title: 'Spec',
            url: 'https://alpha.example.test/spec',
            pinned: false,
            active: true,
            groupId: 1,
            audible: false,
            muted: false,
            discarded: false,
          },
          {
            id: 3,
            windowId: 10,
            index: 2,
            title: 'Brand New Grouped',
            url: 'https://new-group.example.test/a',
            pinned: false,
            active: false,
            groupId: 2,
            audible: false,
            muted: false,
            discarded: false,
          },
          {
            id: 4,
            windowId: 10,
            index: 3,
            title: 'U1',
            url: 'https://ungrouped.example.test/1',
            pinned: false,
            active: false,
            groupId: -1,
            audible: false,
            muted: false,
            discarded: false,
          },
          {
            id: 5,
            windowId: 10,
            index: 4,
            title: 'Brand New Ungrouped',
            url: 'https://ungrouped.example.test/new',
            pinned: false,
            active: false,
            groupId: -1,
            audible: false,
            muted: false,
            discarded: false,
          },
        ],
      },
      {
        windowId: 20,
        focused: false,
        groups: [],
        tabs: [
          {
            id: 6,
            windowId: 20,
            index: 0,
            title: 'Unmatched Window Tab',
            url: 'https://other-window.example.test/',
            pinned: false,
            active: true,
            groupId: -1,
            audible: false,
            muted: false,
            discarded: false,
          },
        ],
      },
    ];

    const runA = recoverWorkspaceAfterRestart({
      persisted,
      liveWindows,
      createId: createDeterministicIdFactory('rec'),
    });
    const runB = recoverWorkspaceAfterRestart({
      persisted,
      liveWindows,
      createId: createDeterministicIdFactory('rec'),
    });

    expect(runA).toEqual(runB);
    expect(uuidSpy).not.toHaveBeenCalled();
    expect(nowSpy).not.toHaveBeenCalled();
  });

  it('never invokes global setTimeout, crypto.randomUUID, or Date.now when createId, timers, and retryOptions are injected', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const uuidSpy = vi.spyOn(globalThis.crypto, 'randomUUID');
    const nowSpy = vi.spyOn(Date, 'now');

    const clock = createVirtualClock();
    const env = createSimulatedChromeEnv(clock);
    const store = createMemoryPersistenceDriver();
    const controller = createWorkspaceController(env.adapter, {
      coalesceMs: 25,
      maxCoalesceMs: 75,
      durableSaveDebounceMs: 40,
      autoSettleMsOverride: 30,
      persistence: store.persistence,
      createId: createDeterministicIdFactory('sim'),
      timers: clock.timers,
      retryOptions: { delaysMs: [15, 30, 60], sleep: clock.sleep },
    });

    await controller.hydrate();
    const devGroup = controller.getState().windows[0]!.groups.find((g) => g.title === 'Dev')!;

    const folderRes = await controller.executeCommand({
      type: 'createFolder',
      windowId: 1,
      parentId: devGroup.nodeId,
      title: 'Specs',
    });
    expect(folderRes.ok).toBe(true);
    const createdFolder = controller
      .getState()
      .windows[0]!.groups.find((g) => g.title === 'Dev')!
      .children.find((n) => n.kind === 'folder' && n.title === 'Specs')!;

    await controller.executeCommand({
      type: 'renameFolder',
      nodeId: createdFolder.nodeId,
      title: 'Architecture',
    });

    // Inject transient drag-lock failure on mute toggle -> succeeds on retry via virtual clock
    env.injectDragLocks(1);
    const mutePromise = controller.executeCommand({ type: 'toggleMuteTab', tabId: 102 });
    await clock.advanceBy(20);
    const muteRes = await mutePromise;
    expect(muteRes.ok).toBe(true);
    expect(env.getDragLockHits()).toBe(1);

    await controller.executeCommand({ type: 'undo' });
    await controller.executeCommand({ type: 'redo' });
    await controller.executeCommand({ type: 'createManualSnapshot', label: 'Checkpoint' });
    await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'example.org/*',
      groupTitle: 'Ref',
      color: 'cyan',
    });

    // Exhaust retry budget -> DRAG_LOCK_TIMEOUT via virtual clock
    env.injectDragLocks(5);
    const failPromise = controller.executeCommand({ type: 'toggleMuteTab', tabId: 103 });
    await clock.advanceBy(200);
    const failRes = await failPromise;
    expect(failRes.ok).toBe(false);
    if (!failRes.ok) {
      expect(failRes.error.code).toBe('DRAG_LOCK_TIMEOUT');
    }

    // Exercise Smart Auto settle timer + coalesce debounce + durable save debounce
    await controller.executeCommand({
      type: 'updatePreferences',
      patch: { grouping: { mode: 'auto', autoThreshold: 55, minMargin: 20, suggestThreshold: 30 } },
    });
    env.tabs.push({
      id: env.allocateTabId(),
      windowId: 1,
      index: env.tabs.filter((t) => t.windowId === 1).length,
      title: 'Dev Issue #99 nested-tabs',
      url: 'https://github.com/acme/nested-tabs/issues/99',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    });
    controller.handleExternalEvent({ type: 'tabs.created' });
    await clock.advanceBy(120);
    await clock.drainAll();

    expect(env.session.get(SESSION_DIAGNOSTICS_KEY)).toBeDefined();
    expect(store.snapshot().latest).not.toBeNull();
    expect(store.snapshot().recovery.length).toBeGreaterThanOrEqual(1);
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(uuidSpy).not.toHaveBeenCalled();
    expect(nowSpy).not.toHaveBeenCalled();
  });

  it('allocateNodeId avoids duplicate IDs even when createId collides with both base and base-<size>', async () => {
    const clock = createVirtualClock();
    const env = createSimulatedChromeEnv(clock);
    env.tabs.splice(
      0,
      env.tabs.length,
      {
        id: 1,
        windowId: 1,
        index: 0,
        title: 'First',
        url: 'https://first.example.test/',
        pinned: false,
        active: true,
        groupId: -1,
        audible: false,
        muted: false,
        discarded: false,
      },
      {
        id: 2,
        windowId: 1,
        index: 1,
        title: 'Second',
        url: 'https://second.example.test/',
        pinned: false,
        active: false,
        groupId: -1,
        audible: false,
        muted: false,
        discarded: false,
      },
    );
    env.groups.splice(0, env.groups.length);
    const store = createMemoryPersistenceDriver();
    await store.persistence.saveRecoverySnapshot({
      meta: {
        id: 'snap-collide',
        createdAt: clock.now(),
        reason: 'manual',
        label: 'Collide',
        windowCount: 1,
        folderCount: 0,
        tabCount: 1,
      },
      snapshot: {
        version: 1,
        savedAt: clock.now(),
        collapsedNodeIds: [],
        windows: [
          {
            pinnedUrls: [],
            groups: [],
            ungrouped: [
              {
                nodeId: 'dup',
                kind: 'tab',
                normalizedUrl: 'https://restored.example.test/',
                rawUrl: 'https://restored.example.test/',
                title: 'Restored',
                collapsed: false,
                children: [],
              },
            ],
          },
        ],
      },
    });

    env.adapter.createWindow = async () => {
      const placeholder = await env.adapter.createTab!({ windowId: 2, url: 'about:blank' });
      return { windowId: 2, placeholderTabId: placeholder.id };
    };

    const idSeq = ['dup', 'dup-2'];
    let idx = 0;
    const controller = createWorkspaceController(env.adapter, {
      persistence: store.persistence,
      createId: () => idSeq[idx++] ?? 'dup',
      timers: clock.timers,
      retryOptions: { delaysMs: [10], sleep: clock.sleep },
    });

    await controller.hydrate();
    const restoreRes = await controller.executeCommand({
      type: 'restoreRecoverySnapshot',
      snapshotId: 'snap-collide',
    });
    expect(restoreRes.ok).toBe(true);
    await clock.drainAll();

    const liveNodeIds = controller
      .getState()
      .windows.flatMap((win) => win.ungrouped.map((node) => node.nodeId));
    expect(liveNodeIds).toHaveLength(3);
    expect(new Set(liveNodeIds).size).toBe(3);
    const rawBindings = env.session.get(SESSION_BINDINGS_KEY);
    assertWorkspaceInvariants(
      controller.getState(),
      isLiveBindingMap(rawBindings) ? rawBindings : { tabToNodeId: {}, groupToNodeId: {} },
      { tabs: env.tabs, groups: env.groups },
    );
  });

  it('replays 5 seeded multi-window SW scenarios bit-for-bit identically while preserving all invariants', async () => {
    const allSeenDiagKinds = new Set<string>();
    const runSeed = async (seed: number) => {
      const rng = createSeededRng(seed);
      const clock = createVirtualClock(1_800_000_000_000 + seed * 10_000);
      const env = createSimulatedChromeEnv(clock);
      const store = createMemoryPersistenceDriver();
      const createId = createDeterministicIdFactory(`s${seed}`);
      const makeController = () =>
        createWorkspaceController(env.adapter, {
          coalesceMs: 20,
          maxCoalesceMs: 60,
          durableSaveDebounceMs: 35,
          autoSettleMsOverride: 25,
          persistence: store.persistence,
          createId,
          timers: clock.timers,
          retryOptions: { delaysMs: [10, 20], sleep: clock.sleep },
        });

      let controller = makeController();
      await controller.hydrate();
      await controller.executeCommand({
        type: 'updatePreferences',
        patch: {
          grouping: { mode: 'auto', autoThreshold: 55, minMargin: 20, suggestThreshold: 30 },
          lifecycle: { idleDiscardEnabled: true, idleDiscardMinutes: 15 },
        },
      });
      await clock.drainAll();
      const baselineProtected = findProtectedState(controller.getState().windows, env.tabs);
      assertControllerInvariants(controller, env, baselineProtected);

      for (let step = 0; step < 30; step++) {
        const state = controller.getState();
        const roll = rng();

        if (roll < 0.14) {
          const win = state.windows[Math.floor(rng() * state.windows.length)]!;
          const mutableGroups = win.groups.filter((g) => !g.shared);
          const parentId =
            mutableGroups.length > 0 && rng() < 0.7
              ? mutableGroups[Math.floor(rng() * mutableGroups.length)]!.nodeId
              : null;
          await controller.executeCommand({
            type: 'createFolder',
            windowId: win.windowId,
            parentId,
            title: `F-${step}`,
          });
        } else if (roll < 0.24) {
          const folders = state.windows
            .flatMap((w) => [
              ...w.groups.filter((g) => !g.shared).flatMap((g) => collectNodes(g.children)),
              ...collectNodes(w.ungrouped),
            ])
            .filter((n) => n.kind === 'folder');
          if (folders.length > 0) {
            const target = folders[Math.floor(rng() * folders.length)]!;
            if (rng() < 0.6) {
              await controller.executeCommand({
                type: 'renameFolder',
                nodeId: target.nodeId,
                title: `R-${step}`,
              });
            } else {
              await controller.executeCommand({
                type: 'deleteFolder',
                nodeId: target.nodeId,
              });
            }
          }
        } else if (roll < 0.36) {
          const win = state.windows[Math.floor(rng() * state.windows.length)]!;
          const mutableGroups = win.groups.filter(
            (g) =>
              !g.shared &&
              !collectNodes(g.children).some(
                (n) => n.kind === 'tab' && n.splitViewId !== undefined,
              ),
          );
          const candidates = mutableGroups
            .flatMap((g) => collectNodes(g.children))
            .filter((n) => n.kind === 'tab' && n.splitViewId === undefined);
          const ungroupedTabs = win.ungrouped.filter(
            (n) => n.kind === 'tab' && n.splitViewId === undefined,
          );
          const moving = [...candidates, ...ungroupedTabs];
          if (moving.length > 0) {
            const chosen = moving[Math.floor(rng() * moving.length)]!;
            if (rng() < 0.5 && mutableGroups.length > 0) {
              const destGroup = mutableGroups[Math.floor(rng() * mutableGroups.length)]!;
              await controller.executeCommand({
                type: 'moveNodeToParent',
                nodeId: chosen.nodeId,
                targetParentId: destGroup.nodeId,
              });
            } else {
              const otherWin = state.windows.find((w) => w.windowId !== win.windowId);
              if (otherWin) {
                await controller.executeCommand({
                  type: 'moveNodeAcrossWindows',
                  nodeId: chosen.nodeId,
                  targetWindowId: otherWin.windowId,
                  targetParentId: null,
                });
              }
            }
          }
        } else if (roll < 0.48) {
          const allGroups = state.windows.flatMap((w) => w.groups);
          if (allGroups.length > 0) {
            const g = allGroups[Math.floor(rng() * allGroups.length)]!;
            await controller.executeCommand({
              type: 'toggleChromeGroupCollapse',
              groupId: g.chromeGroupId,
              collapsed: !g.collapsed,
            });
          }
          await controller.executeCommand({
            type: rng() < 0.5 ? 'undo' : 'redo',
          });
        } else if (roll < 0.56) {
          if (rng() < 0.5) {
            await controller.executeCommand({
              type: 'createManualSnapshot',
              label: `Snap-${step}`,
            });
          } else {
            await controller.executeCommand({
              type: 'addGroupingRule',
              pattern: `svc-${step}.example.test/*`,
              groupTitle: 'Docs',
              color: 'green',
            });
          }
        } else if (roll < 0.68) {
          const newId = env.allocateTabId();
          const isSmartAutoCandidate = step % 2 === 0;
          const winId = isSmartAutoCandidate ? 1 : rng() < 0.5 ? 1 : 2;
          const url = isSmartAutoCandidate
            ? `https://github.com/acme/nested-tabs/issues/${step}`
            : `https://dynamic.example.test/${seed}/${step}`;
          env.tabs.push({
            id: newId,
            windowId: winId,
            index: env.tabs.filter((t) => t.windowId === winId).length,
            title: isSmartAutoCandidate ? `Dev Issue ${step} nested-tabs` : `Dynamic ${step}`,
            url,
            pinned: false,
            active: false,
            groupId: -1,
            audible: false,
            muted: false,
            discarded: false,
          });
          env.renumberWindow(winId);
          if (!isSmartAutoCandidate) {
            const sourceTabId =
              env.tabs.find(
                (t) => t.groupId !== -1 && !env.groups.find((g) => g.id === t.groupId)?.shared,
              )?.id ?? env.tabs[0]!.id;
            controller.handleExternalEvent({
              type: 'navigation.createdTarget',
              sourceTabId,
              tabId: newId,
            });
          }
          controller.handleExternalEvent({ type: 'tabs.created' });
          controller.handleExternalEvent({
            type: 'navigation.committed',
            tabId: newId,
            url,
          });
          await clock.advanceBy(40);
        } else if (roll < 0.76) {
          const removable = env.tabs.filter(
            (t) =>
              !t.pinned &&
              t.splitViewId === undefined &&
              t.url.startsWith('https://dynamic.example.test/'),
          );
          if (removable.length > 0) {
            const picked = removable[Math.floor(rng() * removable.length)]!;
            if (rng() < 0.5) {
              const removedTabId = picked.id;
              const replacementId = env.allocateTabId();
              picked.id = replacementId;
              controller.handleExternalEvent({
                type: 'tabs.replaced',
                addedTabId: replacementId,
                removedTabId,
              });
            } else {
              const idx = env.tabs.findIndex((t) => t.id === picked.id);
              if (idx !== -1) {
                env.tabs.splice(idx, 1);
                env.renumberWindow(picked.windowId);
                env.pruneEmptyGroups();
              }
              controller.handleExternalEvent({ type: 'tabs.removed' });
            }
          }
          await clock.advanceBy(30);
        } else if (roll < 0.84) {
          env.injectDragLocks(1);
          const pending = controller.executeCommand({
            type: 'toggleMuteTab',
            tabId: env.tabs[1]!.id,
          });
          await clock.advanceBy(40);
          expect((await pending).ok).toBe(true);
        } else if (roll < 0.9) {
          await clock.advanceBy(16 * 60_000);
          controller.handleExternalEvent({ type: 'alarm.fired', name: IDLE_DISCARD_ALARM_NAME });
          await clock.advanceBy(25);
        } else if (roll < 0.95) {
          await clock.drainAll();
          controller = makeController();
          await controller.hydrate();
        } else {
          await clock.drainAll();
          env.clearSessionForColdRestart();
          env.remapChromeIdsForColdRestart();
          controller = makeController();
          await controller.hydrate();
        }

        await clock.drainAll();
        await controller.flushPendingReconcile();
        await clock.drainAll();
        for (const rec of parseDiagnosticBuffer(env.session.get(SESSION_DIAGNOSTICS_KEY))) {
          allSeenDiagKinds.add(rec.kind);
        }
        assertControllerInvariants(controller, env, baselineProtected);
      }

      return {
        state: controller.getState(),
        live: env.snapshotLive(),
        persistence: store.snapshot(),
      };
    };

    for (const seed of [101, 202, 303, 404, 505]) {
      const runA = await runSeed(seed);
      const runB = await runSeed(seed);
      expect(runA, `Seed ${seed} must replay identically`).toEqual(runB);
    }
    expect(allSeenDiagKinds.has('sw.smart_auto')).toBe(true);
    expect(allSeenDiagKinds.has('sw.alarm')).toBe(true);
  });
});
