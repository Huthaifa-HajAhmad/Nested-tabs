import type { CommandOutcome, WorkspaceCommand } from '../core/protocol';
import type {
  PersistedNodeRecord,
  PersistedWindowRecord,
  StoredRecoverySnapshot,
} from '../core/recovery';
import { planSnapshotRestore, type RestorePlan } from '../core/restore-plan';
import type { GroupNode, RestoreMode, TreeNode, WindowTreeSnapshot } from '../core/types';
import { ungroupedSectionNodeId } from '../core/url-policy';
import type { ClosedWindows } from './closed-windows';
import type { ControllerContext } from './controller-context';
import type { WorkspacePersistence } from './persistence';
import { createTabUnloader } from './tab-unloader';
import { collectLiveNodeIds } from './workspace-projection';
import type { WorkspaceReconcile } from './workspace-reconcile';

/** Opens the tabs of one restore run and collects the trees that belong to them. */
function createRestoreRun(ctx: ControllerContext) {
  const usedNodeIds = collectLiveNodeIds(ctx.data.state.windows);
  const createdTabIds: number[] = [];
  let failedCount = 0;
  let failedGroupCount = 0;

  function claimNodeId(preferred: string): string {
    let id = preferred;
    for (let n = 0; id === '' || usedNodeIds.has(id); n += 1) {
      const base = ctx.nextId(() => `restored-${ctx.adapter.now()}`);
      id = usedNodeIds.has(base) ? `${base}-${n}` : base;
    }
    usedNodeIds.add(id);
    return id;
  }

  function claimFolderState(savedId: string, collapsed: boolean): string {
    const nodeId = claimNodeId(savedId);
    if (collapsed) ctx.data.collapsedNodeIds.add(nodeId);
    return nodeId;
  }

  async function openTab(windowId: number, url: string, pinned: boolean) {
    const res = await ctx.runTabOp(() =>
      ctx.adapter.createTab!({ windowId, url, pinned, active: false }),
    );
    if (!res.ok) {
      failedCount += 1;
      console.warn('[nested-tabs] Failed to restore tab:', res.message);
      return null;
    }
    createdTabIds.push(res.value.id);
    return res.value;
  }

  async function openNodes(
    nodes: PersistedNodeRecord[],
    windowId: number,
    openedIds: number[],
  ): Promise<TreeNode[]> {
    const out: TreeNode[] = [];
    for (const node of nodes) {
      const tab = node.kind === 'tab' ? await openTab(windowId, node.rawUrl, false) : null;
      if (tab) openedIds.push(tab.id);
      const children = await openNodes(node.children, windowId, openedIds);
      if (node.kind === 'folder') {
        const nodeId = claimFolderState(node.nodeId, node.collapsed);
        out.push({ ...node, nodeId, children });
      } else if (tab) {
        const nodeId = claimFolderState(node.nodeId, node.collapsed);
        ctx.data.bindings.tabToNodeId[String(tab.id)] = nodeId;
        out.push({
          nodeId,
          kind: 'tab',
          tabId: tab.id,
          title: tab.title || node.title,
          url: tab.url || node.rawUrl,
          active: tab.active,
          audible: tab.audible,
          muted: tab.muted,
          discarded: tab.discarded,
          collapsed: node.collapsed,
          children,
        });
      } else {
        out.push(...children);
      }
    }
    return out;
  }

  async function openGroup(
    saved: PersistedWindowRecord['groups'][number],
    windowId: number,
  ): Promise<{ group: GroupNode | null; loose: TreeNode[] }> {
    const tabIds: number[] = [];
    const children = await openNodes(saved.children, windowId, tabIds);
    if (tabIds.length === 0) return { group: null, loose: children };
    const res = await ctx.runTabOp(() => ctx.adapter.groupTabs!(tabIds));
    if (!res.ok || res.value === -1) {
      failedGroupCount += 1;
      return { group: null, loose: children };
    }
    const { title, color, collapsed } = saved;
    const look = await ctx.runTabOp(async () =>
      ctx.adapter.updateTabGroupMeta?.(res.value, { title, color, collapsed }),
    );
    if (!look.ok) failedGroupCount += 1;
    const nodeId = claimNodeId(saved.nodeId);
    ctx.data.bindings.groupToNodeId[String(res.value)] = nodeId;
    const chromeGroupId = res.value;
    return {
      group: {
        nodeId,
        kind: 'group',
        chromeGroupId,
        title,
        color,
        collapsed,
        shared: false,
        children,
      },
      loose: [],
    };
  }

  async function openWindow(saved: PersistedWindowRecord): Promise<WindowTreeSnapshot | null> {
    const opened = await ctx.runTabOp(() => ctx.adapter.createWindow!());
    if (!opened.ok) {
      failedCount += 1;
      return null;
    }
    const { windowId, placeholderTabId } = opened.value;
    const before = createdTabIds.length;
    for (const url of saved.pinnedUrls) await openTab(windowId, url, true);
    const groups: GroupNode[] = [];
    const ungrouped: TreeNode[] = [];
    for (const savedGroup of saved.groups) {
      const { group, loose } = await openGroup(savedGroup, windowId);
      if (group) groups.push(group);
      ungrouped.push(...loose);
    }
    ungrouped.push(...(await openNodes(saved.ungrouped, windowId, [])));
    // Closing the placeholder also closes the window when none of its tabs could be opened.
    await ctx.runTabOp(() => ctx.adapter.closeTab(placeholderTabId));
    if (createdTabIds.length === before) return null;
    if (saved.ungroupedCollapsed) ctx.data.collapsedNodeIds.add(ungroupedSectionNodeId(windowId));
    return { windowId, focused: false, pinnedTabs: [], groups, ungrouped };
  }

  return {
    openWindow,
    createdTabIds,
    getFailures: () => ({ tabs: failedCount, groups: failedGroupCount }),
  };
}

export function createSnapshotRestore(
  ctx: ControllerContext,
  reconcile: WorkspaceReconcile,
  closedWindows: ClosedWindows,
) {
  const unloader = createTabUnloader(ctx);
  const fail = (code: string, message: string): CommandOutcome => ({
    ok: false,
    revision: ctx.data.state.revision,
    error: { code, message },
  });

  /** A snapshot of a failed restart has done its job once everything in it is open again. */
  async function forgetRestartSnapshot(persistence: WorkspacePersistence, id: string) {
    const recoverySnapshots = await persistence.deleteRecoverySnapshot(id);
    ctx.data.state = { ...ctx.data.state, recoverySnapshots };
  }

  async function openWindows(plan: RestorePlan) {
    const run = createRestoreRun(ctx);
    const windows: WindowTreeSnapshot[] = [];
    for (const saved of plan.windows) {
      const opened = await run.openWindow(saved);
      if (opened) windows.push(opened);
    }
    return { windows, tabIds: run.createdTabIds, failed: run.getFailures() };
  }

  async function restore(
    persistence: WorkspacePersistence,
    { meta, snapshot }: StoredRecoverySnapshot,
    mode: RestoreMode,
  ): Promise<CommandOutcome> {
    const openUrls = (await ctx.adapter.getTabs()).map((t) => t.url);
    const plan = planSnapshotRestore(snapshot, mode, openUrls);
    const { windows, tabIds, failed } = await openWindows(plan);
    const failedCount = failed.tabs + failed.groups;
    if (failedCount > 0 && tabIds.length === 0) {
      return fail('RESTORE_FAILED', 'Failed to create tabs from recovery snapshot.');
    }
    const isComplete = mode === 'all' && failedCount === 0 && plan.blockedCount === 0;
    if (isComplete && meta.reason === 'ambiguous_restart') {
      await forgetRestartSnapshot(persistence, meta.id);
    }
    await Promise.all([ctx.persistBindings(), ctx.persistCollapsed()]);
    await closedWindows.protectOpenWindows(windows.map((w) => w.windowId));
    await reconcile.reconcileFromChromeLocked(windows, false);
    await ctx.saveDurableNow();
    unloader.unloadWhenReady(tabIds);
    if (failedCount > 0) {
      const message = `${failed.tabs} tab(s) and ${failed.groups} group(s) could not be restored completely; snapshot kept.`;
      return fail('PARTIAL_RESTORE_FAILED', message);
    }
    return { ok: true, revision: ctx.data.state.revision, affectedCount: tabIds.length };
  }

  return async function handleRestoreRecoverySnapshot(
    command: Extract<WorkspaceCommand, { type: 'restoreRecoverySnapshot' }>,
  ): Promise<CommandOutcome> {
    const { persistence, adapter } = ctx;
    if (!persistence || !adapter.createTab || !adapter.createWindow || !adapter.groupTabs) {
      return fail('UNSUPPORTED', 'Snapshot restore is unavailable.');
    }
    const stored = await persistence.getRecoverySnapshot(command.snapshotId);
    if (!stored) return fail('SNAPSHOT_NOT_FOUND', 'Recovery snapshot no longer exists.');
    return restore(persistence, stored, command.mode ?? 'all');
  };
}
