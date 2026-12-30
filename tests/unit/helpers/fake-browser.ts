import type { ChromePlatformAdapter } from '../../../src/background/chrome-adapter';
import {
  createWorkspacePersistence,
  type WorkspacePersistenceDriver,
} from '../../../src/background/persistence';
import { createWorkspaceController, type WorkspaceController } from '../../../src/background/store';
import type {
  PersistedWorkspaceSnapshot,
  StoredRecoverySnapshot,
} from '../../../src/core/recovery';
import type { ChromeGroupSnapshot, ChromeTabSnapshot, TreeNode } from '../../../src/core/types';

export interface TabSeed {
  id: number;
  url: string;
  windowId?: number;
  groupId?: number;
  pinned?: boolean;
  active?: boolean;
  openerTabId?: number;
  splitViewId?: number;
}

/** An in-memory browser that keeps tab order, groups and windows consistent like Chrome does. */
export function createFakeBrowser() {
  let nextId = 1000;
  let nowMs = 1_700_000_000_000;
  const windows: Array<{ id: number; focused: boolean }> = [];
  let tabs: ChromeTabSnapshot[] = [];
  let groups: ChromeGroupSnapshot[] = [];
  const local = new Map<string, unknown>();
  const session = new Map<string, unknown>();
  const alarms = new Map<string, number>();
  const mutations: string[] = [];
  const failingUrls = new Set<string>();

  const inWindow = (windowId: number) => tabs.filter((t) => t.windowId === windowId);
  /** `tabs` is stored in strip order, so an index is just the position inside the window. */
  const settle = () => {
    groups = groups.filter((g) => tabs.some((t) => t.groupId === g.id));
    for (let i = windows.length - 1; i >= 0; i--) {
      if (inWindow(windows[i]!.id).length === 0) windows.splice(i, 1);
    }
    for (const w of windows) inWindow(w.id).forEach((t, index) => (t.index = index));
  };
  const insertAt = (moving: ChromeTabSnapshot[], windowId: number, index: number) => {
    tabs = tabs.filter((t) => !moving.includes(t));
    const rest = inWindow(windowId);
    const anchor = index >= 0 && index < rest.length ? rest[index]! : undefined;
    tabs.splice(anchor ? tabs.indexOf(anchor) : tabs.length, 0, ...moving);
  };
  const pick = (ids: number[]) =>
    ids.map((id) => {
      const tab = tabs.find((t) => t.id === id);
      if (!tab) throw new Error(`No tab with id: ${id}.`);
      return tab;
    });

  function addWindow(id = nextId++, focused = windows.length === 0) {
    windows.push({ id, focused });
    return id;
  }
  function addTab(seed: TabSeed) {
    const windowId = seed.windowId ?? 1;
    if (!windows.some((w) => w.id === windowId)) addWindow(windowId);
    const tab: ChromeTabSnapshot = {
      id: seed.id,
      windowId,
      index: 0,
      title: seed.url,
      url: seed.url,
      pinned: seed.pinned ?? false,
      active: seed.active ?? false,
      groupId: seed.groupId ?? -1,
      audible: false,
      muted: false,
      discarded: false,
      ...(seed.openerTabId !== undefined ? { openerTabId: seed.openerTabId } : {}),
      ...(seed.splitViewId !== undefined ? { splitViewId: seed.splitViewId } : {}),
    };
    tabs.push(tab);
    settle();
    return tab;
  }
  function addGroup(id: number, title: string, windowId = 1) {
    groups.push({ id, windowId, title, color: 'blue', collapsed: false, shared: false });
  }

  const adapter: ChromePlatformAdapter = {
    getWindows: async () => windows.map((w) => ({ ...w })),
    getTabs: async () => tabs.map((t) => ({ ...t })),
    getTabGroups: async () => groups.map((g) => ({ ...g })),
    getTabGroup: async (id) => groups.find((g) => g.id === id) ?? null,
    getLocalStorage: async (k) => structuredClone(local.get(k)),
    setLocalStorage: async (k, value) => void local.set(k, structuredClone(value)),
    getSessionStorage: async (k) => structuredClone(session.get(k)),
    setSessionStorage: async (k, value) => void session.set(k, structuredClone(value)),
    async activateTab(tabId, windowId) {
      for (const w of windows) w.focused = w.id === windowId;
      for (const t of inWindow(windowId)) t.active = t.id === tabId;
    },
    async toggleMuteTab(tabId) {
      const [tab] = pick([tabId]);
      tab!.muted = !tab!.muted;
    },
    async closeTab(tabId) {
      mutations.push('closeTab');
      const [tab] = pick([tabId]);
      tabs = tabs.filter((t) => t !== tab);
      settle();
    },
    async closeTabs(tabIds) {
      mutations.push('closeTabs');
      const closing = pick(tabIds);
      tabs = tabs.filter((t) => !closing.includes(t));
      settle();
    },
    async moveTab(tabId, index) {
      mutations.push('moveTab');
      const [tab] = pick([tabId]);
      insertAt([tab!], tab!.windowId, index);
      settle();
    },
    async moveTabsToWindow(tabIds, windowId, index = -1) {
      mutations.push('moveTabsToWindow');
      const moving = pick(tabIds);
      if (!windows.some((w) => w.id === windowId)) throw new Error(`No window ${windowId}.`);
      for (const t of moving) {
        t.windowId = windowId;
        t.groupId = -1;
      }
      insertAt(moving, windowId, index);
      settle();
    },
    async groupTabs(tabIds, groupId) {
      mutations.push('groupTabs');
      const moving = pick(tabIds);
      const id = groupId ?? nextId++;
      if (groupId === undefined) addGroup(id, '', moving[0]!.windowId);
      const group = groups.find((g) => g.id === id);
      if (!group) throw new Error(`No group with id: ${id}.`);
      const existing = tabs.filter((t) => t.groupId === id && !moving.includes(t));
      for (const t of moving) {
        t.groupId = id;
        t.windowId = group.windowId;
      }
      const last = existing.at(-1);
      if (last) {
        tabs = tabs.filter((t) => !moving.includes(t));
        tabs.splice(tabs.indexOf(last) + 1, 0, ...moving);
      }
      settle();
      return id;
    },
    async ungroupTabs(tabIds) {
      mutations.push('ungroupTabs');
      for (const t of pick(tabIds)) t.groupId = -1;
      settle();
    },
    async createTab(props) {
      mutations.push('createTab');
      if (failingUrls.has(props.url)) throw new Error('Tab creation failed.');
      const windowId = props.windowId ?? windows[0]!.id;
      return {
        ...addTab({
          id: nextId++,
          url: props.url,
          windowId,
          pinned: props.pinned ?? false,
          active: props.active ?? false,
        }),
      };
    },
    async createWindow() {
      mutations.push('createWindow');
      const windowId = addWindow(nextId++, false);
      const placeholder = addTab({ id: nextId++, url: 'chrome://newtab/', windowId, active: true });
      return { windowId, placeholderTabId: placeholder.id };
    },
    async updateTabGroup(groupId, props) {
      const g = groups.find((x) => x.id === groupId);
      if (g) g.collapsed = props.collapsed;
    },
    async updateTabGroupMeta(groupId, props) {
      const g = groups.find((x) => x.id === groupId);
      if (g) Object.assign(g, props);
    },
    async discardTab(tabId) {
      pick([tabId])[0]!.discarded = true;
    },
    setPeriodicAlarm: async (name, period) => void alarms.set(name, period),
    clearAlarm: async (name) => void alarms.delete(name),
    now: () => ++nowMs,
  };

  return {
    adapter,
    windows,
    local,
    session,
    alarms,
    mutations,
    failingUrls,
    get tabs() {
      return tabs;
    },
    get groups() {
      return groups;
    },
    addWindow,
    addTab,
    addGroup,
    inWindow,
    advance: (ms: number) => void (nowMs += ms),
    closeWindow(windowId: number) {
      const closed = {
        tabs: inWindow(windowId),
        groups: groups.filter((g) => g.windowId === windowId),
      };
      tabs = tabs.filter((t) => t.windowId !== windowId);
      settle();
      return closed;
    },
    /** Reopens a closed window. Like Chrome, every ID is new and opener links are gone. */
    reopenWindow(
      closed: { tabs: ChromeTabSnapshot[]; groups: ChromeGroupSnapshot[] },
      reusedId?: number,
    ) {
      const windowId = addWindow(reusedId);
      const groupIds = new Map(closed.groups.map((g) => [g.id, nextId++]));
      for (const g of closed.groups) groups.push({ ...g, id: groupIds.get(g.id)!, windowId });
      for (const t of closed.tabs) {
        const { openerTabId: _gone, ...rest } = t;
        tabs.push({ ...rest, id: nextId++, windowId, groupId: groupIds.get(t.groupId) ?? -1 });
      }
      settle();
      return windowId;
    },
  };
}

export type FakeBrowser = ReturnType<typeof createFakeBrowser>;

export function createMemoryDriver() {
  let latest: PersistedWorkspaceSnapshot | undefined;
  let undo: unknown;
  let closed: unknown;
  const recovery = new Map<string, StoredRecoverySnapshot>();
  const driver: WorkspacePersistenceDriver = {
    getLatest: async () => structuredClone(latest),
    putLatest: async (s) => void (latest = structuredClone(s)),
    listRecovery: async () => structuredClone([...recovery.values()]),
    getRecoveryById: async (id) => structuredClone(recovery.get(id)),
    putRecovery: async (e) => void recovery.set(e.meta.id, structuredClone(e)),
    deleteRecovery: async (id) => void recovery.delete(id),
    getUndoJournal: async () => structuredClone(undo),
    putUndoJournal: async (j) => void (undo = structuredClone(j)),
    getClosedWindows: async () => structuredClone(closed),
    putClosedWindows: async (w) => void (closed = structuredClone(w)),
  };
  return { driver, recovery, getLatest: () => latest };
}

export async function startController(
  browser: FakeBrowser,
  memory: ReturnType<typeof createMemoryDriver>,
): Promise<WorkspaceController> {
  const controller = createWorkspaceController(browser.adapter, {
    persistence: createWorkspacePersistence(memory.driver),
    coalesceMs: 0,
    durableSaveDebounceMs: 0,
    retryOptions: { delaysMs: [] },
    autoSettleMsOverride: 0,
  });
  await controller.hydrate();
  return controller;
}

/** Lets the coalesced reconcile and the debounced save that follow a browser event finish. */
export async function settleEvents(controller: WorkspaceController): Promise<void> {
  controller.handleExternalEvent({ type: 'windows.changed' });
  await controller.flushPendingReconcile();
  await new Promise((resolve) => setTimeout(resolve, 5));
}

/** Compact view of a tree: folders become `Title/[...]`, tabs become their URL path. */
export function outline(nodes: TreeNode[]): string[] {
  return nodes.map((n) => {
    const name = n.kind === 'folder' ? `${n.title}/` : n.url;
    return n.children.length > 0 ? `${name}[${outline(n.children).join(', ')}]` : name;
  });
}
