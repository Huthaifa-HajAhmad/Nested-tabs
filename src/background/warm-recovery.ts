import type { PersistedNodeRecord, PersistedWorkspaceSnapshot } from '../core/recovery';
import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  GroupNode,
  LiveBindingMap,
  TabNode,
  TreeNode,
  WindowTreeSnapshot,
} from '../core/types';
import { normalizeSplitViewId } from '../core/url-policy';
import { collectDfsTabIds } from './workspace-projection';

function mostCommon(ids: number[]): number | undefined {
  const counts = new Map<number, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function toTabNode(
  saved: Extract<PersistedNodeRecord, { kind: 'tab' }>,
  live: ChromeTabSnapshot,
  children: TreeNode[],
): TabNode {
  const splitViewId = normalizeSplitViewId(live.splitViewId);
  return {
    nodeId: saved.nodeId,
    kind: 'tab',
    tabId: live.id,
    title: live.title || saved.title,
    url: live.url || saved.rawUrl,
    active: live.active,
    audible: live.audible,
    muted: live.muted,
    discarded: live.discarded,
    collapsed: saved.collapsed,
    ...(live.favIconUrl ? { favIconUrl: live.favIconUrl } : {}),
    ...(splitViewId !== undefined ? { splitViewId } : {}),
    children,
  };
}

/**
 * Rebuilds the trees after the browser stopped the idle extension and started it again. Tab and
 * group IDs are still valid then, but tabs and groups may be in another window than before.
 */
export function buildWarmSnapshots(
  persisted: PersistedWorkspaceSnapshot,
  bindings: LiveBindingMap,
  live: { tabs: ChromeTabSnapshot[]; groups: ChromeGroupSnapshot[] },
): WindowTreeSnapshot[] {
  const tabById = new Map(live.tabs.map((t) => [String(t.id), t]));
  const groupById = new Map(live.groups.map((g) => [String(g.id), g]));
  const tabByNodeId = new Map(
    Object.entries(bindings.tabToNodeId).map(([id, nodeId]) => [nodeId, tabById.get(id)]),
  );
  const groupByNodeId = new Map(
    Object.entries(bindings.groupToNodeId).map(([id, nodeId]) => [nodeId, groupById.get(id)]),
  );
  const windows = new Map<number, WindowTreeSnapshot>();

  function windowFor(windowId: number): WindowTreeSnapshot {
    const window = windows.get(windowId) ?? {
      windowId,
      focused: false,
      pinnedTabs: [],
      groups: [],
      ungrouped: [],
    };
    windows.set(windowId, window);
    return window;
  }

  const toNodes = (nodes: PersistedNodeRecord[]): TreeNode[] =>
    nodes.flatMap((node): TreeNode[] => {
      const children = toNodes(node.children);
      if (node.kind === 'folder') return [{ ...node, children }];
      const tab = tabByNodeId.get(node.nodeId);
      return tab ? [toTabNode(node, tab, children)] : children;
    });

  function toGroup(
    saved: PersistedWorkspaceSnapshot['windows'][number]['groups'][number],
    group: ChromeGroupSnapshot,
  ): GroupNode {
    return {
      nodeId: saved.nodeId,
      kind: 'group',
      chromeGroupId: group.id,
      title: group.title || saved.title,
      color: group.color,
      collapsed: group.collapsed,
      shared: Boolean(group.shared),
      children: toNodes(saved.children),
    };
  }

  for (const saved of persisted.windows) {
    const groupWindowIds: number[] = [];
    for (const savedGroup of saved.groups) {
      const group = groupByNodeId.get(savedGroup.nodeId);
      if (!group) continue;
      groupWindowIds.push(group.windowId);
      windowFor(group.windowId).groups.push(toGroup(savedGroup, group));
    }
    const ungrouped = toNodes(saved.ungrouped);
    const looseWindowIds = collectDfsTabIds(ungrouped).map(
      (id) => tabById.get(String(id))!.windowId,
    );
    // Loose folders go where most of their tabs are now.
    const windowId = mostCommon(looseWindowIds) ?? mostCommon(groupWindowIds);
    if (windowId === undefined) continue;
    const window = windowFor(windowId);
    window.ungrouped.push(...ungrouped);
    if (saved.ungroupedCollapsed) window.ungroupedCollapsed = true;
  }
  return [...windows.values()];
}
