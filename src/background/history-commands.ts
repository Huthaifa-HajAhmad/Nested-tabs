import { type CommandOutcome, LOCAL_RULES_KEY, type WorkspaceCommand } from '../core/protocol';
import {
  computeSnapshotCounts,
  type PersistedNodeRecord,
  type PersistedWorkspaceSnapshot,
  serializeWorkspaceForPersistence,
} from '../core/recovery';
import { compileGroupingRule } from '../core/rules';
import { parseGroupingRules } from '../core/schemas';
import {
  buildExportWorkspaceBundle,
  MAX_GROUPING_RULES,
  parseImportedWorkspaceBundle,
  scrubSnapshotUrls,
} from '../core/snapshots';
import {
  type ChromeGroupSnapshot,
  type ChromeTabSnapshot,
  type GroupingRule,
  type GroupNode,
  type LiveBindingMap,
  type RecoverySnapshotMeta,
  type TreeMutationResult,
  type TreeNode,
  type WindowTreeSnapshot,
} from '../core/types';
import {
  applyScopedCollapsedDiff,
  captureUndoCheckpoint,
  popRedoEntry,
  popUndoEntry,
  pushUndoEntry,
  summarizeUndoJournal,
  undoCheckpointsStructurallyEqual,
  type UndoTreeNodeRecord,
  type UndoWorkspaceCheckpoint,
} from '../core/undo';
import { normalizeSplitViewId } from '../core/url-policy';
import { validateDomainWithTldts } from './tldts-parser';
import { validateRulePriority, type ControllerContext } from './controller-context';
import { collectLiveNodeIds, type WorkspaceProjection } from './workspace-projection';
import { type WorkspaceReconcile } from './workspace-reconcile';
export interface HistoryCommandsHooks {
  commitWindowMutation: (
    result: TreeMutationResult,
    allowEmptyFolder?: boolean,
  ) => Promise<CommandOutcome>;
  recordLocalRuleEcho: (sig: string) => void;
  consumeLocalRuleEcho: (sig: string) => boolean;
}

export function createHistoryCommands(
  ctx: ControllerContext,
  projection: WorkspaceProjection,
  reconcile: WorkspaceReconcile,
  hooks: HistoryCommandsHooks,
) {
  function sanitizeRestorableUrl(raw: string): string {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {
      // fall through to about:blank
    }
    return 'about:blank';
  }

  function allocateNodeId(preferred: string, usedIds: Set<string>): string {
    if (preferred && !usedIds.has(preferred)) {
      usedIds.add(preferred);
      return preferred;
    }
    const base = ctx.nextId(() => `rec-${ctx.adapter.now()}-${usedIds.size}`);
    let generated = base;
    let suffix = usedIds.size;
    while (usedIds.has(generated)) {
      generated = `${base}-${suffix++}`;
    }
    usedIds.add(generated);
    return generated;
  }

  async function runUndoable(
    label: string,
    fn: () => Promise<CommandOutcome>,
  ): Promise<CommandOutcome> {
    const before = captureUndoCheckpoint(ctx.data.state.windows, ctx.data.collapsedNodeIds);
    const outcome = await fn();
    if (!outcome.ok) return outcome;
    const after = captureUndoCheckpoint(ctx.data.state.windows, ctx.data.collapsedNodeIds);
    if (undoCheckpointsStructurallyEqual(before, after)) {
      return outcome;
    }
    const now = ctx.adapter.now();
    const id = ctx.nextId(() => `undo-${now}`);
    ctx.data.undoJournal = pushUndoEntry(
      ctx.data.undoJournal,
      { id, label, createdAt: now, before, after },
      now,
    );
    const baseRevision = ctx.data.state.revision;
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      undoSummary: summarizeUndoJournal(ctx.data.undoJournal, now),
      lastUpdatedAt: now,
    };
    const writes: Promise<void>[] = [ctx.persistSessionSummary()];
    if (ctx.persistence) writes.push(ctx.persistence.saveUndoJournal(ctx.data.undoJournal));
    await Promise.all(writes);
    ctx.broadcastPatch(baseRevision);
    return {
      ok: true,
      revision: ctx.data.state.revision,
      ...(outcome.affectedCount !== undefined ? { affectedCount: outcome.affectedCount } : {}),
    };
  }

  async function applyUndoCheckpoint(
    targetCheckpoint: UndoWorkspaceCheckpoint,
    oppositeCheckpoint: UndoWorkspaceCheckpoint,
  ): Promise<CommandOutcome> {
    const [windowsRaw, tabsAll, groupsAll] = await Promise.all([
      ctx.adapter.getWindows(),
      ctx.adapter.getTabs(),
      ctx.adapter.getTabGroups(),
    ]);
    const liveWinIds = new Set(windowsRaw.map((w) => w.id));
    const liveTabById = new Map<number, ChromeTabSnapshot>(tabsAll.map((t) => [t.id, t]));
    const liveGroupById = new Map<number, ChromeGroupSnapshot>(groupsAll.map((g) => [g.id, g]));

    const nodeIdToTabId = new Map<string, number>();
    for (const [tid, nid] of Object.entries(ctx.data.bindings.tabToNodeId)) {
      nodeIdToTabId.set(nid, Number(tid));
    }
    const nodeIdToGroupId = new Map<string, number>();
    for (const [gid, nid] of Object.entries(ctx.data.bindings.groupToNodeId)) {
      nodeIdToGroupId.set(nid, Number(gid));
    }

    const nextGroupToNodeId: Record<string, string> = { ...ctx.data.bindings.groupToNodeId };
    const collectLiveCheckpointTabs = (nodes: UndoTreeNodeRecord[]): number[] => {
      const ids: number[] = [];
      for (const n of nodes) {
        if (n.kind === 'tab') {
          const tid = nodeIdToTabId.get(n.nodeId);
          const lt = tid !== undefined ? liveTabById.get(tid) : undefined;
          const inSplitView = normalizeSplitViewId(lt?.splitViewId) !== undefined;
          if (lt && !lt.pinned && !inSplitView) {
            const curGroup = lt.groupId !== -1 ? liveGroupById.get(lt.groupId) : undefined;
            if (!curGroup?.shared) ids.push(lt.id);
          }
        }
        ids.push(...collectLiveCheckpointTabs(n.children));
      }
      return ids;
    };

    const failUndoOp = async (code: string, message: string): Promise<CommandOutcome> => {
      await reconcile.reconcileFromChromeLocked(undefined, false);
      return { ok: false, revision: ctx.data.state.revision, error: { code, message } };
    };

    const affectedWindowIds = new Set<number>();
    const resolvedGroupIdByNodeId = new Map<string, number>();

    for (const cw of targetCheckpoint.windows) {
      if (!liveWinIds.has(cw.windowId)) continue;
      affectedWindowIds.add(cw.windowId);

      for (const cg of cw.groups) {
        const gTabIds = collectLiveCheckpointTabs(cg.children);
        const needWindowMove = gTabIds.filter(
          (tid) => liveTabById.get(tid)?.windowId !== cw.windowId,
        );
        if (needWindowMove.length > 0 && ctx.adapter.moveTabsToWindow) {
          const moveRes = await ctx.runTabOp(() =>
            ctx.adapter.moveTabsToWindow!(needWindowMove, cw.windowId),
          );
          if (!moveRes.ok) {
            return failUndoOp(moveRes.code, moveRes.message);
          }
          for (const tid of needWindowMove) {
            const lt = liveTabById.get(tid);
            if (lt) {
              lt.windowId = cw.windowId;
              lt.groupId = -1;
            }
          }
        }

        const boundGid = nodeIdToGroupId.get(cg.nodeId);
        const existingGroup = boundGid !== undefined ? liveGroupById.get(boundGid) : undefined;
        if (existingGroup?.shared) {
          resolvedGroupIdByNodeId.set(cg.nodeId, existingGroup.id);
          continue;
        }
        if (gTabIds.length > 0 && ctx.adapter.groupTabs) {
          if (existingGroup && existingGroup.windowId === cw.windowId) {
            const needGroup = gTabIds.filter(
              (tid) => liveTabById.get(tid)?.groupId !== existingGroup.id,
            );
            if (needGroup.length > 0) {
              const groupRes = await ctx.runTabOp(() =>
                ctx.adapter.groupTabs!(needGroup, existingGroup.id),
              );
              if (!groupRes.ok) {
                return failUndoOp(groupRes.code, groupRes.message);
              }
              for (const tid of needGroup) {
                const lt = liveTabById.get(tid);
                if (lt) lt.groupId = existingGroup.id;
              }
            }
            if (ctx.adapter.updateTabGroupMeta) {
              const metaRes = await ctx.runTabOp(() =>
                ctx.adapter.updateTabGroupMeta!(existingGroup.id, {
                  title: cg.title,
                  color: cg.color,
                  collapsed: cg.collapsed,
                }),
              );
              if (!metaRes.ok) {
                console.warn('[nested-tabs] Failed to restore group metadata:', metaRes.message);
              }
            }
            resolvedGroupIdByNodeId.set(cg.nodeId, existingGroup.id);
          } else {
            const groupRes = await ctx.runTabOp(() => ctx.adapter.groupTabs!(gTabIds));
            if (!groupRes.ok) {
              return failUndoOp(groupRes.code, groupRes.message);
            }
            if (groupRes.value !== -1) {
              const newGid = groupRes.value;
              if (ctx.adapter.updateTabGroupMeta) {
                const metaRes = await ctx.runTabOp(() =>
                  ctx.adapter.updateTabGroupMeta!(newGid, {
                    title: cg.title,
                    color: cg.color,
                    collapsed: cg.collapsed,
                  }),
                );
                if (!metaRes.ok) {
                  console.warn(
                    '[nested-tabs] Failed to restore recreated group metadata:',
                    metaRes.message,
                  );
                }
              }
              nextGroupToNodeId[String(newGid)] = cg.nodeId;
              nodeIdToGroupId.set(cg.nodeId, newGid);
              liveGroupById.set(newGid, {
                id: newGid,
                windowId: cw.windowId,
                title: cg.title,
                color: cg.color,
                collapsed: cg.collapsed,
                shared: false,
              });
              for (const tid of gTabIds) {
                const lt = liveTabById.get(tid);
                if (lt) lt.groupId = newGid;
              }
              resolvedGroupIdByNodeId.set(cg.nodeId, newGid);
            }
          }
        } else if (existingGroup && existingGroup.windowId === cw.windowId) {
          resolvedGroupIdByNodeId.set(cg.nodeId, existingGroup.id);
        }
      }

      const uTabIds = collectLiveCheckpointTabs(cw.ungrouped);
      const uMove = uTabIds.filter((tid) => liveTabById.get(tid)?.windowId !== cw.windowId);
      if (uMove.length > 0 && ctx.adapter.moveTabsToWindow) {
        const moveRes = await ctx.runTabOp(() => ctx.adapter.moveTabsToWindow!(uMove, cw.windowId));
        if (!moveRes.ok) {
          return failUndoOp(moveRes.code, moveRes.message);
        }
        for (const tid of uMove) {
          const lt = liveTabById.get(tid);
          if (lt) {
            lt.windowId = cw.windowId;
            lt.groupId = -1;
          }
        }
      }
      const needUngroup = uTabIds.filter((tid) => {
        const lt = liveTabById.get(tid);
        return lt !== undefined && lt.groupId !== -1;
      });
      if (needUngroup.length > 0 && ctx.adapter.ungroupTabs) {
        const ungroupRes = await ctx.runTabOp(() => ctx.adapter.ungroupTabs!(needUngroup));
        if (!ungroupRes.ok) {
          return failUndoOp(ungroupRes.code, ungroupRes.message);
        }
        for (const tid of needUngroup) {
          const lt = liveTabById.get(tid);
          if (lt) lt.groupId = -1;
        }
      }
    }

    const [freshTabsAll, freshGroupsAll] = await Promise.all([
      ctx.adapter.getTabs(),
      ctx.adapter.getTabGroups(),
    ]);
    const freshTabById = new Map<number, ChromeTabSnapshot>(freshTabsAll.map((t) => [t.id, t]));
    const freshGroupById = new Map<number, ChromeGroupSnapshot>(
      freshGroupsAll.map((g) => [g.id, g]),
    );

    const buildTemplateNodes = (nodes: UndoTreeNodeRecord[]): TreeNode[] => {
      const out: TreeNode[] = [];
      for (const n of nodes) {
        const children = buildTemplateNodes(n.children);
        if (n.kind === 'folder') {
          out.push({
            nodeId: n.nodeId,
            kind: 'folder',
            title: n.title,
            collapsed: n.collapsed,
            children,
          });
        } else {
          const tid = nodeIdToTabId.get(n.nodeId);
          const lt = tid !== undefined ? freshTabById.get(tid) : undefined;
          if (lt) {
            out.push({
              nodeId: n.nodeId,
              kind: 'tab',
              tabId: lt.id,
              title: lt.title || n.title,
              url: lt.url,
              active: lt.active,
              audible: lt.audible,
              muted: lt.muted,
              discarded: lt.discarded,
              collapsed: n.collapsed,
              ...(lt.favIconUrl ? { favIconUrl: lt.favIconUrl } : {}),
              ...(() => {
                const sv = normalizeSplitViewId(lt.splitViewId);
                return sv !== undefined ? { splitViewId: sv } : {};
              })(),
              children,
            });
          } else {
            out.push(...children);
          }
        }
      }
      return out;
    };

    const templateWindows: WindowTreeSnapshot[] = targetCheckpoint.windows
      .filter((cw) => liveWinIds.has(cw.windowId))
      .map((cw) => {
        const groups: GroupNode[] = [];
        for (const cg of cw.groups) {
          const gid = resolvedGroupIdByNodeId.get(cg.nodeId) ?? nodeIdToGroupId.get(cg.nodeId);
          const lg = gid !== undefined ? freshGroupById.get(gid) : undefined;
          if (!lg || lg.windowId !== cw.windowId) continue;
          groups.push({
            nodeId: cg.nodeId,
            kind: 'group',
            chromeGroupId: lg.id,
            title: lg.title || cg.title,
            color: lg.color,
            collapsed: lg.collapsed,
            shared: Boolean(lg.shared),
            children: buildTemplateNodes(cg.children),
          });
        }
        return {
          windowId: cw.windowId,
          focused: windowsRaw.find((w) => w.id === cw.windowId)?.focused ?? false,
          pinnedTabs: [],
          groups,
          ungrouped: buildTemplateNodes(cw.ungrouped),
          ...(cw.ungroupedCollapsed ? { ungroupedCollapsed: true } : {}),
        };
      });

    ctx.data.bindings = {
      tabToNodeId: { ...ctx.data.bindings.tabToNodeId },
      groupToNodeId: nextGroupToNodeId,
    };
    ctx.data.collapsedNodeIds = applyScopedCollapsedDiff(
      ctx.data.collapsedNodeIds,
      targetCheckpoint,
      oppositeCheckpoint,
    );
    await Promise.all([ctx.persistBindings(), ctx.persistCollapsed()]);
    for (const cw of templateWindows) {
      if (affectedWindowIds.has(cw.windowId)) {
        await projection.syncPhysicalTabProjection(cw, undefined, undefined);
      }
    }
    await reconcile.reconcileFromChromeLocked(templateWindows, false);
    await ctx.saveDurableNow();
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleUndo(): Promise<CommandOutcome> {
    const now = ctx.adapter.now();
    const popped = popUndoEntry(ctx.data.undoJournal, now);
    if (!popped.entry) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NOTHING_TO_UNDO', message: 'Nothing to undo.' },
      };
    }
    const res = await applyUndoCheckpoint(popped.entry.before, popped.entry.after);
    if (!res.ok) {
      return res;
    }
    let locksChanged = false;
    if (popped.entry.label.startsWith('Smart Auto:')) {
      for (const beforeWin of popped.entry.before.windows) {
        for (const n of beforeWin.ungrouped) {
          if (n.kind === 'tab' && !ctx.data.manualLockedNodeIds.has(n.nodeId)) {
            const afterWin = popped.entry.after.windows.find(
              (w) => w.windowId === beforeWin.windowId,
            );
            const wasUngroupedAfter = afterWin?.ungrouped.some((x) => x.nodeId === n.nodeId);
            if (!wasUngroupedAfter) {
              ctx.data.manualLockedNodeIds.add(n.nodeId);
              locksChanged = true;
            }
          }
        }
      }
    }
    ctx.data.undoJournal = popped.journal;
    const baseRevision = ctx.data.state.revision;
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      undoSummary: summarizeUndoJournal(ctx.data.undoJournal, ctx.adapter.now()),
      lockedTabNodeIds: Array.from(ctx.data.manualLockedNodeIds),
      ...(locksChanged
        ? {
            suggestions: reconcile.computeWorkspaceSuggestions(
              ctx.data.state.windows,
              ctx.data.state.preferences,
              ctx.data.state.groupingRules ?? [],
            ),
          }
        : {}),
      lastUpdatedAt: ctx.adapter.now(),
    };
    const writes: Promise<void>[] = [ctx.persistSessionSummary()];
    if (locksChanged) writes.push(ctx.persistManualLocks());
    if (ctx.persistence) writes.push(ctx.persistence.saveUndoJournal(ctx.data.undoJournal));
    await Promise.all(writes);
    ctx.broadcastPatch(baseRevision);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleRedo(): Promise<CommandOutcome> {
    const now = ctx.adapter.now();
    const popped = popRedoEntry(ctx.data.undoJournal, now);
    if (!popped.entry) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NOTHING_TO_REDO', message: 'Nothing to redo.' },
      };
    }
    const res = await applyUndoCheckpoint(popped.entry.after, popped.entry.before);
    if (!res.ok) {
      return res;
    }
    ctx.data.undoJournal = popped.journal;
    const baseRevision = ctx.data.state.revision;
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      undoSummary: summarizeUndoJournal(ctx.data.undoJournal, ctx.adapter.now()),
      lastUpdatedAt: ctx.adapter.now(),
    };
    const writes: Promise<void>[] = [ctx.persistSessionSummary()];
    if (ctx.persistence) writes.push(ctx.persistence.saveUndoJournal(ctx.data.undoJournal));
    await Promise.all(writes);
    ctx.broadcastPatch(baseRevision);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleDismissRecoverySnapshot(
    command: Extract<WorkspaceCommand, { type: 'dismissRecoverySnapshot' }>,
  ): Promise<CommandOutcome> {
    if (!ctx.persistence) {
      return { ok: true, revision: ctx.data.state.revision };
    }
    const nextMetas = await ctx.persistence.deleteRecoverySnapshot(command.snapshotId);
    const baseRevision = ctx.data.state.revision;
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      recoverySnapshots: nextMetas,
      lastUpdatedAt: ctx.adapter.now(),
    };
    await ctx.persistSessionSummary();
    ctx.broadcastPatch(baseRevision);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleRestoreRecoverySnapshot(
    command: Extract<WorkspaceCommand, { type: 'restoreRecoverySnapshot' }>,
  ): Promise<CommandOutcome> {
    if (!ctx.persistence || !ctx.adapter.createTab) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'UNSUPPORTED', message: 'Snapshot restore is unavailable.' },
      };
    }
    const stored = await ctx.persistence.getRecoverySnapshot(command.snapshotId);
    if (!stored) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'SNAPSHOT_NOT_FOUND', message: 'Recovery snapshot no longer exists.' },
      };
    }
    const targetWin = ctx.data.state.windows.find((w) => w.focused) ?? ctx.data.state.windows[0];
    const targetWindowId = targetWin?.windowId;
    if (targetWindowId === undefined) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'WINDOW_NOT_FOUND', message: 'No open browser window available.' },
      };
    }

    const countExpectedTabs = (nodes: PersistedNodeRecord[]): number =>
      nodes.reduce(
        (sum, node) => sum + (node.kind === 'tab' ? 1 : 0) + countExpectedTabs(node.children),
        0,
      );
    const expectedTabCount = stored.snapshot.windows.reduce(
      (sum, pw) =>
        sum +
        pw.groups.reduce((gSum, pg) => gSum + countExpectedTabs(pg.children), 0) +
        countExpectedTabs(pw.ungrouped),
      0,
    );

    const usedNodeIds = collectLiveNodeIds(ctx.data.state.windows);
    const stagedCollapsed = new Set(ctx.data.collapsedNodeIds);
    const restoredBindings: LiveBindingMap = {
      tabToNodeId: { ...ctx.data.bindings.tabToNodeId },
      groupToNodeId: { ...ctx.data.bindings.groupToNodeId },
    };
    const restoredGroups: GroupNode[] = [];
    const restoredUngrouped: TreeNode[] = [];
    let createdTabCount = 0;
    let failedTabCount = 0;

    const createNodes = async (
      nodes: PersistedNodeRecord[],
      groupTabIds: number[],
    ): Promise<TreeNode[]> => {
      const out: TreeNode[] = [];
      for (const n of nodes) {
        if (n.kind === 'folder') {
          const nodeId = allocateNodeId(n.nodeId, usedNodeIds);
          if (n.collapsed) stagedCollapsed.add(nodeId);
          const children = await createNodes(n.children, groupTabIds);
          out.push({
            nodeId,
            kind: 'folder',
            title: n.title,
            collapsed: n.collapsed,
            children,
          });
        } else {
          const url = sanitizeRestorableUrl(n.rawUrl || n.normalizedUrl);
          const createRes = await ctx.runTabOp(() =>
            ctx.adapter.createTab!({ windowId: targetWindowId, url, active: false }),
          );
          if (!createRes.ok) {
            failedTabCount += 1;
            console.warn('[nested-tabs] Failed to restore tab:', createRes.message);
            const children = await createNodes(n.children, groupTabIds);
            out.push(...children);
            continue;
          }
          createdTabCount += 1;
          const created = createRes.value;
          groupTabIds.push(created.id);
          const nodeId = allocateNodeId(n.nodeId, usedNodeIds);
          restoredBindings.tabToNodeId[String(created.id)] = nodeId;
          if (n.collapsed) stagedCollapsed.add(nodeId);
          const children = await createNodes(n.children, groupTabIds);
          out.push({
            nodeId,
            kind: 'tab',
            tabId: created.id,
            title: created.title || n.title,
            url: created.url || url,
            active: created.active,
            audible: created.audible,
            muted: created.muted,
            discarded: created.discarded,
            collapsed: n.collapsed,
            children,
          });
        }
      }
      return out;
    };

    for (const pw of stored.snapshot.windows) {
      for (const pg of pw.groups) {
        const gTabIds: number[] = [];
        const gChildren = await createNodes(pg.children, gTabIds);
        if (gTabIds.length > 0 && ctx.adapter.groupTabs) {
          const groupRes = await ctx.runTabOp(() => ctx.adapter.groupTabs!(gTabIds));
          if (groupRes.ok && groupRes.value !== -1) {
            const newGid = groupRes.value;
            if (ctx.adapter.updateTabGroupMeta) {
              await ctx.runTabOp(() =>
                ctx.adapter.updateTabGroupMeta!(newGid, {
                  title: pg.title,
                  color: pg.color,
                  collapsed: pg.collapsed,
                }),
              );
            }
            const gNodeId = allocateNodeId(pg.nodeId, usedNodeIds);
            restoredBindings.groupToNodeId[String(newGid)] = gNodeId;
            restoredGroups.push({
              nodeId: gNodeId,
              kind: 'group',
              chromeGroupId: newGid,
              title: pg.title,
              color: pg.color,
              collapsed: pg.collapsed,
              shared: false,
              children: gChildren,
            });
          } else {
            restoredUngrouped.push(...gChildren);
          }
        } else if (gChildren.length > 0) {
          restoredUngrouped.push(...gChildren);
        }
      }
      const uChildren = await createNodes(pw.ungrouped, []);
      restoredUngrouped.push(...uChildren);
    }

    if (failedTabCount > 0 && createdTabCount === 0 && expectedTabCount > 0) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: {
          code: 'RESTORE_FAILED',
          message: 'Failed to create tabs from recovery snapshot.',
        },
      };
    }

    ctx.data.bindings = restoredBindings;
    ctx.data.collapsedNodeIds = stagedCollapsed;
    await Promise.all([ctx.persistBindings(), ctx.persistCollapsed()]);
    const mergedPrevWindows = ctx.data.state.windows.map((w) =>
      w.windowId === targetWindowId
        ? {
            ...w,
            groups: [...w.groups, ...restoredGroups],
            ungrouped: [...w.ungrouped, ...restoredUngrouped],
          }
        : w,
    );

    if (failedTabCount > 0) {
      await reconcile.reconcileFromChromeLocked(mergedPrevWindows, false);
      await ctx.saveDurableNow();
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: {
          code: 'PARTIAL_RESTORE_FAILED',
          message: `${failedTabCount} tab(s) could not be restored; snapshot kept.`,
        },
      };
    }

    if (stored.meta.reason === 'ambiguous_restart') {
      const nextMetas = await ctx.persistence.deleteRecoverySnapshot(command.snapshotId);
      ctx.data.state = { ...ctx.data.state, recoverySnapshots: nextMetas };
    }
    await reconcile.reconcileFromChromeLocked(mergedPrevWindows, false);
    await ctx.saveDurableNow();
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleCreateManualSnapshot(
    command: Extract<WorkspaceCommand, { type: 'createManualSnapshot' }>,
  ): Promise<CommandOutcome> {
    if (!ctx.persistence) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'UNSUPPORTED', message: 'Snapshot persistence is unavailable.' },
      };
    }
    const now = ctx.adapter.now();
    const rawSnap = serializeWorkspaceForPersistence(
      ctx.data.state.windows,
      ctx.data.collapsedNodeIds,
      now,
    );
    const scrubQueryParams = Boolean(command.scrubQueryParams);
    const snapshot = scrubSnapshotUrls(rawSnap, scrubQueryParams);
    const counts = computeSnapshotCounts(snapshot);
    const id = ctx.nextId(() => `snap-${now}-${counts.tabCount}`);
    const label = command.label?.trim() || 'Manual snapshot';
    const nextMetas = await ctx.persistence.saveRecoverySnapshot({
      meta: {
        id,
        createdAt: now,
        reason: 'manual',
        label,
        scrubbedQueryParams: scrubQueryParams,
        ...counts,
      },
      snapshot,
    });
    const baseRevision = ctx.data.state.revision;
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      recoverySnapshots: nextMetas,
      lastUpdatedAt: now,
    };
    await ctx.persistSessionSummary();
    ctx.broadcastPatch(baseRevision);
    return {
      ok: true,
      revision: ctx.data.state.revision,
      snapshotId: id,
      affectedCount: counts.tabCount,
    };
  }

  async function handleExportSnapshotJson(
    command: Extract<WorkspaceCommand, { type: 'exportSnapshotJson' }>,
  ): Promise<CommandOutcome> {
    const now = ctx.adapter.now();
    let snapshot: PersistedWorkspaceSnapshot;
    let label: string | undefined;
    if (command.snapshotId) {
      if (!ctx.persistence) {
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: { code: 'UNSUPPORTED', message: 'Snapshot persistence is unavailable.' },
        };
      }
      const stored = await ctx.persistence.getRecoverySnapshot(command.snapshotId);
      if (!stored) {
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: { code: 'SNAPSHOT_NOT_FOUND', message: 'Snapshot not found.' },
        };
      }
      snapshot = stored.snapshot;
      label = stored.meta.label;
    } else {
      snapshot = serializeWorkspaceForPersistence(
        ctx.data.state.windows,
        ctx.data.collapsedNodeIds,
        now,
      );
    }
    const bundle = buildExportWorkspaceBundle({
      snapshot,
      groupingRules: command.includeRules === false ? [] : (ctx.data.state.groupingRules ?? []),
      ...(label ? { label } : {}),
      scrubQueryParams: Boolean(command.scrubQueryParams),
      exportedAt: now,
    });
    return {
      ok: true,
      revision: ctx.data.state.revision,
      exportedJson: JSON.stringify(bundle, null, 2),
    };
  }

  async function handleImportSnapshotJson(
    command: Extract<WorkspaceCommand, { type: 'importSnapshotJson' }>,
  ): Promise<CommandOutcome> {
    if (!ctx.persistence) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'UNSUPPORTED', message: 'Snapshot persistence is unavailable.' },
      };
    }
    const parsed = parseImportedWorkspaceBundle(command.json, {
      ...(command.scrubQueryParams !== undefined
        ? { scrubQueryParams: command.scrubQueryParams }
        : {}),
    });
    if (!parsed.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: parsed.code, message: parsed.message },
      };
    }

    let nextRulesToPersist: GroupingRule[] | null = null;
    if (command.importRules && parsed.groupingRules.length > 0) {
      // Validate ALL incoming rules atomically before mutating snapshots or storage
      for (const rule of parsed.groupingRules) {
        const prioCheck = validateRulePriority(rule.priority);
        if (!prioCheck.ok) {
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: { code: 'INVALID_PRIORITY', message: prioCheck.message },
          };
        }
        if (!rule.groupTitle.trim()) {
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: { code: 'INVALID_TITLE', message: 'Imported rule group title is required.' },
          };
        }
        const compiled = compileGroupingRule(rule, validateDomainWithTldts);
        if (!compiled.ok) {
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: { code: 'INVALID_RULE_PATTERN', message: compiled.message },
          };
        }
      }

      const existing = ctx.data.state.groupingRules ?? [];
      const existingIds = new Set(existing.map((r) => r.id));
      const ruleKey = (r: GroupingRule) =>
        `${r.pattern.trim().toLowerCase()}|${r.groupTitle.trim().toLowerCase()}|${(r.folderTitle ?? '').trim().toLowerCase()}`;
      const seenKeys = new Set(existing.map(ruleKey));
      const merged: GroupingRule[] = [...existing];
      for (const incoming of parsed.groupingRules) {
        if (merged.length >= MAX_GROUPING_RULES) break;
        const k = ruleKey(incoming);
        if (seenKeys.has(k)) continue;
        seenKeys.add(k);
        const nextRuleId = existingIds.has(incoming.id)
          ? ctx.nextId(() => `imp-rule-${ctx.adapter.now()}-${merged.length}`)
          : incoming.id;
        existingIds.add(nextRuleId);
        merged.push({ ...incoming, id: nextRuleId });
      }
      if (merged.length !== existing.length) {
        nextRulesToPersist = merged;
      }
    }

    const prevRules = ctx.data.state.groupingRules ?? [];
    const prevRulesSig = JSON.stringify(prevRules);
    let validatedRules: GroupingRule[] | null = null;
    if (nextRulesToPersist) {
      const candidate = parseGroupingRules(nextRulesToPersist);
      const candidateSig = JSON.stringify(candidate);
      if (candidateSig !== prevRulesSig) {
        hooks.recordLocalRuleEcho(candidateSig);
        try {
          await ctx.adapter.setLocalStorage(LOCAL_RULES_KEY, candidate);
          validatedRules = candidate;
        } catch (err) {
          hooks.consumeLocalRuleEcho(candidateSig);
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: {
              code: 'STORAGE_WRITE_FAILED',
              message: err instanceof Error ? err.message : String(err),
            },
          };
        }
      }
    }

    const now = ctx.adapter.now();
    const counts = computeSnapshotCounts(parsed.snapshot);
    const id = ctx.nextId(() => `imp-${now}-${counts.tabCount}`);
    const label = command.label?.trim() || parsed.label || 'Imported snapshot';
    let nextMetas: RecoverySnapshotMeta[];
    try {
      nextMetas = await ctx.persistence.saveRecoverySnapshot({
        meta: {
          id,
          createdAt: now,
          reason: 'imported',
          label,
          scrubbedQueryParams: parsed.scrubbedQueryParams,
          ...counts,
        },
        snapshot: parsed.snapshot,
      });
      if (!nextMetas.some((m) => m.id === id)) {
        throw new Error('Failed to persist imported snapshot to IndexedDB.');
      }
    } catch (err) {
      if (validatedRules !== null) {
        hooks.recordLocalRuleEcho(prevRulesSig);
        try {
          await ctx.adapter.setLocalStorage(LOCAL_RULES_KEY, prevRules);
        } catch (rollbackErr) {
          hooks.consumeLocalRuleEcho(prevRulesSig);
          console.warn('[nested-tabs] Failed to roll back grouping rules:', rollbackErr);
        }
      }
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: {
          code: 'STORAGE_WRITE_FAILED',
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
    const baseRevision = ctx.data.state.revision;
    const nextRulesEffective = validatedRules ?? ctx.data.state.groupingRules ?? [];
    const nextSuggestions = reconcile.computeWorkspaceSuggestions(
      ctx.data.state.windows,
      ctx.data.state.preferences,
      nextRulesEffective,
    );
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      recoverySnapshots: nextMetas,
      ...(validatedRules !== null ? { groupingRules: validatedRules } : {}),
      suggestions: nextSuggestions,
      rulePromotions: reconcile.computePromotions(nextRulesEffective, ctx.data.state.preferences),
      lastUpdatedAt: now,
    };
    await ctx.persistSessionSummary();
    ctx.broadcastPatch(baseRevision);
    return {
      ok: true,
      revision: ctx.data.state.revision,
      snapshotId: id,
      affectedCount: counts.tabCount,
    };
  }

  return {
    sanitizeRestorableUrl,
    allocateNodeId,
    runUndoable,
    applyUndoCheckpoint,
    handleUndo,
    handleRedo,
    handleDismissRecoverySnapshot,
    handleRestoreRecoverySnapshot,
    handleCreateManualSnapshot,
    handleExportSnapshotJson,
    handleImportSnapshotJson,
  };
}

export type HistoryCommands = ReturnType<typeof createHistoryCommands>;
