import { computeDuplicateBadgeCountByNodeId } from '../duplicates';
import { ungroupedSectionNodeId } from '../url-policy';
import type { FlatTreeRow, GroupNode, TabNode, TreeNode, WindowTreeSnapshot } from '../types';
import { countTreeTabs } from './lookup';
import { countMatchingTabs, nodeMatchesQuery, resolveChildMatchSource } from './search';

type RootItem =
  | GroupNode
  | { nodeId: string; kind: 'section'; title: string; collapsed: boolean; children: TreeNode[] };

interface FlattenContext {
  query: string;
  isSearching: boolean;
  dupCounts: Map<string, number> | null;
  lockedIds: ReadonlySet<string> | undefined;
  rows: FlatTreeRow[];
}

function buildTabRowExtras(node: TabNode, ctx: FlattenContext) {
  const dup = ctx.dupCounts?.get(node.nodeId);
  return {
    ...(node.favIconUrl !== undefined ? { favIconUrl: node.favIconUrl } : {}),
    ...(node.splitViewId !== undefined ? { splitViewId: node.splitViewId } : {}),
    ...(dup !== undefined && dup >= 2 ? { duplicateCount: dup } : {}),
    ...(ctx.lockedIds?.has(node.nodeId) ? { manuallyLocked: true } : {}),
  };
}

interface NodeVisibilityMeta {
  visibleKids: TreeNode[];
  hasChildren: boolean;
  isExpanded: boolean;
  firstChildId: string | null;
}

function computeNodeVisibility(
  children: TreeNode[],
  collapsed: boolean,
  showAllKids: boolean,
  ctx: FlattenContext,
): NodeVisibilityMeta {
  const visibleKids =
    ctx.isSearching && !showAllKids
      ? children.filter((c) => nodeMatchesQuery(c, ctx.query))
      : children;
  const hasChildren = visibleKids.length > 0;
  return {
    visibleKids,
    hasChildren,
    isExpanded: ctx.isSearching ? hasChildren : hasChildren && !collapsed,
    firstChildId: hasChildren ? visibleKids[0]!.nodeId : null,
  };
}

interface ChildRowInput {
  node: TreeNode;
  depth: number;
  ancestorIsLast: boolean[];
  ancestorPath: string[];
  parentId: string;
  siblingCount: number;
  idx: number;
  rootGroupNodeId: string | undefined;
  visibility: NodeVisibilityMeta;
  tabCount: number;
  titleHit: boolean;
  urlHit: boolean;
}

function buildChildRow(input: ChildRowInput, ctx: FlattenContext): FlatTreeRow {
  const { node, depth, visibility, titleHit, urlHit, rootGroupNodeId } = input;
  const base = {
    nodeId: node.nodeId,
    label: node.title,
    depth,
    ancestorIsLast: [...input.ancestorIsLast],
    ancestorPath: [...input.ancestorPath],
    ariaLevel: depth + 1,
    ariaSetSize: input.siblingCount,
    ariaPosInSet: input.idx + 1,
    hasChildren: visibility.hasChildren,
    isExpanded: visibility.isExpanded,
    parentId: input.parentId,
    firstChildId: visibility.firstChildId,
    tabCount: input.tabCount,
    isMatchedBySearch: titleHit || urlHit,
    ...(rootGroupNodeId !== undefined ? { rootGroupNodeId } : {}),
    ...(ctx.isSearching
      ? { matchSource: resolveChildMatchSource(node, titleHit, urlHit, ctx.query) }
      : {}),
  };

  if (node.kind === 'tab') {
    return {
      ...base,
      kind: 'tab',
      tabId: node.tabId,
      url: node.url,
      active: node.active,
      audible: node.audible,
      muted: node.muted,
      discarded: node.discarded,
      ...buildTabRowExtras(node, ctx),
    };
  }
  return { ...base, kind: 'folder' };
}

function computeChildSearchMatch(node: TreeNode, ctx: FlattenContext) {
  if (!ctx.isSearching) return { titleHit: false, urlHit: false };
  const titleHit = node.title.toLowerCase().includes(ctx.query);
  const urlHit = node.kind === 'tab' && node.url.toLowerCase().includes(ctx.query);
  return { titleHit, urlHit };
}

function computeSubtreeTabCount(
  node: TreeNode,
  showKidsAll: boolean,
  ctx: FlattenContext,
): number {
  const childCount = ctx.isSearching
    ? countMatchingTabs(node.children, ctx.query, showKidsAll)
    : countTreeTabs(node.children);
  const countSelf = node.kind === 'tab' && (!ctx.isSearching || showKidsAll);
  return (countSelf ? 1 : 0) + childCount;
}

function appendChildrenRows(
  nodes: TreeNode[],
  depth: number,
  ancestorIsLast: boolean[],
  ancestorPath: string[],
  parentId: string,
  forceShowSubtree: boolean,
  rootGroupNodeId: string | undefined,
  ctx: FlattenContext,
): void {
  const visible =
    ctx.isSearching && !forceShowSubtree
      ? nodes.filter((n) => nodeMatchesQuery(n, ctx.query))
      : nodes;
  for (let idx = 0; idx < visible.length; idx++) {
    const node = visible[idx]!;
    const { titleHit, urlHit } = computeChildSearchMatch(node, ctx);
    const showKidsAll = forceShowSubtree || titleHit || urlHit;
    const visibility = computeNodeVisibility(node.children, node.collapsed, showKidsAll, ctx);
    const tabCount = computeSubtreeTabCount(node, showKidsAll, ctx);

    ctx.rows.push(
      buildChildRow(
        {
          node, depth, ancestorIsLast, ancestorPath, parentId,
          siblingCount: visible.length, idx, rootGroupNodeId,
          visibility, tabCount, titleHit, urlHit,
        },
        ctx,
      ),
    );

    if (visibility.isExpanded && visibility.hasChildren) {
      appendChildrenRows(
        node.children,
        depth + 1,
        [...ancestorIsLast, idx === visible.length - 1],
        [...ancestorPath, node.title],
        node.nodeId,
        showKidsAll,
        rootGroupNodeId,
        ctx,
      );
    }
  }
}

function buildRootRow(
  root: RootItem,
  idx: number,
  rootCount: number,
  visibility: NodeVisibilityMeta,
  tabCount: number,
  titleHit: boolean,
  ctx: FlattenContext,
): FlatTreeRow {
  const base = {
    nodeId: root.nodeId,
    label: root.title,
    depth: 0,
    ancestorIsLast: [] as boolean[],
    ancestorPath: [] as string[],
    ariaLevel: 1,
    ariaSetSize: rootCount,
    ariaPosInSet: idx + 1,
    hasChildren: visibility.hasChildren,
    isExpanded: visibility.isExpanded,
    parentId: null,
    firstChildId: visibility.firstChildId,
    tabCount,
    isMatchedBySearch: titleHit,
    ...(ctx.isSearching
      ? { matchSource: (titleHit ? 'title' : 'ancestor') as 'title' | 'ancestor' }
      : {}),
  };

  if (root.kind === 'group') {
    return {
      ...base,
      kind: 'group',
      chromeGroupId: root.chromeGroupId,
      rootGroupNodeId: root.nodeId,
      color: root.color,
      shared: root.shared,
    };
  }
  return { ...base, kind: 'section' };
}

function buildVisibleRoots(windowSnapshot: WindowTreeSnapshot, ctx: FlattenContext): RootItem[] {
  const roots: RootItem[] = [...windowSnapshot.groups];
  if (windowSnapshot.ungrouped.length > 0) {
    roots.push({
      nodeId: ungroupedSectionNodeId(windowSnapshot.windowId),
      kind: 'section',
      title: 'Ungrouped',
      collapsed: Boolean(windowSnapshot.ungroupedCollapsed),
      children: windowSnapshot.ungrouped,
    });
  }
  return ctx.isSearching ? roots.filter((r) => nodeMatchesQuery(r, ctx.query)) : roots;
}

export function flattenVisibleTree(
  windowSnapshot: WindowTreeSnapshot,
  options: {
    searchQuery?: string;
    showDuplicateBadges?: boolean;
    lockedTabNodeIds?: ReadonlySet<string>;
  } = {},
): FlatTreeRow[] {
  const query = (options.searchQuery ?? '').trim().toLowerCase();
  const ctx: FlattenContext = {
    query,
    isSearching: query.length > 0,
    dupCounts: options.showDuplicateBadges
      ? computeDuplicateBadgeCountByNodeId(windowSnapshot)
      : null,
    lockedIds: options.lockedTabNodeIds,
    rows: [],
  };

  const visibleRoots = buildVisibleRoots(windowSnapshot, ctx);
  for (let idx = 0; idx < visibleRoots.length; idx++) {
    const root = visibleRoots[idx]!;
    const titleHit = ctx.isSearching && root.title.toLowerCase().includes(ctx.query);
    const showKidsAll = ctx.isSearching && titleHit;
    const visibility = computeNodeVisibility(root.children, root.collapsed, showKidsAll, ctx);
    const tabCount = ctx.isSearching
      ? countMatchingTabs(root.children, ctx.query, showKidsAll)
      : countTreeTabs(root.children);

    ctx.rows.push(
      buildRootRow(root, idx, visibleRoots.length, visibility, tabCount, titleHit, ctx),
    );
    if (visibility.isExpanded && visibility.hasChildren) {
      const rootGroupNodeId = root.kind === 'group' ? root.nodeId : undefined;
      appendChildrenRows(root.children, 1, [], [root.title], root.nodeId, showKidsAll, rootGroupNodeId, ctx);
    }
  }

  return ctx.rows;
}
