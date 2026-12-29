import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  LiveBindingMap,
  TreeNode,
  WindowTreeSnapshot,
  WorkspaceState,
} from './types';

export interface LiveChromeInvariantInput {
  tabs: readonly ChromeTabSnapshot[];
  groups: readonly ChromeGroupSnapshot[];
}

function recordNodeId(seenNodeIds: Set<string>, nodeId: string, context: string): void {
  if (seenNodeIds.has(nodeId)) {
    throw new Error(`Invariant violation: duplicate nodeId "${nodeId}" in ${context}`);
  }
  seenNodeIds.add(nodeId);
}

function recordTabId(seenTabIds: Set<number>, tabId: number, context: string): void {
  if (seenTabIds.has(tabId)) {
    throw new Error(`Invariant violation: duplicate tabId ${tabId} in ${context}`);
  }
  seenTabIds.add(tabId);
}

function recordGroupId(seenGroupIds: Set<number>, groupId: number, context: string): void {
  if (seenGroupIds.has(groupId)) {
    throw new Error(`Invariant violation: duplicate chromeGroupId ${groupId} in ${context}`);
  }
  seenGroupIds.add(groupId);
}

function walkTreeNodes(
  nodes: readonly TreeNode[],
  windowId: number,
  seenNodeIds: Set<string>,
  seenTabIds: Set<number>,
  ancestors: Set<TreeNode>,
  treeTabNodeById: Map<number, string>,
): void {
  for (const node of nodes) {
    if (ancestors.has(node)) {
      throw new Error(
        `Invariant violation: cycle detected at nodeId "${node.nodeId}" in window ${windowId}`,
      );
    }
    recordNodeId(seenNodeIds, node.nodeId, `window ${windowId}`);
    if (node.kind === 'tab') {
      if (node.splitViewId === -1) {
        throw new Error(
          `Invariant violation: raw splitViewId -1 on tabId ${node.tabId} (${node.nodeId}) in window ${windowId}`,
        );
      }
      recordTabId(seenTabIds, node.tabId, `window ${windowId}`);
      treeTabNodeById.set(node.tabId, node.nodeId);
    }
    ancestors.add(node);
    walkTreeNodes(node.children, windowId, seenNodeIds, seenTabIds, ancestors, treeTabNodeById);
    ancestors.delete(node);
  }
}

export function assertValidWindowTree(
  win: WindowTreeSnapshot,
  seenNodeIds: Set<string> = new Set<string>(),
  seenTabIds: Set<number> = new Set<number>(),
): void {
  const seenGroupIds = new Set<number>();
  const dummyTabNodeById = new Map<number, string>();
  const ancestors = new Set<TreeNode>();

  for (const pinned of win.pinnedTabs) {
    recordNodeId(seenNodeIds, pinned.nodeId, `pinned tabs of window ${win.windowId}`);
    recordTabId(seenTabIds, pinned.tabId, `pinned tabs of window ${win.windowId}`);
  }

  for (const group of win.groups) {
    recordGroupId(seenGroupIds, group.chromeGroupId, `window ${win.windowId}`);
    recordNodeId(
      seenNodeIds,
      group.nodeId,
      `group ${group.chromeGroupId} of window ${win.windowId}`,
    );
    walkTreeNodes(
      group.children,
      win.windowId,
      seenNodeIds,
      seenTabIds,
      ancestors,
      dummyTabNodeById,
    );
  }

  walkTreeNodes(win.ungrouped, win.windowId, seenNodeIds, seenTabIds, ancestors, dummyTabNodeById);
}

export function assertWorkspaceInvariants(
  state: WorkspaceState,
  bindings: LiveBindingMap,
  liveChrome?: LiveChromeInvariantInput,
): void {
  const seenNodeIds = new Set<string>();
  const seenTabIds = new Set<number>();
  const seenGroupIds = new Set<number>();
  const treeTabNodeById = new Map<number, string>();
  const treeGroupNodeById = new Map<number, string>();
  const stateWindowIds = new Set<number>();
  const ancestors = new Set<TreeNode>();

  for (const win of state.windows) {
    stateWindowIds.add(win.windowId);
    for (const pinned of win.pinnedTabs) {
      recordNodeId(seenNodeIds, pinned.nodeId, `pinned tabs of window ${win.windowId}`);
      recordTabId(seenTabIds, pinned.tabId, `pinned tabs of window ${win.windowId}`);
      treeTabNodeById.set(pinned.tabId, pinned.nodeId);
    }
    for (const group of win.groups) {
      recordGroupId(seenGroupIds, group.chromeGroupId, `window ${win.windowId}`);
      recordNodeId(
        seenNodeIds,
        group.nodeId,
        `group ${group.chromeGroupId} of window ${win.windowId}`,
      );
      treeGroupNodeById.set(group.chromeGroupId, group.nodeId);
      walkTreeNodes(
        group.children,
        win.windowId,
        seenNodeIds,
        seenTabIds,
        ancestors,
        treeTabNodeById,
      );
    }
    walkTreeNodes(win.ungrouped, win.windowId, seenNodeIds, seenTabIds, ancestors, treeTabNodeById);
  }

  if (!liveChrome) return;

  const liveTabs = liveChrome.tabs.filter((t) => stateWindowIds.has(t.windowId));
  const liveGroups = liveChrome.groups.filter((g) => stateWindowIds.has(g.windowId));
  const liveTabIds = new Set<number>();
  const liveTabKeySet = new Set<string>();

  for (const tab of liveTabs) {
    liveTabIds.add(tab.id);
    liveTabKeySet.add(String(tab.id));
    const nodeId = treeTabNodeById.get(tab.id);
    if (nodeId === undefined) {
      throw new Error(
        `Invariant violation: live tabId ${tab.id} in window ${tab.windowId} is missing from workspace tree`,
      );
    }
    const boundNodeId = bindings.tabToNodeId[String(tab.id)];
    if (boundNodeId !== nodeId) {
      throw new Error(
        `Invariant violation: binding tabToNodeId["${tab.id}"]="${boundNodeId}" does not match tree nodeId "${nodeId}"`,
      );
    }
  }

  for (const treeTabId of treeTabNodeById.keys()) {
    if (!liveTabIds.has(treeTabId)) {
      throw new Error(
        `Invariant violation: phantom tabId ${treeTabId} exists in workspace tree but not in live Chrome snapshot`,
      );
    }
  }

  for (const key of Object.keys(bindings.tabToNodeId)) {
    if (!liveTabKeySet.has(key)) {
      throw new Error(
        `Invariant violation: stale orphaned tab binding "${key}" in bindings.tabToNodeId`,
      );
    }
  }

  const liveGroupIds = new Set<number>();
  const liveGroupKeySet = new Set<string>();
  for (const group of liveGroups) {
    liveGroupIds.add(group.id);
    liveGroupKeySet.add(String(group.id));
    const nodeId = treeGroupNodeById.get(group.id);
    if (nodeId === undefined) {
      throw new Error(
        `Invariant violation: live groupId ${group.id} in window ${group.windowId} is missing from workspace tree`,
      );
    }
    const boundNodeId = bindings.groupToNodeId[String(group.id)];
    if (boundNodeId !== nodeId) {
      throw new Error(
        `Invariant violation: binding groupToNodeId["${group.id}"]="${boundNodeId}" does not match tree nodeId "${nodeId}"`,
      );
    }
  }

  for (const treeGroupId of treeGroupNodeById.keys()) {
    if (!liveGroupIds.has(treeGroupId)) {
      throw new Error(
        `Invariant violation: phantom groupId ${treeGroupId} exists in workspace tree but not in live Chrome snapshot`,
      );
    }
  }

  for (const key of Object.keys(bindings.groupToNodeId)) {
    if (!liveGroupKeySet.has(key)) {
      throw new Error(
        `Invariant violation: stale orphaned group binding "${key}" in bindings.groupToNodeId`,
      );
    }
  }
}
