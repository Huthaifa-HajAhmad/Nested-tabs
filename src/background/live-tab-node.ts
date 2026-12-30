import type { ChromeTabSnapshot, TabNode, TreeNode } from '../core/types';
import { normalizeSplitViewId } from '../core/url-policy';

/** Joins the saved place of a tab in the tree with what the browser says about the tab now. */
export function toLiveTabNode(
  saved: { nodeId: string; title: string; collapsed: boolean },
  live: ChromeTabSnapshot,
  children: TreeNode[],
): TabNode {
  const splitViewId = normalizeSplitViewId(live.splitViewId);
  return {
    nodeId: saved.nodeId,
    kind: 'tab',
    tabId: live.id,
    title: live.title || saved.title,
    url: live.url,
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
