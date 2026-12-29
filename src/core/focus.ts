import type { FlatTreeRow, FocusSettings, GroupNode, TreeNode, WindowTreeSnapshot } from './types';
import { normalizeSplitViewId } from './url-policy';

export type FocusedRootContainer =
  | { kind: 'group'; groupNodeId: string; chromeGroupId: number; title: string }
  | { kind: 'ungrouped' }
  | { kind: 'pinned' }
  | { kind: 'none' };

export interface FocusGroupUpdate {
  chromeGroupId: number;
  groupNodeId: string;
  collapsed: boolean;
}

function nodesContainActiveTab(nodes: TreeNode[]): boolean {
  const stack: TreeNode[] = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'tab' && node.active) return true;
    for (const child of node.children) stack.push(child);
  }
  return false;
}

export function groupHasSplitViewTab(group: GroupNode): boolean {
  const stack: TreeNode[] = [...group.children];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'tab' && normalizeSplitViewId(node.splitViewId) !== undefined) {
      return true;
    }
    for (const child of node.children) stack.push(child);
  }
  return false;
}

export function findFocusedRootContainer(win: WindowTreeSnapshot): FocusedRootContainer {
  if (win.pinnedTabs.some((p) => p.active)) {
    return { kind: 'pinned' };
  }
  for (const group of win.groups) {
    if (nodesContainActiveTab(group.children)) {
      return {
        kind: 'group',
        groupNodeId: group.nodeId,
        chromeGroupId: group.chromeGroupId,
        title: group.title,
      };
    }
  }
  if (nodesContainActiveTab(win.ungrouped)) {
    return { kind: 'ungrouped' };
  }
  return { kind: 'none' };
}

export function planFocusModeGroupUpdates(
  win: WindowTreeSnapshot,
  focus: FocusSettings,
): FocusGroupUpdate[] {
  if (!focus.enabled) return [];
  const focused = findFocusedRootContainer(win);
  if (focused.kind === 'pinned' || focused.kind === 'none') {
    return [];
  }

  const keepOpen = new Set(focus.keepOpenGroupIds);
  const updates: FocusGroupUpdate[] = [];

  for (const group of win.groups) {
    if (group.shared || groupHasSplitViewTab(group)) {
      continue;
    }
    const isActiveGroup = focused.kind === 'group' && focused.groupNodeId === group.nodeId;
    if (isActiveGroup) {
      if (group.collapsed) {
        updates.push({
          chromeGroupId: group.chromeGroupId,
          groupNodeId: group.nodeId,
          collapsed: false,
        });
      }
      continue;
    }
    if (keepOpen.has(group.nodeId)) {
      continue;
    }
    if (!group.collapsed) {
      updates.push({
        chromeGroupId: group.chromeGroupId,
        groupNodeId: group.nodeId,
        collapsed: true,
      });
    }
  }

  return updates;
}

export function isRowDimmedByFocus(
  row: FlatTreeRow,
  focusedRoot: FocusedRootContainer,
  focus: FocusSettings,
): boolean {
  if (!focus.enabled) return false;
  if (focusedRoot.kind === 'pinned' || focusedRoot.kind === 'none') return false;

  if (row.kind === 'section' || row.rootGroupNodeId === undefined) {
    return focusedRoot.kind !== 'ungrouped';
  }
  if (focusedRoot.kind === 'group' && row.rootGroupNodeId === focusedRoot.groupNodeId) {
    return false;
  }
  return !focus.keepOpenGroupIds.includes(row.rootGroupNodeId);
}
