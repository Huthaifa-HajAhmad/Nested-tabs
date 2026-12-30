import { ungroupedSectionNodeId } from '../url-policy';
import type { MoveMode, TreeMutationResult, TreeNode, WindowTreeSnapshot } from '../types';
import {
  cloneWindow,
  collectSubtreeTabIds,
  containsNodeId,
  findNodeLocation,
  subtreeHasSplitView,
  type NodeLocation,
} from './lookup';

type MutationError = Extract<TreeMutationResult, { ok: false }>['error'];

export interface ResolvedTargetContainer {
  list: TreeNode[];
  chromeGroupId: number | null;
  collapseTarget: { kind: 'ungrouped' } | { kind: 'node'; node: TreeNode } | null;
}

export function validateMovableSource(
  win: WindowTreeSnapshot,
  nodeId: string,
  moveMode: MoveMode,
): { ok: true; source: NodeLocation } | { ok: false; error: MutationError } {
  const source = findNodeLocation(win, nodeId);
  if (!source) {
    return { ok: false, error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${nodeId}` } };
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
  return { ok: true, source };
}

export function resolveTargetContainer(
  win: WindowTreeSnapshot,
  targetParentId: string | null,
  ungroupedSecId: string,
): { ok: true; target: ResolvedTargetContainer } | { ok: false; error: MutationError } {
  if (targetParentId === null || targetParentId === ungroupedSecId) {
    return { ok: true, target: { list: win.ungrouped, chromeGroupId: null, collapseTarget: { kind: 'ungrouped' } } };
  }
  const groupTarget = win.groups.find((g) => g.nodeId === targetParentId);
  if (groupTarget) {
    if (groupTarget.shared) {
      return { ok: false, error: { code: 'SHARED_GROUP', message: 'Cannot move nodes into a shared tab group.' } };
    }
    return { ok: true, target: { list: groupTarget.children, chromeGroupId: groupTarget.chromeGroupId, collapseTarget: null } };
  }
  const nodeTarget = findNodeLocation(win, targetParentId);
  if (!nodeTarget) {
    return { ok: false, error: { code: 'INVALID_TARGET', message: `Unknown target parent: ${targetParentId}` } };
  }
  if (nodeTarget.inSharedGroup) {
    return { ok: false, error: { code: 'SHARED_GROUP', message: 'Cannot move nodes into a shared tab group.' } };
  }
  return {
    ok: true,
    target: {
      list: nodeTarget.node.children,
      chromeGroupId: nodeTarget.chromeGroupId,
      collapseTarget: { kind: 'node', node: nodeTarget.node },
    },
  };
}

export function expandTargetIfCollapsed(
  win: WindowTreeSnapshot,
  collapseTarget: ResolvedTargetContainer['collapseTarget'],
  ungroupedSecId: string,
): string[] {
  if (!collapseTarget) return [];
  if (collapseTarget.kind === 'ungrouped') {
    if (!win.ungroupedCollapsed) return [];
    win.ungroupedCollapsed = false;
    return [ungroupedSecId];
  }
  if (!collapseTarget.node.collapsed) return [];
  collapseTarget.node.collapsed = false;
  return [collapseTarget.node.nodeId];
}

export function extractNodeForMove(source: NodeLocation, moveMode: MoveMode) {
  const promotedCount = source.node.children.length;
  if (moveMode === 'node-only') {
    const [orig] = source.list.splice(source.index, 1, ...source.node.children);
    const removed: TreeNode = { ...orig!, children: [] };
    const movedTabIds = orig!.kind === 'tab' ? [orig!.tabId] : [];
    return { removed, movedTabIds, promotedCount };
  }
  const movedTabIds = collectSubtreeTabIds(source.node);
  const removed = source.list.splice(source.index, 1)[0]!;
  return { removed, movedTabIds, promotedCount };
}

function checkSameWindowCycle(
  source: NodeLocation,
  targetParentId: string | null,
  ungroupedSecId: string,
  moveMode: MoveMode,
): MutationError | null {
  if (targetParentId === null || targetParentId === ungroupedSecId) return null;
  if (moveMode === 'subtree' && containsNodeId(source.node, targetParentId)) {
    return { code: 'CYCLE_DETECTED', message: 'Cannot move a node into itself or its descendant.' };
  }
  if (moveMode === 'node-only' && targetParentId === source.node.nodeId) {
    return { code: 'CYCLE_DETECTED', message: 'Cannot move a node into itself.' };
  }
  return null;
}

export function indentNodeInWindow(win: WindowTreeSnapshot, nodeId: string): TreeMutationResult {
  const next = cloneWindow(win);
  const loc = findNodeLocation(next, nodeId);
  if (!loc) {
    return { ok: false, error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${nodeId}` } };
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
  const expandedNodeIds = prevSibling.collapsed ? [prevSibling.nodeId] : [];
  if (prevSibling.collapsed) prevSibling.collapsed = false;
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
    return { ok: false, error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${nodeId}` } };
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

function computeMoveInsertIndex(
  source: NodeLocation,
  targetList: TreeNode[],
  targetIndex: number | undefined,
  moveMode: MoveMode,
  promotedCount: number,
): number {
  let insertIdx = targetIndex ?? targetList.length;
  if (targetList === source.list && targetIndex !== undefined && source.index < targetIndex) {
    insertIdx += moveMode === 'subtree' ? -1 : promotedCount - 1;
  }
  return Math.max(0, Math.min(targetList.length, insertIdx));
}

export function moveNodeInWindow(
  win: WindowTreeSnapshot,
  opts: { nodeId: string; targetParentId: string | null; targetIndex?: number; moveMode?: MoveMode },
): TreeMutationResult {
  const moveMode: MoveMode = opts.moveMode ?? 'subtree';
  const next = cloneWindow(win);
  const sourceRes = validateMovableSource(next, opts.nodeId, moveMode);
  if (!sourceRes.ok) return sourceRes;

  const ungroupedSecId = ungroupedSectionNodeId(win.windowId);
  const cycleErr = checkSameWindowCycle(sourceRes.source, opts.targetParentId, ungroupedSecId, moveMode);
  if (cycleErr) return { ok: false, error: cycleErr };

  const targetRes = resolveTargetContainer(next, opts.targetParentId, ungroupedSecId);
  if (!targetRes.ok) return targetRes;

  const { removed, movedTabIds, promotedCount } = extractNodeForMove(sourceRes.source, moveMode);
  const expandedNodeIds = expandTargetIfCollapsed(next, targetRes.target.collapseTarget, ungroupedSecId);
  const insertIdx = computeMoveInsertIndex(
    sourceRes.source,
    targetRes.target.list,
    opts.targetIndex,
    moveMode,
    promotedCount,
  );
  targetRes.target.list.splice(insertIdx, 0, removed);

  return {
    ok: true,
    window: next,
    movedTabIds,
    targetChromeGroupId: targetRes.target.chromeGroupId,
    ...(expandedNodeIds.length > 0 ? { expandedNodeIds } : {}),
  };
}
