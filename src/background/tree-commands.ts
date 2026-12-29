import { recordExplicitUserAffinity } from '../core/grouping-intelligence';
import { type CommandOutcome, type WorkspaceCommand } from '../core/protocol';
import {
  closeSubtreeInWindow,
  createFolderInWindow,
  deleteFolderInWindow,
  indentNodeInWindow,
  moveNodeInWindow,
  outdentNodeInWindow,
  renameFolderInWindow,
  transferNodeAcrossWindows,
} from '../core/tree';
import { type TabNode, type TreeMutationResult, type TreeNode } from '../core/types';
import { ungroupedSectionNodeId } from '../core/url-policy';
import { type ControllerContext } from './controller-context';
import {
  collectTabNodesInSubtree,
  findEnclosingGroupInWindow,
  findNodeInWindow,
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
      const preMovedNode = findNodeInWindow(win, command.nodeId);
      const movedTabNodes: TabNode[] = [];
      if (preMovedNode) {
        if (command.moveMode === 'node-only') {
          if (preMovedNode.kind === 'tab') movedTabNodes.push(preMovedNode);
        } else {
          collectTabNodesInSubtree(preMovedNode, movedTabNodes);
        }
      }
      const srcGroupIdByTabNodeId = new Map<string, string | undefined>(
        movedTabNodes.map((tn) => [tn.nodeId, findEnclosingGroupInWindow(win, tn.nodeId)?.nodeId]),
      );
      const out = await commitWindowMutation(
        moveNodeInWindow(win, {
          nodeId: command.nodeId,
          targetParentId: command.targetParentId,
          ...(command.targetIndex !== undefined ? { targetIndex: command.targetIndex } : {}),
          ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
        }),
      );
      if (out.ok) {
        const destWin = ctx.data.state.windows.find((w) => w.windowId === win.windowId);
        const destGroup =
          command.targetParentId && destWin
            ? findEnclosingGroupInWindow(destWin, command.targetParentId)
            : undefined;
        const isMovingToUngrouped = !destGroup;
        if (isMovingToUngrouped) {
          let locksAdded = false;
          for (const tabNode of movedTabNodes) {
            if (!ctx.data.manualLockedNodeIds.has(tabNode.nodeId)) {
              ctx.data.manualLockedNodeIds.add(tabNode.nodeId);
              locksAdded = true;
            }
          }
          if (locksAdded) {
            const baseRev2 = ctx.data.state.revision;
            ctx.data.state = {
              ...ctx.data.state,
              revision: baseRev2 + 1,
              lockedTabNodeIds: Array.from(ctx.data.manualLockedNodeIds),
              suggestions: reconcile.computeWorkspaceSuggestions(
                ctx.data.state.windows,
                ctx.data.state.preferences,
                ctx.data.state.groupingRules ?? [],
              ),
              lastUpdatedAt: ctx.adapter.now(),
            };
            await Promise.all([ctx.persistManualLocks(), ctx.persistSessionSummary()]);
            ctx.broadcastPatch(baseRev2);
          }
        } else if (movedTabNodes.length > 0 && destGroup) {
          let hadLock = false;
          for (const tabNode of movedTabNodes) {
            if (ctx.data.manualLockedNodeIds.delete(tabNode.nodeId)) {
              hadLock = true;
            }
          }
          let recordedAffinity = false;
          if (!destGroup.shared) {
            for (const tabNode of movedTabNodes) {
              if (srcGroupIdByTabNodeId.get(tabNode.nodeId) !== destGroup.nodeId) {
                ctx.data.affinityRecords = recordExplicitUserAffinity(ctx.data.affinityRecords, {
                  url: tabNode.url,
                  groupTitle: destGroup.title,
                  color: destGroup.color,
                  accepted: true,
                  now: ctx.adapter.now(),
                });
                recordedAffinity = true;
              }
            }
            if (recordedAffinity) {
              await ctx.persistAffinityRecords();
            }
          }
          if (hadLock || recordedAffinity) {
            const baseRev2 = ctx.data.state.revision;
            ctx.data.state = {
              ...ctx.data.state,
              revision: baseRev2 + 1,
              rulePromotions: reconcile.computePromotions(
                ctx.data.state.groupingRules ?? [],
                ctx.data.state.preferences,
              ),
              lockedTabNodeIds: Array.from(ctx.data.manualLockedNodeIds),
              suggestions: reconcile.computeWorkspaceSuggestions(
                ctx.data.state.windows,
                ctx.data.state.preferences,
                ctx.data.state.groupingRules ?? [],
              ),
              lastUpdatedAt: ctx.adapter.now(),
            };
            await Promise.all([ctx.persistManualLocks(), ctx.persistSessionSummary()]);
            ctx.broadcastPatch(baseRev2);
          }
        }
      }
      return out;
    });
  }

  async function handleMoveNodeAcrossWindows(
    command: Extract<WorkspaceCommand, { type: 'moveNodeAcrossWindows' }>,
  ): Promise<CommandOutcome> {
    const sourceWin = projection.findWindowContainingNode(command.nodeId);
    if (!sourceWin) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
      };
    }
    const targetWin = ctx.data.state.windows.find((w) => w.windowId === command.targetWindowId);
    if (!targetWin) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: {
          code: 'WINDOW_NOT_FOUND',
          message: `Unknown target window: ${command.targetWindowId}`,
        },
      };
    }
    if (sourceWin.windowId === targetWin.windowId) {
      return history.runUndoable('Move item', () =>
        commitWindowMutation(
          moveNodeInWindow(sourceWin, {
            nodeId: command.nodeId,
            targetParentId: command.targetParentId,
            ...(command.targetIndex !== undefined ? { targetIndex: command.targetIndex } : {}),
            ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
          }),
        ),
      );
    }

    const transfer = transferNodeAcrossWindows(sourceWin, targetWin, {
      nodeId: command.nodeId,
      targetParentId: command.targetParentId,
      ...(command.targetIndex !== undefined ? { targetIndex: command.targetIndex } : {}),
      ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
    });
    if (!transfer.ok) {
      return { ok: false, revision: ctx.data.state.revision, error: transfer.error };
    }

    const sourceGroupNode = sourceWin.groups.find((g) => {
      const walk = (nodes: TreeNode[]): boolean =>
        nodes.some((n) => n.nodeId === command.nodeId || walk(n.children));
      return walk(g.children);
    });
    const sourceLocGroupId = sourceGroupNode?.chromeGroupId ?? null;

    return history.runUndoable('Move across windows', async () => {
      if (transfer.movedTabIds.length > 0 && transfer.targetChromeGroupId !== null) {
        const mutability = await projection.resolveGroupMutability(
          transfer.targetChromeGroupId,
          targetWin.groups.find((g) => g.chromeGroupId === transfer.targetChromeGroupId),
        );
        if (mutability === 'shared') {
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: {
              code: 'SHARED_GROUP',
              message: 'Shared tab groups are read-only for automated moves.',
            },
          };
        }
        if (mutability === 'missing') {
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: {
              code: 'GROUP_NOT_FOUND',
              message: `Tab group ${transfer.targetChromeGroupId} no longer exists.`,
            },
          };
        }
      }

      if (transfer.movedTabIds.length > 0 && ctx.adapter.moveTabsToWindow) {
        const moveWinRes = await ctx.runTabOp(() =>
          ctx.adapter.moveTabsToWindow!(transfer.movedTabIds, targetWin.windowId),
        );
        if (!moveWinRes.ok) {
          await reconcile.reconcileFromChromeLocked(undefined, false);
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: { code: moveWinRes.code, message: moveWinRes.message },
          };
        }
      }

      const projRes = await projection.syncPhysicalTabProjection(
        transfer.targetWindow,
        transfer.movedTabIds,
        transfer.targetChromeGroupId,
      );
      if (!projRes.ok) {
        let rolledBack = true;
        let movedBackToSource = false;
        if (transfer.movedTabIds.length > 0) {
          if (!ctx.adapter.moveTabsToWindow) {
            rolledBack = false;
          } else {
            const rbWin = await ctx.runTabOp(() =>
              ctx.adapter.moveTabsToWindow!(transfer.movedTabIds, sourceWin.windowId),
            );
            if (!rbWin.ok) {
              rolledBack = false;
            } else {
              movedBackToSource = true;
              if (sourceLocGroupId !== null) {
                if (!ctx.adapter.groupTabs) {
                  rolledBack = false;
                } else {
                  const rbGrp = await ctx.runTabOp(() =>
                    ctx.adapter.groupTabs!(transfer.movedTabIds, sourceLocGroupId),
                  );
                  if (!rbGrp.ok) rolledBack = false;
                }
              }
            }
          }
        }
        if (rolledBack) {
          await reconcile.reconcileFromChromeLocked(undefined, false);
        } else if (movedBackToSource) {
          const fallbackSameWin = moveNodeInWindow(sourceWin, {
            nodeId: command.nodeId,
            targetParentId: null,
            ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
          });
          await reconcile.reconcileFromChromeLocked(
            fallbackSameWin.ok
              ? ctx.data.state.windows.map((w) =>
                  w.windowId === fallbackSameWin.window.windowId ? fallbackSameWin.window : w,
                )
              : undefined,
            false,
          );
        } else {
          const fallbackTransfer = transferNodeAcrossWindows(sourceWin, targetWin, {
            nodeId: command.nodeId,
            targetParentId: null,
            ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
          });
          await reconcile.reconcileFromChromeLocked(
            fallbackTransfer.ok
              ? ctx.data.state.windows.map((w) => {
                  if (w.windowId === fallbackTransfer.sourceWindow.windowId) {
                    return fallbackTransfer.sourceWindow;
                  }
                  if (w.windowId === fallbackTransfer.targetWindow.windowId) {
                    return fallbackTransfer.targetWindow;
                  }
                  return w;
                })
              : undefined,
            false,
          );
        }
        return { ok: false, revision: ctx.data.state.revision, error: projRes.error };
      }

      const prunedSource =
        transfer.movedTabIds.length > 0
          ? await projection.pruneVanishedChromeGroups(transfer.sourceWindow)
          : { window: transfer.sourceWindow, bindingsChanged: false };

      let collapsedChanged = false;
      for (const expandedId of transfer.expandedNodeIds) {
        if (ctx.data.collapsedNodeIds.delete(expandedId)) collapsedChanged = true;
      }

      const baseRevision = ctx.data.state.revision;
      const nextWindows = ctx.data.state.windows.map((w) => {
        if (w.windowId === prunedSource.window.windowId) return prunedSource.window;
        if (w.windowId === transfer.targetWindow.windowId) return transfer.targetWindow;
        return w;
      });
      ctx.data.state = {
        ...ctx.data.state,
        revision: baseRevision + 1,
        windows: nextWindows,
        lastUpdatedAt: ctx.adapter.now(),
      };
      const writes: Promise<void>[] = [ctx.persistSessionSummary(), ctx.saveDurableNow()];
      if (collapsedChanged) writes.push(ctx.persistCollapsed());
      if (prunedSource.bindingsChanged) writes.push(ctx.persistBindings());
      await Promise.all(writes);
      ctx.broadcastPatch(baseRevision);
      return { ok: true, revision: ctx.data.state.revision };
    });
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
