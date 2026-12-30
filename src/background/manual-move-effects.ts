import { recordExplicitUserAffinity } from '../core/grouping-intelligence';
import type { GroupNode, MoveMode, TabNode, WindowTreeSnapshot } from '../core/types';
import type { ControllerContext } from './controller-context';
import {
  collectTabNodesInSubtree,
  findEnclosingGroupInWindow,
  findNodeInWindow,
} from './workspace-projection';
import type { WorkspaceReconcile } from './workspace-reconcile';

export interface MovedTab {
  tab: TabNode;
  sourceGroupId: string | undefined;
}

/** Lists the tabs a move takes along. Call it before the move, while the old place is known. */
export function captureMovedTabs(
  window: WindowTreeSnapshot,
  nodeId: string,
  moveMode: MoveMode | undefined,
): MovedTab[] {
  const node = findNodeInWindow(window, nodeId);
  if (!node) return [];
  const tabs: TabNode[] = [];
  if (moveMode !== 'node-only') collectTabNodesInSubtree(node, tabs);
  else if (node.kind === 'tab') tabs.push(node);
  return tabs.map((tab) => ({
    tab,
    sourceGroupId: findEnclosingGroupInWindow(window, tab.nodeId)?.nodeId,
  }));
}

/** What the extension remembers after the user moves tabs by hand. */
export function createManualMoveEffects(ctx: ControllerContext, reconcile: WorkspaceReconcile) {
  /** The user took these tabs out of a group, so automatic grouping must not put them back. */
  function lock(moved: MovedTab[]): boolean {
    const { manualLockedNodeIds } = ctx.data;
    const sizeBefore = manualLockedNodeIds.size;
    for (const { tab } of moved) manualLockedNodeIds.add(tab.nodeId);
    return manualLockedNodeIds.size !== sizeBefore;
  }

  function unlock(moved: MovedTab[]): boolean {
    const { manualLockedNodeIds } = ctx.data;
    const sizeBefore = manualLockedNodeIds.size;
    for (const { tab } of moved) manualLockedNodeIds.delete(tab.nodeId);
    return manualLockedNodeIds.size !== sizeBefore;
  }

  async function learn(moved: MovedTab[], group: GroupNode): Promise<boolean> {
    const joined = moved.filter((m) => m.sourceGroupId !== group.nodeId);
    if (group.shared || joined.length === 0) return false;
    for (const { tab } of joined) {
      ctx.data.affinityRecords = recordExplicitUserAffinity(ctx.data.affinityRecords, {
        url: tab.url,
        groupTitle: group.title,
        color: group.color,
        accepted: true,
        now: ctx.adapter.now(),
      });
    }
    await ctx.persistAffinityRecords();
    return true;
  }

  return async function applyManualMoveEffects(
    moved: MovedTab[],
    windowId: number,
    targetParentId: string | null,
  ): Promise<void> {
    if (moved.length === 0) return;
    const window = ctx.data.state.windows.find((w) => w.windowId === windowId);
    const group =
      window && targetParentId ? findEnclosingGroupInWindow(window, targetParentId) : undefined;
    const locksChanged = group ? unlock(moved) : lock(moved);
    const learned = group ? await learn(moved, group) : false;
    if (!locksChanged && !learned) return;
    const { windows, preferences, groupingRules = [] } = ctx.data.state;
    if (locksChanged) await ctx.persistManualLocks();
    await ctx.publishState({
      lockedTabNodeIds: Array.from(ctx.data.manualLockedNodeIds),
      suggestions: reconcile.computeWorkspaceSuggestions(windows, preferences, groupingRules),
      rulePromotions: reconcile.computePromotions(groupingRules, preferences),
    });
  };
}

export type ManualMoveEffects = ReturnType<typeof createManualMoveEffects>;
