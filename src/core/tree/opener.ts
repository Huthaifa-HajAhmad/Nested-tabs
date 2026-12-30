import type { WindowTreeSnapshot } from '../types';
import {
  cloneWindow,
  containsNodeId,
  findTabLocationByTabId,
  type NodeLocation,
} from './lookup';

function canNestUnderOpener(
  openerLoc: NodeLocation | null,
  childLoc: NodeLocation | null,
): { ok: true } | { ok: false; targetChromeGroupId: number | null } {
  if (!openerLoc || !childLoc || openerLoc.inSharedGroup || childLoc.inSharedGroup) {
    return { ok: false, targetChromeGroupId: null };
  }
  if (containsNodeId(childLoc.node, openerLoc.node.nodeId)) {
    return { ok: false, targetChromeGroupId: openerLoc.chromeGroupId };
  }
  if (childLoc.parentNode?.nodeId === openerLoc.node.nodeId) {
    return { ok: false, targetChromeGroupId: openerLoc.chromeGroupId };
  }
  // Only auto-nest when child is ungrouped or already in the opener's native group.
  if (childLoc.chromeGroupId !== null && childLoc.chromeGroupId !== openerLoc.chromeGroupId) {
    return { ok: false, targetChromeGroupId: null };
  }
  return { ok: true };
}

export function nestNewTabUnderOpener(
  win: WindowTreeSnapshot,
  newTabId: number,
  openerTabId: number,
): {
  window: WindowTreeSnapshot;
  nested: boolean;
  targetChromeGroupId: number | null;
  expandedNodeIds: string[];
} {
  if (newTabId === openerTabId) {
    return { window: win, nested: false, targetChromeGroupId: null, expandedNodeIds: [] };
  }
  const next = cloneWindow(win);
  const openerLoc = findTabLocationByTabId(next, openerTabId);
  const childLoc = findTabLocationByTabId(next, newTabId);
  const guard = canNestUnderOpener(openerLoc, childLoc);
  if (!guard.ok) {
    return {
      window: win,
      nested: false,
      targetChromeGroupId: guard.targetChromeGroupId,
      expandedNodeIds: [],
    };
  }

  const [removed] = childLoc!.list.splice(childLoc!.index, 1);
  const refreshedOpener = findTabLocationByTabId(next, openerTabId)!;
  refreshedOpener.node.children.push(removed!);
  const expandedNodeIds = refreshedOpener.node.collapsed ? [refreshedOpener.node.nodeId] : [];
  if (refreshedOpener.node.collapsed) refreshedOpener.node.collapsed = false;
  return {
    window: next,
    nested: true,
    targetChromeGroupId: refreshedOpener.chromeGroupId,
    expandedNodeIds,
  };
}
