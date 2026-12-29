import { canonicalizeDuplicateUrl, planSafeDuplicateTabClosures } from '../core/duplicates';
import { groupHasSplitViewTab } from '../core/focus';
import { type CommandOutcome, type WorkspaceCommand } from '../core/protocol';
import { type ChromeTabSnapshot, type TabGroupColor, type WindowTreeSnapshot } from '../core/types';
import { normalizeSplitViewId } from '../core/url-policy';
import { type ControllerContext } from './controller-context';
import { type WorkspaceProjection } from './workspace-projection';
import { type WorkspaceReconcile } from './workspace-reconcile';
import { type GroupingCommands } from './grouping-commands';

const GROUP_COLOR_CYCLE: TabGroupColor[] = [
  'blue',
  'cyan',
  'purple',
  'green',
  'yellow',
  'orange',
  'pink',
  'red',
];

function pickNextGroupColor(win: WindowTreeSnapshot): TabGroupColor {
  const used = new Set(win.groups.map((g) => g.color));
  for (const c of GROUP_COLOR_CYCLE) {
    if (!used.has(c)) return c;
  }
  return GROUP_COLOR_CYCLE[win.groups.length % GROUP_COLOR_CYCLE.length]!;
}

function validateNewTabUrl(
  rawUrl: string | undefined,
): { ok: true; url: string } | { ok: false; message: string } {
  if (!rawUrl || !rawUrl.trim()) {
    return { ok: true, url: '' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed === 'about:blank') {
    return { ok: true, url: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return { ok: true, url: trimmed };
    }
    return { ok: false, message: `Disallowed URL scheme "${parsed.protocol}".` };
  } catch {
    return { ok: false, message: `Invalid URL "${trimmed}".` };
  }
}

export function createTabCommands(
  ctx: ControllerContext,
  projection: WorkspaceProjection,
  reconcile: WorkspaceReconcile,
  grouping: GroupingCommands,
) {
  async function handleActivateTab(
    command: Extract<WorkspaceCommand, { type: 'activateTab' }>,
  ): Promise<CommandOutcome> {
    const res = await ctx.runTabOp(() => ctx.adapter.activateTab(command.tabId, command.windowId));
    if (!res.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: res.code, message: res.message },
      };
    }
    ctx.data.pendingFocusWindowIds.add(command.windowId);
    await reconcile.reconcileFromChromeLocked();
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleToggleMuteTab(
    command: Extract<WorkspaceCommand, { type: 'toggleMuteTab' }>,
  ): Promise<CommandOutcome> {
    const res = await ctx.runTabOp(() => ctx.adapter.toggleMuteTab(command.tabId));
    if (!res.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: res.code, message: res.message },
      };
    }
    await reconcile.reconcileFromChromeLocked();
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleCloseTab(
    command: Extract<WorkspaceCommand, { type: 'closeTab' }>,
  ): Promise<CommandOutcome> {
    const res = await ctx.runTabOp(() => ctx.adapter.closeTab(command.tabId));
    if (!res.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: res.code, message: res.message },
      };
    }
    await reconcile.reconcileFromChromeLocked();
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleToggleChromeGroupCollapse(
    command: Extract<WorkspaceCommand, { type: 'toggleChromeGroupCollapse' }>,
  ): Promise<CommandOutcome> {
    const mutability = await projection.resolveGroupMutability(
      command.groupId,
      projection.findGroupById(command.groupId),
    );
    if (mutability === 'shared') {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: {
          code: 'SHARED_GROUP',
          message: 'Shared tab groups are read-only for automated collapse.',
        },
      };
    }
    if (mutability === 'missing') {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: {
          code: 'GROUP_NOT_FOUND',
          message: `Tab group ${command.groupId} no longer exists.`,
        },
      };
    }
    const res = await ctx.runTabOp(() =>
      ctx.adapter.updateTabGroup(command.groupId, { collapsed: command.collapsed }),
    );
    if (!res.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: res.code, message: res.message },
      };
    }
    await reconcile.reconcileFromChromeLocked();
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleToggleGroupKeepOpen(
    command: Extract<WorkspaceCommand, { type: 'toggleGroupKeepOpen' }>,
  ): Promise<CommandOutcome> {
    let foundGroup = false;
    for (const win of ctx.data.state.windows) {
      if (win.groups.some((g) => g.nodeId === command.groupNodeId)) {
        foundGroup = true;
        break;
      }
    }
    if (!foundGroup) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NODE_NOT_FOUND', message: 'Tab group not found.' },
      };
    }
    const current = new Set(ctx.data.state.preferences.focus.keepOpenGroupIds);
    const shouldPin =
      command.keepOpen !== undefined ? command.keepOpen : !current.has(command.groupNodeId);
    if (shouldPin) {
      current.add(command.groupNodeId);
    } else {
      current.delete(command.groupNodeId);
    }
    await grouping.applyPreferenceUpdateLocked(
      { focus: { keepOpenGroupIds: Array.from(current) } },
      true,
    );
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleApplyFocusMode(
    command: Extract<WorkspaceCommand, { type: 'applyFocusMode' }>,
  ): Promise<CommandOutcome> {
    const affectedCount = await reconcile.applyFocusModeLocked(command.windowId);
    return { ok: true, revision: ctx.data.state.revision, affectedCount };
  }

  async function handleSetWindowGroupsCollapsed(
    command: Extract<WorkspaceCommand, { type: 'setWindowGroupsCollapsed' }>,
  ): Promise<CommandOutcome> {
    const win = ctx.data.state.windows.find((w) => w.windowId === command.windowId);
    if (!win) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'WINDOW_NOT_FOUND', message: 'Window not found.' },
      };
    }
    let affectedCount = 0;
    const updated = new Map<number, boolean>();
    for (const group of win.groups) {
      if (group.shared) continue;
      if (command.collapsed && groupHasSplitViewTab(group)) continue;
      if (group.collapsed === command.collapsed) continue;
      const mutability = await projection.resolveGroupMutability(group.chromeGroupId, group);
      if (mutability !== 'mutable') continue;
      const res = await ctx.runTabOp(() =>
        ctx.adapter.updateTabGroup(group.chromeGroupId, { collapsed: command.collapsed }),
      );
      if (res.ok) {
        updated.set(group.chromeGroupId, command.collapsed);
        affectedCount += 1;
      }
    }
    if (affectedCount > 0) {
      const baseRevision = ctx.data.state.revision;
      ctx.data.state = {
        ...ctx.data.state,
        revision: baseRevision + 1,
        windows: ctx.data.state.windows.map((w) =>
          w.windowId === command.windowId
            ? {
                ...w,
                groups: w.groups.map((g) =>
                  updated.has(g.chromeGroupId)
                    ? { ...g, collapsed: updated.get(g.chromeGroupId)! }
                    : g,
                ),
              }
            : w,
        ),
        lastUpdatedAt: ctx.adapter.now(),
      };
      await ctx.persistSessionSummary();
      ctx.broadcastPatch(baseRevision);
    }
    return { ok: true, revision: ctx.data.state.revision, affectedCount };
  }

  async function handleCreateTabInNewGroup(
    command: Extract<WorkspaceCommand, { type: 'createTabInNewGroup' }>,
  ): Promise<CommandOutcome> {
    const urlCheck = validateNewTabUrl(command.url);
    if (!urlCheck.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'INVALID_URL', message: urlCheck.message },
      };
    }
    if (!ctx.adapter.createTab || !ctx.adapter.groupTabs) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'UNSUPPORTED', message: 'Tab creation or grouping unavailable.' },
      };
    }
    const win = ctx.data.state.windows.find((w) => w.windowId === command.windowId);
    if (!win) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'WINDOW_NOT_FOUND', message: 'Window not found.' },
      };
    }
    const groupTitle = (command.title ?? '').trim() || 'New Group';
    const groupColor = command.color ?? pickNextGroupColor(win);
    let createdTab: ChromeTabSnapshot;
    try {
      createdTab = await ctx.adapter.createTab({
        windowId: command.windowId,
        url: urlCheck.url,
        active: command.active ?? true,
      });
    } catch (err) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: {
          code: 'CREATE_TAB_FAILED',
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
    let newGroupId = -1;
    const grpRes = await ctx.runTabOp(async () => {
      newGroupId = await ctx.adapter.groupTabs!([createdTab.id]);
    });
    if (!grpRes.ok || newGroupId === -1) {
      await reconcile.reconcileFromChromeLocked(undefined, false);
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: {
          code: grpRes.ok ? 'GROUP_FAILED' : grpRes.code,
          message: grpRes.ok ? 'Failed to create tab group.' : grpRes.message,
        },
      };
    }
    if (ctx.adapter.updateTabGroupMeta) {
      await ctx.runTabOp(() =>
        ctx.adapter.updateTabGroupMeta!(newGroupId, {
          title: groupTitle,
          color: groupColor,
          collapsed: false,
        }),
      );
    }
    await reconcile.reconcileFromChromeLocked(undefined, false);
    return { ok: true, revision: ctx.data.state.revision, affectedCount: 1 };
  }

  async function handleDiscardIdleTabs(
    command: Extract<WorkspaceCommand, { type: 'discardIdleTabs' }>,
  ): Promise<CommandOutcome> {
    const affectedCount = await reconcile.runIdleDiscardLocked(command.windowId);
    return { ok: true, revision: ctx.data.state.revision, affectedCount };
  }

  async function handleCloseDuplicateTabs(
    command: Extract<WorkspaceCommand, { type: 'closeDuplicateTabs' }>,
  ): Promise<CommandOutcome> {
    const targets =
      command.windowId !== undefined
        ? ctx.data.state.windows.filter((w) => w.windowId === command.windowId)
        : ctx.data.state.windows;
    const candidateIds: number[] = [];
    for (const win of targets) {
      candidateIds.push(...planSafeDuplicateTabClosures(win));
    }
    if (candidateIds.length === 0) {
      return { ok: true, revision: ctx.data.state.revision, affectedCount: 0 };
    }
    const targetWindowIds = new Set(targets.map((w) => w.windowId));
    const [liveTabs, liveGroups] = await Promise.all([
      ctx.adapter.getTabs(),
      ctx.adapter.getTabGroups(),
    ]);
    const sharedGroupIds = new Set(liveGroups.filter((g) => g.shared).map((g) => g.id));
    const liveTabById = new Map(liveTabs.map((t) => [t.id, t]));
    const liveCountByWinCanonical = new Map<string, number>();
    for (const lt of liveTabs) {
      if (!targetWindowIds.has(lt.windowId)) continue;
      const canon = canonicalizeDuplicateUrl(lt.url);
      if (!canon) continue;
      const key = `${lt.windowId}|${canon}`;
      liveCountByWinCanonical.set(key, (liveCountByWinCanonical.get(key) ?? 0) + 1);
    }
    const closedPerKey = new Map<string, number>();
    const ids = candidateIds.filter((tid) => {
      const lt = liveTabById.get(tid);
      if (!lt || !targetWindowIds.has(lt.windowId)) return false;
      if (
        lt.pinned ||
        lt.active ||
        lt.audible ||
        normalizeSplitViewId(lt.splitViewId) !== undefined ||
        (lt.groupId !== -1 && sharedGroupIds.has(lt.groupId))
      ) {
        return false;
      }
      const canon = canonicalizeDuplicateUrl(lt.url);
      if (!canon) return false;
      const key = `${lt.windowId}|${canon}`;
      const liveCount = liveCountByWinCanonical.get(key) ?? 0;
      const alreadyClosing = closedPerKey.get(key) ?? 0;
      if (liveCount - alreadyClosing <= 1) {
        return false;
      }
      closedPerKey.set(key, alreadyClosing + 1);
      return true;
    });
    if (ids.length === 0) {
      return { ok: true, revision: ctx.data.state.revision, affectedCount: 0 };
    }
    if (ctx.adapter.closeTabs) {
      const closeRes = await ctx.runTabOp(() => ctx.adapter.closeTabs!(ids));
      await reconcile.reconcileFromChromeLocked(undefined, false);
      if (!closeRes.ok) {
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: { code: 'CHROME_TAB_OP_FAILED', message: closeRes.message },
        };
      }
      return { ok: true, revision: ctx.data.state.revision, affectedCount: ids.length };
    }
    let closedCount = 0;
    let lastErr = 'Failed to close duplicate tabs.';
    for (const tid of ids) {
      const closeRes = await ctx.runTabOp(() => ctx.adapter.closeTab(tid));
      if (closeRes.ok) {
        closedCount += 1;
      } else {
        lastErr = closeRes.message;
      }
    }
    await reconcile.reconcileFromChromeLocked(undefined, false);
    if (closedCount === 0) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'CHROME_TAB_OP_FAILED', message: lastErr },
      };
    }
    return { ok: true, revision: ctx.data.state.revision, affectedCount: closedCount };
  }

  async function handleResync(): Promise<CommandOutcome> {
    await reconcile.reconcileFromChromeLocked();
    ctx.broadcast({ type: 'snapshot', state: ctx.data.state });
    return { ok: true, revision: ctx.data.state.revision };
  }

  return {
    handleActivateTab,
    handleToggleMuteTab,
    handleCloseTab,
    handleToggleChromeGroupCollapse,
    handleToggleGroupKeepOpen,
    handleApplyFocusMode,
    handleSetWindowGroupsCollapsed,
    handleCreateTabInNewGroup,
    handleDiscardIdleTabs,
    handleCloseDuplicateTabs,
    handleResync,
  };
}
