import type { FlatTreeRow, TreeNode, WindowTreeSnapshot } from './types';
import { ungroupedSectionNodeId } from './url-policy';

export type DropZone = 'before' | 'inside' | 'after';

export interface DropInstruction {
  targetParentId: string | null;
  targetIndex: number;
}

interface LocatedNode {
  list: TreeNode[];
  index: number;
  node: TreeNode;
  parentNode: TreeNode | null;
  parentGroupId: string | null;
  inSharedGroup: boolean;
}

function locateNode(win: WindowTreeSnapshot, nodeId: string): LocatedNode | null {
  const walk = (
    list: TreeNode[],
    parentNode: TreeNode | null,
    parentGroupId: string | null,
    inSharedGroup: boolean,
  ): LocatedNode | null => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i]!;
      if (node.nodeId === nodeId) {
        return { list, index: i, node, parentNode, parentGroupId, inSharedGroup };
      }
      const found = walk(node.children, node, parentGroupId, inSharedGroup);
      if (found) return found;
    }
    return null;
  };

  for (const g of win.groups) {
    const found = walk(g.children, null, g.nodeId, g.shared);
    if (found) return found;
  }
  return walk(win.ungrouped, null, null, false);
}

function containsNode(node: TreeNode, targetId: string): boolean {
  if (node.nodeId === targetId) return true;
  return node.children.some((c) => containsNode(c, targetId));
}

export function hasSplitViewTab(node: TreeNode): boolean {
  if (node.kind === 'tab' && node.splitViewId !== undefined) return true;
  return node.children.some(hasSplitViewTab);
}

export function computeDropZone(
  clientY: number,
  rect: { top: number; height: number },
  rowKind: FlatTreeRow['kind'],
): DropZone {
  if (rowKind === 'group' || rowKind === 'section') {
    return 'inside';
  }
  if (rect.height <= 0) return 'inside';
  const rel = (clientY - rect.top) / rect.height;
  if (rel < 0.28) return 'before';
  if (rel > 0.72) return 'after';
  return 'inside';
}

export function canDragNode(win: WindowTreeSnapshot, sourceNodeId: string): boolean {
  const source = locateNode(win, sourceNodeId);
  if (!source) return false;
  if (source.inSharedGroup) return false;
  if (hasSplitViewTab(source.node)) return false;
  return true;
}

export function canDropOnRow(
  win: WindowTreeSnapshot,
  sourceNodeId: string,
  targetRow: FlatTreeRow,
): boolean {
  if (!canDragNode(win, sourceNodeId)) return false;
  const source = locateNode(win, sourceNodeId)!;

  if (targetRow.kind === 'section') {
    return true;
  }
  if (targetRow.kind === 'group') {
    const group = win.groups.find((g) => g.nodeId === targetRow.nodeId);
    return Boolean(group && !group.shared);
  }
  if (containsNode(source.node, targetRow.nodeId)) {
    return false;
  }
  const target = locateNode(win, targetRow.nodeId);
  if (!target || target.inSharedGroup) return false;
  return true;
}

export function resolveTreeDrop(
  win: WindowTreeSnapshot,
  sourceNodeId: string,
  targetRow: FlatTreeRow,
  zone: DropZone,
): DropInstruction | null {
  if (!canDropOnRow(win, sourceNodeId, targetRow)) {
    return null;
  }

  const ungroupedSecId = ungroupedSectionNodeId(win.windowId);

  if (targetRow.kind === 'section' || targetRow.nodeId === ungroupedSecId) {
    return { targetParentId: null, targetIndex: win.ungrouped.length };
  }

  if (targetRow.kind === 'group') {
    const group = win.groups.find((g) => g.nodeId === targetRow.nodeId);
    if (!group || group.shared) return null;
    return { targetParentId: group.nodeId, targetIndex: group.children.length };
  }

  const target = locateNode(win, targetRow.nodeId);
  if (!target || target.inSharedGroup) return null;

  if (zone === 'inside') {
    return { targetParentId: target.node.nodeId, targetIndex: target.node.children.length };
  }

  if (zone === 'after' && targetRow.isExpanded && targetRow.hasChildren) {
    return { targetParentId: target.node.nodeId, targetIndex: 0 };
  }

  const parentId = target.parentNode ? target.parentNode.nodeId : target.parentGroupId;
  return {
    targetParentId: parentId,
    targetIndex: zone === 'before' ? target.index : target.index + 1,
  };
}
