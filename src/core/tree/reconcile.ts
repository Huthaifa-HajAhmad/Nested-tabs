import { ungroupedSectionNodeId } from '../url-policy';
import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  GroupNode,
  LiveBindingMap,
  PinnedTabItem,
  TreeNode,
  WindowTreeSnapshot,
} from '../types';
import { defaultCreateId } from './lookup';
import { buildPinnedItem, reconcileNodeList } from './reconcile-nodes';

export interface ReconcileWindowInput {
  windowId: number;
  focused: boolean;
  tabs: ChromeTabSnapshot[];
  groups: ChromeGroupSnapshot[];
  previousSnapshot?: WindowTreeSnapshot;
  bindings: LiveBindingMap;
  collapsedNodeIds: ReadonlySet<string>;
  pruneStaleBindings?: boolean;
  createId?: () => string;
}

export interface ReconcileWindowResult {
  snapshot: WindowTreeSnapshot;
  bindings: LiveBindingMap;
}

export function rebindReplacedTab(
  bindings: LiveBindingMap,
  addedTabId: number,
  removedTabId: number,
): LiveBindingMap {
  const tabToNodeId = { ...bindings.tabToNodeId };
  const removedKey = String(removedTabId);
  const existing = tabToNodeId[removedKey];
  if (existing !== undefined) {
    tabToNodeId[String(addedTabId)] = existing;
    delete tabToNodeId[removedKey];
  }
  return {
    tabToNodeId,
    groupToNodeId: { ...bindings.groupToNodeId },
  };
}

function makeIdResolver(map: Record<string, string>, createId: () => string) {
  return (id: number): string => {
    const key = String(id);
    const existing = map[key];
    if (existing !== undefined) return existing;
    const created = createId();
    map[key] = created;
    return created;
  };
}

function collectPreviousWindowIds(snapshot: WindowTreeSnapshot | undefined): {
  tabIds: Set<number>;
  groupIds: Set<number>;
} {
  const tabIds = new Set<number>();
  const groupIds = new Set<number>();
  if (!snapshot) return { tabIds, groupIds };

  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (n.kind === 'tab') tabIds.add(n.tabId);
      walk(n.children);
    }
  };

  for (const p of snapshot.pinnedTabs) tabIds.add(p.tabId);
  for (const g of snapshot.groups) {
    groupIds.add(g.chromeGroupId);
    walk(g.children);
  }
  walk(snapshot.ungrouped);
  return { tabIds, groupIds };
}

function partitionWindowTabs(
  tabs: ChromeTabSnapshot[],
  groupById: ReadonlyMap<number, ChromeGroupSnapshot>,
  nodeIdForTab: (tabId: number) => string,
) {
  const sortedTabs = [...tabs].sort((a, b) => a.index - b.index);
  const currentTabIds = new Set<number>();
  const pinnedTabs: PinnedTabItem[] = [];
  const tabsByGroupId = new Map<number, ChromeTabSnapshot[]>();
  const groupOrder: number[] = [];
  const ungroupedTabs: ChromeTabSnapshot[] = [];

  for (const tab of sortedTabs) {
    currentTabIds.add(tab.id);
    if (tab.pinned) {
      pinnedTabs.push(buildPinnedItem(tab, nodeIdForTab(tab.id)));
      continue;
    }
    if (tab.groupId !== -1 && groupById.has(tab.groupId)) {
      let bucket = tabsByGroupId.get(tab.groupId);
      if (!bucket) {
        bucket = [];
        tabsByGroupId.set(tab.groupId, bucket);
        groupOrder.push(tab.groupId);
      }
      bucket.push(tab);
    } else {
      ungroupedTabs.push(tab);
    }
  }

  return { currentTabIds, pinnedTabs, tabsByGroupId, groupOrder, ungroupedTabs };
}

function findEmptyGroupInsertIndex(
  prevGroups: GroupNode[],
  startIdx: number,
  groupOrder: number[],
): number {
  for (let j = startIdx + 1; j < prevGroups.length; j++) {
    const nextPos = groupOrder.indexOf(prevGroups[j]!.chromeGroupId);
    if (nextPos !== -1) return nextPos;
  }
  return groupOrder.length;
}

function insertEmptyGroupsPreservingOrder(
  groups: ChromeGroupSnapshot[],
  tabsByGroupId: Map<number, ChromeTabSnapshot[]>,
  groupOrder: number[],
  previousSnapshot: WindowTreeSnapshot | undefined,
): void {
  const emptyGroupIds = new Set<number>();
  for (const group of groups) {
    if (!tabsByGroupId.has(group.id)) {
      emptyGroupIds.add(group.id);
      tabsByGroupId.set(group.id, []);
    }
  }
  if (emptyGroupIds.size === 0) return;

  // Preserve previous relative order for empty groups before appending brand-new empty ones.
  if (previousSnapshot) {
    const prevGroups = previousSnapshot.groups;
    for (let i = 0; i < prevGroups.length; i++) {
      const gid = prevGroups[i]!.chromeGroupId;
      if (!emptyGroupIds.has(gid)) continue;
      groupOrder.splice(findEmptyGroupInsertIndex(prevGroups, i, groupOrder), 0, gid);
      emptyGroupIds.delete(gid);
    }
  }
  for (const group of groups) {
    if (emptyGroupIds.has(group.id)) groupOrder.push(group.id);
  }
}

function reconcileGroups(
  groupOrder: number[],
  groupById: ReadonlyMap<number, ChromeGroupSnapshot>,
  tabsByGroupId: ReadonlyMap<number, ChromeTabSnapshot[]>,
  previousSnapshot: WindowTreeSnapshot | undefined,
  nodeIdForTab: (tabId: number) => string,
  nodeIdForGroup: (groupId: number) => string,
  collapsedNodeIds: ReadonlySet<string>,
): GroupNode[] {
  const prevGroupByChromeId = new Map<number, GroupNode>();
  if (previousSnapshot) {
    for (const g of previousSnapshot.groups) {
      prevGroupByChromeId.set(g.chromeGroupId, g);
    }
  }

  return groupOrder.map((groupId) => {
    const groupMeta = groupById.get(groupId)!;
    const groupTabs = tabsByGroupId.get(groupId) ?? [];
    const liveByNodeId = new Map<string, ChromeTabSnapshot>();
    for (const tab of groupTabs) {
      liveByNodeId.set(nodeIdForTab(tab.id), tab);
    }
    const prevGroup = prevGroupByChromeId.get(groupId);
    const placedTabIds = new Set<number>();
    const children = reconcileNodeList(
      prevGroup?.children,
      liveByNodeId,
      groupTabs,
      nodeIdForTab,
      placedTabIds,
      collapsedNodeIds,
    );

    return {
      nodeId: prevGroup?.nodeId ?? nodeIdForGroup(groupId),
      kind: 'group',
      chromeGroupId: groupMeta.id,
      title: groupMeta.title || 'Untitled group',
      color: groupMeta.color,
      collapsed: groupMeta.collapsed,
      shared: Boolean(groupMeta.shared),
      children,
    };
  });
}

function pruneStaleWindowBindings(
  prevIds: { tabIds: ReadonlySet<number>; groupIds: ReadonlySet<number> },
  currentTabIds: ReadonlySet<number>,
  currentGroupIds: ReadonlySet<number>,
  tabToNodeId: Record<string, string>,
  groupToNodeId: Record<string, string>,
): void {
  // Drop bindings for tabs/groups that belonged to this window and no longer exist.
  for (const prevTabId of prevIds.tabIds) {
    if (!currentTabIds.has(prevTabId)) {
      delete tabToNodeId[String(prevTabId)];
    }
  }
  for (const prevGroupId of prevIds.groupIds) {
    if (!currentGroupIds.has(prevGroupId)) {
      delete groupToNodeId[String(prevGroupId)];
    }
  }
}

function indexLiveTabsByNodeId(
  tabs: ChromeTabSnapshot[],
  nodeIdForTab: (tabId: number) => string,
): Map<string, ChromeTabSnapshot> {
  const byNodeId = new Map<string, ChromeTabSnapshot>();
  for (const tab of tabs) {
    byNodeId.set(nodeIdForTab(tab.id), tab);
  }
  return byNodeId;
}

export function reconcileWindowFromChrome(input: ReconcileWindowInput): ReconcileWindowResult {
  const createId = input.createId ?? defaultCreateId;
  const tabToNodeId: Record<string, string> = { ...input.bindings.tabToNodeId };
  const groupToNodeId: Record<string, string> = { ...input.bindings.groupToNodeId };
  const prevIds = collectPreviousWindowIds(input.previousSnapshot);
  const nodeIdForTab = makeIdResolver(tabToNodeId, createId);
  const nodeIdForGroup = makeIdResolver(groupToNodeId, createId);
  const groupById = new Map(input.groups.map((g) => [g.id, g]));
  const currentGroupIds = new Set(groupById.keys());

  const { currentTabIds, pinnedTabs, tabsByGroupId, groupOrder, ungroupedTabs } =
    partitionWindowTabs(input.tabs, groupById, nodeIdForTab);
  insertEmptyGroupsPreservingOrder(input.groups, tabsByGroupId, groupOrder, input.previousSnapshot);

  const groups = reconcileGroups(
    groupOrder,
    groupById,
    tabsByGroupId,
    input.previousSnapshot,
    nodeIdForTab,
    nodeIdForGroup,
    input.collapsedNodeIds,
  );
  const ungrouped = reconcileNodeList(
    input.previousSnapshot?.ungrouped,
    indexLiveTabsByNodeId(ungroupedTabs, nodeIdForTab),
    ungroupedTabs,
    nodeIdForTab,
    new Set<number>(),
    input.collapsedNodeIds,
  );
  if (input.pruneStaleBindings !== false) {
    pruneStaleWindowBindings(prevIds, currentTabIds, currentGroupIds, tabToNodeId, groupToNodeId);
  }

  const ungroupedSectionId = ungroupedSectionNodeId(input.windowId);
  return {
    snapshot: {
      windowId: input.windowId,
      focused: input.focused,
      pinnedTabs,
      groups,
      ungrouped,
      ...(input.collapsedNodeIds.has(ungroupedSectionId) ? { ungroupedCollapsed: true } : {}),
    },
    bindings: { tabToNodeId, groupToNodeId },
  };
}
