import type { ServerMessage } from '../core/protocol';
import type { ChromeGroupSnapshot, ChromeTabSnapshot, TabGroupColor } from '../core/types';
import { normalizeSplitViewId } from '../core/url-policy';

export interface ChromePortLike {
  name: string;
  postMessage(msg: ServerMessage): void;
  onMessage: { addListener(fn: (msg: unknown) => void): void };
  onDisconnect: { addListener(fn: () => void): void };
}

export interface ChromePlatformAdapter {
  getWindows(): Promise<Array<{ id: number; focused: boolean }>>;
  getTabs(): Promise<ChromeTabSnapshot[]>;
  getTabGroups(): Promise<ChromeGroupSnapshot[]>;
  getTabGroup?(groupId: number): Promise<ChromeGroupSnapshot | null>;
  getLocalStorage(key: string): Promise<unknown>;
  setLocalStorage(key: string, value: unknown): Promise<void>;
  getSessionStorage(key: string): Promise<unknown>;
  setSessionStorage(key: string, value: unknown): Promise<void>;
  activateTab(tabId: number, windowId: number): Promise<void>;
  toggleMuteTab(tabId: number): Promise<void>;
  closeTab(tabId: number): Promise<void>;
  closeTabs?(tabIds: number[]): Promise<void>;
  moveTab?(tabId: number, index: number): Promise<void>;
  moveTabsToWindow?(tabIds: number[], windowId: number, index?: number): Promise<void>;
  groupTabs?(tabIds: number[], groupId?: number): Promise<number>;
  ungroupTabs?(tabIds: number[]): Promise<void>;
  createTab?(props: {
    windowId?: number;
    url: string;
    active?: boolean;
    pinned?: boolean;
  }): Promise<ChromeTabSnapshot>;
  /** Opens a window in the background. The browser puts one placeholder tab into it. */
  createWindow?(): Promise<{ windowId: number; placeholderTabId: number }>;
  updateTabGroup(groupId: number, props: { collapsed: boolean }): Promise<void>;
  updateTabGroupMeta?(
    groupId: number,
    props: { title?: string; color?: TabGroupColor; collapsed?: boolean },
  ): Promise<void>;
  discardTab?(tabId: number): Promise<void>;
  setPeriodicAlarm?(name: string, periodMinutes: number): Promise<void>;
  clearAlarm?(name: string): Promise<void>;
  now(): number;
}

const MAX_DATA_FAVICON_LENGTH = 16_384;

function sanitizeFavIconUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (raw.startsWith('data:image/')) {
    return raw.length <= MAX_DATA_FAVICON_LENGTH ? raw : undefined;
  }
  if (raw.startsWith('https://')) {
    return raw;
  }
  return undefined;
}

function mapChromeTab(tab: chrome.tabs.Tab): ChromeTabSnapshot {
  const splitViewId = (tab as chrome.tabs.Tab & { splitViewId?: number }).splitViewId;
  const favIconUrl = sanitizeFavIconUrl(tab.favIconUrl);
  const snapshot: ChromeTabSnapshot = {
    id: tab.id ?? -1,
    windowId: tab.windowId,
    index: tab.index,
    title: tab.title ?? '',
    // The address is empty, not missing, while a tab still loads its first page.
    url: tab.url || tab.pendingUrl || '',
    pinned: Boolean(tab.pinned),
    active: Boolean(tab.active),
    groupId: typeof tab.groupId === 'number' ? tab.groupId : -1,
    audible: Boolean(tab.audible),
    muted: Boolean(tab.mutedInfo?.muted),
    discarded: Boolean(tab.discarded),
  };
  if (favIconUrl) {
    snapshot.favIconUrl = favIconUrl;
  }
  const normalizedSplitViewId =
    typeof splitViewId === 'number' ? normalizeSplitViewId(splitViewId) : undefined;
  if (normalizedSplitViewId !== undefined) {
    snapshot.splitViewId = normalizedSplitViewId;
  }
  if (typeof tab.openerTabId === 'number') {
    snapshot.openerTabId = tab.openerTabId;
  }
  if (tab.status === 'loading' || tab.status === 'complete') {
    snapshot.status = tab.status;
  }
  if (typeof tab.pendingUrl === 'string' && tab.pendingUrl.length > 0) {
    snapshot.pendingUrl = tab.pendingUrl;
  }
  if (typeof tab.autoDiscardable === 'boolean') {
    snapshot.autoDiscardable = tab.autoDiscardable;
  }
  const lastAccessed = (tab as chrome.tabs.Tab & { lastAccessed?: number }).lastAccessed;
  if (typeof lastAccessed === 'number' && Number.isFinite(lastAccessed)) {
    snapshot.lastAccessed = lastAccessed;
  }
  return snapshot;
}

function mapChromeGroup(group: chrome.tabGroups.TabGroup): ChromeGroupSnapshot {
  const shared = (group as chrome.tabGroups.TabGroup & { shared?: boolean }).shared;
  return {
    id: group.id,
    windowId: group.windowId,
    title: group.title ?? '',
    color: group.color,
    collapsed: Boolean(group.collapsed),
    shared: Boolean(shared),
  };
}

export function createChromePlatformAdapter(): ChromePlatformAdapter {
  return {
    async getWindows() {
      const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
      return windows
        .filter((w): w is chrome.windows.Window & { id: number } => typeof w.id === 'number')
        .map((w) => ({ id: w.id, focused: Boolean(w.focused) }));
    },
    async getTabs() {
      const tabs = await chrome.tabs.query({});
      return tabs.filter((t) => typeof t.id === 'number').map(mapChromeTab);
    },
    async getTabGroups() {
      if (!chrome.tabGroups?.query) return [];
      const groups = await chrome.tabGroups.query({});
      return groups.map(mapChromeGroup);
    },
    async getTabGroup(groupId) {
      if (!chrome.tabGroups?.get) return null;
      try {
        const group = await chrome.tabGroups.get(groupId);
        return mapChromeGroup(group);
      } catch {
        return null;
      }
    },
    async getLocalStorage(key) {
      const out = await chrome.storage.local.get(key);
      return out[key];
    },
    async setLocalStorage(key, value) {
      await chrome.storage.local.set({ [key]: value });
    },
    async getSessionStorage(key) {
      const sessionArea = chrome.storage.session;
      if (!sessionArea) return undefined;
      const out = await sessionArea.get(key);
      return out[key];
    },
    async setSessionStorage(key, value) {
      const sessionArea = chrome.storage.session;
      if (!sessionArea) return;
      await sessionArea.set({ [key]: value });
    },
    async activateTab(tabId, windowId) {
      await chrome.windows.update(windowId, { focused: true });
      await chrome.tabs.update(tabId, { active: true });
    },
    async toggleMuteTab(tabId) {
      const tab = await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { muted: !tab.mutedInfo?.muted });
    },
    async closeTab(tabId) {
      await chrome.tabs.remove(tabId);
    },
    async closeTabs(tabIds) {
      if (tabIds.length === 0) return;
      await chrome.tabs.remove(tabIds);
    },
    async moveTab(tabId, index) {
      await chrome.tabs.move(tabId, { index });
    },
    async moveTabsToWindow(tabIds, windowId, index = -1) {
      if (tabIds.length === 0) return;
      await chrome.tabs.move(tabIds, { windowId, index });
    },
    async groupTabs(tabIds, groupId) {
      if (tabIds.length === 0) return -1;
      const ids = tabIds as [number, ...number[]];
      if (groupId !== undefined) {
        return chrome.tabs.group({ tabIds: ids, groupId });
      }
      // Without a window ID the browser creates the group in its focused window and moves the tabs there.
      const { windowId } = await chrome.tabs.get(ids[0]);
      return chrome.tabs.group({ tabIds: ids, createProperties: { windowId } });
    },
    async ungroupTabs(tabIds) {
      if (tabIds.length === 0) return;
      await chrome.tabs.ungroup(tabIds as [number, ...number[]]);
    },
    async createTab(props) {
      const tab = await chrome.tabs.create({
        ...(props.windowId !== undefined ? { windowId: props.windowId } : {}),
        ...(props.url ? { url: props.url } : {}),
        active: Boolean(props.active),
        ...(props.pinned ? { pinned: true } : {}),
      });
      return mapChromeTab(tab);
    },
    async createWindow() {
      const win = await chrome.windows.create({ focused: false });
      const placeholderTabId = win?.tabs?.[0]?.id;
      if (win?.id === undefined || placeholderTabId === undefined) {
        throw new Error('The browser did not open a new window.');
      }
      return { windowId: win.id, placeholderTabId };
    },
    async updateTabGroup(groupId, props) {
      await chrome.tabGroups.update(groupId, props);
    },
    async updateTabGroupMeta(groupId, props) {
      await chrome.tabGroups.update(groupId, props);
    },
    async discardTab(tabId) {
      await chrome.tabs.discard(tabId);
    },
    async setPeriodicAlarm(name, periodMinutes) {
      const targetPeriod = Math.max(1, periodMinutes);
      if (chrome.alarms?.get) {
        const existing = await chrome.alarms.get(name);
        if (existing && existing.periodInMinutes === targetPeriod) return;
      }
      if (chrome.alarms?.create) {
        await chrome.alarms.create(name, { periodInMinutes: targetPeriod });
      }
    },
    async clearAlarm(name) {
      if (chrome.alarms?.clear) {
        await chrome.alarms.clear(name);
      }
    },
    now: () => Date.now(),
  };
}
