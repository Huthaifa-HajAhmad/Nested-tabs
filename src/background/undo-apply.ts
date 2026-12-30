import type { CommandError } from '../core/protocol';
import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  GroupNode,
  TreeNode,
  WindowTreeSnapshot,
} from '../core/types';
import type {
  UndoGroupRecord,
  UndoTreeNodeRecord,
  UndoWindowStateRecord,
  UndoWorkspaceCheckpoint,
} from '../core/undo';
import { normalizeSplitViewId } from '../core/url-policy';
import type { ControllerContext } from './controller-context';
import { toLiveTabNode } from './live-tab-node';

type OpError = CommandError | null;

interface BrowserIndex {
  tabs: Map<number, ChromeTabSnapshot>;
  groups: Map<number, ChromeGroupSnapshot>;
}

/** Moves real tabs and groups back to a saved checkpoint and builds the matching trees. */
export function createCheckpointApplier(ctx: ControllerContext) {
  const tabIdByNodeId = new Map<string, number>();
  const groupIdByNodeId = new Map<string, number>();
  let live: BrowserIndex = { tabs: new Map(), groups: new Map() };

  async function readBrowser(): Promise<BrowserIndex> {
    const [tabs, groups] = await Promise.all([ctx.adapter.getTabs(), ctx.adapter.getTabGroups()]);
    return {
      tabs: new Map(tabs.map((t) => [t.id, t])),
      groups: new Map(groups.map((g) => [g.id, g])),
    };
  }

  async function load(): Promise<void> {
    live = await readBrowser();
    for (const [id, nodeId] of Object.entries(ctx.data.bindings.tabToNodeId)) {
      tabIdByNodeId.set(nodeId, Number(id));
    }
    for (const [id, nodeId] of Object.entries(ctx.data.bindings.groupToNodeId)) {
      groupIdByNodeId.set(nodeId, Number(id));
    }
  }

  function isMovable(tab: ChromeTabSnapshot | undefined): tab is ChromeTabSnapshot {
    if (!tab || tab.pinned || normalizeSplitViewId(tab.splitViewId) !== undefined) return false;
    return !live.groups.get(tab.groupId)?.shared;
  }

  function findGroup(savedNodeId: string): ChromeGroupSnapshot | undefined {
    return live.groups.get(groupIdByNodeId.get(savedNodeId) ?? -1);
  }

  function movableTabs(nodes: UndoTreeNodeRecord[]): ChromeTabSnapshot[] {
    return nodes.flatMap((n) => {
      const tabId = n.kind === 'tab' ? tabIdByNodeId.get(n.nodeId) : undefined;
      const tab = tabId !== undefined ? live.tabs.get(tabId) : undefined;
      return [...(isMovable(tab) ? [tab] : []), ...movableTabs(n.children)];
    });
  }

  async function moveToWindow(tabs: ChromeTabSnapshot[], windowId: number): Promise<OpError> {
    const moving = tabs.filter((t) => t.windowId !== windowId);
    if (moving.length === 0 || !ctx.adapter.moveTabsToWindow) return null;
    const res = await ctx.runTabOp(() =>
      ctx.adapter.moveTabsToWindow!(
        moving.map((t) => t.id),
        windowId,
      ),
    );
    if (!res.ok) return { code: res.code, message: res.message };
    for (const tab of moving) {
      tab.windowId = windowId;
      tab.groupId = -1;
    }
    return null;
  }

  async function restoreGroupLook(groupId: number, saved: UndoGroupRecord): Promise<void> {
    if (!ctx.adapter.updateTabGroupMeta) return;
    const { title, color, collapsed } = saved;
    const res = await ctx.runTabOp(() =>
      ctx.adapter.updateTabGroupMeta!(groupId, { title, color, collapsed }),
    );
    if (!res.ok) console.warn('[nested-tabs] Failed to restore group metadata:', res.message);
  }

  function bindNewGroup(
    groupId: number,
    savedNodeId: string,
    previous: ChromeGroupSnapshot | undefined,
  ): void {
    // The old group can live on in another window. Then it keeps its node ID.
    const previousIsAlive =
      previous !== undefined && [...live.tabs.values()].some((t) => t.groupId === previous.id);
    const nodeId = previousIsAlive ? ctx.nextId(() => `group-${groupId}`) : savedNodeId;
    ctx.data.bindings = {
      ...ctx.data.bindings,
      groupToNodeId: { ...ctx.data.bindings.groupToNodeId, [String(groupId)]: nodeId },
    };
  }

  /** Puts tabs into an existing group, or into a new one when `targetGroupId` is undefined. */
  async function groupTabs(
    tabs: ChromeTabSnapshot[],
    targetGroupId: number | undefined,
  ): Promise<{ groupId: number } | { error: CommandError }> {
    const joining = tabs.filter((t) => targetGroupId === undefined || t.groupId !== targetGroupId);
    if (joining.length === 0 && targetGroupId !== undefined) return { groupId: targetGroupId };
    const tabIds = joining.map((t) => t.id);
    const res = await ctx.runTabOp(() => ctx.adapter.groupTabs!(tabIds, targetGroupId));
    if (!res.ok) return { error: { code: res.code, message: res.message } };
    for (const tab of joining) tab.groupId = res.value;
    return { groupId: res.value };
  }

  async function restoreGroup(saved: UndoGroupRecord, windowId: number): Promise<OpError> {
    const tabs = movableTabs(saved.children);
    const moveError = await moveToWindow(tabs, windowId);
    return moveError ?? regroup(saved, tabs, windowId);
  }

  async function regroup(
    saved: UndoGroupRecord,
    tabs: ChromeTabSnapshot[],
    windowId: number,
  ): Promise<OpError> {
    const current = findGroup(saved.nodeId);
    if (current?.shared || tabs.length === 0 || !ctx.adapter.groupTabs) return null;
    const reusable = current?.windowId === windowId ? current : undefined;
    const grouped = await groupTabs(tabs, reusable?.id);
    if ('error' in grouped) return grouped.error;

    groupIdByNodeId.set(saved.nodeId, grouped.groupId);
    if (!reusable) bindNewGroup(grouped.groupId, saved.nodeId, current);
    await restoreGroupLook(grouped.groupId, saved);
    return null;
  }

  async function restoreUngrouped(saved: UndoWindowStateRecord): Promise<OpError> {
    const tabs = movableTabs(saved.ungrouped);
    const moveError = await moveToWindow(tabs, saved.windowId);
    if (moveError) return moveError;
    const grouped = tabs.filter((t) => t.groupId !== -1);
    if (grouped.length === 0 || !ctx.adapter.ungroupTabs) return null;
    const res = await ctx.runTabOp(() => ctx.adapter.ungroupTabs!(grouped.map((t) => t.id)));
    if (!res.ok) return { code: res.code, message: res.message };
    for (const tab of grouped) tab.groupId = -1;
    return null;
  }

  async function moveTabsBack(target: UndoWorkspaceCheckpoint): Promise<OpError> {
    for (const win of target.windows) {
      for (const group of win.groups) {
        const error = await restoreGroup(group, win.windowId);
        if (error) return error;
      }
      const error = await restoreUngrouped(win);
      if (error) return error;
    }
    return null;
  }

  function buildNodes(nodes: UndoTreeNodeRecord[]): TreeNode[] {
    return nodes.flatMap((n): TreeNode[] => {
      const children = buildNodes(n.children);
      if (n.kind === 'folder') return [{ ...n, kind: 'folder', children }];
      const tab = live.tabs.get(tabIdByNodeId.get(n.nodeId) ?? -1);
      return tab ? [toLiveTabNode(n, tab, children)] : children;
    });
  }

  function buildGroups(saved: UndoWindowStateRecord): GroupNode[] {
    return saved.groups.flatMap((g): GroupNode[] => {
      const group = findGroup(g.nodeId);
      if (!group || group.windowId !== saved.windowId) return [];
      return [
        {
          nodeId: ctx.data.bindings.groupToNodeId[String(group.id)] ?? g.nodeId,
          kind: 'group',
          chromeGroupId: group.id,
          title: group.title || g.title,
          color: group.color,
          collapsed: group.collapsed,
          shared: Boolean(group.shared),
          children: buildNodes(g.children),
        },
      ];
    });
  }

  async function buildWindows(target: UndoWorkspaceCheckpoint): Promise<WindowTreeSnapshot[]> {
    live = await readBrowser();
    return target.windows.map((win) => ({
      windowId: win.windowId,
      focused: ctx.data.state.windows.some((w) => w.windowId === win.windowId && w.focused),
      pinnedTabs: [],
      groups: buildGroups(win),
      ungrouped: buildNodes(win.ungrouped),
      ...(win.ungroupedCollapsed ? { ungroupedCollapsed: true } : {}),
    }));
  }

  return { load, moveTabsBack, buildWindows };
}
