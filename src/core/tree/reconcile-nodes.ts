import { computeLisKeepSet } from '../lis';
import { normalizeSplitViewId } from '../url-policy';
import type { ChromeTabSnapshot, PinnedTabItem, TabNode, TreeNode } from '../types';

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

export function buildPinnedItem(tab: ChromeTabSnapshot, nodeId: string): PinnedTabItem {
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

function buildReconciledSkeleton(
  prevList: TreeNode[] | undefined,
  liveTabsByNodeId: Map<string, ChromeTabSnapshot>,
  placedTabIds: Set<number>,
  collapsedNodeIds: ReadonlySet<string>,
): TreeNode[] {
  if (!prevList) return [];
  const out: TreeNode[] = [];
  for (const prev of prevList) {
    if (prev.kind === 'folder') {
      out.push({
        nodeId: prev.nodeId,
        kind: 'folder',
        title: prev.title,
        collapsed: collapsedNodeIds.has(prev.nodeId),
        children: buildReconciledSkeleton(
          prev.children,
          liveTabsByNodeId,
          placedTabIds,
          collapsedNodeIds,
        ),
      });
      continue;
    }
    const live = liveTabsByNodeId.get(prev.nodeId);
    const reconciledChildren = buildReconciledSkeleton(
      prev.children,
      liveTabsByNodeId,
      placedTabIds,
      collapsedNodeIds,
    );
    if (live && !placedTabIds.has(live.id)) {
      placedTabIds.add(live.id);
      out.push(
        buildTabNode(live, prev.nodeId, collapsedNodeIds.has(prev.nodeId), reconciledChildren),
      );
    } else {
      out.push(...reconciledChildren);
    }
  }
  return out;
}

function findNextInsertedTabId(
  liveTabsOrdered: ChromeTabSnapshot[],
  startIdx: number,
  insertedTabIds: ReadonlySet<number>,
): number | null {
  for (let j = startIdx + 1; j < liveTabsOrdered.length; j++) {
    const id = liveTabsOrdered[j]!.id;
    if (insertedTabIds.has(id)) return id;
  }
  return null;
}

function reinsertDisplacedTabs(
  skeleton: TreeNode[],
  skeletonDfsIds: number[],
  observedExistingIds: number[],
  liveTabsOrdered: ChromeTabSnapshot[],
  nodeIdForTab: (tabId: number) => string,
  collapsedNodeIds: ReadonlySet<string>,
): TreeNode[] {
  // Keep a maximum LIS subset of surviving tabs stationary, promote children of displaced tabs,
  // and re-insert displaced/arriving tabs at their physical positions in liveTabsOrdered.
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
    const nextTabId = findNextInsertedTabId(liveTabsOrdered, idx, insertedTabIds);
    const existingNode = displacedNodes.get(tab.id);
    const nodeToInsert =
      existingNode ??
      (() => {
        const nodeId = nodeIdForTab(tab.id);
        return buildTabNode(tab, nodeId, collapsedNodeIds.has(nodeId), []);
      })();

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

function collectObservedExistingIds(
  liveTabsOrdered: ChromeTabSnapshot[],
  skeletonIdSet: ReadonlySet<number>,
): { observedExistingIds: number[]; sawNewBeforeExisting: boolean } {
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
  return { observedExistingIds, sawNewBeforeExisting };
}

export function reconcileNodeList(
  previousNodes: TreeNode[] | undefined,
  liveTabsByNodeId: Map<string, ChromeTabSnapshot>,
  liveTabsOrdered: ChromeTabSnapshot[],
  nodeIdForTab: (tabId: number) => string,
  placedTabIds: Set<number>,
  collapsedNodeIds: ReadonlySet<string>,
): TreeNode[] {
  const skeleton = buildReconciledSkeleton(previousNodes, liveTabsByNodeId, placedTabIds, collapsedNodeIds);
  const skeletonDfsIds = collectDfsTabIdsFromNodes(skeleton);
  const skeletonIdSet = new Set(skeletonDfsIds);
  const { observedExistingIds, sawNewBeforeExisting } = collectObservedExistingIds(liveTabsOrdered, skeletonIdSet);
  const orderUnchanged =
    skeletonDfsIds.length === observedExistingIds.length &&
    skeletonDfsIds.every((id, idx) => id === observedExistingIds[idx]);

  // Fast path: surviving tabs remain in order and newly arriving tabs sit at the tail.
  if (orderUnchanged && !sawNewBeforeExisting) {
    for (const tab of liveTabsOrdered) {
      if (!skeletonIdSet.has(tab.id)) {
        const nodeId = nodeIdForTab(tab.id);
        skeleton.push(buildTabNode(tab, nodeId, collapsedNodeIds.has(nodeId), []));
      }
    }
    return skeleton;
  }

  return reinsertDisplacedTabs(skeleton, skeletonDfsIds, observedExistingIds, liveTabsOrdered, nodeIdForTab, collapsedNodeIds);
}
