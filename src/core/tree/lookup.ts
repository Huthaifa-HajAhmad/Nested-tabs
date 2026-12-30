import type { TreeNode, WindowTreeSnapshot } from '../types';

export interface NodeLocation {
  list: TreeNode[];
  index: number;
  node: TreeNode;
  parentNode: TreeNode | null;
  parentList: TreeNode[] | null;
  parentIndex: number;
  chromeGroupId: number | null;
  inSharedGroup: boolean;
}

export function defaultCreateId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `nt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function cloneTreeNode(node: TreeNode): TreeNode {
  return { ...node, children: node.children.map(cloneTreeNode) };
}

export function cloneWindow(win: WindowTreeSnapshot): WindowTreeSnapshot {
  return {
    ...win,
    pinnedTabs: win.pinnedTabs.map((p) => ({ ...p })),
    groups: win.groups.map((g) => ({ ...g, children: g.children.map(cloneTreeNode) })),
    ungrouped: win.ungrouped.map(cloneTreeNode),
  };
}

function findInTreeList(
  list: TreeNode[],
  matches: (node: TreeNode) => boolean,
  parentNode: TreeNode | null,
  parentList: TreeNode[] | null,
  parentIndex: number,
  chromeGroupId: number | null,
  inSharedGroup: boolean,
): NodeLocation | null {
  for (let i = 0; i < list.length; i++) {
    const node = list[i]!;
    if (matches(node)) {
      return {
        list,
        index: i,
        node,
        parentNode,
        parentList,
        parentIndex,
        chromeGroupId,
        inSharedGroup,
      };
    }
    const found = findInTreeList(
      node.children,
      matches,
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

export function findNodeLocation(win: WindowTreeSnapshot, nodeId: string): NodeLocation | null {
  const matches = (node: TreeNode) => node.nodeId === nodeId;
  for (const g of win.groups) {
    const found = findInTreeList(g.children, matches, null, null, -1, g.chromeGroupId, g.shared);
    if (found) return found;
  }
  return findInTreeList(win.ungrouped, matches, null, null, -1, null, false);
}

export function findTabLocationByTabId(
  win: WindowTreeSnapshot,
  tabId: number,
): NodeLocation | null {
  const matches = (node: TreeNode) => node.kind === 'tab' && node.tabId === tabId;
  for (const g of win.groups) {
    const found = findInTreeList(g.children, matches, null, null, -1, g.chromeGroupId, g.shared);
    if (found) return found;
  }
  return findInTreeList(win.ungrouped, matches, null, null, -1, null, false);
}

export function containsNodeId(node: TreeNode, targetId: string): boolean {
  if (node.nodeId === targetId) return true;
  return node.children.some((c) => containsNodeId(c, targetId));
}

export function collectSubtreeTabIds(node: TreeNode): number[] {
  const ids: number[] = [];
  if (node.kind === 'tab') ids.push(node.tabId);
  for (const child of node.children) {
    ids.push(...collectSubtreeTabIds(child));
  }
  return ids;
}

export function subtreeHasSplitView(node: TreeNode, includeChildren = true): boolean {
  if (node.kind === 'tab' && node.splitViewId !== undefined) return true;
  if (!includeChildren) return false;
  return node.children.some((c) => subtreeHasSplitView(c, true));
}

export function countTreeTabs(nodes: TreeNode[]): number {
  let count = 0;
  const stack: TreeNode[] = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'tab') count += 1;
    for (const child of node.children) stack.push(child);
  }
  return count;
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
