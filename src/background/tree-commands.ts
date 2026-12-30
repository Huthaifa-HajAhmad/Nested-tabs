import { type CommandOutcome, type WorkspaceCommand } from '../core/protocol';
import {
  closeSubtreeInWindow,
  createFolderInWindow,
  deleteFolderInWindow,
  indentNodeInWindow,
  moveNodeInWindow,
  outdentNodeInWindow,
  renameFolderInWindow,
} from '../core/tree';
import { type TreeMutationResult } from '../core/types';
import { ungroupedSectionNodeId } from '../core/url-policy';
import { type ControllerContext } from './controller-context';
import { createCrossWindowMove } from './cross-window-move';
import { captureMovedTabs, createManualMoveEffects } from './manual-move-effects';
import {
  updateNodeCollapsed,
  type WorkspaceProjection,
} from './workspace-projection';
import { type WorkspaceReconcile } from './workspace-reconcile';
import { type HistoryCommands } from './history-commands';

export function createTreeCommands(
  ctx: ControllerContext,
  projection: WorkspaceProjection,
  reconcile: WorkspaceReconcile,
  history: HistoryCommands,
) {
  const applyManualMoveEffects = createManualMoveEffects(ctx, reconcile);
  const moveAcrossWindows = createCrossWindowMove(
    ctx,
    projection,
    reconcile,
    history,
    applyManualMoveEffects,
  );

  async function commitWindowMutation(
    result: TreeMutationResult,
    syncGroupMembership = true,
  ): Promise<CommandOutcome> {
    if (!result.ok) {
      return { ok: false, revision: ctx.data.state.revision, error: result.error };
    }

    const projRes = await projection.syncPhysicalTabProjection(
      result.window,
      syncGroupMembership ? result.movedTabIds : undefined,
      syncGroupMembership ? result.targetChromeGroupId : undefined,
    );
    if (!projRes.ok) {
      await reconcile.reconcileFromChromeLocked(undefined, false);
      return { ok: false, revision: ctx.data.state.revision, error: projRes.error };
    }

    const pruned =
      syncGroupMembership && (result.movedTabIds?.length ?? 0) > 0
        ? await projection.pruneVanishedChromeGroups(result.window)
        : { window: result.window, bindingsChanged: false };

    let collapsedChanged = false;
    if (result.expandedNodeIds && result.expandedNodeIds.length > 0) {
      for (const id of result.expandedNodeIds) {
        if (ctx.data.collapsedNodeIds.delete(id)) collapsedChanged = true;
      }
    }

    const baseRevision = ctx.data.state.revision;
    const nextRevision = baseRevision + 1;
    const lastUpdatedAt = ctx.adapter.now();
    const nextWindows = ctx.data.state.windows.map((w) =>
      w.windowId === pruned.window.windowId ? pruned.window : w,
    );
    const nextSuggestions = reconcile.computeWorkspaceSuggestions(
      nextWindows,
      ctx.data.state.preferences,
      ctx.data.state.groupingRules ?? [],
    );
    ctx.data.state = {
      ...ctx.data.state,
      revision: nextRevision,
      windows: nextWindows,
      suggestions: nextSuggestions,
      lastUpdatedAt,
    };

    const writes: Promise<void>[] = [ctx.persistSessionSummary(), ctx.saveDurableNow()];
    if (collapsedChanged) {
      writes.push(ctx.persistCollapsed());
    }
    if (pruned.bindingsChanged) {
      writes.push(ctx.persistBindings());
    }
    await Promise.all(writes);
    ctx.broadcastPatch(baseRevision);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleToggleNodeCollapse(
    command: Extract<WorkspaceCommand, { type: 'toggleNodeCollapse' }>,
  ): Promise<CommandOutcome> {
    let found = false;
    let anyChanged = false;

    const nextWindows = ctx.data.state.windows.map((win) => {
      const ungroupedSecId = ungroupedSectionNodeId(win.windowId);
      if (command.nodeId === ungroupedSecId && win.ungrouped.length > 0) {
        found = true;
        const prevCollapsed = Boolean(win.ungroupedCollapsed);
        if (prevCollapsed !== command.collapsed) {
          anyChanged = true;
          return { ...win, ungroupedCollapsed: command.collapsed };
        }
        return win;
      }

      let winChanged = false;
      const updatedGroups = win.groups.map((g) => {
        const c = updateNodeCollapsed(g.children, command.nodeId, command.collapsed);
        if (c.found) found = true;
        if (c.changed) winChanged = true;
        return c.changed ? { ...g, children: c.nodes } : g;
      });
      const updatedUngrouped = updateNodeCollapsed(
        win.ungrouped,
        command.nodeId,
        command.collapsed,
      );
      if (updatedUngrouped.found) found = true;
      if (updatedUngrouped.changed) winChanged = true;
      if (!winChanged) return win;
      anyChanged = true;
      return { ...win, groups: updatedGroups, ungrouped: updatedUngrouped.nodes };
    });

    if (!found) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
      };
    }

    if (command.collapsed) ctx.data.collapsedNodeIds.add(command.nodeId);
    else ctx.data.collapsedNodeIds.delete(command.nodeId);
    await ctx.persistCollapsed();

    if (anyChanged) {
      const baseRevision = ctx.data.state.revision;
      const nextRevision = baseRevision + 1;
      const lastUpdatedAt = ctx.adapter.now();
      ctx.data.state = {
        ...ctx.data.state,
        revision: nextRevision,
        windows: nextWindows,
        lastUpdatedAt,
      };
      await Promise.all([ctx.persistSessionSummary(), ctx.saveDurableNow()]);
      ctx.broadcastPatch(baseRevision);
    }
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleCreateFolder(
    command: Extract<WorkspaceCommand, { type: 'createFolder' }>,
  ): Promise<CommandOutcome> {
    const win = ctx.data.state.windows.find((w) => w.windowId === command.windowId);
    if (!win) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'WINDOW_NOT_FOUND', message: `Unknown window: ${command.windowId}` },
      };
    }
    const result = createFolderInWindow(win, {
      parentId: command.parentId ?? null,
      ...(command.title !== undefined ? { title: command.title } : {}),
      ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
    });
    return history.runUndoable('Create folder', () => commitWindowMutation(result));
  }

  async function handleRenameFolder(
    command: Extract<WorkspaceCommand, { type: 'renameFolder' }>,
  ): Promise<CommandOutcome> {
    const win = projection.findWindowContainingNode(command.nodeId);
    if (!win) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NODE_NOT_FOUND', message: `Unknown folder: ${command.nodeId}` },
      };
    }
    return history.runUndoable('Rename folder', () =>
      commitWindowMutation(renameFolderInWindow(win, command.nodeId, command.title)),
    );
  }

  async function handleDeleteFolder(
    command: Extract<WorkspaceCommand, { type: 'deleteFolder' }>,
  ): Promise<CommandOutcome> {
    const win = projection.findWindowContainingNode(command.nodeId);
    if (!win) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NODE_NOT_FOUND', message: `Unknown folder: ${command.nodeId}` },
      };
    }
    const delResult = deleteFolderInWindow(win, command.nodeId);
    if (!delResult.ok) {
      return { ok: false, revision: ctx.data.state.revision, error: delResult.error };
    }
    return history.runUndoable('Delete folder', async () => {
      const outcome = await commitWindowMutation(delResult);
      if (outcome.ok && ctx.data.collapsedNodeIds.delete(command.nodeId)) {
        await ctx.persistCollapsed();
      }
      return outcome;
    });
  }

  async function handleIndentNode(
    command: Extract<WorkspaceCommand, { type: 'indentNode' }>,
  ): Promise<CommandOutcome> {
    const win = projection.findWindowContainingNode(command.nodeId);
    if (!win) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
      };
    }
    return history.runUndoable('Indent item', () =>
      commitWindowMutation(indentNodeInWindow(win, command.nodeId), false),
    );
  }

  async function handleOutdentNode(
    command: Extract<WorkspaceCommand, { type: 'outdentNode' }>,
  ): Promise<CommandOutcome> {
    const win = projection.findWindowContainingNode(command.nodeId);
    if (!win) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
      };
    }
    return history.runUndoable('Outdent item', () =>
      commitWindowMutation(outdentNodeInWindow(win, command.nodeId), false),
    );
  }

  async function handleMoveNodeToParent(
    command: Extract<WorkspaceCommand, { type: 'moveNodeToParent' }>,
  ): Promise<CommandOutcome> {
    const win = projection.findWindowContainingNode(command.nodeId);
    if (!win) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
      };
    }
    return history.runUndoable('Move item', async () => {
      const moved = captureMovedTabs(win, command.nodeId, command.moveMode);
      const out = await commitWindowMutation(
        moveNodeInWindow(win, {
          nodeId: command.nodeId,
          targetParentId: command.targetParentId,
          ...(command.targetIndex !== undefined ? { targetIndex: command.targetIndex } : {}),
          ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
        }),
      );
      if (out.ok) await applyManualMoveEffects(moved, win.windowId, command.targetParentId);
      return out;
    });
  }

  async function handleMoveNodeAcrossWindows(
    command: Extract<WorkspaceCommand, { type: 'moveNodeAcrossWindows' }>,
  ): Promise<CommandOutcome> {
    const source = projection.findWindowContainingNode(command.nodeId);
    if (source && source.windowId !== command.targetWindowId) {
      return moveAcrossWindows(command, source);
    }
    return handleMoveNodeToParent({ ...command, type: 'moveNodeToParent' });
  }

  async function handleCloseSubtree(
    command: Extract<WorkspaceCommand, { type: 'closeSubtree' }>,
  ): Promise<CommandOutcome> {
    const win = projection.findWindowContainingNode(command.nodeId);
    if (!win) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
      };
    }
    const result = closeSubtreeInWindow(win, command.nodeId);
    if (!result.ok) {
      return { ok: false, revision: ctx.data.state.revision, error: result.error };
    }
    const tabIds = result.closedTabIds ?? [];
    if (tabIds.length > 0) {
      const closeRes = await ctx.runTabOp(async () => {
        if (ctx.adapter.closeTabs) {
          await ctx.adapter.closeTabs(tabIds);
        } else {
          for (const tid of tabIds) await ctx.adapter.closeTab(tid);
        }
      });
      if (!closeRes.ok) {
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: { code: closeRes.code, message: closeRes.message },
        };
      }
    }
    await reconcile.reconcileFromChromeLocked([result.window], false);
    await ctx.saveDurableNow();
    return { ok: true, revision: ctx.data.state.revision };
  }

  return {
    commitWindowMutation,
    handleToggleNodeCollapse,
    handleCreateFolder,
    handleRenameFolder,
    handleDeleteFolder,
    handleIndentNode,
    handleOutdentNode,
    handleMoveNodeToParent,
    handleMoveNodeAcrossWindows,
    handleCloseSubtree,
  };
}

export type TreeCommands = ReturnType<typeof createTreeCommands>;
