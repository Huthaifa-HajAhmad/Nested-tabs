import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  FlatTreeRow,
  FolderNode,
  GroupNode,
  LiveBindingMap,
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
  if (tab.splitViewId !== undefined && tab.splitViewId !== -1) {
    node.splitViewId = tab.splitViewId;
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

function reconcileNodeList(
  previousNodes: TreeNode[] | undefined,
  liveTabsByNodeId: Map<string, ChromeTabSnapshot>,
  liveTabsOrdered: ChromeTabSnapshot[],
  nodeIdForTab: (tabId: number) => string,
  placedTabIds: Set<number>,
  collapsedNodeIds: ReadonlySet<string>,
): TreeNode[] {
  const result: TreeNode[] = [];

  if (previousNodes) {
    for (const prev of previousNodes) {
      if (prev.kind === 'folder') {
        const reconciledChildren = reconcileNodeList(
          prev.children,
          liveTabsByNodeId,
          [],
          nodeIdForTab,
          placedTabIds,
          collapsedNodeIds,
        );
        result.push({
          nodeId: prev.nodeId,
          kind: 'folder',
          title: prev.title,
          collapsed: collapsedNodeIds.has(prev.nodeId),
          children: reconciledChildren,
        });
      } else {
        const live = liveTabsByNodeId.get(prev.nodeId);
        const reconciledChildren = reconcileNodeList(
          prev.children,
          liveTabsByNodeId,
          [],
          nodeIdForTab,
          placedTabIds,
          collapsedNodeIds,
        );
        if (live && !placedTabIds.has(live.id)) {
          placedTabIds.add(live.id);
          result.push(
            buildTabNode(live, prev.nodeId, collapsedNodeIds.has(prev.nodeId), reconciledChildren),
          );
        } else {
          // Promote surviving children to parent when parent tab closed or moved out
          result.push(...reconciledChildren);
        }
      }
    }
  }

  for (const tab of liveTabsOrdered) {
    if (!placedTabIds.has(tab.id)) {
      placedTabIds.add(tab.id);
      const nodeId = nodeIdForTab(tab.id);
      result.push(buildTabNode(tab, nodeId, collapsedNodeIds.has(nodeId), []));
    }
  }

  return result;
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

  const ungroupedSectionId = `sec-ungrouped-${input.windowId}`;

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
  options: { searchQuery?: string } = {},
): FlatTreeRow[] {
  const query = (options.searchQuery ?? '').trim().toLowerCase();
  const isSearching = query.length > 0;
  const rows: FlatTreeRow[] = [];

  type RootItem =
    | GroupNode
    | { nodeId: string; kind: 'section'; title: string; collapsed: boolean; children: TreeNode[] };

  const roots: RootItem[] = [...windowSnapshot.groups];
  if (windowSnapshot.ungrouped.length > 0) {
    roots.push({
      nodeId: `sec-ungrouped-${windowSnapshot.windowId}`,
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

      const row: FlatTreeRow = {
        nodeId: node.nodeId,
        kind: node.kind,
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
      };

      if (isSearching) {
        row.matchSource = titleHit
          ? 'title'
          : urlHit
            ? 'url'
            : nodeMatchesQuery(node, query)
              ? 'ancestor'
              : 'descendant';
      }

      if (node.kind === 'tab') {
        row.tabId = node.tabId;
        row.url = node.url;
        row.active = node.active;
        row.audible = node.audible;
        row.muted = node.muted;
        row.discarded = node.discarded;
        if (node.favIconUrl !== undefined) row.favIconUrl = node.favIconUrl;
        if (node.splitViewId !== undefined) row.splitViewId = node.splitViewId;
      }

      rows.push(row);

      if (isExpanded && hasChildren) {
        walkChildren(
          node.children,
          depth + 1,
          [...ancestorIsLast, isLast],
          [...ancestorPath, node.title],
          node.nodeId,
          showKidsAll,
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

    const row: FlatTreeRow = {
      nodeId: root.nodeId,
      kind: root.kind,
      label: root.title,
      depth: 0,
      ancestorIsLast: [],
      ancestorPath: [],
      ariaLevel: 1,
      ariaSetSize: visibleRoots.length,
      ariaPosInSet: idx + 1,
      hasChildren,
      isExpanded,
      parentId: null,
      firstChildId: hasChildren ? visibleKids[0]!.nodeId : null,
      tabCount,
      isMatchedBySearch: selfMatch,
    };

    if (isSearching) {
      row.matchSource = titleHit ? 'title' : 'ancestor';
    }

    if (root.kind === 'group') {
      row.chromeGroupId = root.chromeGroupId;
      row.color = root.color;
      row.shared = root.shared;
    }

    rows.push(row);

    if (isExpanded && hasChildren) {
      walkChildren(root.children, 1, [], [root.title], root.nodeId, showKidsAll);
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
  const ungroupedSecId = `sec-ungrouped-${win.windowId}`;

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
  opts: { nodeId: string; targetParentId: string | null; targetIndex?: number },
): TreeMutationResult {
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

  const targetParentId = opts.targetParentId;
  const ungroupedSecId = `sec-ungrouped-${win.windowId}`;

  if (targetParentId !== null && targetParentId !== ungroupedSecId) {
    if (containsNodeId(source.node, targetParentId)) {
      return {
        ok: false,
        error: { code: 'CYCLE_DETECTED', message: 'Cannot move a node into itself or its descendant.' },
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

  const movedTabIds = collectSubtreeTabIds(source.node);
  const [removed] = source.list.splice(source.index, 1);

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
  if (targetList === source.list && opts.targetIndex !== undefined && source.index < insertIdx) {
    insertIdx -= 1;
  }
  insertIdx = Math.max(0, Math.min(targetList.length, insertIdx));
  targetList.splice(insertIdx, 0, removed!);

  return {
    ok: true,
    window: next,
    movedTabIds,
    targetChromeGroupId,
    ...(expandedNodeIds.length > 0 ? { expandedNodeIds } : {}),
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
