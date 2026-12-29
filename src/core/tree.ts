import { computeDuplicateBadgeCountByNodeId } from './duplicates';
import { computeLisKeepSet } from './lis';
import { normalizeSplitViewId, ungroupedSectionNodeId } from './url-policy';
import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  FlatTreeRow,
  FolderNode,
  GroupNode,
  LiveBindingMap,
  MoveMode,
  PinnedTabItem,
  TabNode,
  TreeMutationResult,
  TreeNode,
  WindowTreeSnapshot,
} from './types';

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

function defaultCreateId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `nt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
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

function buildTabNode(
  tab: ChromeTabSnapshot,
  nodeId: string,
  collapsed: boolean,
  children: TreeNode[],
): TabNode {
  const node: TabNode = {
    nodeId,
    kind: 'tab',
    tabId: tab.id,
    title: tab.title || tab.url || 'New Tab',
    url: tab.url,
    active: tab.active,
    audible: tab.audible,
    muted: tab.muted,
    discarded: tab.discarded,
    collapsed,
    children,
  };
  if (tab.favIconUrl !== undefined && tab.favIconUrl !== '') {
    node.favIconUrl = tab.favIconUrl;
  }
  const splitViewId = normalizeSplitViewId(tab.splitViewId);
  if (splitViewId !== undefined) {
    node.splitViewId = splitViewId;
  }
  return node;
}

function buildPinnedItem(tab: ChromeTabSnapshot, nodeId: string): PinnedTabItem {
  const item: PinnedTabItem = {
    nodeId,
    tabId: tab.id,
    title: tab.title || tab.url || 'Pinned Tab',
    url: tab.url,
    active: tab.active,
    audible: tab.audible,
    muted: tab.muted,
    discarded: tab.discarded,
  };
  if (tab.favIconUrl !== undefined && tab.favIconUrl !== '') {
    item.favIconUrl = tab.favIconUrl;
  }
  return item;
}

function hasAnyTab(node: TreeNode): boolean {
  if (node.kind === 'tab') return true;
  return node.children.some(hasAnyTab);
}

function containsTabId(node: TreeNode, tabId: number): boolean {
  if (node.kind === 'tab') return node.tabId === tabId;
  return node.children.some((c) => containsTabId(c, tabId));
}

function insertAfterTabInList(
  list: TreeNode[],
  prevTabId: number,
  nextTabId: number | null,
  nodeToInsert: TabNode,
): boolean {
  for (let i = 0; i < list.length; i++) {
    const entry = list[i]!;
    if (!containsTabId(entry, prevTabId)) continue;
    if (entry.kind === 'folder' && nextTabId !== null && containsTabId(entry, nextTabId)) {
      const nextKids = [...entry.children];
      if (insertAfterTabInList(nextKids, prevTabId, nextTabId, nodeToInsert)) {
        list[i] = { ...entry, children: nextKids };
        return true;
      }
    }
    const split = splitNodeAfterTab(entry, prevTabId);
    if (split.found) {
      list.splice(i, 1, ...split.left, nodeToInsert, ...split.right);
      return true;
    }
  }
  return false;
}

function collectDfsTabIdsFromNodes(nodes: TreeNode[]): number[] {
  const ids: number[] = [];
  const walk = (list: TreeNode[]) => {
    for (const n of list) {
      if (n.kind === 'tab') ids.push(n.tabId);
      walk(n.children);
    }
  };
  walk(nodes);
  return ids;
}

function removeTabsPromotingChildren(
  nodes: TreeNode[],
  removeIds: ReadonlySet<number>,
  removedOut: Map<number, TabNode>,
): TreeNode[] {
  const out: TreeNode[] = [];
  for (const node of nodes) {
    const kids = removeTabsPromotingChildren(node.children, removeIds, removedOut);
    if (node.kind === 'tab' && removeIds.has(node.tabId)) {
      removedOut.set(node.tabId, { ...node, children: [] });
      out.push(...kids);
    } else {
      out.push({ ...node, children: kids });
    }
  }
  return out;
}

function splitNodeAfterTab(
  node: TreeNode,
  targetTabId: number,
): { left: TreeNode[]; right: TreeNode[]; found: boolean } {
  if (node.kind === 'tab' && node.tabId === targetTabId) {
    if (node.children.length === 0 || !node.children.some(hasAnyTab)) {
      return { left: [node], right: [], found: true };
    }
    return { left: [{ ...node, children: [] }], right: [...node.children], found: true };
  }
  for (let i = 0; i < node.children.length; i++) {
    const res = splitNodeAfterTab(node.children[i]!, targetTabId);
    if (!res.found) continue;
    const trailing = [...res.right, ...node.children.slice(i + 1)];
    if (!trailing.some(hasAnyTab)) {
      return { left: [node], right: [], found: true };
    }
    const leftNode: TreeNode = {
      ...node,
      children: [...node.children.slice(0, i), ...res.left],
    };
    return { left: [leftNode], right: trailing, found: true };
  }
  return { left: [node], right: [], found: false };
}

function reconcileNodeList(
  previousNodes: TreeNode[] | undefined,
  liveTabsByNodeId: Map<string, ChromeTabSnapshot>,
  liveTabsOrdered: ChromeTabSnapshot[],
  nodeIdForTab: (tabId: number) => string,
  placedTabIds: Set<number>,
  collapsedNodeIds: ReadonlySet<string>,
): TreeNode[] {
  const skeleton: TreeNode[] = [];

  const buildSkeleton = (prevList: TreeNode[] | undefined): TreeNode[] => {
    if (!prevList) return [];
    const out: TreeNode[] = [];
    for (const prev of prevList) {
      if (prev.kind === 'folder') {
        out.push({
          nodeId: prev.nodeId,
          kind: 'folder',
          title: prev.title,
          collapsed: collapsedNodeIds.has(prev.nodeId),
          children: buildSkeleton(prev.children),
        });
      } else {
        const live = liveTabsByNodeId.get(prev.nodeId);
        const reconciledChildren = buildSkeleton(prev.children);
        if (live && !placedTabIds.has(live.id)) {
          placedTabIds.add(live.id);
          out.push(
            buildTabNode(live, prev.nodeId, collapsedNodeIds.has(prev.nodeId), reconciledChildren),
          );
        } else {
          out.push(...reconciledChildren);
        }
      }
    }
    return out;
  };

  skeleton.push(...buildSkeleton(previousNodes));

  const skeletonDfsIds = collectDfsTabIdsFromNodes(skeleton);
  const skeletonIdSet = new Set(skeletonDfsIds);
  const observedExistingIds: number[] = [];
  let sawNewBeforeExisting = false;
  let sawNew = false;

  for (const tab of liveTabsOrdered) {
    if (skeletonIdSet.has(tab.id)) {
      observedExistingIds.push(tab.id);
      if (sawNew) sawNewBeforeExisting = true;
    } else {
      sawNew = true;
    }
  }

  const orderUnchanged =
    skeletonDfsIds.length === observedExistingIds.length &&
    skeletonDfsIds.every((id, idx) => id === observedExistingIds[idx]);

  // Fast path: surviving tabs remain in order and newly arriving tabs sit at the tail
  if (orderUnchanged && !sawNewBeforeExisting) {
    for (const tab of liveTabsOrdered) {
      if (!skeletonIdSet.has(tab.id)) {
        const nodeId = nodeIdForTab(tab.id);
        skeleton.push(buildTabNode(tab, nodeId, collapsedNodeIds.has(nodeId), []));
      }
    }
    return skeleton;
  }

  // Non-fighting native Chrome drag reconciliation:
  // keep a maximum LIS subset of surviving tabs stationary, promote children of displaced tabs,
  // and re-insert displaced/arriving tabs at their exact physical positions in liveTabsOrdered.
  const stationarySet = computeLisKeepSet(observedExistingIds, skeletonDfsIds);
  const displacedIds = new Set<number>();
  for (const id of skeletonDfsIds) {
    if (!stationarySet.has(id)) displacedIds.add(id);
  }
  const displacedNodes = new Map<number, TabNode>();
  const working =
    displacedIds.size > 0
      ? removeTabsPromotingChildren(skeleton, displacedIds, displacedNodes)
      : skeleton;

  let prevLiveTabId: number | null = null;
  const insertedTabIds = new Set<number>(stationarySet);
  for (let idx = 0; idx < liveTabsOrdered.length; idx++) {
    const tab = liveTabsOrdered[idx]!;
    if (stationarySet.has(tab.id)) {
      prevLiveTabId = tab.id;
      continue;
    }
    let nextTabId: number | null = null;
    for (let j = idx + 1; j < liveTabsOrdered.length; j++) {
      if (insertedTabIds.has(liveTabsOrdered[j]!.id)) {
        nextTabId = liveTabsOrdered[j]!.id;
        break;
      }
    }
    const existingNode = displacedNodes.get(tab.id);
    const nodeToInsert: TabNode = existingNode
      ? existingNode
      : buildTabNode(tab, nodeIdForTab(tab.id), collapsedNodeIds.has(nodeIdForTab(tab.id)), []);

    if (prevLiveTabId === null) {
      const firstTabIdx = working.findIndex(hasAnyTab);
      working.splice(firstTabIdx === -1 ? working.length : firstTabIdx, 0, nodeToInsert);
    } else if (!insertAfterTabInList(working, prevLiveTabId, nextTabId, nodeToInsert)) {
      working.push(nodeToInsert);
    }
    insertedTabIds.add(tab.id);
    prevLiveTabId = tab.id;
  }

  return working;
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
      if (n.kind === 'tab') {
        tabIds.add(n.tabId);
      }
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

export function reconcileWindowFromChrome(input: ReconcileWindowInput): ReconcileWindowResult {
  const createId = input.createId ?? defaultCreateId;
  const tabToNodeId: Record<string, string> = { ...input.bindings.tabToNodeId };
  const groupToNodeId: Record<string, string> = { ...input.bindings.groupToNodeId };

  const prevIds = collectPreviousWindowIds(input.previousSnapshot);
  const currentTabIds = new Set<number>();
  const currentGroupIds = new Set<number>();

  const nodeIdForTab = (tabId: number): string => {
    const key = String(tabId);
    const existing = tabToNodeId[key];
    if (existing !== undefined) return existing;
    const created = createId();
    tabToNodeId[key] = created;
    return created;
  };

  const nodeIdForGroup = (groupId: number): string => {
    const key = String(groupId);
    const existing = groupToNodeId[key];
    if (existing !== undefined) return existing;
    const created = createId();
    groupToNodeId[key] = created;
    return created;
  };

  const sortedTabs = [...input.tabs].sort((a, b) => a.index - b.index);
  const groupById = new Map<number, ChromeGroupSnapshot>();
  for (const group of input.groups) {
    groupById.set(group.id, group);
    currentGroupIds.add(group.id);
  }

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

  const emptyGroupIds = new Set<number>();
  for (const group of input.groups) {
    if (!tabsByGroupId.has(group.id)) {
      emptyGroupIds.add(group.id);
      tabsByGroupId.set(group.id, []);
    }
  }

  // Preserve previous relative order for empty groups before appending brand-new empty ones
  if (emptyGroupIds.size > 0 && input.previousSnapshot) {
    const prevGroups = input.previousSnapshot.groups;
    for (let i = 0; i < prevGroups.length; i++) {
      const gid = prevGroups[i]!.chromeGroupId;
      if (!emptyGroupIds.has(gid)) continue;
      let insertIdx = groupOrder.length;
      for (let j = i + 1; j < prevGroups.length; j++) {
        const nextPos = groupOrder.indexOf(prevGroups[j]!.chromeGroupId);
        if (nextPos !== -1) {
          insertIdx = nextPos;
          break;
        }
      }
      groupOrder.splice(insertIdx, 0, gid);
      emptyGroupIds.delete(gid);
    }
  }
  for (const group of input.groups) {
    if (emptyGroupIds.has(group.id)) {
      groupOrder.push(group.id);
    }
  }

  const prevGroupByChromeId = new Map<number, GroupNode>();
  if (input.previousSnapshot) {
    for (const g of input.previousSnapshot.groups) {
      prevGroupByChromeId.set(g.chromeGroupId, g);
    }
  }

  const groups: GroupNode[] = groupOrder.map((groupId) => {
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
      input.collapsedNodeIds,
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

  const ungroupedByNodeId = new Map<string, ChromeTabSnapshot>();
  for (const tab of ungroupedTabs) {
    ungroupedByNodeId.set(nodeIdForTab(tab.id), tab);
  }
  const ungroupedPlaced = new Set<number>();
  const ungrouped = reconcileNodeList(
    input.previousSnapshot?.ungrouped,
    ungroupedByNodeId,
    ungroupedTabs,
    nodeIdForTab,
    ungroupedPlaced,
    input.collapsedNodeIds,
  );

  // Drop bindings for tabs/groups that belonged to this window and no longer exist
  if (input.pruneStaleBindings !== false) {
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

export function countTabsInWindow(windowSnapshot: WindowTreeSnapshot): number {
  let count = windowSnapshot.pinnedTabs.length;
  const stack: TreeNode[] = [...windowSnapshot.ungrouped];
  for (const g of windowSnapshot.groups) {
    for (const c of g.children) stack.push(c);
  }
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'tab') count += 1;
    for (const child of node.children) stack.push(child);
  }
  return count;
}

function countTreeTabs(nodes: TreeNode[]): number {
  let count = 0;
  const stack: TreeNode[] = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'tab') count += 1;
    for (const child of node.children) stack.push(child);
  }
  return count;
}

function countMatchingTabs(nodes: TreeNode[], query: string, forceIncludeAll: boolean): number {
  if (!query || forceIncludeAll) return countTreeTabs(nodes);
  let count = 0;
  for (const node of nodes) {
    const selfMatch = selfMatchesQuery(node, query);
    if (node.kind === 'tab' && selfMatch) {
      count += 1 + countTreeTabs(node.children);
      continue;
    }
    count += countMatchingTabs(node.children, query, selfMatch);
  }
  return count;
}

function nodeMatchesQuery(
  node: GroupNode | TreeNode | { kind: 'section'; title: string; children: TreeNode[] },
  query: string,
): boolean {
  if (!query) return true;
  if (node.title.toLowerCase().includes(query)) return true;
  if (node.kind === 'tab' && node.url.toLowerCase().includes(query)) return true;
  return node.children.some((child) => nodeMatchesQuery(child, query));
}

function selfMatchesQuery(
  node: GroupNode | TreeNode | { kind: 'section'; title: string },
  query: string,
): boolean {
  if (!query) return false;
  if (node.title.toLowerCase().includes(query)) return true;
  if (node.kind === 'tab' && node.url.toLowerCase().includes(query)) return true;
  return false;
}

export function flattenVisibleTree(
  windowSnapshot: WindowTreeSnapshot,
  options: {
    searchQuery?: string;
    showDuplicateBadges?: boolean;
    lockedTabNodeIds?: ReadonlySet<string>;
  } = {},
): FlatTreeRow[] {
  const query = (options.searchQuery ?? '').trim().toLowerCase();
  const isSearching = query.length > 0;
  const dupCounts = options.showDuplicateBadges
    ? computeDuplicateBadgeCountByNodeId(windowSnapshot)
    : null;
  const lockedIds = options.lockedTabNodeIds;
  const rows: FlatTreeRow[] = [];

  type RootItem =
    | GroupNode
    | { nodeId: string; kind: 'section'; title: string; collapsed: boolean; children: TreeNode[] };

  const roots: RootItem[] = [...windowSnapshot.groups];
  if (windowSnapshot.ungrouped.length > 0) {
    roots.push({
      nodeId: ungroupedSectionNodeId(windowSnapshot.windowId),
      kind: 'section',
      title: 'Ungrouped',
      collapsed: Boolean(windowSnapshot.ungroupedCollapsed),
      children: windowSnapshot.ungrouped,
    });
  }

  const walkChildren = (
    nodes: TreeNode[],
    depth: number,
    ancestorIsLast: boolean[],
    ancestorPath: string[],
    parentId: string,
    forceShowSubtree: boolean,
    rootGroupNodeId: string | undefined,
  ) => {
    const visible =
      isSearching && !forceShowSubtree ? nodes.filter((n) => nodeMatchesQuery(n, query)) : nodes;
    visible.forEach((node, idx) => {
      const isLast = idx === visible.length - 1;
      const titleHit = isSearching && node.title.toLowerCase().includes(query);
      const urlHit =
        isSearching && node.kind === 'tab' && node.url.toLowerCase().includes(query);
      const selfMatch = titleHit || urlHit;
      const showKidsAll = forceShowSubtree || selfMatch;
      const visibleKids =
        isSearching && !showKidsAll
          ? node.children.filter((c) => nodeMatchesQuery(c, query))
          : node.children;
      const hasChildren = visibleKids.length > 0;
      const isExpanded = isSearching ? hasChildren : hasChildren && !node.collapsed;
      const tabCount = isSearching
        ? (node.kind === 'tab' && (showKidsAll || selfMatch) ? 1 : 0) +
          countMatchingTabs(node.children, query, showKidsAll)
        : (node.kind === 'tab' ? 1 : 0) + countTreeTabs(node.children);

      const base = {
        nodeId: node.nodeId,
        label: node.title,
        depth,
        ancestorIsLast: [...ancestorIsLast],
        ancestorPath: [...ancestorPath],
        ariaLevel: depth + 1,
        ariaSetSize: visible.length,
        ariaPosInSet: idx + 1,
        hasChildren,
        isExpanded,
        parentId,
        firstChildId: hasChildren ? visibleKids[0]!.nodeId : null,
        tabCount,
        isMatchedBySearch: selfMatch,
        ...(rootGroupNodeId !== undefined ? { rootGroupNodeId } : {}),
        ...(isSearching
          ? {
              matchSource: (titleHit
                ? 'title'
                : urlHit
                  ? 'url'
                  : nodeMatchesQuery(node, query)
                    ? 'ancestor'
                    : 'descendant') as 'title' | 'url' | 'ancestor' | 'descendant',
            }
          : {}),
      };

      const row: FlatTreeRow =
        node.kind === 'tab'
          ? {
              ...base,
              kind: 'tab',
              tabId: node.tabId,
              url: node.url,
              active: node.active,
              audible: node.audible,
              muted: node.muted,
              discarded: node.discarded,
              ...(node.favIconUrl !== undefined ? { favIconUrl: node.favIconUrl } : {}),
              ...(node.splitViewId !== undefined ? { splitViewId: node.splitViewId } : {}),
              ...((() => {
                const dup = dupCounts?.get(node.nodeId);
                return dup !== undefined && dup >= 2 ? { duplicateCount: dup } : {};
              })()),
              ...(lockedIds?.has(node.nodeId) ? { manuallyLocked: true } : {}),
            }
          : {
              ...base,
              kind: 'folder',
            };

      rows.push(row);

      if (isExpanded && hasChildren) {
        walkChildren(
          node.children,
          depth + 1,
          [...ancestorIsLast, isLast],
          [...ancestorPath, node.title],
          node.nodeId,
          showKidsAll,
          rootGroupNodeId,
        );
      }
    });
  };

  const visibleRoots = isSearching ? roots.filter((r) => nodeMatchesQuery(r, query)) : roots;
  visibleRoots.forEach((root, idx) => {
    const titleHit = isSearching && root.title.toLowerCase().includes(query);
    const selfMatch = titleHit;
    const showKidsAll = isSearching && selfMatch;
    const visibleKids =
      isSearching && !showKidsAll
        ? root.children.filter((c) => nodeMatchesQuery(c, query))
        : root.children;
    const hasChildren = visibleKids.length > 0;
    const isExpanded = isSearching ? hasChildren : hasChildren && !root.collapsed;
    const tabCount = isSearching
      ? countMatchingTabs(root.children, query, showKidsAll)
      : countTreeTabs(root.children);

    const base = {
      nodeId: root.nodeId,
      label: root.title,
      depth: 0,
      ancestorIsLast: [] as boolean[],
      ancestorPath: [] as string[],
      ariaLevel: 1,
      ariaSetSize: visibleRoots.length,
      ariaPosInSet: idx + 1,
      hasChildren,
      isExpanded,
      parentId: null,
      firstChildId: hasChildren ? visibleKids[0]!.nodeId : null,
      tabCount,
      isMatchedBySearch: selfMatch,
      ...(isSearching ? { matchSource: (titleHit ? 'title' : 'ancestor') as 'title' | 'ancestor' } : {}),
    };

    const rootGroupNodeId = root.kind === 'group' ? root.nodeId : undefined;
    const row: FlatTreeRow =
      root.kind === 'group'
        ? {
            ...base,
            kind: 'group',
            chromeGroupId: root.chromeGroupId,
            rootGroupNodeId: root.nodeId,
            color: root.color,
            shared: root.shared,
          }
        : {
            ...base,
            kind: 'section',
          };

    rows.push(row);

    if (isExpanded && hasChildren) {
      walkChildren(
        root.children,
        1,
        [],
        [root.title],
        root.nodeId,
        showKidsAll,
        rootGroupNodeId,
      );
    }
  });

  return rows;
}

function cloneTreeNode(node: TreeNode): TreeNode {
  if (node.kind === 'folder') {
    return { ...node, children: node.children.map(cloneTreeNode) };
  }
  return { ...node, children: node.children.map(cloneTreeNode) };
}

function cloneWindow(win: WindowTreeSnapshot): WindowTreeSnapshot {
  return {
    ...win,
    pinnedTabs: win.pinnedTabs.map((p) => ({ ...p })),
    groups: win.groups.map((g) => ({ ...g, children: g.children.map(cloneTreeNode) })),
    ungrouped: win.ungrouped.map(cloneTreeNode),
  };
}

interface NodeLocation {
  list: TreeNode[];
  index: number;
  node: TreeNode;
  parentNode: TreeNode | null;
  parentList: TreeNode[] | null;
  parentIndex: number;
  chromeGroupId: number | null;
  inSharedGroup: boolean;
}

function findNodeLocationInList(
  list: TreeNode[],
  nodeId: string,
  parentNode: TreeNode | null,
  parentList: TreeNode[] | null,
  parentIndex: number,
  chromeGroupId: number | null,
  inSharedGroup: boolean,
): NodeLocation | null {
  for (let i = 0; i < list.length; i++) {
    const node = list[i]!;
    if (node.nodeId === nodeId) {
      return { list, index: i, node, parentNode, parentList, parentIndex, chromeGroupId, inSharedGroup };
    }
    const found = findNodeLocationInList(
      node.children,
      nodeId,
      node,
      list,
      i,
      chromeGroupId,
      inSharedGroup,
    );
    if (found) return found;
  }
  return null;
}

function findNodeLocation(win: WindowTreeSnapshot, nodeId: string): NodeLocation | null {
  for (const g of win.groups) {
    const found = findNodeLocationInList(g.children, nodeId, null, null, -1, g.chromeGroupId, g.shared);
    if (found) return found;
  }
  return findNodeLocationInList(win.ungrouped, nodeId, null, null, -1, null, false);
}

function findTabLocationByTabId(
  win: WindowTreeSnapshot,
  tabId: number,
): NodeLocation | null {
  const scan = (
    list: TreeNode[],
    parentNode: TreeNode | null,
    parentList: TreeNode[] | null,
    parentIndex: number,
    chromeGroupId: number | null,
    inSharedGroup: boolean,
  ): NodeLocation | null => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i]!;
      if (node.kind === 'tab' && node.tabId === tabId) {
        return { list, index: i, node, parentNode, parentList, parentIndex, chromeGroupId, inSharedGroup };
      }
      const found = scan(node.children, node, list, i, chromeGroupId, inSharedGroup);
      if (found) return found;
    }
    return null;
  };
  for (const g of win.groups) {
    const found = scan(g.children, null, null, -1, g.chromeGroupId, g.shared);
    if (found) return found;
  }
  return scan(win.ungrouped, null, null, -1, null, false);
}

function containsNodeId(node: TreeNode, targetId: string): boolean {
  if (node.nodeId === targetId) return true;
  return node.children.some((c) => containsNodeId(c, targetId));
}

function collectSubtreeTabIds(node: TreeNode): number[] {
  const ids: number[] = [];
  if (node.kind === 'tab') ids.push(node.tabId);
  for (const child of node.children) {
    ids.push(...collectSubtreeTabIds(child));
  }
  return ids;
}

function subtreeHasSplitView(node: TreeNode, includeChildren = true): boolean {
  if (node.kind === 'tab' && node.splitViewId !== undefined) return true;
  if (!includeChildren) return false;
  return node.children.some((c) => subtreeHasSplitView(c, true));
}

export function createFolderInWindow(
  win: WindowTreeSnapshot,
  opts: { parentId?: string | null; title?: string; createId?: () => string },
): TreeMutationResult {
  const createId = opts.createId ?? defaultCreateId;
  const trimmed = (opts.title ?? '').trim();
  const folder: FolderNode = {
    nodeId: createId(),
    kind: 'folder',
    title: trimmed.length > 0 ? trimmed : 'New folder',
    collapsed: false,
    children: [],
  };

  const next = cloneWindow(win);
  const parentId = opts.parentId ?? null;
  const ungroupedSecId = ungroupedSectionNodeId(win.windowId);

  const expandedNodeIds: string[] = [];
  if (parentId === null || parentId === ungroupedSecId) {
    next.ungrouped.push(folder);
    if (next.ungroupedCollapsed) {
      next.ungroupedCollapsed = false;
      expandedNodeIds.push(ungroupedSecId);
    }
    return {
      ok: true,
      window: next,
      createdNodeId: folder.nodeId,
      targetChromeGroupId: null,
      ...(expandedNodeIds.length > 0 ? { expandedNodeIds } : {}),
    };
  }

  const group = next.groups.find((g) => g.nodeId === parentId);
  if (group) {
    if (group.shared) {
      return {
        ok: false,
        error: { code: 'SHARED_GROUP', message: 'Cannot create folders in a shared tab group.' },
      };
    }
    group.children.push(folder);
    return {
      ok: true,
      window: next,
      createdNodeId: folder.nodeId,
      targetChromeGroupId: group.chromeGroupId,
    };
  }

  const loc = findNodeLocation(next, parentId);
  if (!loc) {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown parent node: ${parentId}` },
    };
  }
  if (loc.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot create folders in a shared tab group.' },
    };
  }
  loc.node.children.push(folder);
  if (loc.node.collapsed) {
    loc.node.collapsed = false;
    expandedNodeIds.push(loc.node.nodeId);
  }
  return {
    ok: true,
    window: next,
    createdNodeId: folder.nodeId,
    targetChromeGroupId: loc.chromeGroupId,
    ...(expandedNodeIds.length > 0 ? { expandedNodeIds } : {}),
  };
}

export function renameFolderInWindow(
  win: WindowTreeSnapshot,
  nodeId: string,
  rawTitle: string,
): TreeMutationResult {
  const title = rawTitle.trim();
  if (!title) {
    return {
      ok: false,
      error: { code: 'INVALID_TITLE', message: 'Folder name cannot be empty.' },
    };
  }
  const next = cloneWindow(win);
  const loc = findNodeLocation(next, nodeId);
  if (!loc || loc.node.kind !== 'folder') {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown folder node: ${nodeId}` },
    };
  }
  if (loc.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot rename folders inside a shared tab group.' },
    };
  }
  loc.node.title = title;
  return { ok: true, window: next };
}

export function deleteFolderInWindow(
  win: WindowTreeSnapshot,
  nodeId: string,
): TreeMutationResult {
  const next = cloneWindow(win);
  const loc = findNodeLocation(next, nodeId);
  if (!loc || loc.node.kind !== 'folder') {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown folder node: ${nodeId}` },
    };
  }
  if (loc.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot dissolve folders inside a shared tab group.' },
    };
  }
  loc.list.splice(loc.index, 1, ...loc.node.children);
  return { ok: true, window: next };
}

export function indentNodeInWindow(win: WindowTreeSnapshot, nodeId: string): TreeMutationResult {
  const next = cloneWindow(win);
  const loc = findNodeLocation(next, nodeId);
  if (!loc) {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${nodeId}` },
    };
  }
  if (loc.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot indent nodes inside a shared tab group.' },
    };
  }
  if (subtreeHasSplitView(loc.node, true)) {
    return {
      ok: false,
      error: { code: 'SPLIT_VIEW_PROTECTED', message: 'Cannot move tabs inside a split view.' },
    };
  }
  if (loc.index === 0) {
    return {
      ok: false,
      error: { code: 'CANNOT_INDENT', message: 'First sibling has no previous item to nest under.' },
    };
  }
  const prevSibling = loc.list[loc.index - 1]!;
  const [removed] = loc.list.splice(loc.index, 1);
  prevSibling.children.push(removed!);
  const expandedNodeIds: string[] = [];
  if (prevSibling.collapsed) {
    prevSibling.collapsed = false;
    expandedNodeIds.push(prevSibling.nodeId);
  }
  return {
    ok: true,
    window: next,
    movedTabIds: collectSubtreeTabIds(removed!),
    targetChromeGroupId: loc.chromeGroupId,
    ...(expandedNodeIds.length > 0 ? { expandedNodeIds } : {}),
  };
}

export function outdentNodeInWindow(win: WindowTreeSnapshot, nodeId: string): TreeMutationResult {
  const next = cloneWindow(win);
  const loc = findNodeLocation(next, nodeId);
  if (!loc) {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${nodeId}` },
    };
  }
  if (loc.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot outdent nodes inside a shared tab group.' },
    };
  }
  if (subtreeHasSplitView(loc.node, true)) {
    return {
      ok: false,
      error: { code: 'SPLIT_VIEW_PROTECTED', message: 'Cannot move tabs inside a split view.' },
    };
  }
  if (!loc.parentNode || !loc.parentList) {
    return {
      ok: false,
      error: { code: 'CANNOT_OUTDENT', message: 'Node is already at the top level of its group.' },
    };
  }
  const [removed] = loc.list.splice(loc.index, 1);
  loc.parentList.splice(loc.parentIndex + 1, 0, removed!);
  return {
    ok: true,
    window: next,
    movedTabIds: collectSubtreeTabIds(removed!),
    targetChromeGroupId: loc.chromeGroupId,
  };
}

export function moveNodeInWindow(
  win: WindowTreeSnapshot,
  opts: { nodeId: string; targetParentId: string | null; targetIndex?: number; moveMode?: MoveMode },
): TreeMutationResult {
  const moveMode: MoveMode = opts.moveMode ?? 'subtree';
  const next = cloneWindow(win);
  const source = findNodeLocation(next, opts.nodeId);
  if (!source) {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${opts.nodeId}` },
    };
  }
  if (source.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot move nodes out of a shared tab group.' },
    };
  }
  if (subtreeHasSplitView(source.node, moveMode === 'subtree')) {
    return {
      ok: false,
      error: { code: 'SPLIT_VIEW_PROTECTED', message: 'Cannot move tabs inside a split view.' },
    };
  }

  const targetParentId = opts.targetParentId;
  const ungroupedSecId = ungroupedSectionNodeId(win.windowId);

  if (targetParentId !== null && targetParentId !== ungroupedSecId) {
    if (moveMode === 'subtree' && containsNodeId(source.node, targetParentId)) {
      return {
        ok: false,
        error: { code: 'CYCLE_DETECTED', message: 'Cannot move a node into itself or its descendant.' },
      };
    }
    if (moveMode === 'node-only' && targetParentId === source.node.nodeId) {
      return {
        ok: false,
        error: { code: 'CYCLE_DETECTED', message: 'Cannot move a node into itself.' },
      };
    }
    const groupTarget = next.groups.find((g) => g.nodeId === targetParentId);
    if (groupTarget) {
      if (groupTarget.shared) {
        return {
          ok: false,
          error: { code: 'SHARED_GROUP', message: 'Cannot move nodes into a shared tab group.' },
        };
      }
    } else {
      const nodeTarget = findNodeLocation(next, targetParentId);
      if (!nodeTarget) {
        return {
          ok: false,
          error: { code: 'INVALID_TARGET', message: `Unknown target parent: ${targetParentId}` },
        };
      }
      if (nodeTarget.inSharedGroup) {
        return {
          ok: false,
          error: { code: 'SHARED_GROUP', message: 'Cannot move nodes into a shared tab group.' },
        };
      }
    }
  }

  const promotedCount = source.node.children.length;
  let movedTabIds: number[];
  let removed: TreeNode;
  if (moveMode === 'node-only') {
    const [orig] = source.list.splice(source.index, 1, ...source.node.children);
    removed = { ...orig!, children: [] };
    movedTabIds = orig!.kind === 'tab' ? [orig!.tabId] : [];
  } else {
    movedTabIds = collectSubtreeTabIds(source.node);
    removed = source.list.splice(source.index, 1)[0]!;
  }

  let targetList: TreeNode[];
  let targetChromeGroupId: number | null = null;
  const expandedNodeIds: string[] = [];
  if (targetParentId === null || targetParentId === ungroupedSecId) {
    targetList = next.ungrouped;
    targetChromeGroupId = null;
    if (next.ungroupedCollapsed) {
      next.ungroupedCollapsed = false;
      expandedNodeIds.push(ungroupedSecId);
    }
  } else {
    const groupTarget = next.groups.find((g) => g.nodeId === targetParentId);
    if (groupTarget) {
      targetList = groupTarget.children;
      targetChromeGroupId = groupTarget.chromeGroupId;
    } else {
      const nodeTarget = findNodeLocation(next, targetParentId)!;
      targetList = nodeTarget.node.children;
      if (nodeTarget.node.collapsed) {
        nodeTarget.node.collapsed = false;
        expandedNodeIds.push(nodeTarget.node.nodeId);
      }
      targetChromeGroupId = nodeTarget.chromeGroupId;
    }
  }

  let insertIdx = opts.targetIndex ?? targetList.length;
  if (targetList === source.list && opts.targetIndex !== undefined && source.index < opts.targetIndex) {
    if (moveMode === 'subtree') {
      insertIdx -= 1;
    } else {
      insertIdx += promotedCount - 1;
    }
  }
  insertIdx = Math.max(0, Math.min(targetList.length, insertIdx));
  targetList.splice(insertIdx, 0, removed);

  return {
    ok: true,
    window: next,
    movedTabIds,
    targetChromeGroupId,
    ...(expandedNodeIds.length > 0 ? { expandedNodeIds } : {}),
  };
}

export type CrossWindowTransferResult =
  | {
      ok: true;
      sourceWindow: WindowTreeSnapshot;
      targetWindow: WindowTreeSnapshot;
      movedTabIds: number[];
      targetChromeGroupId: number | null;
      expandedNodeIds: string[];
    }
  | {
      ok: false;
      error: Extract<TreeMutationResult, { ok: false }>['error'];
    };

export function transferNodeAcrossWindows(
  sourceWin: WindowTreeSnapshot,
  targetWin: WindowTreeSnapshot,
  opts: {
    nodeId: string;
    targetParentId: string | null;
    targetIndex?: number;
    moveMode?: MoveMode;
  },
): CrossWindowTransferResult {
  if (sourceWin.windowId === targetWin.windowId) {
    const sameWin = moveNodeInWindow(sourceWin, opts);
    if (!sameWin.ok) return sameWin;
    return {
      ok: true,
      sourceWindow: sameWin.window,
      targetWindow: sameWin.window,
      movedTabIds: sameWin.movedTabIds ?? [],
      targetChromeGroupId: sameWin.targetChromeGroupId ?? null,
      expandedNodeIds: sameWin.expandedNodeIds ?? [],
    };
  }
  const moveMode: MoveMode = opts.moveMode ?? 'subtree';
  const nextSource = cloneWindow(sourceWin);
  const nextTarget = cloneWindow(targetWin);

  const source = findNodeLocation(nextSource, opts.nodeId);
  if (!source) {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${opts.nodeId}` },
    };
  }
  if (source.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot move nodes out of a shared tab group.' },
    };
  }
  if (subtreeHasSplitView(source.node, moveMode === 'subtree')) {
    return {
      ok: false,
      error: { code: 'SPLIT_VIEW_PROTECTED', message: 'Cannot move tabs inside a split view.' },
    };
  }

  const ungroupedSecId = ungroupedSectionNodeId(targetWin.windowId);
  const targetParentId = opts.targetParentId;
  let targetList: TreeNode[];
  let targetChromeGroupId: number | null = null;
  const expandedNodeIds: string[] = [];

  if (targetParentId === null || targetParentId === ungroupedSecId) {
    targetList = nextTarget.ungrouped;
    targetChromeGroupId = null;
    if (nextTarget.ungroupedCollapsed) {
      nextTarget.ungroupedCollapsed = false;
      expandedNodeIds.push(ungroupedSecId);
    }
  } else {
    const groupTarget = nextTarget.groups.find((g) => g.nodeId === targetParentId);
    if (groupTarget) {
      if (groupTarget.shared) {
        return {
          ok: false,
          error: { code: 'SHARED_GROUP', message: 'Cannot move nodes into a shared tab group.' },
        };
      }
      targetList = groupTarget.children;
      targetChromeGroupId = groupTarget.chromeGroupId;
    } else {
      const nodeTarget = findNodeLocation(nextTarget, targetParentId);
      if (!nodeTarget) {
        return {
          ok: false,
          error: { code: 'INVALID_TARGET', message: `Unknown target parent: ${targetParentId}` },
        };
      }
      if (nodeTarget.inSharedGroup) {
        return {
          ok: false,
          error: { code: 'SHARED_GROUP', message: 'Cannot move nodes into a shared tab group.' },
        };
      }
      targetList = nodeTarget.node.children;
      targetChromeGroupId = nodeTarget.chromeGroupId;
      if (nodeTarget.node.collapsed) {
        nodeTarget.node.collapsed = false;
        expandedNodeIds.push(nodeTarget.node.nodeId);
      }
    }
  }

  let movedTabIds: number[];
  let removed: TreeNode;
  if (moveMode === 'node-only') {
    const [orig] = source.list.splice(source.index, 1, ...source.node.children);
    removed = { ...orig!, children: [] };
    movedTabIds = orig!.kind === 'tab' ? [orig!.tabId] : [];
  } else {
    movedTabIds = collectSubtreeTabIds(source.node);
    removed = source.list.splice(source.index, 1)[0]!;
  }

  const insertIdx = Math.max(0, Math.min(targetList.length, opts.targetIndex ?? targetList.length));
  targetList.splice(insertIdx, 0, removed);

  return {
    ok: true,
    sourceWindow: nextSource,
    targetWindow: nextTarget,
    movedTabIds,
    targetChromeGroupId,
    expandedNodeIds,
  };
}

export function closeSubtreeInWindow(
  win: WindowTreeSnapshot,
  nodeId: string,
): TreeMutationResult {
  const next = cloneWindow(win);
  const loc = findNodeLocation(next, nodeId);
  if (!loc) {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${nodeId}` },
    };
  }
  if (loc.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot close a subtree inside a shared tab group.' },
    };
  }
  const closedTabIds = collectSubtreeTabIds(loc.node);
  loc.list.splice(loc.index, 1);
  return { ok: true, window: next, closedTabIds };
}

export function nestNewTabUnderOpener(
  win: WindowTreeSnapshot,
  newTabId: number,
  openerTabId: number,
): {
  window: WindowTreeSnapshot;
  nested: boolean;
  targetChromeGroupId: number | null;
  expandedNodeIds: string[];
} {
  if (newTabId === openerTabId) {
    return { window: win, nested: false, targetChromeGroupId: null, expandedNodeIds: [] };
  }
  const next = cloneWindow(win);
  const openerLoc = findTabLocationByTabId(next, openerTabId);
  const childLoc = findTabLocationByTabId(next, newTabId);
  if (!openerLoc || !childLoc || openerLoc.inSharedGroup || childLoc.inSharedGroup) {
    return { window: win, nested: false, targetChromeGroupId: null, expandedNodeIds: [] };
  }
  if (containsNodeId(childLoc.node, openerLoc.node.nodeId)) {
    return {
      window: win,
      nested: false,
      targetChromeGroupId: openerLoc.chromeGroupId,
      expandedNodeIds: [],
    };
  }
  if (childLoc.parentNode?.nodeId === openerLoc.node.nodeId) {
    return {
      window: win,
      nested: false,
      targetChromeGroupId: openerLoc.chromeGroupId,
      expandedNodeIds: [],
    };
  }
  // Only auto-nest when child is ungrouped or already in the opener's native group
  if (childLoc.chromeGroupId !== null && childLoc.chromeGroupId !== openerLoc.chromeGroupId) {
    return { window: win, nested: false, targetChromeGroupId: null, expandedNodeIds: [] };
  }

  const [removed] = childLoc.list.splice(childLoc.index, 1);
  const refreshedOpener = findTabLocationByTabId(next, openerTabId)!;
  refreshedOpener.node.children.push(removed!);
  const expandedNodeIds: string[] = [];
  if (refreshedOpener.node.collapsed) {
    refreshedOpener.node.collapsed = false;
    expandedNodeIds.push(refreshedOpener.node.nodeId);
  }
  return {
    window: next,
    nested: true,
    targetChromeGroupId: refreshedOpener.chromeGroupId,
    expandedNodeIds,
  };
}

export function computeDesiredWindowTabOrder(win: WindowTreeSnapshot): number[] {
  const order: number[] = win.pinnedTabs.map((p) => p.tabId);
  const pushNodes = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'tab') order.push(node.tabId);
      pushNodes(node.children);
    }
  };
  for (const g of win.groups) pushNodes(g.children);
  pushNodes(win.ungrouped);
  return order;
}
