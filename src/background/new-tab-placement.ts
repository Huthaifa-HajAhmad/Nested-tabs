import type { ChromeTabSnapshot, WindowTreeSnapshot } from '../core/types';
import { normalizeSplitViewId } from '../core/url-policy';
import type { LiveBrowserView } from './closed-windows';
import type { ControllerContext } from './controller-context';
import { collectWindowTabIds, type WorkspaceProjection } from './workspace-projection';

const GROUP_ROOT_PREFIX = 'group:';

/** "Always group new tabs": a new ungrouped tab joins the group last used in its window. */
export function createNewTabPlacement(ctx: ControllerContext, projection: WorkspaceProjection) {
  function lastUsedGroupId(windowId: number, known: WindowTreeSnapshot[]): number | undefined {
    const root = ctx.data.lastFocusedRootByWindow.get(windowId);
    if (!root?.startsWith(GROUP_ROOT_PREFIX)) return undefined;
    const nodeId = root.slice(GROUP_ROOT_PREFIX.length);
    return known.find((w) => w.windowId === windowId)?.groups.find((g) => g.nodeId === nodeId)
      ?.chromeGroupId;
  }

  /** A tab opened from a grouped tab already joins that group through opener nesting. */
  function followsOpener(tab: ChromeTabSnapshot, tabs: ChromeTabSnapshot[]): boolean {
    if (!ctx.data.state.preferences.behavior.nestUnderOpener) return false;
    return tabs.some((t) => t.id === tab.openerTabId && t.groupId !== -1);
  }

  /** The browser can give a tab a new ID. Its binding already uses that ID, the tree does not. */
  function isNew(tab: ChromeTabSnapshot, knownTabIds: ReadonlySet<number>): boolean {
    return !knownTabIds.has(tab.id) && !(String(tab.id) in ctx.data.bindings.tabToNodeId);
  }

  function isLoose(tab: ChromeTabSnapshot): boolean {
    return tab.groupId === -1 && !tab.pinned && normalizeSplitViewId(tab.splitViewId) === undefined;
  }

  /** Returns true when tabs were grouped, so the caller must read the browser again. */
  return async function groupNewTabs(
    live: LiveBrowserView,
    known: WindowTreeSnapshot[],
  ): Promise<boolean> {
    if (!ctx.data.state.preferences.behavior.groupNewTabs || !ctx.adapter.groupTabs) return false;
    const knownTabIds = new Set(known.flatMap((w) => [...collectWindowTabIds(w)]));
    let changed = false;
    for (const { id: windowId } of live.windows) {
      const groupId = lastUsedGroupId(windowId, known);
      if (groupId === undefined) continue;
      const newTabIds = live.tabs
        .filter((t) => t.windowId === windowId && isLoose(t) && isNew(t, knownTabIds))
        .filter((t) => !followsOpener(t, live.tabs))
        .map((t) => t.id);
      if (newTabIds.length === 0) continue;
      if ((await projection.resolveGroupMutability(groupId)) !== 'mutable') continue;
      const res = await ctx.runTabOp(() => ctx.adapter.groupTabs!(newTabIds, groupId));
      if (res.ok) changed = true;
      else console.warn('[nested-tabs] Failed to group new tabs:', res.message);
    }
    return changed;
  };
}

export type NewTabPlacement = ReturnType<typeof createNewTabPlacement>;
