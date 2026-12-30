import {
  type ClosedWindowRecord,
  collectRecordNodeIds,
  findReopenedWindow,
  markOpenTogether,
  pruneClosedWindows,
  recordSharesNode,
  splitIntoWindowRecords,
  wasOpenTogether,
} from '../core/closed-windows';
import {
  persistedSnapshotHasStructure,
  type PersistedWorkspaceSnapshot,
  recoverWorkspaceAfterRestart,
  serializeWorkspaceForPersistence,
} from '../core/recovery';
import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  TreeNode,
  WindowTreeSnapshot,
} from '../core/types';
import { readBrowserSession } from './browser-session';
import type { ControllerContext } from './controller-context';
import { collectLiveNodeIds, collectWindowTabIds } from './workspace-projection';

export interface LiveBrowserView {
  windows: Array<{ id: number; focused: boolean }>;
  tabs: ChromeTabSnapshot[];
  groups: ChromeGroupSnapshot[];
}

function hasVirtualStructure(win: WindowTreeSnapshot | undefined): boolean {
  if (!win) return false;
  const nested = (nodes: TreeNode[]) =>
    nodes.some((n) => n.kind === 'folder' || n.children.length > 0);
  return nested(win.ungrouped) || win.groups.some((g) => nested(g.children));
}

/**
 * The browser gives a reopened window new IDs, and it can reopen windows long after startup.
 * This service remembers the folders of closed windows and puts them back when one returns.
 */
export function createClosedWindows(ctx: ControllerContext) {
  let records: ClosedWindowRecord[] = [];
  let browserSession = '';
  let isNewSession = false;

  async function load(): Promise<void> {
    if (!ctx.persistence) return;
    records = pruneClosedWindows(await ctx.persistence.loadClosedWindows(), ctx.adapter.now());
    ({ id: browserSession, isNew: isNewSession } = await readBrowserSession(ctx));
  }

  /** Makes sure that these windows never get the folders of a window closed before now. */
  async function protectOpenWindows(openWindowIds: number[]): Promise<void> {
    if (records.length === 0) return;
    records = records.map((r) => markOpenTogether(r, browserSession, openWindowIds));
    await ctx.persistence?.saveClosedWindows(records);
  }

  async function remember(
    closed: PersistedWorkspaceSnapshot[],
    openWindowIds: number[],
  ): Promise<void> {
    const useful = closed
      .filter(persistedSnapshotHasStructure)
      .map((r) => markOpenTogether(r, browserSession, openWindowIds));
    if (useful.length === 0) return;
    const nodeIds = new Set(useful.flatMap(collectRecordNodeIds));
    const older = records.filter((r) => !recordSharesNode(r, nodeIds));
    records = pruneClosedWindows([...useful, ...older], ctx.adapter.now());
    await ctx.persistence?.saveClosedWindows(records);
  }

  async function rememberMissingWindows(live: LiveBrowserView): Promise<void> {
    const liveWindowIds = new Set(live.windows.map((w) => w.id));
    const liveTabIds = new Set(live.tabs.map((t) => t.id));
    const known = ctx.data.state.windows;
    const closed = known.filter(
      (w) =>
        !liveWindowIds.has(w.windowId) &&
        // A window also disappears when its tabs move elsewhere. Those tabs are not closed.
        ![...collectWindowTabIds(w)].some((id) => liveTabIds.has(id)),
    );
    await remember(
      closed.map((w) =>
        serializeWorkspaceForPersistence([w], ctx.data.collapsedNodeIds, ctx.adapter.now()),
      ),
      known.map((w) => w.windowId).filter((id) => liveWindowIds.has(id)),
    );
  }

  /** After the browser started the worker again: finds windows that closed in the meantime. */
  async function rememberClosedWhileStopped(
    saved: PersistedWorkspaceSnapshot,
    { tabs, groups }: Pick<LiveBrowserView, 'tabs' | 'groups'>,
  ): Promise<void> {
    const { tabToNodeId, groupToNodeId } = ctx.data.bindings;
    const knownTabs = tabs.filter((t) => tabToNodeId[String(t.id)] !== undefined);
    // A window can keep a group while all tabs in it are replaced.
    const knownGroups = groups.filter((g) => groupToNodeId[String(g.id)] !== undefined);
    const openNodeIds = new Set([
      ...knownTabs.map((t) => tabToNodeId[String(t.id)]!),
      ...knownGroups.map((g) => groupToNodeId[String(g.id)]!),
    ]);
    const closed = splitIntoWindowRecords(saved, [...saved.windows.keys()]).filter(
      (r) => !recordSharesNode(r, openNodeIds),
    );
    const openWindowIds = [...knownTabs, ...knownGroups].map((x) => x.windowId);
    if (isNewSession) await protectOpenWindows(openWindowIds);
    await remember(closed, openWindowIds);
  }

  /** After a browser restart: keeps saved windows that no open window matched. */
  async function rememberUnmatched(
    saved: PersistedWorkspaceSnapshot,
    recovered: { windows: WindowTreeSnapshot[]; unmatchedWindowIndexes: number[] },
  ): Promise<void> {
    const matchedIds = recovered.windows
      .filter((w) => recordSharesNode(saved, collectLiveNodeIds([w])))
      .map((w) => w.windowId);
    // Matched windows were open until the browser closed, so no older record belongs to them.
    await protectOpenWindows(matchedIds);
    await remember(splitIntoWindowRecords(saved, recovered.unmatchedWindowIndexes), matchedIds);
  }

  /** Returns `previous` with a recovered tree for every live window that was closed before. */
  async function reattach(
    previous: WindowTreeSnapshot[],
    live: LiveBrowserView,
  ): Promise<WindowTreeSnapshot[]> {
    if (records.length === 0) return previous;
    const next = new Map(previous.map((w) => [w.windowId, w]));
    let changed = false;
    for (const win of live.windows) {
      if (hasVirtualStructure(next.get(win.id))) continue;
      const usedNodeIds = collectLiveNodeIds([...next.values()]);
      const free = records.filter(
        (r) => !recordSharesNode(r, usedNodeIds) && !wasOpenTogether(r, browserSession, win.id),
      );
      const tabs = live.tabs.filter((t) => t.windowId === win.id);
      const match = findReopenedWindow(
        free,
        tabs.map((t) => t.url),
      );
      if (!match) continue;
      next.set(win.id, recoverWindow(match, win, tabs, live.groups));
      records = records.filter((r) => r !== match);
      changed = true;
    }
    if (!changed) return previous;
    await Promise.all([ctx.persistCollapsed(), ctx.persistence?.saveClosedWindows(records)]);
    return [...next.values()];
  }

  function recoverWindow(
    record: PersistedWorkspaceSnapshot,
    win: { id: number; focused: boolean },
    tabs: ChromeTabSnapshot[],
    groups: ChromeGroupSnapshot[],
  ): WindowTreeSnapshot {
    const recovered = recoverWorkspaceAfterRestart({
      persisted: record,
      liveWindows: [
        {
          windowId: win.id,
          focused: win.focused,
          tabs,
          groups: groups.filter((g) => g.windowId === win.id),
        },
      ],
      ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
    });
    ctx.data.bindings = {
      tabToNodeId: { ...ctx.data.bindings.tabToNodeId, ...recovered.bindings.tabToNodeId },
      groupToNodeId: { ...ctx.data.bindings.groupToNodeId, ...recovered.bindings.groupToNodeId },
    };
    for (const id of recovered.collapsedNodeIds) ctx.data.collapsedNodeIds.add(id);
    return recovered.windows[0]!;
  }

  return {
    load,
    rememberMissingWindows,
    rememberClosedWhileStopped,
    rememberUnmatched,
    protectOpenWindows,
    reattach,
    hasRecords: () => records.length > 0,
  };
}

export type ClosedWindows = ReturnType<typeof createClosedWindows>;
