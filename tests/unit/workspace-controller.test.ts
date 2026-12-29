import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChromePlatformAdapter, ChromePortLike } from '../../src/background/chrome-adapter';
import { createWorkspaceController, hasRelevantTabUpdate } from '../../src/background/store';
import { createWorkspacePersistence, type WorkspacePersistenceDriver } from '../../src/background/persistence';
import {
  IDLE_DISCARD_ALARM_NAME,
  LOCAL_AFFINITY_KEY,
  LOCAL_PREFERENCES_KEY,
  LOCAL_RULES_KEY,
  SESSION_BINDINGS_KEY,
  SESSION_DIAGNOSTICS_KEY,
  SESSION_DISMISSED_SUGGESTIONS_KEY,
  SESSION_MANUAL_LOCKS_KEY,
  SESSION_SUMMARY_KEY,
  SESSION_TAB_ACTIVITY_KEY,
  type ServerMessage,
} from '../../src/core/protocol';
import type { PersistedWorkspaceSnapshot, StoredRecoverySnapshot } from '../../src/core/recovery';
import type { ChromeGroupSnapshot, ChromeTabSnapshot } from '../../src/core/types';

function createFakeAdapter(init?: {
  tabs?: ChromeTabSnapshot[];
  groups?: ChromeGroupSnapshot[];
  local?: Record<string, unknown>;
  session?: Record<string, unknown>;
}) {
  const local = new Map<string, unknown>(Object.entries(init?.local ?? {}));
  const session = new Map<string, unknown>(Object.entries(init?.session ?? {}));
  const tabs: ChromeTabSnapshot[] = (init?.tabs ?? []).map((t) => ({ ...t }));
  const groups: ChromeGroupSnapshot[] = (init?.groups ?? []).map((g) => ({ ...g }));
  const activated: Array<{ tabId: number; windowId: number }> = [];
  const muted: number[] = [];
  const closed: number[] = [];
  const updatedGroups: Array<{ groupId: number; collapsed: boolean }> = [];
  let nowMs = 1700000000000;

  const adapter: ChromePlatformAdapter = {
    getWindows: async () => [{ id: 1, focused: true }],
    getTabs: async () => tabs.map((t) => ({ ...t })),
    getTabGroups: async () => groups.map((g) => ({ ...g })),
    getLocalStorage: async (k) => local.get(k),
    setLocalStorage: async (k, val) => {
      local.set(k, val);
    },
    getSessionStorage: async (k) => session.get(k),
    setSessionStorage: async (k, val) => {
      session.set(k, val);
    },
    activateTab: async (tabId, windowId) => {
      activated.push({ tabId, windowId });
    },
    toggleMuteTab: async (tabId) => {
      muted.push(tabId);
      const t = tabs.find((x) => x.id === tabId);
      if (t) t.muted = !t.muted;
    },
    closeTab: async (tabId) => {
      closed.push(tabId);
      const idx = tabs.findIndex((x) => x.id === tabId);
      if (idx >= 0) tabs.splice(idx, 1);
    },
    updateTabGroup: async (groupId, props) => {
      updatedGroups.push({ groupId, collapsed: props.collapsed });
      const g = groups.find((x) => x.id === groupId);
      if (g) g.collapsed = props.collapsed;
    },
    now: () => ++nowMs,
  };

  return { adapter, local, session, tabs, groups, activated, muted, closed, updatedGroups };
}

function createFakePort() {
  const sent: ServerMessage[] = [];
  const messageListeners: Array<(msg: unknown) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  let disconnected = false;

  const port: ChromePortLike = {
    name: 'nested-tabs-ui',
    postMessage(msg) {
      if (disconnected) throw new Error('Attempting to use a disconnected port object');
      sent.push(msg);
    },
    onMessage: {
      addListener(fn) {
        messageListeners.push(fn);
      },
    },
    onDisconnect: {
      addListener(fn) {
        disconnectListeners.push(fn);
      },
    },
  };

  return {
    port,
    sent,
    emitMessage(msg: unknown) {
      messageListeners.forEach((fn) => fn(msg));
    },
    disconnect() {
      disconnected = true;
      disconnectListeners.forEach((fn) => fn());
    },
  };
}

describe('hasRelevantTabUpdate', () => {
  it('ignores irrelevant changeInfo properties', () => {
    expect(hasRelevantTabUpdate({ autoDiscardable: false })).toBe(false);
    expect(hasRelevantTabUpdate({})).toBe(false);
  });

  it('accepts meaningful tab updates', () => {
    expect(hasRelevantTabUpdate({ title: 'Renamed' })).toBe(true);
    expect(hasRelevantTabUpdate({ url: 'https://new.example' })).toBe(true);
    expect(hasRelevantTabUpdate({ groupId: 3 })).toBe(true);
    expect(hasRelevantTabUpdate({ mutedInfo: { muted: true } })).toBe(true);
  });
});

describe('WorkspaceController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('hydrates preferences, bindings, and Chrome state into revision 1 and writes session summary', async () => {
    const fake = createFakeAdapter({
      local: { [LOCAL_PREFERENCES_KEY]: { appearance: { density: 'comfortable' } } },
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Docs', url: 'https://docs.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      ],
    });

    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 75 });
    const state = await controller.hydrate();

    expect(state.revision).toBe(1);
    expect(state.preferences.appearance.density).toBe('comfortable');
    expect(state.preferences.appearance.showConnectors).toBe(true);
    expect(state.windows[0]?.groups[0]?.title).toBe('Research');
    expect(fake.session.get(SESSION_SUMMARY_KEY)).toEqual(state);
    expect(fake.session.get(SESSION_BINDINGS_KEY)).toBeDefined();
  });

  it('emits snapshot on subscribe without revision or on revision gap, and monotonic patches afterward', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'A', url: 'https://a.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 75 });
    await controller.hydrate();

    const p = createFakePort();
    controller.handlePortConnect(p.port);
    p.emitMessage({ type: 'subscribe' });
    expect(p.sent[0]?.type).toBe('snapshot');
    if (p.sent[0]?.type === 'snapshot') {
      expect(p.sent[0].state.revision).toBe(1);
    }

    // Burst of 3 external events coalesces into 1 revision increment & 1 patch
    fake.tabs.push({ id: 2, windowId: 1, index: 1, title: 'B', url: 'https://b.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false });
    controller.handleExternalEvent({ type: 'tabs.created' });
    controller.handleExternalEvent({ type: 'tabs.moved' });
    controller.handleExternalEvent({ type: 'tabs.updated', changeInfo: { title: 'B2' } });

    expect(p.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(80);
    expect(p.sent).toHaveLength(2);
    expect(p.sent[1]?.type).toBe('patch');
    if (p.sent[1]?.type === 'patch') {
      expect(p.sent[1].baseRevision).toBe(1);
      expect(p.sent[1].revision).toBe(2);
      expect(p.sent[1].windows[0]?.ungrouped).toHaveLength(2);
    }
  });

  it('ignores irrelevant tabs.updated events without incrementing revision', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'A', url: 'https://a.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 50 });
    await controller.hydrate();

    controller.handleExternalEvent({ type: 'tabs.updated', changeInfo: { autoDiscardable: true } });
    await vi.advanceTimersByTimeAsync(100);
    expect(controller.getState().revision).toBe(1);
  });

  it('completes commands even if the popup port disconnects immediately after sending', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 5, windowId: 1, index: 0, title: 'Target', url: 'https://t.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false, shared: false },
      ],
    });
    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();

    const p = createFakePort();
    controller.handlePortConnect(p.port);
    p.emitMessage({ type: 'command', commandId: 'c1', payload: { type: 'activateTab', tabId: 5, windowId: 1 } });
    p.emitMessage({ type: 'command', commandId: 'c2', payload: { type: 'toggleChromeGroupCollapse', groupId: 10, collapsed: true } });
    p.disconnect();

    await vi.runAllTimersAsync();
    await Promise.resolve();
    expect(fake.activated).toEqual([{ tabId: 5, windowId: 1 }]);
    expect(fake.updatedGroups).toEqual([{ groupId: 10, collapsed: true }]);
  });

  it('rebinds durable nodeId on tabs.onReplaced', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 42, windowId: 1, index: 0, title: 'Old', url: 'https://old.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 50 });
    const initial = await controller.hydrate();
    const origNodeId = initial.windows[0]?.ungrouped[0]?.nodeId;

    fake.tabs[0] = { ...fake.tabs[0]!, id: 99, title: 'Replaced' };
    controller.handleExternalEvent({ type: 'tabs.replaced', addedTabId: 99, removedTabId: 42 });
    await vi.advanceTimersByTimeAsync(60);

    const updated = controller.getState();
    expect(updated.windows[0]?.ungrouped[0]?.nodeId).toBe(origNodeId);
    expect(updated.windows[0]?.ungrouped[0]?.title).toBe('Replaced');
  });

  it('blocks collapsing shared tab groups with SHARED_GROUP error', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Shared doc', url: 'https://s.example', pinned: false, active: true, groupId: 50, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 50, windowId: 1, title: 'Team', color: 'purple', collapsed: false, shared: true },
      ],
    });
    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();

    const res = await controller.executeCommand({
      type: 'toggleChromeGroupCollapse',
      groupId: 50,
      collapsed: true,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('SHARED_GROUP');
    expect(fake.updatedGroups).toEqual([]);
  });

  it('preserves durable nodeId and collapsed state across cross-window tab and group moves', async () => {
    const windows = [
      { id: 1, focused: true },
      { id: 2, focused: false },
    ];
    const fake = createFakeAdapter({
      tabs: [
        { id: 10, windowId: 1, index: 0, title: 'Moving Tab', url: 'https://move.example', pinned: false, active: true, groupId: 7, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 7, windowId: 1, title: 'Project', color: 'cyan', collapsed: false, shared: false },
      ],
    });
    fake.adapter.getWindows = async () => windows;

    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 30 });
    const initial = await controller.hydrate();
    const origGroupNodeId = initial.windows[0]?.groups[0]?.nodeId;
    const origTabNodeId = initial.windows[0]?.groups[0]?.children[0]?.nodeId;

    // Move group 7 and tab 10 from Window 1 -> Window 2
    fake.tabs[0] = { ...fake.tabs[0]!, windowId: 2 };
    fake.groups[0] = { ...fake.groups[0]!, windowId: 2 };
    controller.handleExternalEvent({ type: 'tabs.attached' });
    await vi.advanceTimersByTimeAsync(40);

    const after = controller.getState();
    expect(after.windows[0]?.groups).toHaveLength(0);
    expect(after.windows[1]?.groups[0]?.nodeId).toBe(origGroupNodeId);
    expect(after.windows[1]?.groups[0]?.children[0]?.nodeId).toBe(origTabNodeId);
  });

  it('serializes rapid updatePreferences and ignores stale storage.onChanged echoes', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'A', url: 'https://a.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();

    const p = createFakePort();
    controller.handlePortConnect(p.port);
    p.emitMessage({ type: 'subscribe' });

    const r1 = controller.executeCommand({
      type: 'updatePreferences',
      patch: { appearance: { density: 'comfortable' } },
    });
    const r2 = controller.executeCommand({
      type: 'updatePreferences',
      patch: { appearance: { theme: 'light' } },
    });
    await Promise.all([r1, r2]);

    // Delayed echo from the first write arrives after second write completed
    controller.handleExternalEvent({
      type: 'preferences.changed',
      value: {
        appearance: {
          density: 'comfortable',
          showConnectors: true,
          rowActions: 'hover',
          activeRowStyle: 'pill',
          theme: 'auto',
        },
        behavior: { closeParentPolicy: 'promote' },
        focus: { enabled: false, keepOpenGroupIds: [] },
      },
    });
    await Promise.resolve();

    expect(controller.getState().preferences.appearance.density).toBe('comfortable');
    expect(controller.getState().preferences.appearance.theme).toBe('light');

    const patches = p.sent.filter((m) => m.type === 'patch');
    expect(patches).toHaveLength(2);
    expect(patches.map((m) => (m.type === 'patch' ? `${m.baseRevision}->${m.revision}` : ''))).toEqual([
      '1->2',
      '2->3',
    ]);
  });

  it('strips large/data favIconUrl from storage.session summary and survives session write errors', async () => {
    const dataIcon = `data:image/png;base64,${'A'.repeat(400)}`;
    const fake = createFakeAdapter({
      tabs: [
        {
          id: 1,
          windowId: 1,
          index: 0,
          title: 'Heavy Icon',
          url: 'https://icon.example',
          favIconUrl: dataIcon,
          pinned: false,
          active: true,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        },
      ],
    });
    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();

    const summary = fake.session.get(SESSION_SUMMARY_KEY) as {
      windows: Array<{ ungrouped: Array<{ favIconUrl?: string }> }>;
    };
    expect(summary.windows[0]?.ungrouped[0]?.favIconUrl).toBeUndefined();

    // Live in-memory state keeps icon until evicted, and session write failure doesn't block broadcast
    const p = createFakePort();
    controller.handlePortConnect(p.port);
    p.emitMessage({ type: 'subscribe' });
    fake.adapter.setSessionStorage = async () => {
      throw new Error('QUOTA_BYTES exceeded');
    };
    const outcome = await controller.executeCommand({
      type: 'updatePreferences',
      patch: { appearance: { density: 'ultra' } },
    });
    expect(outcome.ok).toBe(true);
    expect(p.sent.some((m) => m.type === 'patch')).toBe(true);
  });

  it('toggles Ungrouped section collapse, rejects unknown nodeId, and prunes stale collapsed IDs', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'U1', url: 'https://u1.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 20 });
    await controller.hydrate();

    const bad = await controller.executeCommand({
      type: 'toggleNodeCollapse',
      nodeId: 'does-not-exist',
      collapsed: true,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe('NODE_NOT_FOUND');

    const ok = await controller.executeCommand({
      type: 'toggleNodeCollapse',
      nodeId: 'sec-ungrouped-1',
      collapsed: true,
    });
    expect(ok.ok).toBe(true);
    expect(controller.getState().windows[0]?.ungroupedCollapsed).toBe(true);

    // Close the tab so sec-ungrouped-1 is gone and verify collapsed ID gets pruned
    fake.tabs.splice(0, 1);
    controller.handleExternalEvent({ type: 'tabs.removed' });
    await vi.advanceTimersByTimeAsync(30);
    expect(fake.session.get('nt_collapsed_v1')).toEqual([]);
  });

  it('sends COMMAND_FAILED ack without mutating state when setLocalStorage throws, and skips no-op preference writes', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'A', url: 'https://a.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    const setLocalSpy = vi.spyOn(fake.adapter, 'setLocalStorage');
    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();

    const p = createFakePort();
    controller.handlePortConnect(p.port);
    p.emitMessage({ type: 'subscribe' });

    // No-op preference update must not write storage.local or bump revision
    const noopRes = await controller.executeCommand({
      type: 'updatePreferences',
      patch: { appearance: { density: 'compact' } },
    });
    expect(noopRes.ok).toBe(true);
    expect(noopRes.revision).toBe(1);
    expect(setLocalSpy).not.toHaveBeenCalled();

    // Failing write must return COMMAND_FAILED ack immediately and preserve prior in-memory prefs
    setLocalSpy.mockRejectedValueOnce(new Error('LOCAL_QUOTA_EXCEEDED'));
    p.emitMessage({
      type: 'command',
      commandId: 'c-local-fail',
      payload: { type: 'updatePreferences', patch: { appearance: { theme: 'dark' } } },
    });
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getState().preferences.appearance.theme).toBe('auto');
    expect(controller.getState().revision).toBe(1);
    expect(
      p.sent.some(
        (m) =>
          m.type === 'ack' &&
          m.commandId === 'c-local-fail' &&
          !m.ok &&
          m.error?.code === 'COMMAND_FAILED',
      ),
    ).toBe(true);
  });

  it('delivers snapshot to same open port when subscribe arrived before failed hydration and later retry succeeds', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'A', url: 'https://a.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    let shouldFail = true;
    const origGetTabs = fake.adapter.getTabs;
    fake.adapter.getTabs = async () => {
      if (shouldFail) throw new Error('transient tabs failure');
      return origGetTabs();
    };

    const controller = createWorkspaceController(fake.adapter);
    const p = createFakePort();
    controller.handlePortConnect(p.port);
    p.emitMessage({ type: 'subscribe' });
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();
    expect(p.sent.some((m) => m.type === 'snapshot')).toBe(false);

    // Storage/tabs recover; sending a command on the SAME open port retries hydration
    shouldFail = false;
    p.emitMessage({ type: 'command', commandId: 'c-retry', payload: { type: 'resync' } });
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();

    expect(p.sent.some((m) => m.type === 'snapshot')).toBe(true);
    expect(p.sent.some((m) => m.type === 'ack' && m.commandId === 'c-retry' && m.ok)).toBe(true);
  });
});

function createMemPersistence() {
  let latest: PersistedWorkspaceSnapshot | null = null;
  const recovery = new Map<string, StoredRecoverySnapshot>();
  const driver: WorkspacePersistenceDriver = {
    getLatest: async () => latest,
    putLatest: async (s) => {
      latest = s;
    },
    listRecovery: async () => Array.from(recovery.values()),
    putRecovery: async (entry) => {
      recovery.set(entry.meta.id, entry);
    },
    deleteRecovery: async (id) => {
      recovery.delete(id);
    },
  };
  return { persistence: createWorkspacePersistence(driver), getLatest: () => latest, recovery };
}

describe('WorkspaceController v0.2 folders, nesting, opener links, and restart recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('executes folder CRUD, indent/outdent, closeSubtree, and syncs physical tab order/groups', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Parent', url: 'https://p.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Child', url: 'https://c.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Ungrouped', url: 'https://u.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      ],
    });
    const moves: Array<{ tabId: number; index: number }> = [];
    const groupCalls: Array<{ tabIds: number[]; groupId?: number }> = [];
    const closedBatch: number[] = [];
    fake.adapter.moveTab = async (tabId, index) => {
      moves.push({ tabId, index });
      const t = fake.tabs.find((x) => x.id === tabId);
      if (t) t.index = index;
    };
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      groupCalls.push({ tabIds, ...(groupId !== undefined ? { groupId } : {}) });
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t && groupId !== undefined) t.groupId = groupId;
      }
      return groupId ?? 99;
    };
    fake.adapter.closeTabs = async (tabIds) => {
      closedBatch.push(...tabIds);
      for (const tid of tabIds) {
        const idx = fake.tabs.findIndex((x) => x.id === tid);
        if (idx >= 0) fake.tabs.splice(idx, 1);
      }
    };

    const mem = createMemPersistence();
    const controller = createWorkspaceController(fake.adapter, { persistence: mem.persistence });
    const initial = await controller.hydrate();
    const groupNodeId = initial.windows[0]!.groups[0]!.nodeId;
    const childNodeId = initial.windows[0]!.groups[0]!.children[1]!.nodeId;
    const ungroupedNodeId = initial.windows[0]!.ungrouped[0]!.nodeId;

    const created = await controller.executeCommand({
      type: 'createFolder',
      windowId: 1,
      parentId: groupNodeId,
      title: 'Reading',
    });
    expect(created.ok).toBe(true);
    const folderNodeId = controller.getState().windows[0]!.groups[0]!.children.find((c) => c.kind === 'folder')!.nodeId;

    await controller.executeCommand({ type: 'renameFolder', nodeId: folderNodeId, title: 'Literature' });
    expect(controller.getState().windows[0]!.groups[0]!.children.find((c) => c.nodeId === folderNodeId)?.title).toBe('Literature');

    await controller.executeCommand({ type: 'indentNode', nodeId: childNodeId });
    expect(controller.getState().windows[0]!.groups[0]!.children[0]!.children[0]!.nodeId).toBe(childNodeId);

    // Move ungrouped tab into folder inside Research group -> should call groupTabs(groupId: 10)
    await controller.executeCommand({ type: 'moveNodeToParent', nodeId: ungroupedNodeId, targetParentId: folderNodeId });
    expect(groupCalls).toEqual([{ tabIds: [3], groupId: 10 }]);
    expect(mem.getLatest()?.windows[0]?.groups[0]?.children.some((c) => c.kind === 'folder' && c.title === 'Literature')).toBe(true);

    // Close entire folder subtree closes tab 3 via closeTabs
    await controller.executeCommand({ type: 'closeSubtree', nodeId: folderNodeId });
    expect(closedBatch).toEqual([3]);
    expect(moves.length).toBeGreaterThanOrEqual(0);
  });

  it('recovers virtual folders across warm SW wakeup and cold browser restart, and records ambiguous recovery snapshots', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Doc A', url: 'https://doc.example/a', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Doc B', url: 'https://doc.example/b', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      ],
    });
    const mem = createMemPersistence();
    const ctrl1 = createWorkspaceController(fake.adapter, { persistence: mem.persistence });
    const init = await ctrl1.hydrate();
    const gNodeId = init.windows[0]!.groups[0]!.nodeId;
    await ctrl1.executeCommand({ type: 'createFolder', windowId: 1, parentId: gNodeId, title: 'SavedFolder' });
    const folderId = ctrl1.getState().windows[0]!.groups[0]!.children.find((c) => c.kind === 'folder')!.nodeId;
    const tabANodeId = ctrl1.getState().windows[0]!.groups[0]!.children[0]!.nodeId;
    await ctrl1.executeCommand({ type: 'moveNodeToParent', nodeId: tabANodeId, targetParentId: folderId });

    // Warm 30s SW restart: session bindings stay intact, new controller instance hydrates
    const warmCtrl = createWorkspaceController(fake.adapter, { persistence: mem.persistence });
    const warmState = await warmCtrl.hydrate();
    expect(warmState.windows[0]!.groups[0]!.children.some((c) => c.kind === 'folder' && c.title === 'SavedFolder')).toBe(true);

    // Cold browser restart: session cleared, Chrome assigns brand-new IDs
    const fakeCold = createFakeAdapter({
      tabs: [
        { id: 901, windowId: 50, index: 0, title: 'Doc A', url: 'https://doc.example/a', pinned: false, active: true, groupId: 80, audible: false, muted: false, discarded: false },
        { id: 902, windowId: 50, index: 1, title: 'Doc B', url: 'https://doc.example/b', pinned: false, active: false, groupId: 80, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 80, windowId: 50, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      ],
    });
    fakeCold.adapter.getWindows = async () => [{ id: 50, focused: true }];
    const coldCtrl = createWorkspaceController(fakeCold.adapter, { persistence: mem.persistence });
    const coldState = await coldCtrl.hydrate();
    const recoveredFolder = coldState.windows[0]!.groups[0]!.children.find((c) => c.kind === 'folder');
    expect(recoveredFolder?.title).toBe('SavedFolder');
    expect(recoveredFolder?.children[0]?.nodeId).toBe(tabANodeId);
    expect(coldState.recoverySnapshots ?? []).toHaveLength(0);

    // Ambiguous cold restart stores a recoverable snapshot and allows dismiss/restore
    const fakeAmb = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Dup', url: 'https://dup.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    const memAmb = createMemPersistence();
    await memAmb.persistence.saveLatest({
      version: 1,
      savedAt: 100,
      collapsedNodeIds: [],
      windows: [
        {
          pinnedUrls: [],
          groups: [],
          ungrouped: [
            { nodeId: 'd1', kind: 'tab', normalizedUrl: 'https://dup.example/', rawUrl: 'https://dup.example', title: 'Dup 1', collapsed: false, children: [] },
            { nodeId: 'd2', kind: 'tab', normalizedUrl: 'https://dup.example/', rawUrl: 'https://dup.example', title: 'Dup 2', collapsed: false, children: [] },
          ],
        },
      ],
    });
    const ambCtrl = createWorkspaceController(fakeAmb.adapter, { persistence: memAmb.persistence });
    const ambState = await ambCtrl.hydrate();
    expect(ambState.recoverySnapshots).toHaveLength(1);
    const snapId = ambState.recoverySnapshots![0]!.id;
    await ambCtrl.executeCommand({ type: 'dismissRecoverySnapshot', snapshotId: snapId });
    expect(ambCtrl.getState().recoverySnapshots).toHaveLength(0);
  });

  it('auto-nests newly opened child tabs under opener when nestUnderOpener is enabled', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Opener', url: 'https://opener.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      ],
    });
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t && groupId !== undefined) t.groupId = groupId;
      }
      return groupId ?? 99;
    };
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 20 });
    await controller.hydrate();

    controller.handleExternalEvent({ type: 'navigation.createdTarget', sourceTabId: 1, tabId: 2 });
    fake.tabs.push({
      id: 2,
      windowId: 1,
      index: 1,
      title: 'Opened Link',
      url: 'https://linked.example',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
      openerTabId: 1,
    });
    controller.handleExternalEvent({ type: 'tabs.created' });
    await vi.advanceTimersByTimeAsync(40);

    const openerNode = controller.getState().windows[0]!.groups[0]!.children[0]!;
    expect(openerNode.children.map((c) => (c.kind === 'tab' ? c.tabId : -1))).toEqual([2]);
  });

  function installContiguousChromeMoves(fake: ReturnType<typeof createFakeAdapter>) {
    const normalizeIndices = () => {
      fake.tabs.sort((a, b) => a.index - b.index);
      fake.tabs.forEach((t, i) => {
        t.index = i;
      });
    };
    normalizeIndices();

    fake.adapter.groupTabs = async (tabIds, groupId) => {
      const targetGid = groupId ?? 99;
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = targetGid;
      }
      // Place newly grouped tabs contiguously at the end of the target group
      const inGroup = fake.tabs.filter((t) => t.groupId === targetGid && !tabIds.includes(t.id));
      const moved = fake.tabs.filter((t) => tabIds.includes(t.id));
      if (inGroup.length > 0 && moved.length > 0) {
        const insertAfterId = inGroup[inGroup.length - 1]!.id;
        for (const m of moved) {
          const curIdx = fake.tabs.findIndex((x) => x.id === m.id);
          if (curIdx >= 0) fake.tabs.splice(curIdx, 1);
        }
        const anchorIdx = fake.tabs.findIndex((x) => x.id === insertAfterId);
        fake.tabs.splice(anchorIdx + 1, 0, ...moved);
        fake.tabs.forEach((t, i) => {
          t.index = i;
        });
      }
      return targetGid;
    };

    fake.adapter.moveTab = async (tabId, targetIndex) => {
      const curIdx = fake.tabs.findIndex((t) => t.id === tabId);
      if (curIdx < 0) return;
      const [moved] = fake.tabs.splice(curIdx, 1);
      const clamped = Math.max(0, Math.min(fake.tabs.length, targetIndex));
      fake.tabs.splice(clamped, 0, moved!);
      fake.tabs.forEach((t, i) => {
        t.index = i;
      });
      // Enforce Chrome's contiguous-group invariant: moving a grouped tab outside its
      // group's contiguous span silently ungroups it.
      if (moved!.groupId !== -1) {
        const sameGroupIdxs = fake.tabs
          .map((t, i) => (t.groupId === moved!.groupId ? i : -1))
          .filter((i) => i >= 0);
        const minIdx = Math.min(...sameGroupIdxs);
        const maxIdx = Math.max(...sameGroupIdxs);
        const hasForeignBetween = fake.tabs
          .slice(minIdx, maxIdx + 1)
          .some((t) => t.groupId !== moved!.groupId);
        if (hasForeignBetween) {
          moved!.groupId = -1;
        }
      }
    };
  }

  it('keeps opener-nested tabs grouped and contiguous when an ungrouped tab precedes the group', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Blank', url: 'about:blank', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Parent', url: 'https://parent.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Second', url: 'https://second.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      ],
    });
    installContiguousChromeMoves(fake);
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 20 });
    await controller.hydrate();

    controller.handleExternalEvent({ type: 'navigation.createdTarget', sourceTabId: 2, tabId: 4 });
    fake.tabs.push({
      id: 4,
      windowId: 1,
      index: 3,
      title: 'Child',
      url: 'https://child.example',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
      openerTabId: 2,
    });
    controller.handleExternalEvent({ type: 'tabs.created' });
    await vi.advanceTimersByTimeAsync(40);

    const parentNode = controller.getState().windows[0]!.groups[0]!.children[0]!;
    expect(parentNode.children.map((c) => (c.kind === 'tab' ? c.tabId : -1))).toEqual([4]);
    const sorted = [...fake.tabs].sort((a, b) => a.index - b.index);
    expect(sorted.map((t) => ({ id: t.id, groupId: t.groupId, index: t.index }))).toEqual([
      { id: 1, groupId: -1, index: 0 },
      { id: 2, groupId: 10, index: 1 },
      { id: 4, groupId: 10, index: 2 },
      { id: 3, groupId: 10, index: 3 },
    ]);
  });

  it('reorders an opener-nested tab within its group even when Chrome already placed it in the same group', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Blank', url: 'about:blank', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Parent', url: 'https://parent.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Second', url: 'https://second.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      ],
    });
    installContiguousChromeMoves(fake);
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 20 });
    await controller.hydrate();

    controller.handleExternalEvent({ type: 'navigation.createdTarget', sourceTabId: 2, tabId: 4 });
    fake.tabs.push({
      id: 4,
      windowId: 1,
      index: 3,
      title: 'Child',
      url: 'https://child.example',
      pinned: false,
      active: false,
      groupId: 10,
      audible: false,
      muted: false,
      discarded: false,
      openerTabId: 2,
    });
    controller.handleExternalEvent({ type: 'tabs.created' });
    await vi.advanceTimersByTimeAsync(40);

    const sorted = [...fake.tabs].sort((a, b) => a.index - b.index);
    expect(sorted.map((t) => ({ id: t.id, groupId: t.groupId, index: t.index }))).toEqual([
      { id: 1, groupId: -1, index: 0 },
      { id: 2, groupId: 10, index: 1 },
      { id: 4, groupId: 10, index: 2 },
      { id: 3, groupId: 10, index: 3 },
    ]);
  });

  it('restores virtual folders, nesting, collapsed flags, and sanitizes unsafe URLs when restoring a recovery snapshot', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Blank', url: 'about:blank', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    let nextTabId = 200;
    let nextGroupId = 300;
    const createdUrls: string[] = [];
    fake.adapter.createTab = async (props) => {
      createdUrls.push(props.url);
      const tab: ChromeTabSnapshot = {
        id: nextTabId++,
        windowId: props.windowId ?? 1,
        index: fake.tabs.length,
        title: props.url,
        url: props.url,
        pinned: false,
        active: Boolean(props.active),
        groupId: -1,
        audible: false,
        muted: false,
        discarded: false,
      };
      fake.tabs.push(tab);
      return { ...tab };
    };
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      const gid = groupId ?? nextGroupId++;
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = gid;
      }
      if (!fake.groups.some((g) => g.id === gid)) {
        fake.groups.push({ id: gid, windowId: 1, title: '', color: 'grey', collapsed: false, shared: false });
      }
      return gid;
    };
    fake.adapter.updateTabGroupMeta = async (groupId, props) => {
      const g = fake.groups.find((x) => x.id === groupId);
      if (g) {
        if (props.title !== undefined) g.title = props.title;
        if (props.color !== undefined) g.color = props.color;
        if (props.collapsed !== undefined) g.collapsed = props.collapsed;
      }
    };

    const mem = createMemPersistence();
    await mem.persistence.saveRecoverySnapshot({
      meta: {
        id: 'rec-struct',
        createdAt: 1000,
        reason: 'ambiguous_restart',
        windowCount: 1,
        tabCount: 3,
        folderCount: 1,
      },
      snapshot: {
        version: 1,
        savedAt: 1000,
        collapsedNodeIds: ['f-saved'],
        windows: [
          {
            pinnedUrls: [],
            groups: [
              {
                nodeId: 'g-saved',
                title: 'Research',
                color: 'cyan',
                collapsed: false,
                shared: false,
                children: [
                  {
                    nodeId: 'f-saved',
                    kind: 'folder',
                    title: 'Literature',
                    collapsed: true,
                    children: [
                      {
                        nodeId: 't-parent',
                        kind: 'tab',
                        normalizedUrl: 'https://paper.example/1',
                        rawUrl: 'https://paper.example/1',
                        title: 'Paper One',
                        collapsed: false,
                        children: [
                          {
                            nodeId: 't-child',
                            kind: 'tab',
                            normalizedUrl: 'javascript:alert(1)',
                            rawUrl: 'javascript:alert(1)',
                            title: 'Unsafe Child',
                            collapsed: false,
                            children: [],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
            ungrouped: [],
          },
        ],
      },
    });

    const controller = createWorkspaceController(fake.adapter, { persistence: mem.persistence });
    await controller.hydrate();
    expect(controller.getState().recoverySnapshots).toHaveLength(1);

    const outcome = await controller.executeCommand({
      type: 'restoreRecoverySnapshot',
      snapshotId: 'rec-struct',
    });
    expect(outcome.ok).toBe(true);
    expect(createdUrls).toEqual(['https://paper.example/1', 'about:blank']);
    expect(controller.getState().recoverySnapshots).toHaveLength(0);

    const restoredGroup = controller.getState().windows[0]!.groups.find((g) => g.title === 'Research');
    expect(restoredGroup).toBeDefined();
    const folder = restoredGroup!.children[0];
    expect(folder?.kind).toBe('folder');
    if (folder?.kind === 'folder') {
      expect(folder.title).toBe('Literature');
      expect(folder.collapsed).toBe(true);
      expect(folder.children[0]?.kind).toBe('tab');
      expect(folder.children[0]?.children[0]?.kind).toBe('tab');
    }
  });

  it('saves durable snapshot as recoverable when cold restart has zero overlap with structured workspace', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'New Tab', url: 'chrome://newtab/', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    const mem = createMemPersistence();
    await mem.persistence.saveLatest({
      version: 1,
      savedAt: 500,
      collapsedNodeIds: [],
      windows: [
        {
          pinnedUrls: [],
          groups: [
            {
              nodeId: 'g-1',
              title: 'Project',
              color: 'blue',
              collapsed: false,
              shared: false,
              children: [
                {
                  nodeId: 'f-1',
                  kind: 'folder',
                  title: 'Specs',
                  collapsed: false,
                  children: [
                    {
                      nodeId: 't-1',
                      kind: 'tab',
                      normalizedUrl: 'https://spec.example/1',
                      rawUrl: 'https://spec.example/1',
                      title: 'Spec Doc',
                      collapsed: false,
                      children: [],
                    },
                  ],
                },
              ],
            },
          ],
          ungrouped: [],
        },
      ],
    });

    const controller = createWorkspaceController(fake.adapter, { persistence: mem.persistence });
    const state = await controller.hydrate();
    expect(state.recoverySnapshots).toHaveLength(1);
    expect(state.recoverySnapshots![0]!.reason).toBe('ambiguous_restart');
    expect(state.recoverySnapshots![0]!.folderCount).toBe(1);
    expect(state.windows[0]!.ungrouped).toHaveLength(1);
  });

  it('clears collapsedNodeIds when auto-expanding via createFolder, indentNode, moveNodeToParent, and opener nesting', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Parent', url: 'https://p.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Sibling', url: 'https://s.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Ungrouped', url: 'https://u.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      ],
    });
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const init = await controller.hydrate();
    const pNodeId = init.windows[0]!.groups[0]!.children[0]!.nodeId;
    const sNodeId = init.windows[0]!.groups[0]!.children[1]!.nodeId;
    const uNodeId = init.windows[0]!.ungrouped[0]!.nodeId;

    // Collapse parent tab and Ungrouped section
    await controller.executeCommand({ type: 'toggleNodeCollapse', nodeId: pNodeId, collapsed: true });
    await controller.executeCommand({ type: 'toggleNodeCollapse', nodeId: 'sec-ungrouped-1', collapsed: true });

    // Auto-expand Ungrouped via createFolder(parentId: null)
    await controller.executeCommand({ type: 'createFolder', windowId: 1, parentId: null, title: 'UFolder' });
    // Auto-expand Parent via indentNode(Sibling)
    await controller.executeCommand({ type: 'indentNode', nodeId: sNodeId });

    // Trigger external reconcile — expanded nodes MUST remain expanded!
    controller.handleExternalEvent({ type: 'tabs.updated', changeInfo: { title: 'Updated' } });
    await vi.advanceTimersByTimeAsync(25);
    expect(controller.getState().windows[0]!.ungroupedCollapsed).toBeFalsy();
    expect(controller.getState().windows[0]!.groups[0]!.children[0]!.collapsed).toBe(false);
    const savedCollapsed = (fake.session.get('nt_collapsed_v1') as string[] | undefined) ?? [];
    expect(savedCollapsed).not.toContain('sec-ungrouped-1');
    expect(savedCollapsed).not.toContain(pNodeId);

    // Re-collapse Parent, then auto-expand via moveNodeToParent(Ungrouped -> Parent)
    await controller.executeCommand({ type: 'toggleNodeCollapse', nodeId: pNodeId, collapsed: true });
    await controller.executeCommand({ type: 'moveNodeToParent', nodeId: uNodeId, targetParentId: pNodeId });
    controller.handleExternalEvent({ type: 'tabs.updated', changeInfo: { title: 'Updated 2' } });
    await vi.advanceTimersByTimeAsync(25);
    expect(controller.getState().windows[0]!.groups[0]!.children[0]!.collapsed).toBe(false);

    // Re-collapse Parent, then auto-expand via opener auto-nesting
    await controller.executeCommand({ type: 'toggleNodeCollapse', nodeId: pNodeId, collapsed: true });
    controller.handleExternalEvent({ type: 'navigation.createdTarget', sourceTabId: 1, tabId: 4 });
    fake.tabs.push({
      id: 4,
      windowId: 1,
      index: 3,
      title: 'Child',
      url: 'https://child.example',
      pinned: false,
      active: false,
      groupId: 10,
      audible: false,
      muted: false,
      discarded: false,
      openerTabId: 1,
    });
    controller.handleExternalEvent({ type: 'tabs.created' });
    await vi.advanceTimersByTimeAsync(25);
    expect(controller.getState().windows[0]!.groups[0]!.children[0]!.collapsed).toBe(false);
  });

  it('targets focused window in restoreRecoverySnapshot and retains snapshot when createTab fails', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Bg', url: 'https://bg.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 2, index: 0, title: 'Fg', url: 'https://fg.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    fake.adapter.getWindows = async () => [
      { id: 1, focused: false },
      { id: 2, focused: true },
    ];
    let shouldFailCreate = true;
    const createdInWindows: number[] = [];
    fake.adapter.createTab = async (props) => {
      createdInWindows.push(props.windowId ?? -1);
      if (shouldFailCreate) throw new Error('cannot create tab');
      const tab: ChromeTabSnapshot = {
        id: 100 + createdInWindows.length,
        windowId: props.windowId ?? -1,
        index: fake.tabs.length,
        title: props.url,
        url: props.url,
        pinned: false,
        active: false,
        groupId: -1,
        audible: false,
        muted: false,
        discarded: false,
      };
      fake.tabs.push(tab);
      return tab;
    };

    const mem = createMemPersistence();
    await mem.persistence.saveRecoverySnapshot({
      meta: {
        id: 'rec-fail',
        createdAt: 1000,
        reason: 'ambiguous_restart',
        windowCount: 1,
        tabCount: 1,
        folderCount: 1,
      },
      snapshot: {
        version: 1,
        savedAt: 1000,
        collapsedNodeIds: ['f-r'],
        windows: [
          {
            pinnedUrls: [],
            groups: [],
            ungrouped: [
              {
                nodeId: 'f-r',
                kind: 'folder',
                title: 'Saved',
                collapsed: true,
                children: [
                  { nodeId: 't-r', kind: 'tab', normalizedUrl: 'https://restored.example/', rawUrl: 'https://restored.example', title: 'Restored', collapsed: false, children: [] },
                ],
              },
            ],
          },
        ],
      },
    });

    const controller = createWorkspaceController(fake.adapter, { persistence: mem.persistence });
    await controller.hydrate();

    const failOutcome = await controller.executeCommand({
      type: 'restoreRecoverySnapshot',
      snapshotId: 'rec-fail',
    });
    expect(failOutcome.ok).toBe(false);
    expect(createdInWindows).toEqual([2]);
    expect(controller.getState().recoverySnapshots).toHaveLength(1);
    expect(((fake.session.get('nt_collapsed_v1') as string[] | undefined) ?? []).includes('f-r')).toBe(false);

    // Retry when createTab succeeds -> restores into focused window 2 and removes snapshot
    shouldFailCreate = false;
    const okOutcome = await controller.executeCommand({
      type: 'restoreRecoverySnapshot',
      snapshotId: 'rec-fail',
    });
    expect(okOutcome.ok).toBe(true);
    expect(createdInWindows).toEqual([2, 2]);
    expect(controller.getState().recoverySnapshots).toHaveLength(0);
  });

  it('reconciles back and returns error when moveNodeToParent groupTabs fails or getTabGroup returns null', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Grouped', url: 'https://g.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Free', url: 'https://f.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake.adapter.getTabGroup = async () => null;
    fake.adapter.groupTabs = async () => {
      throw new Error('group error');
    };

    const controller = createWorkspaceController(fake.adapter);
    const init = await controller.hydrate();
    const gNodeId = init.windows[0]!.groups[0]!.nodeId;
    const freeNodeId = init.windows[0]!.ungrouped[0]!.nodeId;

    const missingOutcome = await controller.executeCommand({
      type: 'moveNodeToParent',
      nodeId: freeNodeId,
      targetParentId: gNodeId,
    });
    expect(missingOutcome.ok).toBe(false);
    expect(controller.getState().windows[0]!.ungrouped.some((n) => n.nodeId === freeNodeId)).toBe(true);

    // Live group exists and is mutable, but groupTabs throws
    fake.adapter.getTabGroup = async (gid) => fake.groups.find((g) => g.id === gid) ?? null;
    const failGroupOutcome = await controller.executeCommand({
      type: 'moveNodeToParent',
      nodeId: freeNodeId,
      targetParentId: gNodeId,
    });
    expect(failGroupOutcome.ok).toBe(false);
    expect(controller.getState().windows[0]!.ungrouped.some((n) => n.nodeId === freeNodeId)).toBe(true);
  });

  it('preserves succeeded opener group and keeps failed opener collapsed on partial multi-group failure', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Opener A', url: 'https://a.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Opener B', url: 'https://b.example', pinned: false, active: false, groupId: 20, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Group A', color: 'cyan', collapsed: false, shared: false },
        { id: 20, windowId: 1, title: 'Group B', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      if (groupId === 20) {
        throw new Error('group B rejected');
      }
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t && groupId !== undefined) t.groupId = groupId;
      }
      return groupId ?? -1;
    };

    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const init = await controller.hydrate();
    const openerANodeId = init.windows[0]!.groups[0]!.children[0]!.nodeId;
    const openerBNodeId = init.windows[0]!.groups[1]!.children[0]!.nodeId;

    await controller.executeCommand({ type: 'toggleNodeCollapse', nodeId: openerANodeId, collapsed: true });
    await controller.executeCommand({ type: 'toggleNodeCollapse', nodeId: openerBNodeId, collapsed: true });

    fake.tabs.push(
      { id: 3, windowId: 1, index: 2, title: 'Child A', url: 'https://ca.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false, openerTabId: 1 },
      { id: 4, windowId: 1, index: 3, title: 'Child B', url: 'https://cb.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false, openerTabId: 2 },
    );
    controller.handleExternalEvent({ type: 'tabs.created' });
    await vi.advanceTimersByTimeAsync(25);

    const win = controller.getState().windows[0]!;
    const openerA = win.groups.find((g) => g.chromeGroupId === 10)!.children[0]!;
    const openerB = win.groups.find((g) => g.chromeGroupId === 20)!.children[0]!;
    expect(openerA.collapsed).toBe(false);
    expect(openerA.children.map((c) => (c.kind === 'tab' ? c.tabId : -1))).toEqual([3]);
    expect(openerB.collapsed).toBe(true);
    expect(openerB.children).toHaveLength(0);
    expect(win.ungrouped.some((n) => n.kind === 'tab' && n.tabId === 4)).toBe(true);

    const savedCollapsed = (fake.session.get('nt_collapsed_v1') as string[] | undefined) ?? [];
    expect(savedCollapsed).not.toContain(openerANodeId);
    expect(savedCollapsed).toContain(openerBNodeId);
  });

  it('preserves collapsedNodeIds when deleteFolder fails on a shared group', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Doc', url: 'https://doc.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Team', color: 'purple', collapsed: false, shared: false },
      ],
    });
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const init = await controller.hydrate();
    const gNodeId = init.windows[0]!.groups[0]!.nodeId;

    await controller.executeCommand({ type: 'createFolder', windowId: 1, parentId: gNodeId, title: 'Locked' });
    const folderId = controller.getState().windows[0]!.groups[0]!.children.find((c) => c.kind === 'folder')!.nodeId;
    await controller.executeCommand({ type: 'toggleNodeCollapse', nodeId: folderId, collapsed: true });

    // Group becomes shared before delete attempt
    fake.groups[0]!.shared = true;
    controller.handleExternalEvent({ type: 'groups.changed' });
    await vi.advanceTimersByTimeAsync(25);

    const outcome = await controller.executeCommand({ type: 'deleteFolder', nodeId: folderId });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('SHARED_GROUP');
    const savedCollapsed = (fake.session.get('nt_collapsed_v1') as string[] | undefined) ?? [];
    expect(savedCollapsed).toContain(folderId);
  });

  it('uses LIS minimal strip moves (1 move to shift tail tab to front of 10-tab group)', async () => {
    const tabs: ChromeTabSnapshot[] = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      windowId: 1,
      index: i,
      title: `Tab ${i + 1}`,
      url: `https://t${i + 1}.example`,
      pinned: false,
      active: i === 0,
      groupId: 10,
      audible: false,
      muted: false,
      discarded: false,
    }));
    const fake = createFakeAdapter({
      tabs,
      groups: [{ id: 10, windowId: 1, title: 'Ten', color: 'cyan', collapsed: false, shared: false }],
    });
    let moveCalls = 0;
    fake.adapter.moveTab = async (tabId, targetIndex) => {
      moveCalls += 1;
      const curIdx = fake.tabs.findIndex((t) => t.id === tabId);
      const [moved] = fake.tabs.splice(curIdx, 1);
      fake.tabs.splice(targetIndex, 0, moved!);
      fake.tabs.forEach((t, i) => {
        t.index = i;
      });
    };

    const controller = createWorkspaceController(fake.adapter);
    const init = await controller.hydrate();
    const gNodeId = init.windows[0]!.groups[0]!.nodeId;
    const lastTabNodeId = init.windows[0]!.groups[0]!.children[9]!.nodeId;

    const outcome = await controller.executeCommand({
      type: 'moveNodeToParent',
      nodeId: lastTabNodeId,
      targetParentId: gNodeId,
      targetIndex: 0,
    });
    expect(outcome.ok).toBe(true);
    expect(moveCalls).toBe(1);
    expect(fake.tabs.map((t) => t.id)).toEqual([10, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('supports moveMode=node-only, cross-window subtree transfer, and native cross-window group continuity', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Parent', url: 'https://p.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Child', url: 'https://c.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 2, index: 0, title: 'W2 Tab', url: 'https://w2.example', pinned: false, active: true, groupId: 20, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
        { id: 20, windowId: 2, title: 'Target', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake.adapter.getWindows = async () => [
      { id: 1, focused: true },
      { id: 2, focused: false },
    ];
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t && groupId !== undefined) t.groupId = groupId;
      }
      return groupId ?? -1;
    };
    (fake.adapter as ChromePlatformAdapter & { moveTabsToWindow?: (ids: number[], winId: number) => Promise<void> }).moveTabsToWindow =
      async (tabIds, winId) => {
        for (const tid of tabIds) {
          const t = fake.tabs.find((x) => x.id === tid);
          if (t) {
            t.windowId = winId;
            t.groupId = -1;
          }
        }
      };

    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const init = await controller.hydrate();
    const g1 = init.windows[0]!.groups[0]!.nodeId;
    const g2 = init.windows[1]!.groups[0]!.nodeId;
    const parentNodeId = init.windows[0]!.groups[0]!.children[0]!.nodeId;
    const childNodeId = init.windows[0]!.groups[0]!.children[1]!.nodeId;

    await controller.executeCommand({ type: 'indentNode', nodeId: childNodeId });
    await controller.executeCommand({
      type: 'moveNodeToParent',
      nodeId: parentNodeId,
      targetParentId: g1,
      targetIndex: 1,
      moveMode: 'node-only',
    } as never);
    // Child stayed promoted at index 0, Parent moved alone to index 1
    expect(controller.getState().windows[0]!.groups[0]!.children.map((n) => n.nodeId)).toEqual([
      childNodeId,
      parentNodeId,
    ]);

    // Put Child inside a folder, transfer folder to Window 2 group Target
    await controller.executeCommand({ type: 'createFolder', windowId: 1, parentId: g1, title: 'Portable' });
    const folderId = controller.getState().windows[0]!.groups[0]!.children.find((n) => n.kind === 'folder')!.nodeId;
    await controller.executeCommand({ type: 'moveNodeToParent', nodeId: childNodeId, targetParentId: folderId });

    const transferRes = await controller.executeCommand({
      type: 'moveNodeAcrossWindows',
      nodeId: folderId,
      targetWindowId: 2,
      targetParentId: g2,
    } as never);
    expect(transferRes.ok).toBe(true);
    const w2Folder = controller.getState().windows[1]!.groups[0]!.children.find((n) => n.kind === 'folder');
    expect(w2Folder?.nodeId).toBe(folderId);
    expect(w2Folder?.children[0]?.nodeId).toBe(childNodeId);

    // Native Chrome move of entire group 20 (with Portable folder) from Window 2 back to Window 1
    fake.groups.find((g) => g.id === 20)!.windowId = 1;
    for (const t of fake.tabs) {
      if (t.groupId === 20) t.windowId = 1;
    }
    controller.handleExternalEvent({ type: 'groups.changed' });
    await vi.advanceTimersByTimeAsync(25);
    const movedGroup = controller.getState().windows[0]!.groups.find((g) => g.chromeGroupId === 20);
    expect(movedGroup?.children.some((n) => n.kind === 'folder' && n.nodeId === folderId)).toBe(true);
  });

  it('persists durable compensating Undo/Redo across SW restart and recreates vanished 1-tab Chrome groups', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Res Tab', url: 'https://r.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Solo Design', url: 'https://d.example', pinned: false, active: false, groupId: 20, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
        { id: 20, windowId: 1, title: 'Design', color: 'pink', collapsed: false, shared: false },
      ],
    });
    let nextGid = 30;
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      const targetGid = groupId ?? nextGid++;
      if (!fake.groups.some((g) => g.id === targetGid)) {
        fake.groups.push({ id: targetGid, windowId: 1, title: '', color: 'grey', collapsed: false, shared: false });
      }
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = targetGid;
      }
      // Chrome removes any group left empty
      for (let i = fake.groups.length - 1; i >= 0; i--) {
        const gid = fake.groups[i]!.id;
        if (!fake.tabs.some((t) => t.groupId === gid)) {
          fake.groups.splice(i, 1);
        }
      }
      return targetGid;
    };
    fake.adapter.updateTabGroupMeta = async (gid, props) => {
      const g = fake.groups.find((x) => x.id === gid);
      if (g) {
        if (props.title !== undefined) g.title = props.title;
        if (props.color !== undefined) g.color = props.color;
        if (props.collapsed !== undefined) g.collapsed = props.collapsed;
      }
    };

    const mem = createMemPersistence();
    let storedUndo: unknown = null;
    (mem.persistence as unknown as {
      loadUndoJournal: () => Promise<unknown>;
      saveUndoJournal: (j: unknown) => Promise<void>;
    }).loadUndoJournal = async () => storedUndo ?? { version: 1, undoStack: [], redoStack: [] };
    (mem.persistence as unknown as {
      saveUndoJournal: (j: unknown) => Promise<void>;
    }).saveUndoJournal = async (j) => {
      storedUndo = j;
    };

    const ctrl1 = createWorkspaceController(fake.adapter, { persistence: mem.persistence });
    const init = await ctrl1.hydrate();
    const resGroupId = init.windows[0]!.groups.find((g) => g.chromeGroupId === 10)!.nodeId;
    const soloTabId = init.windows[0]!.groups.find((g) => g.chromeGroupId === 20)!.children[0]!.nodeId;

    await ctrl1.executeCommand({ type: 'createFolder', windowId: 1, parentId: resGroupId, title: 'Temp' });
    const folderId = ctrl1.getState().windows[0]!.groups[0]!.children.find((n) => n.kind === 'folder')!.nodeId;
    await ctrl1.executeCommand({ type: 'renameFolder', nodeId: folderId, title: 'Refs' });
    await ctrl1.executeCommand({ type: 'moveNodeToParent', nodeId: soloTabId, targetParentId: resGroupId });

    // Confirm Chrome vanished the emptied "Design" group
    expect(fake.groups.some((g) => g.title === 'Design')).toBe(false);

    // Simulate MV3 SW idle restart with same persistence & session storage
    const ctrl2 = createWorkspaceController(fake.adapter, { persistence: mem.persistence });
    const restarted = await ctrl2.hydrate();
    expect((restarted as { undoSummary?: { canUndo: boolean; canRedo: boolean } }).undoSummary).toMatchObject({
      canUndo: true,
      canRedo: false,
    });

    // Undo move -> recreates "Design" (pink) group in Chrome and puts Solo Design tab back inside it
    const undo1 = await ctrl2.executeCommand({ type: 'undo' } as never);
    expect(undo1.ok).toBe(true);
    const recreated = fake.groups.find((g) => g.title === 'Design');
    expect(recreated?.color).toBe('pink');
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(recreated?.id);

    // Redo move -> moves Solo Design back into Research
    const redo1 = await ctrl2.executeCommand({ type: 'redo' } as never);
    expect(redo1.ok).toBe(true);
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(10);

    // Undo all 3 ops: move, rename, createFolder
    await ctrl2.executeCommand({ type: 'undo' } as never);
    await ctrl2.executeCommand({ type: 'undo' } as never);
    expect(ctrl2.getState().windows[0]!.groups[0]!.children.find((n) => n.nodeId === folderId)?.title).toBe('Temp');
    await ctrl2.executeCommand({ type: 'undo' } as never);
    expect(ctrl2.getState().windows[0]!.groups[0]!.children.some((n) => n.nodeId === folderId)).toBe(false);
  });

  it('protects splitViewId tabs on Undo, preserves undoJournal on Chrome failure, skips no-op Undo entries, and scopes collapse rollback', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Res', url: 'https://r.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Mover', url: 'https://m.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      ],
    });
    let failUndoGroup = false;
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      if (failUndoGroup) throw new Error('drag locked');
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t && groupId !== undefined) t.groupId = groupId;
      }
      return groupId ?? -1;
    };
    fake.adapter.ungroupTabs = async (tabIds) => {
      if (failUndoGroup) throw new Error('ungroup locked');
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };

    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const init = await controller.hydrate();
    const gRes = init.windows[0]!.groups[0]!.nodeId;
    const moverId = init.windows[0]!.ungrouped[0]!.nodeId;

    await controller.executeCommand({ type: 'createFolder', windowId: 1, parentId: gRes, title: 'Keep' });
    const folderId = controller.getState().windows[0]!.groups[0]!.children.find((n) => n.kind === 'folder')!.nodeId;

    // No-op renameFolder (same title) must NOT push an extra Undo entry
    const revBeforeNoop = controller.getState().undoSummary?.undoLabel;
    await controller.executeCommand({ type: 'renameFolder', nodeId: folderId, title: 'Keep' });
    expect(controller.getState().undoSummary?.undoLabel).toBe(revBeforeNoop);

    // Move Mover into Research, then toggle UNRELATED folder collapsed
    await controller.executeCommand({ type: 'moveNodeToParent', nodeId: moverId, targetParentId: gRes });
    await controller.executeCommand({ type: 'toggleNodeCollapse', nodeId: folderId, collapsed: true });

    // No-op moveNodeToParent (same parent & index) must NOT replace undoLabel
    const curMoverIdx = controller.getState().windows[0]!.groups[0]!.children.findIndex((n) => n.nodeId === moverId);
    await controller.executeCommand({ type: 'moveNodeToParent', nodeId: moverId, targetParentId: gRes, targetIndex: curMoverIdx });
    expect(controller.getState().undoSummary?.undoLabel).toBe('Move item');

    // Failure during undo must return ok:false and KEEP the Undo entry intact
    failUndoGroup = true;
    const failedUndo = await controller.executeCommand({ type: 'undo' });
    expect(failedUndo.ok).toBe(false);
    expect(controller.getState().undoSummary?.canUndo).toBe(true);
    expect(controller.getState().undoSummary?.undoLabel).toBe('Move item');

    // When Chrome unlocks, Undo succeeds while preserving unrelated collapse toggle on Keep folder
    failUndoGroup = false;
    const okUndo = await controller.executeCommand({ type: 'undo' });
    expect(okUndo.ok).toBe(true);
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(-1);
    const keepFolder = controller.getState().windows[0]!.groups[0]!.children.find((n) => n.nodeId === folderId);
    expect(keepFolder?.collapsed).toBe(true);

    // If Mover enters a split view before Redo, Redo must NOT call groupTabs on it
    fake.tabs.find((t) => t.id === 2)!.splitViewId = 77;
    const groupSpy = vi.spyOn(fake.adapter, 'groupTabs');
    await controller.executeCommand({ type: 'redo' });
    expect(groupSpy).not.toHaveBeenCalled();
  });

  it('validates target group mutability before moving tabs across windows and rolls back on projection failure', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Src Tab', url: 'https://s.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 2, index: 0, title: 'Dst Tab', url: 'https://d.example', pinned: false, active: true, groupId: 20, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Src', color: 'cyan', collapsed: false, shared: false },
        { id: 20, windowId: 2, title: 'DstShared', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake.adapter.getWindows = async () => [
      { id: 1, focused: true },
      { id: 2, focused: false },
    ];
    let movedToWinCalls = 0;
    fake.adapter.moveTabsToWindow = async (tabIds, winId) => {
      movedToWinCalls += 1;
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) {
          t.windowId = winId;
          t.groupId = -1;
        }
      }
    };
    fake.adapter.getTabGroup = async (gid) => fake.groups.find((g) => g.id === gid) ?? null;
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      if (groupId === 20) throw new Error('group 20 locked');
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t && groupId !== undefined) t.groupId = groupId;
      }
      return groupId ?? -1;
    };

    const controller = createWorkspaceController(fake.adapter);
    const init = await controller.hydrate();
    const g1 = init.windows[0]!.groups[0]!.nodeId;
    const g2 = init.windows[1]!.groups[0]!.nodeId;
    const srcTabNodeId = init.windows[0]!.groups[0]!.children[0]!.nodeId;
    await controller.executeCommand({ type: 'createFolder', windowId: 1, parentId: g1, title: 'Bundle' });
    const bundleId = controller.getState().windows[0]!.groups[0]!.children.find((n) => n.kind === 'folder')!.nodeId;
    await controller.executeCommand({ type: 'moveNodeToParent', nodeId: srcTabNodeId, targetParentId: bundleId });

    // Case 1: target group is shared live -> reject BEFORE moveTabsToWindow runs
    fake.groups[1]!.shared = true;
    const sharedRes = await controller.executeCommand({
      type: 'moveNodeAcrossWindows',
      nodeId: bundleId,
      targetWindowId: 2,
      targetParentId: g2,
    });
    expect(sharedRes.ok).toBe(false);
    expect(movedToWinCalls).toBe(0);
    expect(fake.tabs.find((t) => t.id === 1)?.windowId).toBe(1);

    // Case 2: target group mutable, moveTabsToWindow succeeds, then groupTabs fails -> rollback tab 1 to Window 1 group 10
    fake.groups[1]!.shared = false;
    const projFailRes = await controller.executeCommand({
      type: 'moveNodeAcrossWindows',
      nodeId: bundleId,
      targetWindowId: 2,
      targetParentId: g2,
    });
    expect(projFailRes.ok).toBe(false);
    expect(fake.tabs.find((t) => t.id === 1)?.windowId).toBe(1);
    expect(fake.tabs.find((t) => t.id === 1)?.groupId).toBe(10);
    expect(
      controller.getState().windows[0]!.groups[0]!.children.some((n) => n.nodeId === bundleId),
    ).toBe(true);
  });

  it('keeps folder with its tabs in sourceWin.ungrouped when rbWin succeeds and vanished source group rbGrp fails', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Src Tab', url: 'https://s.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 2, index: 0, title: 'Dst Tab', url: 'https://d.example', pinned: false, active: true, groupId: 20, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Src', color: 'cyan', collapsed: false, shared: false },
        { id: 20, windowId: 2, title: 'Dst', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake.adapter.getWindows = async () => [
      { id: 1, focused: true },
      { id: 2, focused: false },
    ];
    fake.adapter.moveTabsToWindow = async (tabIds, winId) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) {
          t.windowId = winId;
          t.groupId = -1;
        }
      }
      // Chrome auto-deletes empty native tab groups when their sole tab leaves.
      fake.groups = fake.groups.filter((g) => fake.tabs.some((t) => t.groupId === g.id));
    };
    fake.adapter.getTabGroup = async (gid) => fake.groups.find((g) => g.id === gid) ?? null;
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      if (groupId === 20) throw new Error('group 20 locked');
      if (groupId === undefined || !fake.groups.some((g) => g.id === groupId)) {
        throw new Error(`group ${groupId} no longer exists`);
      }
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = groupId;
      }
      return groupId;
    };

    const controller = createWorkspaceController(fake.adapter);
    const init = await controller.hydrate();
    const g1 = init.windows[0]!.groups[0]!.nodeId;
    const g2 = init.windows[1]!.groups[0]!.nodeId;
    const srcTabNodeId = init.windows[0]!.groups[0]!.children[0]!.nodeId;
    await controller.executeCommand({ type: 'createFolder', windowId: 1, parentId: g1, title: 'Bundle' });
    const bundleId = controller.getState().windows[0]!.groups[0]!.children.find((n) => n.kind === 'folder')!.nodeId;
    await controller.executeCommand({ type: 'moveNodeToParent', nodeId: srcTabNodeId, targetParentId: bundleId });

    const res = await controller.executeCommand({
      type: 'moveNodeAcrossWindows',
      nodeId: bundleId,
      targetWindowId: 2,
      targetParentId: g2,
    });
    expect(res.ok).toBe(false);
    expect(fake.tabs.find((t) => t.id === 1)?.windowId).toBe(1);
    expect(fake.tabs.find((t) => t.id === 1)?.groupId).toBe(-1);

    const win1 = controller.getState().windows.find((w) => w.windowId === 1)!;
    const win2 = controller.getState().windows.find((w) => w.windowId === 2)!;
    const bundleInWin1 = win1.ungrouped.find((n) => n.nodeId === bundleId);
    expect(bundleInWin1).toBeDefined();
    expect(bundleInWin1?.children.some((n) => n.nodeId === srcTabNodeId)).toBe(true);
    expect(win2.ungrouped.some((n) => n.nodeId === bundleId)).toBe(false);
    expect(win2.groups.some((g) => g.children.some((n) => n.nodeId === bundleId))).toBe(false);
  });
});

describe('WorkspaceController v0.4 Focus Mode, createTabInNewGroup, and tldts Rule Engine', () => {
  it('enforces Focus Mode safely, protects Keep Open/shared/split-view/pinned, and never fights manual peek', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Mail', url: 'https://mail.example', pinned: true, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Res', url: 'https://res.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Dev', url: 'https://dev.example', pinned: false, active: false, groupId: 20, audible: false, muted: false, discarded: false },
        { id: 4, windowId: 1, index: 3, title: 'Keep', url: 'https://keep.example', pinned: false, active: false, groupId: 30, audible: false, muted: false, discarded: false },
        { id: 5, windowId: 1, index: 4, title: 'Sh', url: 'https://sh.example', pinned: false, active: false, groupId: 40, audible: false, muted: false, discarded: false },
        { id: 6, windowId: 1, index: 5, title: 'Sp', url: 'https://sp.example', pinned: false, active: false, groupId: 50, audible: false, muted: false, discarded: false, splitViewId: 9 },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
        { id: 20, windowId: 1, title: 'Development', color: 'blue', collapsed: false, shared: false },
        { id: 30, windowId: 1, title: 'KeepRef', color: 'green', collapsed: false, shared: false },
        { id: 40, windowId: 1, title: 'SharedGrp', color: 'purple', collapsed: false, shared: true },
        { id: 50, windowId: 1, title: 'SplitGrp', color: 'yellow', collapsed: false, shared: false },
      ],
    });
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 1 });
    const init = await controller.hydrate();
    const gKeepId = init.windows[0]!.groups.find((g) => g.chromeGroupId === 30)!.nodeId;
    const gDevId = init.windows[0]!.groups.find((g) => g.chromeGroupId === 20)!.nodeId;

    await controller.executeCommand({ type: 'toggleGroupKeepOpen', groupNodeId: gKeepId, keepOpen: true });
    expect(controller.getState().preferences.focus.keepOpenGroupIds).toEqual([gKeepId]);

    await controller.executeCommand({ type: 'updatePreferences', patch: { focus: { enabled: true } } });
    expect(fake.groups.find((g) => g.id === 10)?.collapsed).toBe(false);
    expect(fake.groups.find((g) => g.id === 20)?.collapsed).toBe(true);
    expect(fake.groups.find((g) => g.id === 30)?.collapsed).toBe(false);
    expect(fake.groups.find((g) => g.id === 40)?.collapsed).toBe(false);
    expect(fake.groups.find((g) => g.id === 50)?.collapsed).toBe(false);

    // Non-fighting manual peek: user expands Development without changing active tab -> stays expanded
    fake.groups.find((g) => g.id === 20)!.collapsed = false;
    controller.handleExternalEvent({ type: 'groups.changed' });
    await controller.flushPendingReconcile();
    expect(fake.groups.find((g) => g.id === 20)?.collapsed).toBe(false);

    // Activating a pinned tab does NOT collapse open groups
    for (const t of fake.tabs) t.active = t.id === 1;
    controller.handleExternalEvent({ type: 'tabs.activated' });
    await controller.flushPendingReconcile();
    expect(fake.groups.find((g) => g.id === 10)?.collapsed).toBe(false);
    expect(fake.groups.find((g) => g.id === 20)?.collapsed).toBe(false);

    // Switching active tab into Development collapses Research (while keeping Keep/Shared/Split open)
    for (const t of fake.tabs) t.active = t.id === 3;
    controller.handleExternalEvent({ type: 'tabs.activated' });
    await controller.flushPendingReconcile();
    expect(fake.groups.find((g) => g.id === 10)?.collapsed).toBe(true);
    expect(fake.groups.find((g) => g.id === 20)?.collapsed).toBe(false);
    expect(fake.groups.find((g) => g.id === 30)?.collapsed).toBe(false);
    expect(fake.groups.find((g) => g.id === 40)?.collapsed).toBe(false);
    expect(fake.groups.find((g) => g.id === 50)?.collapsed).toBe(false);

    // setWindowGroupsCollapsed respects shared and split-view guards
    await controller.executeCommand({ type: 'setWindowGroupsCollapsed', windowId: 1, collapsed: true });
    expect(fake.groups.find((g) => g.id === 20)?.collapsed).toBe(true);
    expect(fake.groups.find((g) => g.id === 30)?.collapsed).toBe(true);
    expect(fake.groups.find((g) => g.id === 40)?.collapsed).toBe(false);
    expect(fake.groups.find((g) => g.id === 50)?.collapsed).toBe(false);

    await controller.executeCommand({ type: 'setWindowGroupsCollapsed', windowId: 1, collapsed: false });
    expect(fake.groups.find((g) => g.id === 20)?.collapsed).toBe(false);
    expect(fake.groups.find((g) => g.id === 40)?.collapsed).toBe(false);

    // Unpinning Keep Open persists removal
    await controller.executeCommand({ type: 'toggleGroupKeepOpen', groupNodeId: gKeepId, keepOpen: false });
    expect(controller.getState().preferences.focus.keepOpenGroupIds).toEqual([]);
    expect(gDevId).toBeTruthy();
  });

  it('creates tab in new group with default/custom title, rejects unsafe URLs, and cycles colors', async () => {
    let nextTabId = 10;
    let nextGroupId = 100;
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Existing', url: 'https://e.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'ExistingGrp', color: 'grey', collapsed: false, shared: false },
      ],
    });
    const createdUrls: Array<string | undefined> = [];
    fake.adapter.createTab = async (props) => {
      createdUrls.push(props.url);
      const tab = {
        id: nextTabId++,
        windowId: props.windowId ?? 1,
        index: fake.tabs.length,
        title: 'New Tab',
        url: props.url || 'chrome://newtab/',
        pinned: false,
        active: Boolean(props.active),
        groupId: -1,
        audible: false,
        muted: false,
        discarded: false,
      };
      fake.tabs.push(tab);
      return tab;
    };
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      const gid = groupId ?? nextGroupId++;
      if (!fake.groups.some((g) => g.id === gid)) {
        fake.groups.push({ id: gid, windowId: 1, title: '', color: 'grey', collapsed: false, shared: false });
      }
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = gid;
      }
      return gid;
    };
    fake.adapter.updateTabGroupMeta = async (gid, props) => {
      const g = fake.groups.find((x) => x.id === gid);
      if (!g) return;
      if (props.title !== undefined) g.title = props.title;
      if (props.color !== undefined) g.color = props.color;
      if (props.collapsed !== undefined) g.collapsed = props.collapsed;
    };

    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();

    const unsafe = await controller.executeCommand({
      type: 'createTabInNewGroup',
      windowId: 1,
      url: 'javascript:alert(1)',
    });
    expect(unsafe.ok).toBe(false);
    if (!unsafe.ok) expect(unsafe.error.code).toBe('INVALID_URL');
    expect(createdUrls).toHaveLength(0);

    const dataUnsafe = await controller.executeCommand({
      type: 'createTabInNewGroup',
      windowId: 1,
      url: 'data:text/html,<h1>x</h1>',
    });
    expect(dataUnsafe.ok).toBe(false);
    if (!dataUnsafe.ok) expect(dataUnsafe.error.code).toBe('INVALID_URL');

    const ok1 = await controller.executeCommand({
      type: 'createTabInNewGroup',
      windowId: 1,
      title: 'Sprint 14',
    });
    expect(ok1.ok).toBe(true);
    expect(createdUrls[0]).toBe('');
    const sprintGroup = fake.groups.find((g) => g.title === 'Sprint 14');
    expect(sprintGroup).toBeDefined();
    expect(sprintGroup?.color).not.toBe('grey');
  });

  it('validates Grouping Rules with tldts, persists CRUD/reorder, applies rules with Undo/Redo, and skips protected/transit tabs', async () => {
    let nextGroupId = 200;
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Dev Home', url: 'https://github.com/org/main', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'PR 42', url: 'https://github.com/acme/nested-tabs/pull/42', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Paper', url: 'https://acme.github.io/papers/tree', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 4, windowId: 1, index: 3, title: 'OAuth', url: 'https://accounts.google.com/o/oauth2/auth', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 5, windowId: 1, index: 4, title: 'Split', url: 'https://github.com/acme/nested-tabs/issues/9', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false, splitViewId: 12 },
        { id: 6, windowId: 1, index: 5, title: 'Pin', url: 'https://github.com/acme/nested-tabs/wiki', pinned: true, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Development', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake.adapter.getTabGroup = async (gid) => fake.groups.find((g) => g.id === gid) ?? null;
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      const gid = groupId ?? nextGroupId++;
      if (!fake.groups.some((g) => g.id === gid)) {
        fake.groups.push({ id: gid, windowId: 1, title: '', color: 'grey', collapsed: false, shared: false });
      }
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = gid;
      }
      return gid;
    };
    fake.adapter.ungroupTabs = async (tabIds) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };
    fake.adapter.updateTabGroupMeta = async (gid, props) => {
      const g = fake.groups.find((x) => x.id === gid);
      if (!g) return;
      if (props.title !== undefined) g.title = props.title;
      if (props.color !== undefined) g.color = props.color;
      if (props.collapsed !== undefined) g.collapsed = props.collapsed;
    };

    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();

    // Bare private/public suffixes rejected by worker-isolated tldts validator
    const badPrivate = await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: '*.github.io/*',
      groupTitle: 'Bad',
    });
    expect(badPrivate.ok).toBe(false);
    if (!badPrivate.ok) expect(badPrivate.error.code).toBe('INVALID_RULE_PATTERN');

    const badPublic = await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: '*.co.uk/*',
      groupTitle: 'Bad',
    });
    expect(badPublic.ok).toBe(false);
    if (!badPublic.ok) expect(badPublic.error.code).toBe('INVALID_RULE_PATTERN');

    // Valid rules accepted
    const r1 = await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'github.com/acme/nested-tabs/*',
      groupTitle: 'Development',
      folderTitle: 'PRs',
      color: 'blue',
    });
    const r2 = await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'acme.github.io/*',
      groupTitle: 'Research',
      folderTitle: 'Papers',
      color: 'cyan',
    });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(controller.getState().groupingRules).toHaveLength(2);

    const [id1, id2] = controller.getState().groupingRules!.map((r) => r.id);
    await controller.executeCommand({ type: 'reorderGroupingRules', orderedRuleIds: [id2!, id1!] });
    expect(controller.getState().groupingRules!.map((r) => [r.id, r.priority])).toEqual([
      [id2!, 1],
      [id1!, 2],
    ]);

    await controller.executeCommand({
      type: 'updateGroupingRule',
      ruleId: id1!,
      patch: { color: 'purple' },
    });
    expect(controller.getState().groupingRules!.find((r) => r.id === id1!)?.color).toBe('purple');

    // Apply rules to ungrouped tabs
    const applied = await controller.executeCommand({
      type: 'applyGroupingRules',
      windowId: 1,
      scope: 'ungrouped',
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(applied.affectedCount).toBe(2);

    // Tab 2 reused existing group 10 (Development) inside folder PRs
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(10);
    const devGrp = controller.getState().windows[0]!.groups.find((g) => g.title === 'Development')!;
    expect(devGrp.children.some((n) => n.kind === 'folder' && n.title === 'PRs')).toBe(true);

    // Tab 3 created new group Research (cyan) with folder Papers
    const resGrp = controller.getState().windows[0]!.groups.find((g) => g.title === 'Research')!;
    expect(resGrp.color).toBe('cyan');
    expect(resGrp.children.some((n) => n.kind === 'folder' && n.title === 'Papers')).toBe(true);

    // Protected tabs untouched
    expect(fake.tabs.find((t) => t.id === 4)?.groupId).toBe(-1);
    expect(fake.tabs.find((t) => t.id === 5)?.groupId).toBe(-1);
    expect(fake.tabs.find((t) => t.id === 6)?.groupId).toBe(-1);

    // Full Undo -> Redo round-trip
    const undone = await controller.executeCommand({ type: 'undo' });
    expect(undone.ok).toBe(true);
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(-1);
    expect(fake.tabs.find((t) => t.id === 3)?.groupId).toBe(-1);

    const redone = await controller.executeCommand({ type: 'redo' });
    expect(redone.ok).toBe(true);
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(10);
    expect(fake.groups.some((g) => g.title === 'Research')).toBe(true);

    // Delete rule removes it
    await controller.executeCommand({ type: 'deleteGroupingRule', ruleId: id2! });
    expect(controller.getState().groupingRules).toHaveLength(1);
  });

  it('enforces Focus Mode on Popup activateTab and seeds Tier 2 restart recovery focus root', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Res', url: 'https://res.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Dev', url: 'https://dev.example', pinned: false, active: false, groupId: 20, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
        { id: 20, windowId: 1, title: 'Development', color: 'blue', collapsed: false, shared: false },
      ],
      local: {
        [LOCAL_PREFERENCES_KEY]: {
          appearance: { density: 'compact', showConnectors: true, rowActions: 'hover', activeRowStyle: 'pill', theme: 'auto' },
          behavior: { closeParentPolicy: 'promote', nestUnderOpener: true },
          focus: { enabled: true, keepOpenGroupIds: [] },
        },
      },
    });
    fake.adapter.activateTab = async (tabId) => {
      for (const t of fake.tabs) t.active = t.id === tabId;
    };

    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 1 });
    await controller.hydrate();

    // User manually peeked group 20 open; now Popup switches directly to tab 2 in group 20
    const actRes = await controller.executeCommand({ type: 'activateTab', tabId: 2, windowId: 1 });
    expect(actRes.ok).toBe(true);
    expect(fake.groups.find((g) => g.id === 10)?.collapsed).toBe(true);
    expect(fake.groups.find((g) => g.id === 20)?.collapsed).toBe(false);

    // Tier 2 restart recovery with empty session bindings still seeds focus root
    const persisted: PersistedWorkspaceSnapshot = {
      version: 1,
      savedAt: 1700000000000,
      collapsedNodeIds: [],
      windows: [
        {
          pinnedUrls: [],
          groups: [
            {
              nodeId: 'g-res',
              title: 'Research',
              color: 'cyan',
              collapsed: false,
              shared: false,
              children: [
                { nodeId: 't-1', kind: 'tab', title: 'Res', normalizedUrl: 'https://res.example', rawUrl: 'https://res.example', collapsed: false, children: [] },
              ],
            },
            {
              nodeId: 'g-dev',
              title: 'Development',
              color: 'blue',
              collapsed: false,
              shared: false,
              children: [
                { nodeId: 't-2', kind: 'tab', title: 'Dev', normalizedUrl: 'https://dev.example', rawUrl: 'https://dev.example', collapsed: false, children: [] },
              ],
            },
          ],
          ungrouped: [],
        },
      ],
    };
    const fakeRestart = createFakeAdapter({
      tabs: [
        { id: 101, windowId: 1, index: 0, title: 'Res', url: 'https://res.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 102, windowId: 1, index: 1, title: 'Dev', url: 'https://dev.example', pinned: false, active: false, groupId: 20, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
        { id: 20, windowId: 1, title: 'Development', color: 'blue', collapsed: false, shared: false },
      ],
      local: {
        [LOCAL_PREFERENCES_KEY]: {
          appearance: { density: 'compact', showConnectors: true, rowActions: 'hover', activeRowStyle: 'pill', theme: 'auto' },
          behavior: { closeParentPolicy: 'promote', nestUnderOpener: true },
          focus: { enabled: true, keepOpenGroupIds: [] },
        },
      },
    });
    const driver: WorkspacePersistenceDriver = {
      getLatest: async () => persisted,
      putLatest: async () => {},
      listRecovery: async () => [],
      putRecovery: async () => {},
      deleteRecovery: async () => {},
    };
    const restartedCtrl = createWorkspaceController(fakeRestart.adapter, {
      coalesceMs: 1,
      persistence: createWorkspacePersistence(driver),
    });
    await restartedCtrl.hydrate();

    // First tabs.activated after Tier 2 recovery switches to Dev (102) -> Research (10) collapses
    for (const t of fakeRestart.tabs) t.active = t.id === 102;
    restartedCtrl.handleExternalEvent({ type: 'tabs.activated' });
    await restartedCtrl.flushPendingReconcile();
    expect(fakeRestart.groups.find((g) => g.id === 10)?.collapsed).toBe(true);
    expect(fakeRestart.groups.find((g) => g.id === 20)?.collapsed).toBe(false);
  });

  it('handles applyGroupingRules scope:all folder flattening, partial groupTabs failure, priority validation, and rules.changed echo suppression', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Nested Org', url: 'https://github.com/org/app', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Good Move', url: 'https://github.com/org/new', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Fail Move', url: 'https://fail.example/page', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Development', color: 'blue', collapsed: false, shared: false },
        { id: 20, windowId: 1, title: 'Locked', color: 'red', collapsed: false, shared: false },
      ],
    });
    fake.adapter.getTabGroup = async (gid) => fake.groups.find((g) => g.id === gid) ?? null;
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      if (groupId === 20) throw new Error('group 20 locked');
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t && groupId !== undefined) t.groupId = groupId;
      }
      return groupId ?? 99;
    };

    const controller = createWorkspaceController(fake.adapter);
    const init = await controller.hydrate();
    const gDevId = init.windows[0]!.groups.find((g) => g.chromeGroupId === 10)!.nodeId;
    const t1NodeId = init.windows[0]!.groups.find((g) => g.chromeGroupId === 10)!.children[0]!.nodeId;
    await controller.executeCommand({ type: 'createFolder', windowId: 1, parentId: gDevId, title: 'OldFolder' });
    const oldFolderId = controller.getState().windows[0]!.groups[0]!.children.find((n) => n.kind === 'folder')!.nodeId;
    await controller.executeCommand({ type: 'moveNodeToParent', nodeId: t1NodeId, targetParentId: oldFolderId });

    // Priority validation (Nit 10)
    const badZero = await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'github.com/org/*',
      groupTitle: 'Development',
      priority: 0,
    });
    expect(badZero.ok).toBe(false);
    if (!badZero.ok) expect(badZero.error.code).toBe('INVALID_PRIORITY');

    const badNeg = await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'github.com/org/*',
      groupTitle: 'Development',
      priority: -3,
    });
    expect(badNeg.ok).toBe(false);
    if (!badNeg.ok) expect(badNeg.error.code).toBe('INVALID_PRIORITY');

    const badNan = await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'github.com/org/*',
      groupTitle: 'Development',
      priority: Number.NaN,
    });
    expect(badNan.ok).toBe(false);
    if (!badNan.ok) expect(badNan.error.code).toBe('INVALID_PRIORITY');

    const r1 = await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'github.com/org/*',
      groupTitle: 'Development',
      color: 'blue',
      priority: 1,
    });
    const r2 = await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'fail.example/*',
      groupTitle: 'Locked',
      color: 'red',
      priority: 2,
    });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    const ruleId1 = controller.getState().groupingRules![0]!.id;
    const badUpdate = await controller.executeCommand({
      type: 'updateGroupingRule',
      ruleId: ruleId1,
      patch: { priority: 0 },
    });
    expect(badUpdate.ok).toBe(false);
    if (!badUpdate.ok) expect(badUpdate.error.code).toBe('INVALID_PRIORITY');

    // scope:'all' moves tab 1 out of OldFolder to group root AND moves tab 2 into Development; group 20 fails safely
    const applyRes = await controller.executeCommand({
      type: 'applyGroupingRules',
      windowId: 1,
      scope: 'all',
    });
    expect(applyRes.ok).toBe(true);
    if (applyRes.ok) expect(applyRes.affectedCount).toBe(2);
    const devGroup = controller.getState().windows[0]!.groups.find((g) => g.chromeGroupId === 10)!;
    expect(devGroup.children.some((n) => n.nodeId === t1NodeId)).toBe(true);
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(10);
    expect(fake.tabs.find((t) => t.id === 3)?.groupId).toBe(-1);

    // rules.changed echo suppression vs external update
    const revBeforeEcho = controller.getState().revision;
    controller.handleExternalEvent({
      type: 'rules.changed',
      value: controller.getState().groupingRules,
    });
    await controller.flushPendingReconcile();
    expect(controller.getState().revision).toBe(revBeforeEcho);

    const extRules = [
      { id: 'ext-1', pattern: 'docs.rs/*', groupTitle: 'Rust', color: 'orange' as const, priority: 1, enabled: true },
    ];
    controller.handleExternalEvent({ type: 'rules.changed', value: extRules });
    await controller.flushPendingReconcile();
    expect(controller.getState().groupingRules).toEqual(extRules);
  });

  it('scopes Focus Mode activation transitions strictly to the activated windowId', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'W1 Res', url: 'https://r1.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'W1 Dev', url: 'https://d1.example', pinned: false, active: false, groupId: 20, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'W1Res', color: 'cyan', collapsed: false, shared: false },
        { id: 20, windowId: 1, title: 'W1Dev', color: 'blue', collapsed: false, shared: false },
      ],
      local: {
        [LOCAL_PREFERENCES_KEY]: {
          appearance: { density: 'compact', showConnectors: true, rowActions: 'hover', activeRowStyle: 'pill', theme: 'auto' },
          behavior: { closeParentPolicy: 'promote', nestUnderOpener: true },
          focus: { enabled: true, keepOpenGroupIds: [] },
        },
      },
    });
    let showWin2 = false;
    fake.adapter.getWindows = async () =>
      showWin2 ? [{ id: 1, focused: true }, { id: 2, focused: false }] : [{ id: 1, focused: true }];
    fake.adapter.activateTab = async (tabId) => {
      for (const t of fake.tabs) {
        if (t.windowId === 1) t.active = t.id === tabId;
      }
    };

    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 1 });
    await controller.hydrate();

    // Window 2 appears before its first reconcile (lastFocusedRootByWindow has no entry for window 2)
    showWin2 = true;
    fake.tabs.push(
      { id: 3, windowId: 2, index: 0, title: 'W2 A', url: 'https://w2a.example', pinned: false, active: true, groupId: 201, audible: false, muted: false, discarded: false },
      { id: 4, windowId: 2, index: 1, title: 'W2 B', url: 'https://w2b.example', pinned: false, active: false, groupId: 202, audible: false, muted: false, discarded: false },
    );
    fake.groups.push(
      { id: 201, windowId: 2, title: 'W2A', color: 'green', collapsed: false, shared: false },
      { id: 202, windowId: 2, title: 'W2B', color: 'orange', collapsed: false, shared: false },
    );

    // Activate tab 2 in Window 1 only -> Window 1 group 10 collapses, Window 2 group 202 stays open
    await controller.executeCommand({ type: 'activateTab', tabId: 2, windowId: 1 });
    expect(fake.groups.find((g) => g.id === 10)?.collapsed).toBe(true);
    expect(fake.groups.find((g) => g.id === 20)?.collapsed).toBe(false);
    expect(fake.groups.find((g) => g.id === 202)?.collapsed).toBe(false);
  });
});

describe('WorkspaceController v1.0 manual/imported snapshots, scrubbing export, and atomic import', () => {
  it('saves scrubbed manual snapshot, retains manual/imported on restore, exports JSON, and imports rules atomically', async () => {
    let nextTabId = 50;
    let nextGroupId = 300;
    const savedRecovery = new Map<string, StoredRecoverySnapshot>();
    const driver: WorkspacePersistenceDriver = {
      getLatest: async () => null,
      putLatest: async () => {},
      listRecovery: async () => Array.from(savedRecovery.values()),
      getRecoveryById: async (id) => savedRecovery.get(id),
      putRecovery: async (entry) => {
        savedRecovery.set(entry.meta.id, entry);
      },
      deleteRecovery: async (id) => {
        savedRecovery.delete(id);
      },
    };
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Roadmap', url: 'https://example.com/project/roadmap?token=secret123#priv', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Roadmap', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake.adapter.createTab = async (props) => {
      const tab = {
        id: nextTabId++,
        windowId: props.windowId ?? 1,
        index: fake.tabs.length,
        title: 'Restored',
        url: props.url || 'about:blank',
        pinned: false,
        active: Boolean(props.active),
        groupId: -1,
        audible: false,
        muted: false,
        discarded: false,
      };
      fake.tabs.push(tab);
      return tab;
    };
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      const gid = groupId ?? nextGroupId++;
      if (!fake.groups.some((g) => g.id === gid)) {
        fake.groups.push({ id: gid, windowId: 1, title: '', color: 'grey', collapsed: false, shared: false });
      }
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = gid;
      }
      return gid;
    };
    fake.adapter.updateTabGroupMeta = async (gid, props) => {
      const g = fake.groups.find((x) => x.id === gid);
      if (!g) return;
      if (props.title !== undefined) g.title = props.title;
      if (props.color !== undefined) g.color = props.color;
      if (props.collapsed !== undefined) g.collapsed = props.collapsed;
    };

    const controller = createWorkspaceController(fake.adapter, {
      persistence: createWorkspacePersistence(driver),
    });
    await controller.hydrate();
    await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'example.com/project/*',
      groupTitle: 'Roadmap',
      color: 'blue',
    });

    // Save scrubbed manual snapshot
    const manualRes = await controller.executeCommand({
      type: 'createManualSnapshot',
      label: 'Sprint Backup',
      scrubQueryParams: true,
    });
    expect(manualRes.ok).toBe(true);
    if (!manualRes.ok) throw new Error('Expected manualRes.ok');
    expect(manualRes.snapshotId).toBeTruthy();
    expect(manualRes.affectedCount).toBe(1);
    const manualSnapId = manualRes.snapshotId!;
    const storedManual = savedRecovery.get(manualSnapId)!;
    expect(storedManual.meta.reason).toBe('manual');
    expect(storedManual.meta.label).toBe('Sprint Backup');
    expect(storedManual.meta.scrubbedQueryParams).toBe(true);
    const storedTab = storedManual.snapshot.windows[0]!.groups[0]!.children[0]!;
    expect(storedTab.kind === 'tab' ? storedTab.rawUrl : '').toBe('https://example.com/project/roadmap');

    // Restore manual snapshot -> retained in savedRecovery for reuse
    const restoreManual = await controller.executeCommand({
      type: 'restoreRecoverySnapshot',
      snapshotId: manualSnapId,
    });
    expect(restoreManual.ok).toBe(true);
    expect(savedRecovery.has(manualSnapId)).toBe(true);

    // Export missing snapshotId fails with SNAPSHOT_NOT_FOUND
    const expMissing = await controller.executeCommand({
      type: 'exportSnapshotJson',
      snapshotId: 'missing-id',
    });
    expect(expMissing.ok).toBe(false);
    if (!expMissing.ok) expect(expMissing.error.code).toBe('SNAPSHOT_NOT_FOUND');

    // Export live workspace JSON with scrubQueryParams & includeRules
    const expLive = await controller.executeCommand({
      type: 'exportSnapshotJson',
      scrubQueryParams: true,
      includeRules: true,
    });
    expect(expLive.ok).toBe(true);
    if (!expLive.ok) throw new Error('Expected expLive.ok');
    expect(expLive.exportedJson).toBeTruthy();
    expect(expLive.exportedJson).toContain('https://example.com/project/roadmap');
    expect(expLive.exportedJson).not.toContain('secret123');
    expect(expLive.exportedJson).not.toContain('#priv');

    // Reject atomic import when bundled rule uses bare private suffix *.github.io/*
    const badBundle = JSON.parse(expLive.exportedJson!);
    badBundle.groupingRules = [
      { id: 'bad-r', pattern: '*.github.io/*', groupTitle: 'Bad', color: 'red', priority: 1, enabled: true },
    ];
    const snapCountBefore = savedRecovery.size;
    const badImport = await controller.executeCommand({
      type: 'importSnapshotJson',
      json: JSON.stringify(badBundle),
      importRules: true,
    });
    expect(badImport.ok).toBe(false);
    expect(savedRecovery.size).toBe(snapCountBefore);

    // Valid import merges deduplicated rules and saves imported snapshot (retained on restore)
    const goodBundle = JSON.parse(expLive.exportedJson!);
    goodBundle.groupingRules = [
      ...goodBundle.groupingRules,
      { id: 'new-r', pattern: 'docs.rs/*', groupTitle: 'Rust', color: 'orange', priority: 2, enabled: true },
    ];
    const goodImport = await controller.executeCommand({
      type: 'importSnapshotJson',
      json: JSON.stringify(goodBundle),
      label: 'Imported Clean',
      scrubQueryParams: true,
      importRules: true,
    });
    expect(goodImport.ok).toBe(true);
    if (!goodImport.ok) throw new Error('Expected goodImport.ok');
    expect(goodImport.snapshotId).toBeTruthy();
    expect(controller.getState().groupingRules).toHaveLength(2);
    expect(savedRecovery.get(goodImport.snapshotId!)?.meta.reason).toBe('imported');

    const restoreImported = await controller.executeCommand({
      type: 'restoreRecoverySnapshot',
      snapshotId: goodImport.snapshotId!,
    });
    expect(restoreImported.ok).toBe(true);
    expect(savedRecovery.has(goodImport.snapshotId!)).toBe(true);

    // Auto ambiguous_restart snapshot IS still deleted on full restore
    savedRecovery.set('auto-1', {
      meta: { id: 'auto-1', createdAt: 1, reason: 'ambiguous_restart', windowCount: 1, tabCount: 1, folderCount: 0 },
      snapshot: storedManual.snapshot,
    });
    const restoreAuto = await controller.executeCommand({
      type: 'restoreRecoverySnapshot',
      snapshotId: 'auto-1',
    });
    expect(restoreAuto.ok).toBe(true);
    expect(savedRecovery.has('auto-1')).toBe(false);
  });

  it('avoids partial commits when setLocalStorage or saveRecoverySnapshot fails during importSnapshotJson', async () => {
    const savedRecovery = new Map<string, StoredRecoverySnapshot>();
    let failPutRecoveryOnce = false;
    const driver: WorkspacePersistenceDriver = {
      getLatest: async () => null,
      putLatest: async () => {},
      listRecovery: async () => Array.from(savedRecovery.values()),
      getRecoveryById: async (id) => savedRecovery.get(id),
      putRecovery: async (entry) => {
        if (failPutRecoveryOnce) {
          failPutRecoveryOnce = false;
          throw new Error('IDB_ABORT');
        }
        savedRecovery.set(entry.meta.id, entry);
      },
      deleteRecovery: async (id) => {
        savedRecovery.delete(id);
      },
    };
    const fake = createFakeAdapter({
      tabs: [
        {
          id: 1,
          windowId: 1,
          index: 0,
          title: 'Roadmap',
          url: 'https://example.com/project/roadmap',
          pinned: false,
          active: true,
          groupId: 10,
          audible: false,
          muted: false,
          discarded: false,
        },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Roadmap', color: 'blue', collapsed: false, shared: false },
      ],
    });
    const origSetLocal = fake.adapter.setLocalStorage;
    let failSetLocalOnce = false;
    let captureRulesWrite = false;
    let lastAttemptedRulesWrite: unknown = null;
    fake.adapter.setLocalStorage = async (k, val) => {
      if (captureRulesWrite && k === LOCAL_RULES_KEY && lastAttemptedRulesWrite === null) {
        lastAttemptedRulesWrite = structuredClone(val);
      }
      if (failSetLocalOnce && k === LOCAL_RULES_KEY) {
        failSetLocalOnce = false;
        throw new Error('QUOTA_EXCEEDED');
      }
      await origSetLocal(k, val);
    };

    const controller = createWorkspaceController(fake.adapter, {
      persistence: createWorkspacePersistence(driver),
    });
    await controller.hydrate();
    await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'example.com/project/*',
      groupTitle: 'Roadmap',
      color: 'blue',
    });

    const exp = await controller.executeCommand({
      type: 'exportSnapshotJson',
      scrubQueryParams: true,
      includeRules: true,
    });
    expect(exp.ok).toBe(true);
    if (!exp.ok) throw new Error('Expected exp.ok');
    const bundle = JSON.parse(exp.exportedJson!);
    bundle.groupingRules = [
      ...bundle.groupingRules,
      { id: 'new-r', pattern: 'docs.rs/*', groupTitle: 'Rust', color: 'orange', priority: 2, enabled: true },
    ];
    const priorRules = structuredClone(controller.getState().groupingRules);
    const priorRev = controller.getState().revision;

    // Case A: setLocalStorage fails before saveRecoverySnapshot -> no snapshot saved, no revision bump
    failSetLocalOnce = true;
    const resLocalFail = await controller.executeCommand({
      type: 'importSnapshotJson',
      json: JSON.stringify(bundle),
      importRules: true,
    });
    expect(resLocalFail.ok).toBe(false);
    if (!resLocalFail.ok) expect(resLocalFail.error.code).toBe('STORAGE_WRITE_FAILED');
    expect(savedRecovery.size).toBe(0);
    expect(controller.getState().revision).toBe(priorRev);

    // Case B: saveRecoverySnapshot fails after setLocalStorage -> rules & localStorage rolled back
    captureRulesWrite = true;
    lastAttemptedRulesWrite = null;
    failPutRecoveryOnce = true;
    const resIdbFail = await controller.executeCommand({
      type: 'importSnapshotJson',
      json: JSON.stringify(bundle),
      importRules: true,
    });
    expect(resIdbFail.ok).toBe(false);
    if (!resIdbFail.ok) expect(resIdbFail.error.code).toBe('STORAGE_WRITE_FAILED');
    expect(savedRecovery.size).toBe(0);
    expect(controller.getState().groupingRules).toEqual(priorRules);
    expect(fake.local.get(LOCAL_RULES_KEY)).toEqual(priorRules);
    expect(controller.getState().revision).toBe(priorRev);

    // Delayed storage.onChanged echo for the rolled-back candidate write must still be suppressed
    expect(lastAttemptedRulesWrite).not.toBeNull();
    controller.handleExternalEvent({
      type: 'rules.changed',
      value: lastAttemptedRulesWrite,
    });
    await controller.flushPendingReconcile();
    expect(controller.getState().groupingRules).toEqual(priorRules);
  });
});

describe('WorkspaceController v1.1 Assisted Grouping, OAuth settlement, dismissal persistence, and Undoable accept', () => {
  it('defers OAuth transit redirects, surfaces settled suggestion, persists dismissal per URL, and supports undoable accept', async () => {
    let nextGroupId = 300;
    const fake = createFakeAdapter({
      tabs: [
        {
          id: 1,
          windowId: 1,
          index: 0,
          title: 'PR #42 nested-tabs',
          url: 'https://github.com/acme/nested-tabs/pull/42',
          pinned: false,
          active: true,
          groupId: 10,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 2,
          windowId: 1,
          index: 1,
          title: 'Sign in',
          url: 'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https://github.com/acme/nested-tabs/issues/51',
          pinned: false,
          active: false,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 3,
          windowId: 1,
          index: 2,
          title: 'Shared tab',
          url: 'https://github.com/acme/team-shared/issues/2',
          pinned: false,
          active: false,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 4,
          windowId: 1,
          index: 3,
          title: 'Split protected',
          url: 'https://github.com/acme/nested-tabs/issues/99',
          pinned: false,
          active: false,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
          splitViewId: 77,
        },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Development', color: 'blue', collapsed: false, shared: false },
        { id: 20, windowId: 1, title: 'Shared Team', color: 'purple', collapsed: false, shared: true },
      ],
    });
    fake.tabs.push({
      id: 5,
      windowId: 1,
      index: 4,
      title: 'Shared PR',
      url: 'https://github.com/acme/team-shared/pull/1',
      pinned: false,
      active: false,
      groupId: 20,
      audible: false,
      muted: false,
      discarded: false,
    });
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      const gid = groupId ?? nextGroupId++;
      if (!fake.groups.some((g) => g.id === gid)) {
        fake.groups.push({ id: gid, windowId: 1, title: '', color: 'grey', collapsed: false, shared: false });
      }
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = gid;
      }
      return gid;
    };
    fake.adapter.ungroupTabs = async (tabIds) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };
    fake.adapter.moveTab = async (tabId, index) => {
      const cur = fake.tabs.findIndex((t) => t.id === tabId);
      if (cur === -1) return;
      const [moved] = fake.tabs.splice(cur, 1);
      fake.tabs.splice(Math.max(0, Math.min(index, fake.tabs.length)), 0, moved!);
      fake.tabs.forEach((t, i) => {
        t.index = i;
      });
    };
    fake.adapter.getTabGroup = async (gid) => fake.groups.find((g) => g.id === gid) ?? null;

    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();

    // While tab 2 is on accounts.google.com OAuth redirect (and tab 3 targets shared, tab 4 is split): 0 suggestions
    expect(controller.getState().suggestions ?? []).toEqual([]);

    // Settle tab 2 onto GitHub issue page
    const tab2 = fake.tabs.find((t) => t.id === 2)!;
    tab2.title = 'Issue #51 nested-tabs';
    tab2.url = 'https://github.com/acme/nested-tabs/issues/51';
    controller.handleExternalEvent({
      type: 'navigation.committed',
      tabId: 2,
      url: tab2.url,
    } as never);
    await controller.flushPendingReconcile();

    const sugs = controller.getState().suggestions ?? [];
    expect(sugs).toHaveLength(1);
    expect(sugs[0]!.tabId).toBe(2);
    expect(sugs[0]!.targetGroupTitle).toBe('Development');

    // Dismiss persists key to session storage & hides that exact URL suggestion
    const dismissRes = await controller.executeCommand({
      type: 'dismissSuggestion',
      suggestionId: sugs[0]!.id,
    } as never);
    expect(dismissRes.ok).toBe(true);
    expect(controller.getState().suggestions ?? []).toEqual([]);
    expect((fake.session.get(SESSION_DISMISSED_SUGGESTIONS_KEY) as string[] | undefined)?.length).toBe(1);

    // Navigating the same tab to a NEW matching URL surfaces a fresh suggestion
    tab2.title = 'PR #88 nested-tabs';
    tab2.url = 'https://github.com/acme/nested-tabs/pull/88';
    controller.handleExternalEvent({
      type: 'tabs.updated',
      changeInfo: { url: tab2.url, title: tab2.title },
    });
    await controller.flushPendingReconcile();

    const freshSugs = controller.getState().suggestions ?? [];
    expect(freshSugs).toHaveLength(1);
    expect(freshSugs[0]!.tabUrl).toBe(tab2.url);

    // Switching grouping mode to manual clears suggestions immediately; back to assisted restores them
    await controller.executeCommand({
      type: 'updatePreferences',
      patch: { grouping: { mode: 'manual' } } as never,
    });
    expect(controller.getState().suggestions ?? []).toEqual([]);

    await controller.executeCommand({
      type: 'updatePreferences',
      patch: { grouping: { mode: 'assisted' } } as never,
    });
    const restoredSugs = controller.getState().suggestions ?? [];
    expect(restoredSugs).toHaveLength(1);

    // Accept moves tab into native Development group and is Undoable/Redoable
    const acceptRes = await controller.executeCommand({
      type: 'acceptSuggestion',
      suggestionId: restoredSugs[0]!.id,
    } as never);
    expect(acceptRes.ok).toBe(true);
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(10);
    expect(controller.getState().suggestions ?? []).toEqual([]);

    const undoRes = await controller.executeCommand({ type: 'undo' });
    expect(undoRes.ok).toBe(true);
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(-1);

    const redoRes = await controller.executeCommand({ type: 'redo' });
    expect(redoRes.ok).toBe(true);
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(10);
  });

  it('supports rule-backed new-group acceptSuggestion and dismissAllSuggestions', async () => {
    let nextGroupId = 400;
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Figma A', url: 'https://figma.com/file/a/ui', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Figma B', url: 'https://figma.com/file/b/ux', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [],
    });
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      const gid = groupId ?? nextGroupId++;
      if (!fake.groups.some((g) => g.id === gid)) {
        fake.groups.push({ id: gid, windowId: 1, title: '', color: 'grey', collapsed: false, shared: false });
      }
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = gid;
      }
      return gid;
    };
    fake.adapter.ungroupTabs = async (tabIds) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };
    fake.adapter.updateTabGroupMeta = async (gid, props) => {
      const g = fake.groups.find((x) => x.id === gid);
      if (!g) return;
      if (props.title !== undefined) g.title = props.title;
      if (props.color !== undefined) g.color = props.color;
    };
    fake.adapter.getTabGroup = async (gid) => fake.groups.find((g) => g.id === gid) ?? null;

    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();
    await controller.executeCommand({
      type: 'addGroupingRule',
      pattern: 'figma.com/file/*',
      groupTitle: 'Design',
      folderTitle: 'Specs',
      color: 'pink',
    });

    const sugs = controller.getState().suggestions ?? [];
    expect(sugs).toHaveLength(2);
    const acceptRes = await controller.executeCommand({
      type: 'acceptSuggestion',
      suggestionId: sugs[0]!.id,
    } as never);
    expect(acceptRes.ok).toBe(true);
    const designGroup = controller.getState().windows[0]!.groups.find((g) => g.title === 'Design');
    expect(designGroup).toBeDefined();
    expect(designGroup!.color).toBe('pink');
    expect(designGroup!.children.some((c) => c.kind === 'folder' && c.title === 'Specs')).toBe(true);

    const dismissAllRes = await controller.executeCommand({
      type: 'dismissAllSuggestions',
      windowId: 1,
    } as never);
    expect(dismissAllRes.ok).toBe(true);
    expect(controller.getState().suggestions ?? []).toEqual([]);
  });

  it('handles pendingUrl relevance, nested virtual folders + subtree preserve on acceptSuggestion, new-group failure rollback, and opener value rebinding on tabs.replaced', async () => {
    expect(
      hasRelevantTabUpdate({ pendingUrl: 'https://accounts.google.com/o/oauth2/v2/auth' }),
    ).toBe(true);

    // 1. Nested virtual folder target + ungrouped parent tab with child subtree preserved
    const fake1 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'API v2 PR 1', url: 'https://github.com/acme/api-v2/pull/1', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'API v2 Issue 2', url: 'https://github.com/acme/api-v2/issues/2', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Child Spec', url: 'https://notes.example/child', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Development', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake1.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 10;
      for (const tid of tabIds) {
        const t = fake1.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake1.adapter.ungroupTabs = async (tabIds) => {
      for (const tid of tabIds) {
        const t = fake1.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };
    fake1.adapter.getTabGroup = async (gid) => fake1.groups.find((g) => g.id === gid) ?? null;

    const c1 = createWorkspaceController(fake1.adapter);
    await c1.hydrate();
    const devGroup = c1.getState().windows[0]!.groups[0]!;
    const devTabNode = devGroup.children[0]!;
    const ungTab2 = c1.getState().windows[0]!.ungrouped.find((n) => n.kind === 'tab' && n.tabId === 2)!;
    const ungTab3 = c1.getState().windows[0]!.ungrouped.find((n) => n.kind === 'tab' && n.tabId === 3)!;
    const outerRes = await c1.executeCommand({ type: 'createFolder', windowId: 1, parentId: devGroup.nodeId, title: 'Backend' });
    const outerId = c1.getState().windows[0]!.groups[0]!.children.find((c) => c.kind === 'folder' && c.title === 'Backend')!.nodeId;
    expect(outerRes.ok).toBe(true);
    await c1.executeCommand({ type: 'createFolder', windowId: 1, parentId: outerId, title: 'API v2' });
    const outerFolder = c1.getState().windows[0]!.groups[0]!.children.find((c) => c.nodeId === outerId)!;
    const nestedApiId = outerFolder.children.find((c) => c.kind === 'folder' && c.title === 'API v2')!.nodeId;
    await c1.executeCommand({ type: 'moveNodeToParent', nodeId: devTabNode.nodeId, targetParentId: nestedApiId });
    await c1.executeCommand({ type: 'moveNodeToParent', nodeId: ungTab3.nodeId, targetParentId: ungTab2.nodeId });

    const nestedSug = c1.getState().suggestions?.find((s) => s.tabId === 2);
    expect(nestedSug?.targetFolderNodeId).toBe(nestedApiId);
    const acceptNested = await c1.executeCommand({
      type: 'acceptSuggestion',
      suggestionId: nestedSug!.id,
    } as never);
    expect(acceptNested.ok).toBe(true);
    const updatedDev = c1.getState().windows[0]!.groups[0]!;
    // Must NOT create duplicate top-level API v2 folder
    expect(updatedDev.children.filter((c) => c.kind === 'folder' && c.title === 'API v2')).toHaveLength(0);
    const nestedAfter = updatedDev.children.find((c) => c.nodeId === outerId)!.children.find((c) => c.nodeId === nestedApiId)!;
    const movedTab2 = nestedAfter.children.find((c) => c.kind === 'tab' && c.tabId === 2);
    expect(movedTab2).toBeDefined();
    expect(movedTab2!.children.some((c) => c.kind === 'tab' && c.tabId === 3)).toBe(true);

    // 2. Rule-backed new-group acceptSuggestion guards groupId === -1 and rolls back meta failure
    const fake2 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Figma A', url: 'https://figma.com/file/a/ui', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [],
    });
    let returnInvalidGroupId = true;
    let failMetaOnce = false;
    let ungroupedCalled = false;
    fake2.adapter.groupTabs = async (tabIds, gid) => {
      if (returnInvalidGroupId) {
        returnInvalidGroupId = false;
        return -1;
      }
      const nextGid = gid ?? 500;
      if (!fake2.groups.some((g) => g.id === nextGid)) {
        fake2.groups.push({ id: nextGid, windowId: 1, title: '', color: 'grey', collapsed: false, shared: false });
      }
      for (const tid of tabIds) {
        const t = fake2.tabs.find((x) => x.id === tid);
        if (t) t.groupId = nextGid;
      }
      return nextGid;
    };
    fake2.adapter.ungroupTabs = async (tabIds) => {
      ungroupedCalled = true;
      for (const tid of tabIds) {
        const t = fake2.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };
    fake2.adapter.updateTabGroupMeta = async () => {
      if (failMetaOnce) {
        failMetaOnce = false;
        throw new Error('META_LOCKED');
      }
    };
    fake2.adapter.getTabGroup = async (gid) => fake2.groups.find((g) => g.id === gid) ?? null;

    const c2 = createWorkspaceController(fake2.adapter);
    await c2.hydrate();
    await c2.executeCommand({
      type: 'addGroupingRule',
      pattern: 'figma.com/file/*',
      groupTitle: 'Design',
      folderTitle: 'Specs',
      color: 'pink',
    });
    const rSug = c2.getState().suggestions![0]!;
    const badGroupRes = await c2.executeCommand({
      type: 'acceptSuggestion',
      suggestionId: rSug.id,
    } as never);
    expect(badGroupRes.ok).toBe(false);
    if (!badGroupRes.ok) expect(badGroupRes.error.code).toBe('GROUP_FAILED');

    failMetaOnce = true;
    const badMetaRes = await c2.executeCommand({
      type: 'acceptSuggestion',
      suggestionId: c2.getState().suggestions![0]!.id,
    } as never);
    expect(badMetaRes.ok).toBe(false);
    if (!badMetaRes.ok) expect(badMetaRes.error.code).toBe('GROUP_META_FAILED');
    expect(ungroupedCalled).toBe(true);
    expect(fake2.tabs[0]!.groupId).toBe(-1);

    // 3. tabs.replaced rebinds opener VALUES in knownOpenerByTabId
    const fake3 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Notes', url: 'https://docs.google.com/document/d/1', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 99, windowId: 1, index: 1, title: 'Draft', url: 'https://docs.google.com/document/d/99', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      ],
    });
    const c3 = createWorkspaceController(fake3.adapter);
    await c3.hydrate();
    await c3.executeCommand({
      type: 'updatePreferences',
      patch: {
        behavior: { nestUnderOpener: false },
        grouping: { suggestThreshold: 20 },
      },
    });
    c3.handleExternalEvent({ type: 'navigation.createdTarget', sourceTabId: 1, tabId: 99 });
    // Opener tab 1 is discarded/replaced with tab 101
    fake3.tabs[0]!.id = 101;
    c3.handleExternalEvent({ type: 'tabs.replaced', removedTabId: 1, addedTabId: 101 });
    await new Promise((r) => setTimeout(r, 0));
    await c3.flushPendingReconcile();
    const openerSug = c3.getState().suggestions?.find((s) => s.tabId === 99);
    expect(openerSug).toBeDefined();
    expect(openerSug!.signals.some((sig) => sig.id === 'opener' && sig.points === 25)).toBe(true);

    // 4. Post-group folder failure rolls back newly created group via ungroupTabs
    let markSharedOnCreate = true;
    const fake4 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Figma Z', url: 'https://figma.com/file/z/ui', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [],
    });
    let rolledBackUngroup = false;
    fake4.adapter.groupTabs = async (tabIds, gid) => {
      const nextGid = gid ?? 600;
      if (!fake4.groups.some((g) => g.id === nextGid)) {
        fake4.groups.push({
          id: nextGid,
          windowId: 1,
          title: '',
          color: 'grey',
          collapsed: false,
          shared: markSharedOnCreate,
        });
        markSharedOnCreate = false;
      }
      for (const tid of tabIds) {
        const t = fake4.tabs.find((x) => x.id === tid);
        if (t) t.groupId = nextGid;
      }
      return nextGid;
    };
    fake4.adapter.ungroupTabs = async (tabIds) => {
      rolledBackUngroup = true;
      for (const tid of tabIds) {
        const t = fake4.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };
    fake4.adapter.updateTabGroupMeta = async () => {};
    fake4.adapter.getTabGroup = async (gid) => fake4.groups.find((g) => g.id === gid) ?? null;

    const c4 = createWorkspaceController(fake4.adapter);
    await c4.hydrate();
    await c4.executeCommand({
      type: 'addGroupingRule',
      pattern: 'figma.com/file/*',
      groupTitle: 'Design',
      folderTitle: 'Specs',
      color: 'pink',
    });
    const postGroupFailRes = await c4.executeCommand({
      type: 'acceptSuggestion',
      suggestionId: c4.getState().suggestions![0]!.id,
    } as never);
    expect(postGroupFailRes.ok).toBe(false);
    expect(rolledBackUngroup).toBe(true);
    expect(fake4.tabs[0]!.groupId).toBe(-1);

    // 5. Top-to-bottom DFS pre-order picks Outer 1 -> Specs over Outer 2 -> Specs
    const fake5 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Design Home', url: 'https://design.home.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Figma Z', url: 'https://figma.com/file/z/ui', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Design', color: 'pink', collapsed: false, shared: false },
      ],
    });
    fake5.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 10;
      for (const tid of tabIds) {
        const t = fake5.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake5.adapter.getTabGroup = async (gid) => fake5.groups.find((g) => g.id === gid) ?? null;

    const c5 = createWorkspaceController(fake5.adapter);
    await c5.hydrate();
    const dGroupId = c5.getState().windows[0]!.groups[0]!.nodeId;
    await c5.executeCommand({ type: 'createFolder', windowId: 1, parentId: dGroupId, title: 'Outer 1' });
    await c5.executeCommand({ type: 'createFolder', windowId: 1, parentId: dGroupId, title: 'Outer 2' });
    const dKids = c5.getState().windows[0]!.groups[0]!.children;
    const outer1Id = dKids.find((c) => c.kind === 'folder' && c.title === 'Outer 1')!.nodeId;
    const outer2Id = dKids.find((c) => c.kind === 'folder' && c.title === 'Outer 2')!.nodeId;
    await c5.executeCommand({ type: 'createFolder', windowId: 1, parentId: outer1Id, title: 'Specs' });
    await c5.executeCommand({ type: 'createFolder', windowId: 1, parentId: outer2Id, title: 'Specs' });
    const dKidsAfter = c5.getState().windows[0]!.groups[0]!.children;
    const firstNestedSpecsId = dKidsAfter.find((c) => c.nodeId === outer1Id)!.children.find((c) => c.kind === 'folder' && c.title === 'Specs')!.nodeId;
    await c5.executeCommand({
      type: 'addGroupingRule',
      pattern: 'figma.com/file/*',
      groupTitle: 'Design',
      folderTitle: 'Specs',
      color: 'pink',
    });
    const orderSug = c5.getState().suggestions?.find((s) => s.tabId === 2);
    expect(orderSug?.targetFolderNodeId).toBe(firstNestedSpecsId);
  });
});

describe('WorkspaceController v1.2 Smart Auto, hysteresis/locks, affinity & rule promotions, Simulator, idle discard, and duplicate closure', () => {
  it('auto-groups ONLY new background ungrouped tabs after settle debounce, skips protected tabs, never increments affinity, and locks on Undo', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'PR #42 nested-tabs', url: 'https://github.com/acme/nested-tabs/pull/42', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Pre-existing Issue', url: 'https://github.com/acme/nested-tabs/issues/10', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Development', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 10;
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake.adapter.ungroupTabs = async (tabIds) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };
    fake.adapter.getTabGroup = async (gid) => fake.groups.find((g) => g.id === gid) ?? null;

    const controller = createWorkspaceController(fake.adapter, {
      coalesceMs: 5,
      autoSettleMsOverride: 25,
    } as never);
    await controller.hydrate();
    await controller.executeCommand({
      type: 'updatePreferences',
      patch: { grouping: { mode: 'auto', autoThreshold: 60, minMargin: 20, suggestThreshold: 40 } },
    });
    await new Promise((r) => setTimeout(r, 60));

    // Pre-existing ungrouped tab 2 must NOT be auto-moved
    expect(fake.tabs.find((t) => t.id === 2)?.groupId).toBe(-1);

    // Add protected NEW tabs (active, audible, autoDiscardable:false, splitViewId) + eligible background tab 20
    fake.tabs.push(
      { id: 11, windowId: 1, index: 2, title: 'Active new', url: 'https://github.com/acme/nested-tabs/issues/11', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      { id: 12, windowId: 1, index: 3, title: 'Audible new', url: 'https://github.com/acme/nested-tabs/issues/12', pinned: false, active: false, groupId: -1, audible: true, muted: false, discarded: false },
      { id: 13, windowId: 1, index: 4, title: 'NoDiscard new', url: 'https://github.com/acme/nested-tabs/issues/13', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false, autoDiscardable: false } as never,
      { id: 14, windowId: 1, index: 5, title: 'Split new', url: 'https://github.com/acme/nested-tabs/issues/14', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false, splitViewId: 9 },
      { id: 20, windowId: 1, index: 6, title: 'Issue #20 nested-tabs', url: 'https://github.com/acme/nested-tabs/issues/20', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
    );
    fake.tabs[0]!.active = false;
    controller.handleExternalEvent({ type: 'tabs.created' });
    await controller.flushPendingReconcile();
    await new Promise((r) => setTimeout(r, 80));
    await controller.flushPendingReconcile();

    expect(fake.tabs.find((t) => t.id === 11)?.groupId).toBe(-1);
    expect(fake.tabs.find((t) => t.id === 12)?.groupId).toBe(-1);
    expect(fake.tabs.find((t) => t.id === 13)?.groupId).toBe(-1);
    expect(fake.tabs.find((t) => t.id === 14)?.groupId).toBe(-1);
    expect(fake.tabs.find((t) => t.id === 20)?.groupId).toBe(10);
    expect(controller.getState().undoSummary?.undoLabel).toMatch(/Smart Auto: Development/i);
    // Smart Auto must NOT record explicit user affinity
    expect(fake.local.get(LOCAL_AFFINITY_KEY)).toBeUndefined();

    // Undo Smart Auto -> moves tab 20 back to ungrouped AND acquires manual-override lock
    const undoRes = await controller.executeCommand({ type: 'undo' });
    expect(undoRes.ok).toBe(true);
    expect(fake.tabs.find((t) => t.id === 20)?.groupId).toBe(-1);
    const lockedIds = controller.getState().lockedTabNodeIds ?? [];
    expect(lockedIds.length).toBe(1);
    expect((fake.session.get(SESSION_MANUAL_LOCKS_KEY) as string[] | undefined)?.length).toBe(1);

    // Updating URL on locked tab 20 must NOT re-group it
    fake.tabs.find((t) => t.id === 20)!.url = 'https://github.com/acme/nested-tabs/issues/21';
    controller.handleExternalEvent({ type: 'tabs.updated', changeInfo: { url: 'https://github.com/acme/nested-tabs/issues/21' } });
    await controller.flushPendingReconcile();
    await new Promise((r) => setTimeout(r, 60));
    expect(fake.tabs.find((t) => t.id === 20)?.groupId).toBe(-1);

    // Unlocking via toggleTabManualLock clears lock
    await controller.executeCommand({
      type: 'toggleTabManualLock',
      nodeId: lockedIds[0]!,
      locked: false,
    } as never);
    expect(controller.getState().lockedTabNodeIds ?? []).toEqual([]);
  });

  it('tracks explicit affinity -> rule promotion, runs simulateUrlDecision, discards only idle background tabs via alarms, and safely closes duplicates', async () => {
    const discardedIds: number[] = [];
    const alarmsSet: Array<{ name: string; periodMinutes: number }> = [];
    const alarmsCleared: string[] = [];
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Design Home', url: 'https://design.home.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Figma 1', url: 'https://figma.com/file/1/a', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Figma 2', url: 'https://figma.com/file/2/a', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 4, windowId: 1, index: 3, title: 'Figma 3', url: 'https://figma.com/file/3/a', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 5, windowId: 1, index: 4, title: 'Figma 4', url: 'https://figma.com/file/4/a', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 6, windowId: 1, index: 5, title: 'Figma 5', url: 'https://figma.com/file/5/a', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 7, windowId: 1, index: 6, title: 'Dup A', url: 'https://example.com/guide?utm_source=a', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 8, windowId: 1, index: 7, title: 'Dup B', url: 'https://example.com/guide?utm_source=b#top', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 9, windowId: 1, index: 8, title: 'NoDiscard Idle', url: 'https://nodiscard.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false, autoDiscardable: false } as never,
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Design', color: 'pink', collapsed: false, shared: false },
      ],
    });
    fake.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 10;
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake.adapter.getTabGroup = async (gid) => fake.groups.find((g) => g.id === gid) ?? null;
    (fake.adapter as { discardTab?: (id: number) => Promise<void> }).discardTab = async (id) => {
      discardedIds.push(id);
      const t = fake.tabs.find((x) => x.id === id);
      if (t) t.discarded = true;
    };
    (fake.adapter as { setPeriodicAlarm?: (name: string, m: number) => Promise<void> }).setPeriodicAlarm = async (name, periodMinutes) => {
      alarmsSet.push({ name, periodMinutes });
    };
    (fake.adapter as { clearAlarm?: (name: string) => Promise<void> }).clearAlarm = async (name) => {
      alarmsCleared.push(name);
    };
    // Backdate tabs 7, 8, 9 lastAccessed by 60 min (tab 1 is active)
    const nowRef = 1700004000000;
    fake.adapter.now = () => nowRef;
    for (const id of [7, 8, 9]) {
      (fake.tabs.find((t) => t.id === id)! as { lastAccessed?: number }).lastAccessed = nowRef - 60 * 60_000;
    }

    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();
    const designNodeId = controller.getState().windows[0]!.groups[0]!.nodeId;
    for (const tid of [2, 3, 4, 5, 6]) {
      const node = controller.getState().windows[0]!.ungrouped.find((n) => n.kind === 'tab' && n.tabId === tid)!;
      await controller.executeCommand({ type: 'moveNodeToParent', nodeId: node.nodeId, targetParentId: designNodeId });
    }

    const promos = controller.getState().rulePromotions ?? [];
    expect(promos).toHaveLength(1);
    expect(promos[0]!.groupTitle).toBe('Design');
    const promoRes = await controller.executeCommand({
      type: 'promoteAffinityToRule',
      promotionId: promos[0]!.id,
    } as never);
    expect(promoRes.ok).toBe(true);
    expect(controller.getState().groupingRules).toHaveLength(1);
    expect(controller.getState().rulePromotions ?? []).toEqual([]);

    // Live URL Decision Simulator returns ack.simulation
    const simRes = await controller.executeCommand({
      type: 'simulateUrlDecision',
      url: 'https://figma.com/file/999/spec',
      windowId: 1,
    } as never) as { ok: boolean; simulation?: { verdict: string; targetGroupTitle?: string } };
    expect(simRes.ok).toBe(true);
    expect(simRes.simulation?.verdict).toBe('rule-match');
    expect(simRes.simulation?.targetGroupTitle).toBe('Design');

    // Opt-in idle discard alarm registration + execution skips active(1) and autoDiscardable:false(9)
    await controller.executeCommand({
      type: 'updatePreferences',
      patch: { lifecycle: { idleDiscardEnabled: true, idleDiscardMinutes: 30 } } as never,
    });
    expect(alarmsSet.some((a) => a.name === IDLE_DISCARD_ALARM_NAME)).toBe(true);
    controller.handleExternalEvent({ type: 'alarm.fired', name: IDLE_DISCARD_ALARM_NAME } as never);
    await controller.flushPendingReconcile();
    expect(discardedIds).toContain(7);
    expect(discardedIds).toContain(8);
    expect(discardedIds).not.toContain(1);
    expect(discardedIds).not.toContain(9);

    await controller.executeCommand({
      type: 'updatePreferences',
      patch: { lifecycle: { idleDiscardEnabled: false } } as never,
    });
    expect(alarmsCleared).toContain(IDLE_DISCARD_ALARM_NAME);

    // Safe duplicate closure closes exactly 1 duplicate tab (7 or 8)
    const dupRes = await controller.executeCommand({
      type: 'closeDuplicateTabs',
      windowId: 1,
    } as never);
    expect(dupRes.ok).toBe(true);
    if (dupRes.ok) expect(dupRes.affectedCount).toBe(1);
    const remainingDupes = fake.tabs.filter((t) => t.id === 7 || t.id === 8);
    expect(remainingDupes).toHaveLength(1);
  });

  it('hardens Smart Auto new-group folderTitle, nested/folder moveNodeToParent locks & affinity, toggleTabManualLock validation, and closeDuplicateTabs errors', async () => {
    // 1. Smart Auto rule-backed new-group match with folderTitle creates the subfolder
    const fake1 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Home', url: 'https://example.com', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [],
    });
    fake1.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 700;
      if (!fake1.groups.some((g) => g.id === target)) {
        fake1.groups.push({ id: target, windowId: 1, title: '', color: 'grey', collapsed: false, shared: false });
      }
      for (const tid of tabIds) {
        const t = fake1.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake1.adapter.updateTabGroupMeta = async (gid, patch) => {
      const g = fake1.groups.find((x) => x.id === gid);
      if (g && patch.title !== undefined) g.title = patch.title;
      if (g && patch.color !== undefined) g.color = patch.color;
    };
    fake1.adapter.getTabGroup = async (gid) => fake1.groups.find((g) => g.id === gid) ?? null;
    const c1 = createWorkspaceController(fake1.adapter, { autoSettleMsOverride: 5 });
    await c1.hydrate();
    await c1.executeCommand({
      type: 'updatePreferences',
      patch: { grouping: { mode: 'auto', settleDebounceMs: 250 } },
    });
    await c1.executeCommand({
      type: 'addGroupingRule',
      pattern: 'figma.com/file/*',
      groupTitle: 'Design',
      folderTitle: 'Specs',
      color: 'pink',
    });
    fake1.tabs.push({
      id: 2,
      windowId: 1,
      index: 1,
      title: 'Wireframes',
      url: 'https://figma.com/file/abc/wireframes',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    });
    c1.handleExternalEvent({ type: 'tabs.created' });
    await c1.flushPendingReconcile();
    await new Promise((r) => setTimeout(r, 50));
    await c1.flushPendingReconcile();
    const designGrp = c1.getState().windows[0]!.groups.find((g) => g.title === 'Design');
    expect(designGrp).toBeDefined();
    const specsFolder = designGrp!.children.find((n) => n.kind === 'folder' && n.title === 'Specs');
    expect(specsFolder).toBeDefined();
    expect(specsFolder!.children.some((n) => n.kind === 'tab' && n.tabId === 2)).toBe(true);

    // 2. Moving a nested tab / folder subtree to Ungrouped locks TabNodes only (never folderId),
    // clears pending suggestions for locked tabs, and moving nested tab into a group unlocks + records affinity
    const fake2 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Repo PR', url: 'https://github.com/acme/repo/pull/1', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Repo Issue', url: 'https://github.com/acme/repo/issues/2', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Figma A', url: 'https://figma.com/file/a/spec', pinned: false, active: false, groupId: 20, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Dev', color: 'blue', collapsed: false, shared: false },
        { id: 20, windowId: 1, title: 'Design', color: 'pink', collapsed: false, shared: false },
      ],
    });
    fake2.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 10;
      for (const tid of tabIds) {
        const t = fake2.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake2.adapter.ungroupTabs = async (tabIds) => {
      for (const tid of tabIds) {
        const t = fake2.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };
    fake2.adapter.getTabGroup = async (gid) => fake2.groups.find((g) => g.id === gid) ?? null;
    const c2 = createWorkspaceController(fake2.adapter);
    await c2.hydrate();
    const devGrpId = c2.getState().windows[0]!.groups.find((g) => g.title === 'Dev')!.nodeId;
    const designGrpId = c2.getState().windows[0]!.groups.find((g) => g.title === 'Design')!.nodeId;
    await c2.executeCommand({
      type: 'createFolder',
      windowId: 1,
      parentId: devGrpId,
      title: 'Sub',
    });
    const subFolderId = c2
      .getState()
      .windows[0]!.groups.find((g) => g.nodeId === devGrpId)!
      .children.find((n) => n.kind === 'folder' && n.title === 'Sub')!.nodeId;
    const tab2NodeId = c2.getState().windows[0]!.groups[0]!.children.find((n) => n.kind === 'tab' && n.tabId === 2)!.nodeId;
    await c2.executeCommand({ type: 'moveNodeToParent', nodeId: tab2NodeId, targetParentId: subFolderId });
    await c2.executeCommand({ type: 'moveNodeToParent', nodeId: subFolderId, targetParentId: null, moveMode: 'subtree' });
    const locksAfterFolder = c2.getState().lockedTabNodeIds ?? [];
    expect(locksAfterFolder).toContain(tab2NodeId);
    expect(locksAfterFolder).not.toContain(subFolderId);
    expect((c2.getState().suggestions ?? []).some((s) => s.tabNodeId === tab2NodeId)).toBe(false);

    // Move nested tab (inside folder in Ungrouped) into Design group -> unlocks it & records affinity
    await c2.executeCommand({ type: 'moveNodeToParent', nodeId: tab2NodeId, targetParentId: designGrpId });
    expect(c2.getState().lockedTabNodeIds ?? []).not.toContain(tab2NodeId);

    // 3. toggleTabManualLock rejects unknown/non-tab nodeId when locking, idempotent when unlocking
    const badLockUnknown = await c2.executeCommand({
      type: 'toggleTabManualLock',
      nodeId: 'no-such-node',
      locked: true,
    } as never);
    expect(badLockUnknown.ok).toBe(false);
    if (!badLockUnknown.ok) expect(badLockUnknown.error.code).toBe('NODE_NOT_FOUND');

    const badLockFolder = await c2.executeCommand({
      type: 'toggleTabManualLock',
      nodeId: subFolderId,
      locked: true,
    } as never);
    expect(badLockFolder.ok).toBe(false);
    if (!badLockFolder.ok) expect(badLockFolder.error.code).toBe('NODE_NOT_FOUND');

    const okUnlockMissing = await c2.executeCommand({
      type: 'toggleTabManualLock',
      nodeId: 'no-such-node',
      locked: false,
    } as never);
    expect(okUnlockMissing.ok).toBe(true);

    // 4. closeDuplicateTabs surfaces failure when closeTabs / closeTab fails
    const fake4 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Guide 1', url: 'https://example.com/guide?utm_source=a', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Guide 2', url: 'https://example.com/guide?utm_source=b', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [],
    });
    fake4.adapter.closeTabs = async () => {
      throw new Error('tab close denied');
    };
    const c4 = createWorkspaceController(fake4.adapter);
    await c4.hydrate();
    const failBatchRes = await c4.executeCommand({ type: 'closeDuplicateTabs', windowId: 1 } as never);
    expect(failBatchRes.ok).toBe(false);
    if (!failBatchRes.ok) expect(failBatchRes.error.code).toBe('CHROME_TAB_OP_FAILED');

    const fake5 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Guide 1', url: 'https://example.com/guide?utm_source=a', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Guide 2', url: 'https://example.com/guide?utm_source=b', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [],
    });
    delete fake5.adapter.closeTabs;
    fake5.adapter.closeTab = async () => {
      throw new Error('single close denied');
    };
    const c5 = createWorkspaceController(fake5.adapter);
    await c5.hydrate();
    const failSingleRes = await c5.executeCommand({ type: 'closeDuplicateTabs', windowId: 1 } as never);
    expect(failSingleRes.ok).toBe(false);
    if (!failSingleRes.ok) expect(failSingleRes.error.code).toBe('CHROME_TAB_OP_FAILED');
  });

  it('addresses all 15 v1.2 Helium review findings (nested locks, intra-group affinity, alarm hydration, auto suggest cards, pre-opt-in eligibility, debounce reset, child protections, new-group affinity, tab activity persistence, rule priority & import promotions, live dup check, affinity bounds)', async () => {
    // 1. Major #1 & Minor #3: nested folder inside Ungrouped locks (never unlocks);
    //    nesting onto sibling TabNode in mutable group unlocks + records affinity;
    //    intra-group move/reorder does NOT inflate affinity counters.
    const fake1 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Design Home', url: 'https://figma.com/file/1/home', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Design Two', url: 'https://figma.com/file/2/two', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Loose Spec', url: 'https://figma.com/file/3/spec', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Design', color: 'pink', collapsed: false, shared: false },
      ],
    });
    fake1.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 10;
      for (const tid of tabIds) {
        const t = fake1.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake1.adapter.ungroupTabs = async (tabIds) => {
      for (const tid of tabIds) {
        const t = fake1.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };
    fake1.adapter.getTabGroup = async (gid) => fake1.groups.find((g) => g.id === gid) ?? null;
    const c1 = createWorkspaceController(fake1.adapter);
    await c1.hydrate();
    const gDesign = c1.getState().windows[0]!.groups[0]!;
    const tab1NodeId = gDesign.children.find((n) => n.kind === 'tab' && n.tabId === 1)!.nodeId;
    const tab2NodeId = gDesign.children.find((n) => n.kind === 'tab' && n.tabId === 2)!.nodeId;
    const tab3NodeId = c1.getState().windows[0]!.ungrouped.find((n) => n.kind === 'tab' && n.tabId === 3)!.nodeId;

    // Intra-group move of tab2 onto tab1 must NOT record affinity
    await c1.executeCommand({ type: 'moveNodeToParent', nodeId: tab2NodeId, targetParentId: tab1NodeId });
    expect(fake1.local.get(LOCAL_AFFINITY_KEY)).toBeUndefined();

    // Create folder inside Ungrouped, lock tab3, move tab2 from Design into Ungrouped folder -> locks tab2,
    // move locked tab3 into Ungrouped folder -> tab3 stays locked
    await c1.executeCommand({ type: 'createFolder', windowId: 1, parentId: null, title: 'Loose Folder' });
    const looseFolderId = c1.getState().windows[0]!.ungrouped.find((n) => n.kind === 'folder' && n.title === 'Loose Folder')!.nodeId;
    await c1.executeCommand({ type: 'toggleTabManualLock', nodeId: tab3NodeId, locked: true } as never);
    await c1.executeCommand({ type: 'moveNodeToParent', nodeId: tab2NodeId, targetParentId: looseFolderId });
    await c1.executeCommand({ type: 'moveNodeToParent', nodeId: tab3NodeId, targetParentId: looseFolderId });
    expect(c1.getState().lockedTabNodeIds).toContain(tab2NodeId);
    expect(c1.getState().lockedTabNodeIds).toContain(tab3NodeId);

    // Move locked tab3 onto sibling TabNode tab1 inside Design -> unlocks tab3 AND records positive affinity
    await c1.executeCommand({ type: 'moveNodeToParent', nodeId: tab3NodeId, targetParentId: tab1NodeId });
    expect(c1.getState().lockedTabNodeIds).not.toContain(tab3NodeId);
    const aff1 = fake1.local.get(LOCAL_AFFINITY_KEY) as Array<{ accepted: number }> | undefined;
    expect(aff1?.length).toBeGreaterThanOrEqual(1);
    expect(aff1![0]!.accepted).toBe(1);

    // 2. Major #2 & Minor #8: ensureHydrated syncs idle discard alarm when enabled, and reconcile persists SESSION_TAB_ACTIVITY_KEY
    const alarmsSet2: Array<{ name: string; periodMinutes: number }> = [];
    const fake2 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Active', url: 'https://example.com', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      local: {
        [LOCAL_PREFERENCES_KEY]: {
          lifecycle: { idleDiscardEnabled: true, idleDiscardMinutes: 10, showDuplicateBadges: true },
        },
      },
    });
    fake2.adapter.setPeriodicAlarm = async (name, periodMinutes) => {
      alarmsSet2.push({ name, periodMinutes });
    };
    const c2 = createWorkspaceController(fake2.adapter);
    await c2.hydrate();
    expect(alarmsSet2).toEqual([{ name: IDLE_DISCARD_ALARM_NAME, periodMinutes: 10 }]);
    expect(fake2.session.get(SESSION_TAB_ACTIVITY_KEY)).toBeDefined();

    // 3. Minor #4 & Minor #5: pre-opt-in tab created in assisted mode does NOT auto-group when switching to auto;
    //    auto mode still surfaces borderline suggest-band cards (and suppresses would-auto pending new tab cards)
    const fake3 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Repo PR', url: 'https://github.com/acme/repo/pull/1', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Dev', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake3.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 10;
      for (const tid of tabIds) {
        const t = fake3.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake3.adapter.getTabGroup = async (gid) => fake3.groups.find((g) => g.id === gid) ?? null;
    const c3 = createWorkspaceController(fake3.adapter, { coalesceMs: 5, autoSettleMsOverride: 30 } as never);
    await c3.hydrate();
    // Create tab 2 while in 'assisted' mode
    fake3.tabs.push({
      id: 2,
      windowId: 1,
      index: 1,
      title: 'Pre-opt-in Issue',
      url: 'https://github.com/acme/repo/issues/2',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    });
    c3.handleExternalEvent({ type: 'tabs.created' });
    await c3.flushPendingReconcile();
    // Switch to 'auto' with low threshold
    await c3.executeCommand({
      type: 'updatePreferences',
      patch: { grouping: { mode: 'auto', autoThreshold: 55, minMargin: 20, suggestThreshold: 30 } },
    });
    await new Promise((r) => setTimeout(r, 70));
    await c3.flushPendingReconcile();
    expect(fake3.tabs.find((t) => t.id === 2)?.groupId).toBe(-1);
    // Borderline/pre-existing suggestion card still surfaces in 'auto' mode
    expect((c3.getState().suggestions ?? []).some((s) => s.tabId === 2)).toBe(true);

    // 4. Minor #6: navigation.committed resets debounce timer; protected nested child blocks Smart Auto subtree move
    const fake4 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Dev PR', url: 'https://github.com/acme/repo/pull/1', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Dev', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake4.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 10;
      for (const tid of tabIds) {
        const t = fake4.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake4.adapter.getTabGroup = async (gid) => fake4.groups.find((g) => g.id === gid) ?? null;
    const c4 = createWorkspaceController(fake4.adapter, { coalesceMs: 5, autoSettleMsOverride: 70 } as never);
    await c4.hydrate();
    await c4.executeCommand({
      type: 'updatePreferences',
      patch: { grouping: { mode: 'auto', autoThreshold: 55, minMargin: 20, suggestThreshold: 30 } },
    });
    // Add parent tab 20 + child tab 21 (audible!) nested inside 20 via opener link
    fake4.tabs.push(
      { id: 20, windowId: 1, index: 1, title: 'Dev Parent Issue', url: 'https://github.com/acme/repo/issues/20', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      { id: 21, windowId: 1, index: 2, title: 'Audio Child', url: 'https://example.com/audio', pinned: false, active: false, groupId: -1, audible: true, muted: false, discarded: false },
    );
    c4.handleExternalEvent({ type: 'tabs.created' });
    await c4.flushPendingReconcile();
    const p20Node = c4.getState().windows[0]!.ungrouped.find((n) => n.kind === 'tab' && n.tabId === 20)!.nodeId;
    const c21Node = c4.getState().windows[0]!.ungrouped.find((n) => n.kind === 'tab' && n.tabId === 21)!.nodeId;
    await c4.executeCommand({ type: 'moveNodeToParent', nodeId: c21Node, targetParentId: p20Node });
    await new Promise((r) => setTimeout(r, 110));
    await c4.flushPendingReconcile();
    expect(fake4.tabs.find((t) => t.id === 20)?.groupId).toBe(-1);

    // Debounce reset test with new ungrouped tab 30
    fake4.tabs.push({
      id: 30,
      windowId: 1,
      index: 3,
      title: 'Dev Issue 30',
      url: 'https://github.com/acme/repo/issues/30',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    });
    c4.handleExternalEvent({ type: 'tabs.created' });
    await c4.flushPendingReconcile();
    await new Promise((r) => setTimeout(r, 40));
    c4.handleExternalEvent({ type: 'navigation.committed', tabId: 30 } as never);
    await new Promise((r) => setTimeout(r, 45));
    // Must NOT have fired yet because navigation.committed reset the 70ms debounce
    expect(fake4.tabs.find((t) => t.id === 30)?.groupId).toBe(-1);
    await new Promise((r) => setTimeout(r, 55));
    expect(fake4.tabs.find((t) => t.id === 30)?.groupId).toBe(10);

    // 5. Minor #7: acceptSuggestion rule-backed new-group branch records positive explicit affinity
    const fake5 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Figma Z', url: 'https://figma.com/file/z/ui', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [],
    });
    fake5.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 800;
      if (!fake5.groups.some((g) => g.id === target)) {
        fake5.groups.push({ id: target, windowId: 1, title: '', color: 'grey', collapsed: false, shared: false });
      }
      for (const tid of tabIds) {
        const t = fake5.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake5.adapter.updateTabGroupMeta = async (gid, patch) => {
      const g = fake5.groups.find((x) => x.id === gid);
      if (g && patch.title !== undefined) g.title = patch.title;
      if (g && patch.color !== undefined) g.color = patch.color;
    };
    fake5.adapter.getTabGroup = async (gid) => fake5.groups.find((g) => g.id === gid) ?? null;
    const c5 = createWorkspaceController(fake5.adapter);
    await c5.hydrate();
    await c5.executeCommand({
      type: 'addGroupingRule',
      pattern: 'figma.com/file/*',
      groupTitle: 'Design',
      color: 'pink',
    });
    const sug5 = c5.getState().suggestions![0]!;
    await c5.executeCommand({ type: 'acceptSuggestion', suggestionId: sug5.id });
    const aff5 = fake5.local.get(LOCAL_AFFINITY_KEY) as Array<{ accepted: number; groupTitle: string }> | undefined;
    expect(aff5?.some((r) => r.groupTitle === 'Design' && r.accepted === 1)).toBe(true);

    // 6. Minor #10: promoteAffinityToRule uses maxPriority + 1, and importSnapshotJson refreshes rulePromotions
    const fake6 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Design Home', url: 'https://design.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Design', color: 'pink', collapsed: false, shared: false },
      ],
      local: {
        [LOCAL_RULES_KEY]: [
          { id: 'r-gap', pattern: 'notion.so/*', groupTitle: 'Notes', color: 'grey', priority: 10, enabled: true },
        ],
        [LOCAL_AFFINITY_KEY]: [
          { key: 'domain:figma.com|design', source: 'domain', pattern: 'figma.com/*', groupTitle: 'Design', color: 'pink', accepted: 5, rejected: 0, updatedAt: 1 },
          { key: 'bad-neg', source: 'domain', pattern: 'bad.com/*', groupTitle: 'Bad', color: 'blue', accepted: -3, rejected: 1.5, updatedAt: 1 },
        ],
      },
    });
    const c6 = createWorkspaceController(fake6.adapter);
    await c6.hydrate();
    // Invalid negative affinity record was dropped by parseAffinityRecords (Nit #13)
    expect(c6.getState().rulePromotions).toHaveLength(1);
    const promoId = c6.getState().rulePromotions![0]!.id;
    await c6.executeCommand({ type: 'promoteAffinityToRule', promotionId: promoId } as never);
    const promoted = c6.getState().groupingRules!.find((r) => r.pattern === 'figma.com/*');
    expect(promoted?.priority).toBe(11);

    // importSnapshotJson refreshes rulePromotions
    const fake6b = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Home', url: 'https://example.com', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      local: {
        [LOCAL_AFFINITY_KEY]: [
          { key: 'domain:figma.com|design', source: 'domain', pattern: 'figma.com/*', groupTitle: 'Design', color: 'pink', accepted: 5, rejected: 0, updatedAt: 1 },
        ],
      },
    });
    const memStore = new Map<string, StoredRecoverySnapshot>();
    const fakePersist = createWorkspacePersistence({
      getLatest: async () => null,
      putLatest: async () => {},
      listRecovery: async () => Array.from(memStore.values()),
      getRecoveryById: async (id) => memStore.get(id) ?? null,
      putRecovery: async (rec) => { memStore.set(rec.meta.id, rec); },
      deleteRecovery: async (id) => { memStore.delete(id); },
      getUndoJournal: async () => ({ version: 1, undo: [], redo: [] }),
      putUndoJournal: async () => {},
    });
    const c6b = createWorkspaceController(fake6b.adapter, { persistence: fakePersist });
    await c6b.hydrate();
    expect(c6b.getState().rulePromotions).toHaveLength(1);
    const bundle = JSON.stringify({
      format: 'nested-tabs-snapshot',
      version: 1,
      exportedAt: 1700000000000,
      scrubbedQueryParams: true,
      snapshot: {
        version: 1,
        savedAt: 1700000000000,
        collapsedNodeIds: [],
        windows: [
          {
            pinnedUrls: [],
            groups: [],
            ungrouped: [
              {
                nodeId: 'n1',
                kind: 'tab',
                title: 'Home',
                rawUrl: 'https://example.com',
                normalizedUrl: 'https://example.com/',
                collapsed: false,
                children: [],
              },
            ],
          },
        ],
      },
      groupingRules: [
        { id: 'imp-r1', pattern: 'figma.com/*', groupTitle: 'Design', color: 'pink', priority: 1, enabled: true },
      ],
    });
    const impRes = await c6b.executeCommand({ type: 'importSnapshotJson', json: bundle, importRules: true });
    expect(impRes.ok).toBe(true);
    expect(c6b.getState().rulePromotions ?? []).toEqual([]);

    // 7. Nit #13: closeDuplicateTabs re-checks live tab protections (just became audible)
    const closedDupIds: number[] = [];
    const fake7 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Guide 1', url: 'https://example.com/guide?utm_source=a', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Guide 2', url: 'https://example.com/guide?utm_source=b', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    fake7.adapter.closeTabs = async (ids) => { closedDupIds.push(...ids); };
    const c7 = createWorkspaceController(fake7.adapter);
    await c7.hydrate();
    // Tab 2 turns audible before closeDuplicateTabs runs (stale cached state still has audible=false)
    fake7.tabs[1]!.audible = true;
    const dupLiveRes = await c7.executeCommand({ type: 'closeDuplicateTabs', windowId: 1 } as never);
    expect(dupLiveRes.ok).toBe(true);
    if (dupLiveRes.ok) expect(dupLiveRes.affectedCount).toBe(0);
    expect(closedDupIds).toEqual([]);
  });

  it('fixes v1.2 re-review residual Nits: live duplicate survivor guard, immediate suggestion refresh on positive affinity, recency-ordered affinity cap, and addGroupingRule priority clamp', async () => {
    // 1. Nit 1: survivor tab closes/navigates away before closeDuplicateTabs runs -> keep last live copy alive
    const closedIds: number[] = [];
    const fake1 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Guide 1', url: 'https://example.com/guide?utm_source=a', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Guide 2', url: 'https://example.com/guide?utm_source=b', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
    });
    fake1.adapter.closeTabs = async (ids) => { closedIds.push(...ids); };
    const c1 = createWorkspaceController(fake1.adapter);
    await c1.hydrate();
    // Planned survivor (tab 1) navigates to a unique URL before closeDuplicateTabs fetches live tabs
    fake1.tabs[0]!.url = 'https://example.com/other';
    const dupRes = await c1.executeCommand({ type: 'closeDuplicateTabs', windowId: 1 } as never);
    expect(dupRes.ok).toBe(true);
    if (dupRes.ok) expect(dupRes.affectedCount).toBe(0);
    expect(closedIds).toEqual([]);

    // 2. Nit 2: positive affinity updates recompute state.suggestions immediately
    const fake2 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Design Home', url: 'https://designkit.example/home', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Kit 2', url: 'https://designkit.example/item/2', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Kit 3', url: 'https://designkit.example/item/3', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 4, windowId: 1, index: 3, title: 'Kit 4', url: 'https://designkit.example/item/4', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 5, windowId: 1, index: 4, title: 'Kit 5', url: 'https://designkit.example/item/5', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 6, windowId: 1, index: 5, title: 'Kit 6', url: 'https://designkit.example/item/6', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 7, windowId: 1, index: 6, title: 'Kit 7', url: 'https://designkit.example/item/7', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Design', color: 'pink', collapsed: false, shared: false },
      ],
    });
    fake2.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 10;
      for (const tid of tabIds) {
        const t = fake2.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake2.adapter.getTabGroup = async (gid) => fake2.groups.find((g) => g.id === gid) ?? null;
    const c2 = createWorkspaceController(fake2.adapter);
    await c2.hydrate();
    await c2.executeCommand({
      type: 'updatePreferences',
      patch: { grouping: { suggestThreshold: 20 } },
    });
    const designId = c2.getState().windows[0]!.groups[0]!.nodeId;
    for (const tid of [2, 3, 4, 5]) {
      const node = c2.getState().windows[0]!.ungrouped.find((n) => n.kind === 'tab' && n.tabId === tid)!;
      await c2.executeCommand({ type: 'moveNodeToParent', nodeId: node.nodeId, targetParentId: designId });
    }
    const beforeBoostScore = c2.getState().suggestions?.find((s) => s.tabId === 7)?.score ?? 0;
    const tab6Node = c2.getState().windows[0]!.ungrouped.find((n) => n.kind === 'tab' && n.tabId === 6)!;
    await c2.executeCommand({ type: 'moveNodeToParent', nodeId: tab6Node.nodeId, targetParentId: designId });
    const afterBoostSug = c2.getState().suggestions?.find((s) => s.tabId === 7);
    expect(afterBoostSug?.signals.some((sig) => sig.id === 'affinity' && sig.points > 0)).toBe(true);
    expect((afterBoostSug?.score ?? 0)).toBeGreaterThan(beforeBoostScore);

    // 3. Nit 3: parseAffinityRecords preserves newest records by updatedAt when >500 entries are out of order
    const manyAffinity = Array.from({ length: 505 }, (_, i) => ({
      key: `domain:site${i}.example|design`,
      source: 'domain' as const,
      pattern: `site${i}.example/*`,
      groupTitle: 'Design',
      color: 'pink' as const,
      accepted: 5,
      rejected: 0,
      updatedAt: i === 0 ? 999_999 : i + 1,
    }));
    const fake3 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Design Home', url: 'https://site0.example/home', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Site0', url: 'https://site0.example/page', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Design', color: 'pink', collapsed: false, shared: false },
      ],
      local: { [LOCAL_AFFINITY_KEY]: manyAffinity },
    });
    const c3 = createWorkspaceController(fake3.adapter);
    await c3.hydrate();
    await c3.executeCommand({
      type: 'updatePreferences',
      patch: { grouping: { suggestThreshold: 20 } },
    });
    const site0Sug = c3.getState().suggestions?.find((s) => s.tabId === 2);
    expect(site0Sug?.signals.some((sig) => sig.id === 'affinity' && sig.points > 0)).toBe(true);

    // 4. Adjacent note: addGroupingRule clamps default maxPriority + 1 to 9999
    const fake4 = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Home', url: 'https://example.com', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      local: {
        [LOCAL_RULES_KEY]: [
          { id: 'r-max', pattern: 'notion.so/*', groupTitle: 'Notes', color: 'grey', priority: 9999, enabled: true },
        ],
      },
    });
    const c4 = createWorkspaceController(fake4.adapter);
    await c4.hydrate();
    const addRes = await c4.executeCommand({
      type: 'addGroupingRule',
      pattern: 'figma.com/*',
      groupTitle: 'Design',
      color: 'pink',
    });
    expect(addRes.ok).toBe(true);
    expect(c4.getState().groupingRules?.find((r) => r.pattern === 'figma.com/*')?.priority).toBe(9999);
  });

  it('resyncs sibling windows against fresh snapshots when opener groupTabs fails mid-flight (Minor 1)', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Opener', url: 'https://example.com/1', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 2, index: 0, title: 'Win2 Keep', url: 'https://example.com/3', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 4, windowId: 2, index: 1, title: 'Win2 Removed', url: 'https://example.com/4', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake.adapter.getWindows = async () => [
      { id: 1, focused: true },
      { id: 2, focused: false },
    ];
    let mutated = false;
    const origGroupTabs = fake.adapter.groupTabs;
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      if (!mutated) {
        mutated = true;
        // Mutate sibling window 2 mid-retry before post-failure getTabs() refresh runs.
        const idx = fake.tabs.findIndex((t) => t.id === 4);
        if (idx !== -1) fake.tabs.splice(idx, 1);
        fake.tabs.push({
          id: 5,
          windowId: 2,
          index: 1,
          title: 'Win2 Added',
          url: 'https://example.com/5',
          pinned: false,
          active: false,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        });
      }
      if (groupId === 10) {
        throw new Error('group 10 transiently locked');
      }
      return origGroupTabs ? origGroupTabs(tabIds, groupId) : -1;
    };

    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 5, maxCoalesceMs: 20 });
    await controller.hydrate();
    fake.tabs.push({
      id: 2,
      windowId: 1,
      index: 1,
      title: 'Child',
      url: 'https://example.com/2',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    });
    vi.useFakeTimers();
    try {
      controller.handleExternalEvent({ type: 'navigation.createdTarget', sourceTabId: 1, tabId: 2 });
      controller.handleExternalEvent({ type: 'tabs.created' });
      await vi.advanceTimersByTimeAsync(25);
    } finally {
      vi.useRealTimers();
    }

    const win2 = controller.getState().windows.find((w) => w.windowId === 2)!;
    const win2TabIds = win2.ungrouped.filter((n) => n.kind === 'tab').map((n) => n.tabId);
    expect(win2TabIds).toEqual([3, 5]);
    const savedBindings = fake.session.get('nt_bindings_v1') as { tabToNodeId: Record<string, string> };
    expect(savedBindings.tabToNodeId['4']).toBeUndefined();
    expect(savedBindings.tabToNodeId['5']).toBeTruthy();
  });

  it('restores sibling tab order in both tree and Chrome strip on undo and redo', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Work A', url: 'https://example.com/1', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Work B', url: 'https://example.com/2', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 2, title: 'Loose A', url: 'https://example.com/3', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
        { id: 4, windowId: 1, index: 3, title: 'Loose B', url: 'https://example.com/4', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false, shared: false },
      ],
    });
    fake.adapter.moveTab = async (tabId, index) => {
      const moved = fake.tabs.find((t) => t.id === tabId);
      if (!moved) return;
      const winTabs = fake.tabs
        .filter((t) => t.windowId === moved.windowId && t.id !== tabId)
        .sort((a, b) => a.index - b.index);
      const clamped = Math.max(0, Math.min(index, winTabs.length));
      winTabs.splice(clamped, 0, moved);
      winTabs.forEach((t, i) => {
        t.index = i;
      });
    };

    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();

    const getGroupStateIds = () => {
      const win = controller.getState().windows[0]!;
      const group = win.groups.find((g) => g.chromeGroupId === 10)!;
      return group.children.filter((n) => n.kind === 'tab').map((n) => n.tabId);
    };
    const getGroupStripIds = () =>
      fake.tabs
        .filter((t) => t.windowId === 1 && t.groupId === 10)
        .sort((a, b) => a.index - b.index)
        .map((t) => t.id);
    const getUngroupedStateIds = () =>
      controller.getState().windows[0]!.ungrouped.filter((n) => n.kind === 'tab').map((n) => n.tabId);
    const getUngroupedStripIds = () =>
      fake.tabs
        .filter((t) => t.windowId === 1 && t.groupId === -1)
        .sort((a, b) => a.index - b.index)
        .map((t) => t.id);

    const group10Node = controller.getState().windows[0]!.groups.find((g) => g.chromeGroupId === 10)!;
    const workANode = group10Node.children.find((n) => n.kind === 'tab' && n.tabId === 1)!;

    const moveGroupRes = await controller.executeCommand({
      type: 'moveNodeToParent',
      nodeId: workANode.nodeId,
      targetParentId: group10Node.nodeId,
      moveMode: 'subtree',
    });
    expect(moveGroupRes.ok).toBe(true);
    expect(getGroupStateIds()).toEqual([2, 1]);
    expect(getGroupStripIds()).toEqual([2, 1]);

    const undoGroupRes = await controller.executeCommand({ type: 'undo' });
    expect(undoGroupRes.ok).toBe(true);
    expect(getGroupStateIds()).toEqual([1, 2]);
    expect(getGroupStripIds()).toEqual([1, 2]);

    const redoGroupRes = await controller.executeCommand({ type: 'redo' });
    expect(redoGroupRes.ok).toBe(true);
    expect(getGroupStateIds()).toEqual([2, 1]);
    expect(getGroupStripIds()).toEqual([2, 1]);

    const looseANode = controller
      .getState()
      .windows[0]!.ungrouped.find((n) => n.kind === 'tab' && n.tabId === 3)!;
    const moveUngroupedRes = await controller.executeCommand({
      type: 'moveNodeToParent',
      nodeId: looseANode.nodeId,
      targetParentId: null,
      moveMode: 'subtree',
    });
    expect(moveUngroupedRes.ok).toBe(true);
    expect(getUngroupedStateIds()).toEqual([4, 3]);
    expect(getUngroupedStripIds()).toEqual([4, 3]);

    const undoUngroupedRes = await controller.executeCommand({ type: 'undo' });
    expect(undoUngroupedRes.ok).toBe(true);
    expect(getUngroupedStateIds()).toEqual([3, 4]);
    expect(getUngroupedStripIds()).toEqual([3, 4]);

    const redoUngroupedRes = await controller.executeCommand({ type: 'redo' });
    expect(redoUngroupedRes.ok).toBe(true);
    expect(getUngroupedStateIds()).toEqual([4, 3]);
    expect(getUngroupedStripIds()).toEqual([4, 3]);
  });

  it('preserves newly opened live Split View tabs without moving them during undo projection', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Work A', url: 'https://example.com/1', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Work B', url: 'https://example.com/2', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false, shared: false },
      ],
    });
    const moveTabSpy = vi.fn(async (tabId: number, index: number) => {
      const moved = fake.tabs.find((t) => t.id === tabId);
      if (!moved) return;
      const winTabs = fake.tabs
        .filter((t) => t.windowId === moved.windowId && t.id !== tabId)
        .sort((a, b) => a.index - b.index);
      const clamped = Math.max(0, Math.min(index, winTabs.length));
      winTabs.splice(clamped, 0, moved);
      winTabs.forEach((t, i) => {
        t.index = i;
      });
    });
    fake.adapter.moveTab = moveTabSpy;

    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();

    const group10Node = controller.getState().windows[0]!.groups.find((g) => g.chromeGroupId === 10)!;
    const workANode = group10Node.children.find((n) => n.kind === 'tab' && n.tabId === 1)!;
    const moveRes = await controller.executeCommand({
      type: 'moveNodeToParent',
      nodeId: workANode.nodeId,
      targetParentId: group10Node.nodeId,
      moveMode: 'subtree',
    });
    expect(moveRes.ok).toBe(true);

    // Push a live Split View tab into Group 10 after the checkpoint was captured.
    fake.tabs.push({
      id: 9,
      windowId: 1,
      index: 2,
      title: 'Live Split',
      url: 'https://example.com/9',
      pinned: false,
      active: false,
      groupId: 10,
      audible: false,
      muted: false,
      discarded: false,
      splitViewId: 55,
    });
    moveTabSpy.mockClear();

    const undoRes = await controller.executeCommand({ type: 'undo' });
    expect(undoRes.ok).toBe(true);
    expect(moveTabSpy).not.toHaveBeenCalled();
    expect(fake.tabs.find((t) => t.id === 9)?.splitViewId).toBe(55);
  });

  it('prunes vanished empty Chrome groups immediately after moving out their last tab (same-window and cross-window)', async () => {
    const fake = createFakeAdapter({
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'Res Tab', url: 'https://r.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'Solo Design', url: 'https://d.example', pinned: false, active: false, groupId: 20, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 2, index: 0, title: 'Win2 Tab', url: 'https://w2.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
        { id: 20, windowId: 1, title: 'Design', color: 'pink', collapsed: false, shared: false },
      ],
    });
    fake.adapter.getWindows = async () => [
      { id: 1, focused: true },
      { id: 2, focused: false },
    ];
    let nextGid = 30;
    const pruneEmptyGroups = () => {
      for (let i = fake.groups.length - 1; i >= 0; i--) {
        const gid = fake.groups[i]!.id;
        if (!fake.tabs.some((t) => t.groupId === gid)) {
          fake.groups.splice(i, 1);
        }
      }
    };
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      const targetGid = groupId ?? nextGid++;
      if (!fake.groups.some((g) => g.id === targetGid)) {
        const firstTab = fake.tabs.find((t) => t.id === tabIds[0]);
        fake.groups.push({
          id: targetGid,
          windowId: firstTab?.windowId ?? 1,
          title: '',
          color: 'grey',
          collapsed: false,
          shared: false,
        });
      }
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = targetGid;
      }
      pruneEmptyGroups();
      return targetGid;
    };
    fake.adapter.ungroupTabs = async (tabIds) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
      pruneEmptyGroups();
    };
    fake.adapter.moveTabsToWindow = async (tabIds, windowId) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) {
          t.windowId = windowId;
          t.groupId = -1;
        }
      }
      pruneEmptyGroups();
    };
    fake.adapter.updateTabGroupMeta = async (gid, props) => {
      const g = fake.groups.find((x) => x.id === gid);
      if (g) {
        if (props.title !== undefined) g.title = props.title;
        if (props.color !== undefined) g.color = props.color;
        if (props.collapsed !== undefined) g.collapsed = props.collapsed;
      }
    };

    const controller = createWorkspaceController(fake.adapter);
    await controller.hydrate();
    const soloNode = controller
      .getState()
      .windows[0]!.groups.find((g) => g.chromeGroupId === 20)!.children[0]!;

    // Same-window move emptying Design group
    const sameWinMove = await controller.executeCommand({
      type: 'moveNodeToParent',
      nodeId: soloNode.nodeId,
      targetParentId: null,
      moveMode: 'subtree',
    });
    expect(sameWinMove.ok).toBe(true);
    expect(controller.getState().windows[0]!.groups.some((g) => g.chromeGroupId === 20)).toBe(false);
    const savedBindings = fake.session.get(SESSION_BINDINGS_KEY) as {
      groupToNodeId: Record<string, string>;
    };
    expect(savedBindings.groupToNodeId['20']).toBeUndefined();

    const undoSame = await controller.executeCommand({ type: 'undo' });
    expect(undoSame.ok).toBe(true);
    const designAfterUndo = controller.getState().windows[0]!.groups.find((g) => g.title === 'Design');
    expect(designAfterUndo?.children.map((n) => (n.kind === 'tab' ? n.tabId : -1))).toEqual([2]);

    const redoSame = await controller.executeCommand({ type: 'redo' });
    expect(redoSame.ok).toBe(true);
    expect(controller.getState().windows[0]!.groups.some((g) => g.title === 'Design')).toBe(false);

    // Undo back so Design holds tab 2, then move tab 2 across windows
    const undoBack = await controller.executeCommand({ type: 'undo' });
    expect(undoBack.ok).toBe(true);
    const designBeforeXw = controller.getState().windows[0]!.groups.find((g) => g.title === 'Design')!;
    const soloBeforeXw = designBeforeXw.children[0]!;
    const xwMove = await controller.executeCommand({
      type: 'moveNodeAcrossWindows',
      nodeId: soloBeforeXw.nodeId,
      targetWindowId: 2,
      targetParentId: null,
      moveMode: 'subtree',
    });
    expect(xwMove.ok).toBe(true);
    expect(controller.getState().windows[0]!.groups.some((g) => g.title === 'Design')).toBe(false);
    const savedBindingsAfterXw = fake.session.get(SESSION_BINDINGS_KEY) as {
      groupToNodeId: Record<string, string>;
    };
    expect(savedBindingsAfterXw.groupToNodeId[String(designBeforeXw.chromeGroupId)]).toBeUndefined();

    const undoXw = await controller.executeCommand({ type: 'undo' });
    expect(undoXw.ok).toBe(true);
    const designAfterXwUndo = controller.getState().windows[0]!.groups.find((g) => g.title === 'Design');
    expect(designAfterXwUndo?.children.map((n) => (n.kind === 'tab' ? n.tabId : -1))).toEqual([2]);
  });

  it('restores group sibling order via anchor positions without interleaving when new non-Split-View tabs open at the front before undo', async () => {
    const runScenario = async (frontTabIds: number[]) => {
      const fake = createFakeAdapter({
        tabs: [
          { id: 2, windowId: 1, index: 0, title: 'Tab 2', url: 'https://example.com/2', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
          { id: 3, windowId: 1, index: 1, title: 'Tab 3', url: 'https://example.com/3', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
          { id: 1, windowId: 1, index: 2, title: 'Tab 1', url: 'https://example.com/1', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        ],
        groups: [
          { id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false, shared: false },
        ],
      });
      fake.adapter.moveTab = async (tabId, index) => {
        const moved = fake.tabs.find((t) => t.id === tabId);
        if (!moved) return;
        const winTabs = fake.tabs
          .filter((t) => t.windowId === moved.windowId && t.id !== tabId)
          .sort((a, b) => a.index - b.index);
        const clamped = Math.max(0, Math.min(index, winTabs.length));
        winTabs.splice(clamped, 0, moved);
        winTabs.forEach((t, i) => {
          t.index = i;
        });
      };

      const controller = createWorkspaceController(fake.adapter);
      await controller.hydrate();

      const group10 = controller.getState().windows[0]!.groups.find((g) => g.chromeGroupId === 10)!;
      const tab1Node = group10.children.find((n) => n.kind === 'tab' && n.tabId === 1)!;
      const moveRes = await controller.executeCommand({
        type: 'moveNodeToParent',
        nodeId: tab1Node.nodeId,
        targetParentId: group10.nodeId,
        targetIndex: 0,
        moveMode: 'subtree',
      });
      expect(moveRes.ok).toBe(true);

      const getStripIds = () =>
        fake.tabs
          .filter((t) => t.windowId === 1 && t.groupId === 10)
          .sort((a, b) => a.index - b.index)
          .map((t) => t.id);
      const getTreeIds = () =>
        controller
          .getState()
          .windows[0]!.groups.find((g) => g.chromeGroupId === 10)!
          .children.filter((n) => n.kind === 'tab')
          .map((n) => n.tabId);

      expect(getStripIds()).toEqual([1, 2, 3]);
      expect(getTreeIds()).toEqual([1, 2, 3]);

      for (const t of fake.tabs) t.index += frontTabIds.length;
      frontTabIds.forEach((id, idx) => {
        fake.tabs.push({
          id,
          windowId: 1,
          index: idx,
          title: `New ${id}`,
          url: `https://example.com/${id}`,
          pinned: false,
          active: false,
          groupId: 10,
          audible: false,
          muted: false,
          discarded: false,
        });
      });

      const undoRes = await controller.executeCommand({ type: 'undo' });
      expect(undoRes.ok).toBe(true);
      const expected = [...frontTabIds, 2, 3, 1];
      expect(getStripIds()).toEqual(expected);
      expect(getTreeIds()).toEqual(expected);
    };

    await runScenario([99, 100, 101]);
    await runScenario([99, 100]);
  });

  it('records allowlisted session diagnostics without leaking URLs/titles, bumping revision, writing durable storage, or failing commands', async () => {
    const fake = createFakeAdapter({
      tabs: [
        {
          id: 1,
          windowId: 1,
          index: 0,
          title: 'Confidential Payroll Sheet',
          url: 'https://user:secret@private.corp.internal/payroll?token=abc123',
          pinned: false,
          active: true,
          groupId: 10,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 2,
          windowId: 1,
          index: 1,
          title: 'Shared Team Spec',
          url: 'https://shared.corp.internal/spec?session=xyz',
          pinned: false,
          active: false,
          groupId: 11,
          audible: false,
          muted: false,
          discarded: false,
        },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false, shared: false },
        { id: 11, windowId: 1, title: 'Shared', color: 'purple', collapsed: false, shared: true },
      ],
    });
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 5, maxCoalesceMs: 10 });
    await controller.hydrate();
    const revAfterHydrate = controller.getState().revision;

    const port = createFakePort();
    controller.handlePortConnect(port.port);
    port.disconnect();

    const simRes = await controller.executeCommand({
      type: 'simulateUrlDecision',
      url: 'https://user:secret@private.corp.internal/payroll?token=abc123',
    });
    expect(simRes.ok).toBe(true);

    const errRes = await controller.executeCommand({
      type: 'toggleChromeGroupCollapse',
      groupId: 11,
      collapsed: true,
    });
    expect(errRes.ok).toBe(false);

    // Trigger coalesced external event batch diagnostic
    vi.useFakeTimers();
    try {
      controller.handleExternalEvent({ type: 'tabs.created' });
      await vi.advanceTimersByTimeAsync(20);
    } finally {
      vi.useRealTimers();
    }
    await controller.flushPendingReconcile();

    // Wait briefly for queued fire-and-forget session diagnostic writes
    await new Promise((resolve) => setTimeout(resolve, 10));

    const rawDiag = fake.session.get(SESSION_DIAGNOSTICS_KEY) as {
      version: number;
      records: Array<{ kind: string; outcome: string; command?: string; errorCode?: string; seq: number }>;
    };
    expect(rawDiag?.version).toBe(1);
    const records = rawDiag?.records ?? [];
    expect(records.some((r) => r.kind === 'sw.hydrate')).toBe(true);
    expect(records.some((r) => r.kind === 'sw.reconcile')).toBe(true);
    expect(records.some((r) => r.kind === 'sw.command' && r.command === 'simulateUrlDecision' && r.outcome === 'ok')).toBe(true);
    expect(records.some((r) => r.kind === 'sw.command' && r.command === 'toggleChromeGroupCollapse' && r.outcome === 'error' && r.errorCode === 'SHARED_GROUP')).toBe(true);
    expect(records.some((r) => r.kind === 'sw.port' && r.outcome === 'connected')).toBe(true);
    expect(records.some((r) => r.kind === 'sw.port' && r.outcome === 'disconnected')).toBe(true);
    expect(records.some((r) => r.kind === 'sw.event')).toBe(true);

    const serialized = JSON.stringify(rawDiag);
    expect(serialized).not.toContain('private.corp.internal');
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('payroll');
    expect(serialized).not.toContain('abc123');
    expect(serialized).not.toContain('Confidential');
    expect(serialized).not.toContain('shared.corp.internal');

    // Diagnostic writes must NOT write to local storage
    expect(fake.local.size).toBe(0);

    // Diagnostic write failures must NEVER break commands or bump revision
    const revBeforeFail = controller.getState().revision;
    const origSetSession = fake.adapter.setSessionStorage;
    fake.adapter.setSessionStorage = async (k, v) => {
      if (k === SESSION_DIAGNOSTICS_KEY) throw new Error('QUOTA_EXCEEDED');
      return origSetSession(k, v);
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const okAfterDiagFail = await controller.executeCommand({
        type: 'simulateUrlDecision',
        url: 'https://example.com/',
      });
      expect(okAfterDiagFail.ok).toBe(true);
      expect(controller.getState().revision).toBe(revBeforeFail);
      expect(revAfterHydrate).toBeGreaterThanOrEqual(1);
    } finally {
      warnSpy.mockRestore();
      fake.adapter.setSessionStorage = origSetSession;
    }

    // Ring buffer stays capped at 200 records
    for (let i = 0; i < 210; i++) {
      await controller.executeCommand({ type: 'simulateUrlDecision', url: 'https://example.com/' });
    }
    const afterBurst = fake.session.get(SESSION_DIAGNOSTICS_KEY) as {
      records: Array<{ seq: number }>;
    };
    expect(afterBurst.records).toHaveLength(200);
    expect(afterBurst.records.at(-1)!.seq).toBeGreaterThan(200);
  });

  it('buffers pre-hydration diagnostics across cold wakeup and preserves monotonic seq on success and failure', async () => {
    const preSeed = {
      version: 1,
      records: [
        { seq: 41, tsSec: 1_798_539_001, kind: 'sw.hydrate', outcome: 'warm' },
        {
          seq: 42,
          tsSec: 1_798_539_002,
          kind: 'sw.command',
          outcome: 'ok',
          command: 'resync',
        },
      ],
    };
    const fake = createFakeAdapter({
      tabs: [
        {
          id: 1,
          windowId: 1,
          index: 0,
          title: 'Home',
          url: 'https://example.com/',
          pinned: false,
          active: true,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        },
      ],
      session: { [SESSION_DIAGNOSTICS_KEY]: preSeed },
    });

    let releaseDiagRead!: () => void;
    const diagReadGate = new Promise<void>((resolve) => {
      releaseDiagRead = resolve;
    });
    const origGetSession = fake.adapter.getSessionStorage;
    fake.adapter.getSessionStorage = async (key) => {
      if (key === SESSION_DIAGNOSTICS_KEY) {
        await diagReadGate;
      }
      return origGetSession(key);
    };

    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 5, maxCoalesceMs: 10 });
    const port = createFakePort();
    // Triggers sw.port ('connected') synchronously BEFORE hydrate reads SESSION_DIAGNOSTICS_KEY
    controller.handlePortConnect(port.port);

    // Give any premature fire-and-forget session writes a chance to run before gate opens
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const beforeRelease = fake.session.get(SESSION_DIAGNOSTICS_KEY) as {
      records: Array<{ seq: number }>;
    };
    expect(beforeRelease.records.map((r) => r.seq)).toEqual([41, 42]);

    releaseDiagRead();
    await controller.ensureHydrated();
    await new Promise((resolve) => setTimeout(resolve, 15));

    const afterHydrate = fake.session.get(SESSION_DIAGNOSTICS_KEY) as {
      records: Array<{ seq: number; kind: string; outcome: string; errorCode?: string }>;
    };
    expect(afterHydrate.records.map((r) => r.seq)).toEqual([41, 42, 43, 44, 45]);
    expect(afterHydrate.records[2]).toMatchObject({ seq: 43, kind: 'sw.port', outcome: 'connected' });
    expect(afterHydrate.records[3]).toMatchObject({ seq: 44, kind: 'sw.reconcile' });
    expect(afterHydrate.records[4]).toMatchObject({ seq: 45, kind: 'sw.hydrate' });

    // Failed cold hydration must still preserve prior records, drain pre-hydration events, and log HYDRATION_FAILED
    const failFake = createFakeAdapter({
      tabs: [],
      session: {
        [SESSION_DIAGNOSTICS_KEY]: {
          version: 1,
          records: [{ seq: 10, tsSec: 1_798_539_010, kind: 'sw.event', outcome: 'ok', eventCount: 1 }],
        },
      },
    });
    const origGetLocal = failFake.adapter.getLocalStorage;
    failFake.adapter.getLocalStorage = async (key) => {
      if (key === LOCAL_PREFERENCES_KEY) throw new Error('local read boom');
      return origGetLocal(key);
    };
    const failController = createWorkspaceController(failFake.adapter);
    const failPort = createFakePort();
    failController.handlePortConnect(failPort.port);
    await expect(failController.ensureHydrated()).rejects.toThrow('local read boom');
    await new Promise((resolve) => setTimeout(resolve, 15));

    const afterFail = failFake.session.get(SESSION_DIAGNOSTICS_KEY) as {
      records: Array<{ seq: number; kind: string; outcome: string; errorCode?: string }>;
    };
    expect(afterFail.records.map((r) => r.seq)).toEqual([10, 11, 12]);
    expect(afterFail.records[1]).toMatchObject({ seq: 11, kind: 'sw.port', outcome: 'connected' });
    expect(afterFail.records[2]).toMatchObject({
      seq: 12,
      kind: 'sw.hydrate',
      outcome: 'error',
      errorCode: 'HYDRATION_FAILED',
    });
  });

  it('resets pendingEventCount and emits sw.event when flushPendingReconcile runs early', async () => {
    const fake = createFakeAdapter({
      tabs: [
        {
          id: 1,
          windowId: 1,
          index: 0,
          title: 'Home',
          url: 'https://example.com/',
          pinned: false,
          active: true,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        },
      ],
    });
    const controller = createWorkspaceController(fake.adapter, {
      coalesceMs: 5_000,
      maxCoalesceMs: 10_000,
    });
    await controller.hydrate();

    controller.handleExternalEvent({ type: 'tabs.created' });
    controller.handleExternalEvent({ type: 'tabs.created' });
    await controller.flushPendingReconcile();

    controller.handleExternalEvent({ type: 'tabs.created' });
    await controller.flushPendingReconcile();
    await new Promise((resolve) => setTimeout(resolve, 15));

    const diag = fake.session.get(SESSION_DIAGNOSTICS_KEY) as {
      records: Array<{ kind: string; outcome: string; eventCount?: number }>;
    };
    const eventBatches = diag.records.filter((r) => r.kind === 'sw.event');
    expect(eventBatches.map((r) => r.eventCount)).toEqual([2, 1]);
  });

  it('records sw.alarm (ok) and sw.smart_auto (ok and error) diagnostics', async () => {
    const fake = createFakeAdapter({
      tabs: [
        {
          id: 1,
          windowId: 1,
          index: 0,
          title: 'Issue #1 nested-tabs',
          url: 'https://github.com/acme/nested-tabs/issues/1',
          pinned: false,
          active: false,
          groupId: 10,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 2,
          windowId: 1,
          index: 1,
          title: 'Notes',
          url: 'https://example.com/notes',
          pinned: false,
          active: true,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        },
      ],
      groups: [
        { id: 10, windowId: 1, title: 'Development', color: 'blue', collapsed: false, shared: false },
      ],
    });
    const discardedIds: number[] = [];
    fake.adapter.discardTab = async (tabId) => {
      discardedIds.push(tabId);
      const t = fake.tabs.find((x) => x.id === tabId);
      if (t) t.discarded = true;
    };
    fake.adapter.groupTabs = async (tabIds, gid) => {
      const target = gid ?? 10;
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = target;
      }
      return target;
    };
    fake.adapter.ungroupTabs = async (tabIds) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t) t.groupId = -1;
      }
    };
    fake.adapter.getTabGroup = async (gid) => fake.groups.find((g) => g.id === gid) ?? null;

    const nowMs = 1_800_000_000_000;
    fake.adapter.now = () => nowMs;
    const controller = createWorkspaceController(fake.adapter, {
      coalesceMs: 5,
      autoSettleMsOverride: 25,
    });
    await controller.hydrate();
    await controller.executeCommand({
      type: 'updatePreferences',
      patch: {
        grouping: { mode: 'auto', autoThreshold: 60, minMargin: 20, suggestThreshold: 40 },
        lifecycle: { idleDiscardEnabled: true, idleDiscardMinutes: 15 },
      },
    });
    await new Promise((r) => setTimeout(r, 60));

    // Advance time past idle threshold so tab 1 is discarded by alarm
    fake.adapter.now = () => nowMs + 20 * 60_000;
    controller.handleExternalEvent({ type: 'alarm.fired', name: IDLE_DISCARD_ALARM_NAME });
    await controller.flushPendingReconcile();
    expect(discardedIds).toContain(1);

    // Trigger Smart Auto success for new background tab 20 -> existing Development group
    fake.tabs.push({
      id: 20,
      windowId: 1,
      index: 2,
      title: 'Issue #20 nested-tabs',
      url: 'https://github.com/acme/nested-tabs/issues/20',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    });
    controller.handleExternalEvent({ type: 'tabs.created' });
    await controller.flushPendingReconcile();
    await new Promise((r) => setTimeout(r, 80));
    await controller.flushPendingReconcile();
    expect(fake.tabs.find((t) => t.id === 20)?.groupId).toBe(10);

    // Trigger Smart Auto error when target group flips to shared before commit
    fake.adapter.getTabGroup = async (gid) => {
      const grp = fake.groups.find((g) => g.id === gid);
      return grp ? { ...grp, shared: true } : null;
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      fake.tabs.push({
        id: 21,
        windowId: 1,
        index: 3,
        title: 'Issue #21 nested-tabs',
        url: 'https://github.com/acme/nested-tabs/issues/21',
        pinned: false,
        active: false,
        groupId: -1,
        audible: false,
        muted: false,
        discarded: false,
      });
      controller.handleExternalEvent({ type: 'tabs.created' });
      await controller.flushPendingReconcile();
      await new Promise((r) => setTimeout(r, 80));
      await controller.flushPendingReconcile();
    } finally {
      warnSpy.mockRestore();
    }
    await new Promise((resolve) => setTimeout(resolve, 15));

    const diag = fake.session.get(SESSION_DIAGNOSTICS_KEY) as {
      records: Array<{ kind: string; outcome: string; tabCount?: number; errorCode?: string }>;
    };
    expect(diag.records.some((r) => r.kind === 'sw.alarm' && r.outcome === 'ok' && (r.tabCount ?? 0) >= 1)).toBe(true);
    expect(diag.records.some((r) => r.kind === 'sw.smart_auto' && r.outcome === 'ok')).toBe(true);
    expect(
      diag.records.some(
        (r) => r.kind === 'sw.smart_auto' && r.outcome === 'error' && r.errorCode === 'GROUP_NOT_MUTABLE',
      ),
    ).toBe(true);
  });
});
