import { computeLisKeepSet, planMinimalContiguousMoves } from '../core/lis';
import { type CommandError } from '../core/protocol';
import {
  type FolderNode,
  type GroupNode,
  type TabNode,
  type TreeNode,
  type WindowTreeSnapshot,
} from '../core/types';
import { normalizeSplitViewId, ungroupedSectionNodeId } from '../core/url-policy';
import { canMutateChromeGroup } from './chrome-retry';
import { type ControllerContext } from './controller-context';
export function updateNodeCollapsed(
  nodes: TreeNode[],
  nodeId: string,
  collapsed: boolean,
): { nodes: TreeNode[]; changed: boolean; found: boolean } {
  let changed = false;
  let found = false;
  const next = nodes.map((node) => {
    const childResult = updateNodeCollapsed(node.children, nodeId, collapsed);
    if (childResult.found) found = true;
    if (node.nodeId === nodeId) {
      found = true;
      if (node.collapsed !== collapsed || childResult.changed) {
        changed = true;
        return { ...node, collapsed, children: childResult.nodes };
      }
      return node;
    }
    if (childResult.changed) {
      changed = true;
      return { ...node, children: childResult.nodes };
    }
    return node;
  });
  return { nodes: changed ? next : nodes, changed, found };
}

export function collectLiveNodeIds(windows: WindowTreeSnapshot[]): Set<string> {
  const ids = new Set<string>();
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      ids.add(node.nodeId);
      walk(node.children);
    }
  };
  for (const win of windows) {
    for (const p of win.pinnedTabs) ids.add(p.nodeId);
    for (const g of win.groups) {
      ids.add(g.nodeId);
      walk(g.children);
    }
    walk(win.ungrouped);
    if (win.ungrouped.length > 0) {
      ids.add(ungroupedSectionNodeId(win.windowId));
    }
  }
  return ids;
}

export function collectWindowTabIds(win: WindowTreeSnapshot): Set<number> {
  const ids = new Set<number>(win.pinnedTabs.map((p) => p.tabId));
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (n.kind === 'tab') ids.add(n.tabId);
      walk(n.children);
    }
  };
  for (const g of win.groups) walk(g.children);
  walk(win.ungrouped);
  return ids;
}

function findNodeInSubtreeList(nodes: TreeNode[], nodeId: string): TreeNode | undefined {
  const stack: TreeNode[] = [];
  for (let i = nodes.length - 1; i >= 0; i--) stack.push(nodes[i]!);
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.nodeId === nodeId) return node;
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return undefined;
}

export function findEnclosingGroupInWindow(
  win: WindowTreeSnapshot,
  nodeId: string,
): GroupNode | undefined {
  return win.groups.find(
    (g) => g.nodeId === nodeId || findNodeInSubtreeList(g.children, nodeId) !== undefined,
  );
}

export function findNodeInWindow(win: WindowTreeSnapshot, nodeId: string): TreeNode | undefined {
  for (const grp of win.groups) {
    const found = findNodeInSubtreeList(grp.children, nodeId);
    if (found) return found;
  }
  return findNodeInSubtreeList(win.ungrouped, nodeId);
}

export function collectTabNodesInSubtree(node: TreeNode, out: TabNode[]): void {
  if (node.kind === 'tab') {
    out.push(node);
  }
  for (const child of node.children) {
    collectTabNodesInSubtree(child, out);
  }
}

export function findFolderByIdInTree(nodes: TreeNode[], nodeId: string): FolderNode | undefined {
  const stack: TreeNode[] = [];
  for (let i = nodes.length - 1; i >= 0; i--) stack.push(nodes[i]!);
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'folder' && node.nodeId === nodeId) return node;
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return undefined;
}

export function findFolderByTitleInTree(
  nodes: TreeNode[],
  lowerTitle: string,
): FolderNode | undefined {
  const stack: TreeNode[] = [];
  for (let i = nodes.length - 1; i >= 0; i--) stack.push(nodes[i]!);
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'folder' && node.title.trim().toLowerCase() === lowerTitle) return node;
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return undefined;
}

export function collectDfsTabIds(nodes: TreeNode[]): number[] {
  const ids: number[] = [];
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.kind === 'tab') ids.push(node.tabId);
      walk(node.children);
    }
  };
  walk(nodes);
  return ids;
}

export function createWorkspaceProjection(ctx: ControllerContext) {
  function findGroupById(chromeGroupId: number) {
    for (const win of ctx.data.state.windows) {
      const found = win.groups.find((g) => g.chromeGroupId === chromeGroupId);
      if (found) return found;
    }
    return undefined;
  }

  function findWindowContainingNode(nodeId: string): WindowTreeSnapshot | undefined {
    const walk = (nodes: TreeNode[]): boolean => {
      for (const n of nodes) {
        if (n.nodeId === nodeId) return true;
        if (walk(n.children)) return true;
      }
      return false;
    };
    return ctx.data.state.windows.find(
      (win) =>
        win.groups.some((g) => g.nodeId === nodeId || walk(g.children)) ||
        walk(win.ungrouped) ||
        nodeId === ungroupedSectionNodeId(win.windowId),
    );
  }

  async function resolveGroupMutability(
    chromeGroupId: number,
    fallbackGroup?: { shared?: boolean },
  ): Promise<'mutable' | 'shared' | 'missing'> {
    if (ctx.adapter.getTabGroup) {
      const liveGroup = await ctx.adapter.getTabGroup(chromeGroupId);
      if (!liveGroup) {
        return fallbackGroup?.shared ? 'shared' : 'missing';
      }
      return canMutateChromeGroup(liveGroup) ? 'mutable' : 'shared';
    }
    return fallbackGroup?.shared ? 'shared' : 'mutable';
  }

  async function syncPhysicalTabProjection(
    win: WindowTreeSnapshot,
    movedTabIds: number[] | undefined,
    targetChromeGroupId: number | null | undefined,
  ): Promise<{ ok: true } | { ok: false; error: CommandError }> {
    const protectedTabIds = new Set<number>();
    for (const g of win.groups) {
      if (g.shared) {
        for (const tid of collectDfsTabIds(g.children)) protectedTabIds.add(tid);
      }
    }
    const markSplit = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === 'tab' && n.splitViewId !== undefined) protectedTabIds.add(n.tabId);
        markSplit(n.children);
      }
    };
    for (const g of win.groups) markSplit(g.children);
    markSplit(win.ungrouped);

    const eligibleMovedIds = (movedTabIds ?? []).filter((id) => !protectedTabIds.has(id));
    if (eligibleMovedIds.length > 0 && targetChromeGroupId !== undefined) {
      if (targetChromeGroupId !== null && ctx.adapter.groupTabs) {
        const mutability = await resolveGroupMutability(
          targetChromeGroupId,
          win.groups.find((g) => g.chromeGroupId === targetChromeGroupId),
        );
        if (mutability === 'shared') {
          return {
            ok: false,
            error: {
              code: 'SHARED_GROUP',
              message: 'Shared tab groups are read-only for automated moves.',
            },
          };
        }
        if (mutability === 'missing') {
          return {
            ok: false,
            error: {
              code: 'GROUP_NOT_FOUND',
              message: `Tab group ${targetChromeGroupId} no longer exists.`,
            },
          };
        }
        const groupRes = await ctx.runTabOp(() =>
          ctx.adapter.groupTabs!(eligibleMovedIds, targetChromeGroupId),
        );
        if (!groupRes.ok) {
          console.warn(
            `[nested-tabs] Failed to group tabs into ${targetChromeGroupId}:`,
            groupRes.message,
          );
          return {
            ok: false,
            error: { code: groupRes.code, message: groupRes.message },
          };
        }
      } else if (targetChromeGroupId === null && ctx.adapter.ungroupTabs) {
        const ungroupRes = await ctx.runTabOp(() => ctx.adapter.ungroupTabs!(eligibleMovedIds));
        if (!ungroupRes.ok) {
          console.warn('[nested-tabs] Failed to ungroup tabs:', ungroupRes.message);
          return {
            ok: false,
            error: { code: ungroupRes.code, message: ungroupRes.message },
          };
        }
      }
    }

    if (!ctx.adapter.moveTab) return { ok: true };

    const allTabs = await ctx.adapter.getTabs();
    for (const t of allTabs) {
      if (t.windowId === win.windowId && normalizeSplitViewId(t.splitViewId) !== undefined) {
        protectedTabIds.add(t.id);
      }
    }
    const pinnedCount = allTabs.filter((t) => t.windowId === win.windowId && t.pinned).length;
    const strip = allTabs
      .filter((t) => t.windowId === win.windowId && !t.pinned)
      .sort((a, b) => a.index - b.index);

    const moveInStrip = async (tabId: number, targetPos: number) => {
      const curPos = strip.findIndex((t) => t.id === tabId);
      if (curPos === -1 || curPos === targetPos) return;
      const clamped = Math.max(0, Math.min(strip.length - 1, targetPos));
      if (curPos === clamped) return;
      const moveRes = await ctx.runTabOp(() => ctx.adapter.moveTab!(tabId, pinnedCount + clamped));
      if (moveRes.ok) {
        const [moved] = strip.splice(curPos, 1);
        strip.splice(clamped, 0, moved!);
      } else {
        console.warn(`[nested-tabs] Failed to move tab ${tabId}:`, moveRes.message);
      }
    };

    // Reorder tabs strictly inside each native group's existing contiguous slot.
    for (const g of win.groups) {
      if (g.shared) continue;
      const desiredGroupIds = collectDfsTabIds(g.children);
      if (desiredGroupIds.some((id) => protectedTabIds.has(id))) continue;

      const groupPositions: number[] = [];
      const liveGroupTabIds = new Set<number>();
      for (let i = 0; i < strip.length; i++) {
        const t = strip[i]!;
        if (t.groupId === g.chromeGroupId) {
          groupPositions.push(i);
          liveGroupTabIds.add(t.id);
        }
      }
      if (groupPositions.length < 2) continue;
      if (groupPositions.some((pos) => protectedTabIds.has(strip[pos]!.id))) continue;
      const firstPos = groupPositions[0]!;
      const lastPos = groupPositions[groupPositions.length - 1]!;
      if (lastPos - firstPos + 1 !== groupPositions.length) continue;

      const orderedIds = desiredGroupIds.filter((id) => liveGroupTabIds.has(id));
      const currentGroupIds = groupPositions.map((pos) => strip[pos]!.id);
      if (currentGroupIds.length === orderedIds.length) {
        const plannedMoves = planMinimalContiguousMoves(currentGroupIds, orderedIds);
        for (const step of plannedMoves) {
          await moveInStrip(step.tabId, firstPos + step.toOffset);
        }
      } else if (orderedIds.length >= 2) {
        const desiredSet = new Set(orderedIds);
        const presentCurrent = currentGroupIds.filter((id) => desiredSet.has(id));
        if (presentCurrent.some((id, i) => id !== orderedIds[i])) {
          await applyAnchorMoves(orderedIds, computeLisKeepSet(presentCurrent, orderedIds));
        }
      }
    }

    async function applyAnchorMoves(orderedIds: number[], keepSet: Set<number>) {
      for (let r = 0; r < orderedIds.length; r++) {
        const curId = orderedIds[r]!;
        if (keepSet.has(curId)) continue;
        const curPos = strip.findIndex((t) => t.id === curId);
        if (curPos === -1) continue;
        let targetPos: number;
        if (r === 0) {
          const firstKept = orderedIds.find((id) => keepSet.has(id));
          const anchorPos =
            firstKept !== undefined ? strip.findIndex((t) => t.id === firstKept) : 0;
          if (anchorPos === -1) continue;
          targetPos = curPos < anchorPos ? anchorPos - 1 : anchorPos;
        } else {
          const prevId = orderedIds[r - 1]!;
          const anchorPos = strip.findIndex((t) => t.id === prevId);
          if (anchorPos === -1) continue;
          targetPos = curPos < anchorPos ? anchorPos : anchorPos + 1;
        }
        await moveInStrip(curId, targetPos);
      }
    }

    // Reorder ungrouped tabs safely without moving into any group's interior.
    const rawDesiredUngrouped = collectDfsTabIds(win.ungrouped);
    if (
      !rawDesiredUngrouped.some((id) => protectedTabIds.has(id)) &&
      !strip.some((t) => t.groupId === -1 && protectedTabIds.has(t.id))
    ) {
      const liveUngroupedIds = new Set(strip.filter((t) => t.groupId === -1).map((t) => t.id));
      const desiredUngrouped = rawDesiredUngrouped.filter((id) => liveUngroupedIds.has(id));
      const curUngrouped = strip.filter((t) => t.groupId === -1).map((t) => t.id);
      if (
        curUngrouped.length === desiredUngrouped.length &&
        curUngrouped.some((id, i) => id !== desiredUngrouped[i])
      ) {
        await applyAnchorMoves(desiredUngrouped, computeLisKeepSet(curUngrouped, desiredUngrouped));
      }
    }
    return { ok: true };
  }

  async function pruneVanishedChromeGroups(
    win: WindowTreeSnapshot,
  ): Promise<{ window: WindowTreeSnapshot; bindingsChanged: boolean }> {
    if (!win.groups.some((g) => collectDfsTabIds(g.children).length === 0)) {
      return { window: win, bindingsChanged: false };
    }
    const liveGroups = await ctx.adapter.getTabGroups();
    const liveGroupIds = new Set(liveGroups.map((g) => g.id));
    const keptGroups = win.groups.filter((g) => liveGroupIds.has(g.chromeGroupId));
    if (keptGroups.length === win.groups.length) {
      return { window: win, bindingsChanged: false };
    }
    const nextGroupToNodeId = { ...ctx.data.bindings.groupToNodeId };
    let bindingsChanged = false;
    for (const g of win.groups) {
      if (!liveGroupIds.has(g.chromeGroupId)) {
        const key = String(g.chromeGroupId);
        if (key in nextGroupToNodeId) {
          delete nextGroupToNodeId[key];
          bindingsChanged = true;
        }
      }
    }
    if (bindingsChanged) {
      ctx.data.bindings = { ...ctx.data.bindings, groupToNodeId: nextGroupToNodeId };
    }
    return { window: { ...win, groups: keptGroups }, bindingsChanged };
  }

  return {
    findGroupById,
    findWindowContainingNode,
    resolveGroupMutability,
    syncPhysicalTabProjection,
    pruneVanishedChromeGroups,
  };
}

export type WorkspaceProjection = ReturnType<typeof createWorkspaceProjection>;
