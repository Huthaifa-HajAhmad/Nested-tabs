import type { CommandError, CommandOutcome, WorkspaceCommand } from '../core/protocol';
import {
  type CrossWindowTransferResult,
  moveNodeInWindow,
  transferNodeAcrossWindows,
} from '../core/tree';
import type { GroupNode, WindowTreeSnapshot } from '../core/types';
import type { ControllerContext } from './controller-context';
import type { HistoryCommands } from './history-commands';
import { captureMovedTabs, type ManualMoveEffects } from './manual-move-effects';
import { findEnclosingGroupInWindow, type WorkspaceProjection } from './workspace-projection';
import type { WorkspaceReconcile } from './workspace-reconcile';

type MoveCommand = Extract<WorkspaceCommand, { type: 'moveNodeAcrossWindows' }>;
type Transfer = Extract<CrossWindowTransferResult, { ok: true }>;

interface MovePlan {
  command: MoveCommand;
  source: WindowTreeSnapshot;
  target: WindowTreeSnapshot;
  transfer: Transfer;
}

export function createCrossWindowMove(
  ctx: ControllerContext,
  projection: WorkspaceProjection,
  reconcile: WorkspaceReconcile,
  history: HistoryCommands,
  applyManualMoveEffects: ManualMoveEffects,
) {
  const fail = (error: CommandError): CommandOutcome => ({
    ok: false,
    revision: ctx.data.state.revision,
    error,
  });

  async function checkTargetGroup({ transfer, target }: MovePlan): Promise<CommandError | null> {
    const groupId = transfer.targetChromeGroupId;
    if (transfer.movedTabIds.length === 0 || groupId === null) return null;
    const known = target.groups.find((g) => g.chromeGroupId === groupId);
    const mutability = await projection.resolveGroupMutability(groupId, known);
    if (mutability === 'shared') {
      const message = 'Shared tab groups are read-only for automated moves.';
      return { code: 'SHARED_GROUP', message };
    }
    return mutability === 'missing'
      ? { code: 'GROUP_NOT_FOUND', message: `Tab group ${groupId} no longer exists.` }
      : null;
  }

  async function moveTabs(tabIds: number[], windowId: number): Promise<CommandError | null> {
    if (tabIds.length === 0) return null;
    if (!ctx.adapter.moveTabsToWindow) {
      return { code: 'UNSUPPORTED_OP', message: 'Moving tabs between windows is unavailable.' };
    }
    const res = await ctx.runTabOp(() => ctx.adapter.moveTabsToWindow!(tabIds, windowId));
    return res.ok ? null : { code: res.code, message: res.message };
  }

  /**
   * Puts tabs back into their old group and returns its ID, or null when that fails. The browser
   * deletes a group that loses its last tab, so the group may have to be created again.
   */
  async function regroup(tabIds: number[], group: GroupNode): Promise<number | null> {
    const { groupTabs, updateTabGroupMeta } = ctx.adapter;
    if (!groupTabs) return null;
    const { chromeGroupId, nodeId, title, color, collapsed } = group;
    const isAlive = (await ctx.adapter.getTabGroups()).some((g) => g.id === chromeGroupId);
    const res = await ctx.runTabOp(() => groupTabs(tabIds, isAlive ? chromeGroupId : undefined));
    if (!res.ok || res.value === -1) return null;
    if (!isAlive) {
      await ctx.runTabOp(async () => updateTabGroupMeta?.(res.value, { title, color, collapsed }));
      ctx.data.bindings.groupToNodeId[String(res.value)] = nodeId;
    }
    return res.value;
  }

  /** Undoes the browser part of a failed move. Returns the trees that match the browser now. */
  async function rollBack(plan: MovePlan): Promise<WindowTreeSnapshot[] | undefined> {
    const { command, source, target, transfer } = plan;
    const { movedTabIds } = transfer;
    if (movedTabIds.length === 0) return undefined;
    const asLooseNode = {
      nodeId: command.nodeId,
      targetParentId: null,
      ...(command.moveMode ? { moveMode: command.moveMode } : {}),
    };
    if (await moveTabs(movedTabIds, source.windowId)) {
      const stayed = transferNodeAcrossWindows(source, target, asLooseNode);
      return stayed.ok ? [stayed.sourceWindow, stayed.targetWindow] : undefined;
    }
    const sourceGroup = findEnclosingGroupInWindow(source, command.nodeId);
    if (!sourceGroup) return undefined;
    const groupId = await regroup(movedTabIds, sourceGroup);
    if (groupId === null) {
      const loose = moveNodeInWindow(source, asLooseNode);
      return loose.ok ? [loose.window] : undefined;
    }
    const groups = source.groups.map((g) =>
      g === sourceGroup ? { ...g, chromeGroupId: groupId } : g,
    );
    return [{ ...source, groups }];
  }

  async function publishMove({ transfer }: MovePlan): Promise<void> {
    const source =
      transfer.movedTabIds.length > 0
        ? await projection.pruneVanishedChromeGroups(transfer.sourceWindow)
        : { window: transfer.sourceWindow, bindingsChanged: false };
    const opened = transfer.expandedNodeIds.filter((id) => ctx.data.collapsedNodeIds.delete(id));
    const { preferences, groupingRules = [] } = ctx.data.state;
    const windows = ctx.data.state.windows.map(
      (w) => [source.window, transfer.targetWindow].find((n) => n.windowId === w.windowId) ?? w,
    );
    await ctx.publishState({
      windows,
      suggestions: reconcile.computeWorkspaceSuggestions(windows, preferences, groupingRules),
    });
    await Promise.all([
      ctx.saveDurableNow(),
      ...(opened.length > 0 ? [ctx.persistCollapsed()] : []),
      ...(source.bindingsChanged ? [ctx.persistBindings()] : []),
    ]);
  }

  async function runMove(plan: MovePlan): Promise<CommandOutcome> {
    const { command, source, target, transfer } = plan;
    const groupError = await checkTargetGroup(plan);
    if (groupError) return fail(groupError);
    const moved = captureMovedTabs(source, command.nodeId, command.moveMode);
    const moveError = await moveTabs(transfer.movedTabIds, target.windowId);
    if (moveError) {
      await reconcile.reconcileFromChromeLocked(undefined, false);
      return fail(moveError);
    }
    const projected = await projection.syncPhysicalTabProjection(
      transfer.targetWindow,
      transfer.movedTabIds,
      transfer.targetChromeGroupId,
    );
    if (!projected.ok) {
      await reconcile.reconcileFromChromeLocked(await rollBack(plan), false);
      return fail(projected.error);
    }
    await publishMove(plan);
    await applyManualMoveEffects(moved, target.windowId, command.targetParentId);
    return { ok: true, revision: ctx.data.state.revision };
  }

  return async function moveAcrossWindows(
    command: MoveCommand,
    source: WindowTreeSnapshot,
  ): Promise<CommandOutcome> {
    const { nodeId, targetParentId, targetWindowId, targetIndex, moveMode } = command;
    const target = ctx.data.state.windows.find((w) => w.windowId === targetWindowId);
    if (!target) {
      const message = `Unknown target window: ${targetWindowId}`;
      return fail({ code: 'WINDOW_NOT_FOUND', message });
    }
    const transfer = transferNodeAcrossWindows(source, target, {
      nodeId,
      targetParentId,
      ...(targetIndex !== undefined ? { targetIndex } : {}),
      ...(moveMode !== undefined ? { moveMode } : {}),
    });
    if (!transfer.ok) return fail(transfer.error);
    return history.runUndoable('Move across windows', () =>
      runMove({ command, source, target, transfer }),
    );
  };
}
