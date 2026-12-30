import { ungroupedSectionNodeId } from '../url-policy';
import type { MoveMode, TreeMutationResult, WindowTreeSnapshot } from '../types';
import { cloneWindow } from './lookup';
import {
  expandTargetIfCollapsed,
  extractNodeForMove,
  moveNodeInWindow,
  resolveTargetContainer,
  validateMovableSource,
} from './move';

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

  const sourceRes = validateMovableSource(nextSource, opts.nodeId, moveMode);
  if (!sourceRes.ok) return sourceRes;

  const ungroupedSecId = ungroupedSectionNodeId(targetWin.windowId);
  const targetRes = resolveTargetContainer(nextTarget, opts.targetParentId, ungroupedSecId);
  if (!targetRes.ok) return targetRes;

  const expandedNodeIds = expandTargetIfCollapsed(nextTarget, targetRes.target.collapseTarget, ungroupedSecId);
  const { removed, movedTabIds } = extractNodeForMove(sourceRes.source, moveMode);
  const targetList = targetRes.target.list;
  const insertIdx = Math.max(0, Math.min(targetList.length, opts.targetIndex ?? targetList.length));
  targetList.splice(insertIdx, 0, removed);

  return {
    ok: true,
    sourceWindow: nextSource,
    targetWindow: nextTarget,
    movedTabIds,
    targetChromeGroupId: targetRes.target.chromeGroupId,
    expandedNodeIds,
  };
}
