import * as v from 'valibot';
import { RecoverySnapshotMetaSchema, TabGroupColorSchema } from './schemas';
import { reconcileWindowFromChrome } from './tree';
import { normalizeSplitViewId, ungroupedSectionNodeId } from './url-policy';
import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  GroupNode,
  LiveBindingMap,
  RecoverySnapshotMeta,
  TabGroupColor,
  TreeNode,
  WindowTreeSnapshot,
} from './types';

interface PersistedTabRecord {
  nodeId: string;
  kind: 'tab';
  normalizedUrl: string;
  rawUrl: string;
  title: string;
  collapsed: boolean;
  children: PersistedNodeRecord[];
}

interface PersistedFolderRecord {
  nodeId: string;
  kind: 'folder';
  title: string;
  collapsed: boolean;
  children: PersistedNodeRecord[];
}

export type PersistedNodeRecord = PersistedTabRecord | PersistedFolderRecord;

interface PersistedGroupRecord {
  nodeId: string;
  title: string;
  color: TabGroupColor;
  collapsed: boolean;
  shared: boolean;
  children: PersistedNodeRecord[];
}

export interface PersistedWindowRecord {
  pinnedUrls: string[];
  groups: PersistedGroupRecord[];
  ungrouped: PersistedNodeRecord[];
  ungroupedCollapsed?: boolean;
}

export interface PersistedWorkspaceSnapshot {
  version: 1;
  savedAt: number;
  windows: PersistedWindowRecord[];
  collapsedNodeIds: string[];
}

export interface StoredRecoverySnapshot {
  meta: RecoverySnapshotMeta;
  snapshot: PersistedWorkspaceSnapshot;
}

const PersistedNodeRecordSchema: v.GenericSchema<PersistedNodeRecord> = v.lazy(() =>
  v.union([
    v.object({
      nodeId: v.string(),
      kind: v.literal('folder'),
      title: v.string(),
      collapsed: v.boolean(),
      children: v.array(PersistedNodeRecordSchema),
    }),
    v.object({
      nodeId: v.string(),
      kind: v.literal('tab'),
      normalizedUrl: v.string(),
      rawUrl: v.string(),
      title: v.string(),
      collapsed: v.boolean(),
      children: v.array(PersistedNodeRecordSchema),
    }),
  ]),
);

const PersistedGroupRecordSchema = v.object({
  nodeId: v.string(),
  title: v.string(),
  color: TabGroupColorSchema,
  collapsed: v.boolean(),
  shared: v.boolean(),
  children: v.array(PersistedNodeRecordSchema),
});

const PersistedWindowRecordSchema = v.object({
  pinnedUrls: v.array(v.string()),
  groups: v.array(PersistedGroupRecordSchema),
  ungrouped: v.array(PersistedNodeRecordSchema),
  ungroupedCollapsed: v.exactOptional(v.boolean()),
});

export const PersistedWorkspaceSnapshotSchema = v.object({
  version: v.literal(1),
  savedAt: v.number(),
  windows: v.array(PersistedWindowRecordSchema),
  collapsedNodeIds: v.array(v.string()),
});

export const StoredRecoverySnapshotSchema = v.object({
  meta: RecoverySnapshotMetaSchema,
  snapshot: PersistedWorkspaceSnapshotSchema,
});

export function normalizeUrlForFingerprint(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    if (!host) return trimmed;
    const port = parsed.port ? `:${parsed.port}` : '';
    return `${proto}//${host}${port}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return trimmed;
  }
}

function serializeNodes(nodes: TreeNode[]): PersistedNodeRecord[] {
  return nodes.map((node) => {
    if (node.kind === 'folder') {
      return {
        nodeId: node.nodeId,
        kind: 'folder',
        title: node.title,
        collapsed: node.collapsed,
        children: serializeNodes(node.children),
      };
    }
    return {
      nodeId: node.nodeId,
      kind: 'tab',
      normalizedUrl: normalizeUrlForFingerprint(node.url),
      rawUrl: node.url,
      title: node.title,
      collapsed: node.collapsed,
      children: serializeNodes(node.children),
    };
  });
}

export function serializeWorkspaceForPersistence(
  windows: WindowTreeSnapshot[],
  collapsedNodeIds: ReadonlySet<string>,
  savedAt: number,
): PersistedWorkspaceSnapshot {
  return {
    version: 1,
    savedAt,
    windows: windows.map((win) => ({
      pinnedUrls: win.pinnedTabs.map((p) => normalizeUrlForFingerprint(p.url)),
      groups: win.groups.map((g) => ({
        nodeId: g.nodeId,
        title: g.title,
        color: g.color,
        collapsed: g.collapsed,
        shared: g.shared,
        children: serializeNodes(g.children),
      })),
      ungrouped: serializeNodes(win.ungrouped),
      ...(win.ungroupedCollapsed ? { ungroupedCollapsed: true } : {}),
    })),
    collapsedNodeIds: Array.from(collapsedNodeIds),
  };
}

export function computeSnapshotCounts(snapshot: PersistedWorkspaceSnapshot): {
  windowCount: number;
  tabCount: number;
  folderCount: number;
} {
  let tabCount = 0;
  let folderCount = 0;
  const walk = (nodes: PersistedNodeRecord[]) => {
    for (const node of nodes) {
      if (node.kind === 'folder') {
        folderCount += 1;
      } else {
        tabCount += 1;
      }
      walk(node.children);
    }
  };
  for (const win of snapshot.windows) {
    tabCount += win.pinnedUrls.length;
    for (const g of win.groups) walk(g.children);
    walk(win.ungrouped);
  }
  return { windowCount: snapshot.windows.length, tabCount, folderCount };
}

export function persistedSnapshotHasStructure(snapshot: PersistedWorkspaceSnapshot): boolean {
  const hasStructure = (nodes: PersistedNodeRecord[]): boolean => {
    for (const node of nodes) {
      if (node.kind === 'folder') return true;
      if (node.children.length > 0) return true;
    }
    return false;
  };
  return snapshot.windows.some(
    (win) =>
      win.groups.some((g) => hasStructure(g.children)) || hasStructure(win.ungrouped),
  );
}

function collectPersistedUrls(nodes: PersistedNodeRecord[]): string[] {
  const urls: string[] = [];
  for (const node of nodes) {
    if (node.kind === 'tab') urls.push(node.normalizedUrl);
    urls.push(...collectPersistedUrls(node.children));
  }
  return urls;
}

function collectPersistedTabs(nodes: PersistedNodeRecord[]): PersistedTabRecord[] {
  const tabs: PersistedTabRecord[] = [];
  for (const node of nodes) {
    if (node.kind === 'tab') tabs.push(node);
    tabs.push(...collectPersistedTabs(node.children));
  }
  return tabs;
}

export function collectPersistedWindowUrls(win: PersistedWindowRecord): string[] {
  return [
    ...win.pinnedUrls,
    ...win.groups.flatMap((g) => collectPersistedUrls(g.children)),
    ...collectPersistedUrls(win.ungrouped),
  ];
}

function countPersistedItems(nodes: PersistedNodeRecord[]): number {
  let count = 0;
  for (const node of nodes) {
    count += 1 + countPersistedItems(node.children);
  }
  return count;
}

export function urlOverlapScore(a: string[], b: string[]): number {
  const counts = new Map<string, number>();
  for (const u of a) counts.set(u, (counts.get(u) ?? 0) + 1);
  let score = 0;
  for (const u of b) {
    const c = counts.get(u) ?? 0;
    if (c > 0) {
      score += 1;
      counts.set(u, c - 1);
    }
  }
  return score;
}

function makeTabNodeFromLive(
  tab: ChromeTabSnapshot,
  nodeId: string,
  collapsed: boolean,
  children: TreeNode[],
): TreeNode {
  const node: TreeNode = {
    nodeId,
    kind: 'tab',
    tabId: tab.id,
    title: tab.title || tab.url || 'New Tab',
    url: tab.url,
    active: tab.active,
    audible: tab.audible,
    muted: tab.muted,
    discarded: tab.discarded,
    collapsed,
    children,
  };
  if (tab.favIconUrl) node.favIconUrl = tab.favIconUrl;
  const splitViewId = normalizeSplitViewId(tab.splitViewId);
  if (splitViewId !== undefined) node.splitViewId = splitViewId;
  return node;
}

function matchScopeTabs(
  persistedNodes: PersistedNodeRecord[],
  liveTabs: ChromeTabSnapshot[],
  tabToNodeId: Record<string, string>,
  persistedCollapsed: ReadonlySet<string>,
  recoveredCollapsed: Set<string>,
  makeId: (fallback: () => string) => string,
): { nodes: TreeNode[]; ambiguous: boolean; unmatchedCount: number } {
  const sortedLive = [...liveTabs].sort((a, b) => a.index - b.index);
  const pTabs = collectPersistedTabs(persistedNodes);

  const pByUrl = new Map<string, PersistedTabRecord[]>();
  for (const pt of pTabs) {
    const bucket = pByUrl.get(pt.normalizedUrl) ?? [];
    bucket.push(pt);
    pByUrl.set(pt.normalizedUrl, bucket);
  }
  const lByUrl = new Map<string, ChromeTabSnapshot[]>();
  for (const lt of sortedLive) {
    const norm = normalizeUrlForFingerprint(lt.url);
    const bucket = lByUrl.get(norm) ?? [];
    bucket.push(lt);
    lByUrl.set(norm, bucket);
  }

  const matchedByNodeId = new Map<string, ChromeTabSnapshot>();
  const usedLiveIds = new Set<number>();
  let ambiguous = false;
  let unmatchedCount = 0;

  for (const [url, pBucket] of pByUrl) {
    const lBucket = lByUrl.get(url) ?? [];
    if (pBucket.length === 1 && lBucket.length === 1) {
      const pt = pBucket[0]!;
      const lt = lBucket[0]!;
      matchedByNodeId.set(pt.nodeId, lt);
      usedLiveIds.add(lt.id);
      tabToNodeId[String(lt.id)] = pt.nodeId;
    } else if (pBucket.length > 1 && pBucket.length === lBucket.length) {
      // Exact 1:1 count preserves sequence order cleanly
      for (let i = 0; i < pBucket.length; i++) {
        const pt = pBucket[i]!;
        const lt = lBucket[i]!;
        matchedByNodeId.set(pt.nodeId, lt);
        usedLiveIds.add(lt.id);
        tabToNodeId[String(lt.id)] = pt.nodeId;
      }
    } else if (pBucket.length > 0 && lBucket.length > 0) {
      // Duplicate URLs with partial closures/additions are genuinely ambiguous — never guess subtrees
      ambiguous = true;
      unmatchedCount += Math.max(pBucket.length, lBucket.length);
    } else if (pBucket.length > 0 && lBucket.length === 0) {
      unmatchedCount += pBucket.length;
    }
  }

  const buildNodes = (pList: PersistedNodeRecord[]): TreeNode[] => {
    const out: TreeNode[] = [];
    for (const pNode of pList) {
      const children = buildNodes(pNode.children);
      if (pNode.kind === 'folder') {
        if (children.length > 0 || !ambiguous) {
          const isCollapsed = pNode.collapsed || persistedCollapsed.has(pNode.nodeId);
          if (isCollapsed) recoveredCollapsed.add(pNode.nodeId);
          out.push({
            nodeId: pNode.nodeId,
            kind: 'folder',
            title: pNode.title,
            collapsed: isCollapsed,
            children,
          });
        }
      } else {
        const live = matchedByNodeId.get(pNode.nodeId);
        if (live) {
          const isCollapsed = pNode.collapsed || persistedCollapsed.has(pNode.nodeId);
          if (isCollapsed) recoveredCollapsed.add(pNode.nodeId);
          out.push(makeTabNodeFromLive(live, pNode.nodeId, isCollapsed, children));
        } else {
          // Promote surviving matched children without dropping tabs
          out.push(...children);
        }
      }
    }
    return out;
  };

  const nodes = buildNodes(persistedNodes);
  for (const lt of sortedLive) {
    if (!usedLiveIds.has(lt.id)) {
      const newId = makeId(() => `rec-${lt.id}-${Date.now().toString(36)}`);
      tabToNodeId[String(lt.id)] = newId;
      nodes.push(makeTabNodeFromLive(lt, newId, false, []));
    }
  }

  return { nodes, ambiguous, unmatchedCount };
}

export function recoverWorkspaceAfterRestart(input: {
  persisted: PersistedWorkspaceSnapshot;
  liveWindows: Array<{
    windowId: number;
    focused: boolean;
    tabs: ChromeTabSnapshot[];
    groups: ChromeGroupSnapshot[];
  }>;
  createId?: () => string;
}): {
  windows: WindowTreeSnapshot[];
  bindings: LiveBindingMap;
  collapsedNodeIds: Set<string>;
  ambiguous: boolean;
  unmatchedCount: number;
  /** Positions in `persisted.windows` that no live window matched. */
  unmatchedWindowIndexes: number[];
} {
  const makeId = (fallback: () => string): string =>
    input.createId
      ? input.createId()
      : typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : fallback();
  const persistedCollapsed = new Set(input.persisted.collapsedNodeIds);
  const recoveredCollapsed = new Set<string>();
  const bindings: LiveBindingMap = { tabToNodeId: {}, groupToNodeId: {} };
  const usedPersistedWindows = new Set<number>();
  let ambiguous = false;
  let unmatchedCount = 0;

  const winUrls = (w: { tabs: ChromeTabSnapshot[] }) =>
    w.tabs.map((t) => normalizeUrlForFingerprint(t.url));

  const windows: WindowTreeSnapshot[] = input.liveWindows.map((liveWin) => {
    const liveUrlList = winUrls(liveWin);
    let bestIdx = -1;
    let bestScore = 0;

    input.persisted.windows.forEach((pw, idx) => {
      if (usedPersistedWindows.has(idx)) return;
      const pwUrls = collectPersistedWindowUrls(pw);
      const urlHits = urlOverlapScore(pwUrls, liveUrlList);
      const namedGroupHits = pw.groups.filter(
        (pg) =>
          pg.title.trim().length > 0 &&
          liveWin.groups.some((lg) => lg.title === pg.title && lg.color === pg.color),
      ).length;
      if (urlHits === 0 && namedGroupHits === 0) return;
      const score = urlHits + namedGroupHits * 5;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    });

    if (bestIdx === -1) {
      const fresh = reconcileWindowFromChrome({
        windowId: liveWin.windowId,
        focused: liveWin.focused,
        tabs: liveWin.tabs,
        groups: liveWin.groups,
        bindings,
        collapsedNodeIds: recoveredCollapsed,
        pruneStaleBindings: false,
        ...(input.createId ? { createId: input.createId } : {}),
      });
      bindings.tabToNodeId = fresh.bindings.tabToNodeId;
      bindings.groupToNodeId = fresh.bindings.groupToNodeId;
      return fresh.snapshot;
    }

    usedPersistedWindows.add(bestIdx);
    const pw = input.persisted.windows[bestIdx]!;

    const pinnedTabs = liveWin.tabs
      .filter((t) => t.pinned)
      .sort((a, b) => a.index - b.index)
      .map((t) => {
        const nodeId = makeId(() => `pin-${t.id}`);
        bindings.tabToNodeId[String(t.id)] = nodeId;
        return {
          nodeId,
          tabId: t.id,
          title: t.title || t.url || 'Pinned Tab',
          url: t.url,
          ...(t.favIconUrl ? { favIconUrl: t.favIconUrl } : {}),
          active: t.active,
          audible: t.audible,
          muted: t.muted,
          discarded: t.discarded,
        };
      });

    const usedPersistedGroups = new Set<number>();
    const groupById = new Map<number, ChromeGroupSnapshot>(liveWin.groups.map((g) => [g.id, g]));
    const tabsByGroup = new Map<number, ChromeTabSnapshot[]>();
    const ungroupedLive: ChromeTabSnapshot[] = [];
    for (const tab of liveWin.tabs) {
      if (tab.pinned) continue;
      if (tab.groupId !== -1 && groupById.has(tab.groupId)) {
        const bucket = tabsByGroup.get(tab.groupId) ?? [];
        bucket.push(tab);
        tabsByGroup.set(tab.groupId, bucket);
      } else {
        ungroupedLive.push(tab);
      }
    }

    const groups: GroupNode[] = liveWin.groups.map((lg) => {
      const lgTabs = tabsByGroup.get(lg.id) ?? [];
      const lgUrls = lgTabs.map((t) => normalizeUrlForFingerprint(t.url));
      let bestGIdx = -1;
      let bestGScore = -1;
      pw.groups.forEach((pg, gIdx) => {
        if (usedPersistedGroups.has(gIdx)) return;
        const urlHits = urlOverlapScore(collectPersistedUrls(pg.children), lgUrls);
        const namedTitleMatch = pg.title.trim().length > 0 && pg.title === lg.title;
        if (urlHits === 0 && !namedTitleMatch) return;
        const score =
          urlHits * 4 + (namedTitleMatch ? 4 : 0) + (pg.color === lg.color ? 2 : 0);
        if (score > bestGScore && score > 0) {
          bestGScore = score;
          bestGIdx = gIdx;
        }
      });

      if (bestGIdx === -1) {
        const freshGroupId = makeId(() => `grp-${lg.id}`);
        bindings.groupToNodeId[String(lg.id)] = freshGroupId;
        return {
          nodeId: freshGroupId,
          kind: 'group',
          chromeGroupId: lg.id,
          title: lg.title || 'Untitled group',
          color: lg.color,
          collapsed: lg.collapsed,
          shared: Boolean(lg.shared),
          children: lgTabs
            .sort((a, b) => a.index - b.index)
            .map((t) => {
              const tid = makeId(() => `tab-${t.id}`);
              bindings.tabToNodeId[String(t.id)] = tid;
              return makeTabNodeFromLive(t, tid, false, []);
            }),
        };
      }

      usedPersistedGroups.add(bestGIdx);
      const pg = pw.groups[bestGIdx]!;
      bindings.groupToNodeId[String(lg.id)] = pg.nodeId;
      const scope = matchScopeTabs(
        pg.children,
        lgTabs,
        bindings.tabToNodeId,
        persistedCollapsed,
        recoveredCollapsed,
        makeId,
      );
      if (scope.ambiguous) ambiguous = true;
      unmatchedCount += scope.unmatchedCount;

      return {
        nodeId: pg.nodeId,
        kind: 'group',
        chromeGroupId: lg.id,
        title: lg.title || pg.title || 'Untitled group',
        color: lg.color,
        collapsed: lg.collapsed,
        shared: Boolean(lg.shared),
        children: scope.nodes,
      };
    });

    pw.groups.forEach((pg, gIdx) => {
      if (usedPersistedGroups.has(gIdx)) return;
      unmatchedCount += countPersistedItems(pg.children);
    });

    const ungroupedScope = matchScopeTabs(
      pw.ungrouped,
      ungroupedLive,
      bindings.tabToNodeId,
      persistedCollapsed,
      recoveredCollapsed,
      makeId,
    );
    if (ungroupedScope.ambiguous) ambiguous = true;
    unmatchedCount += ungroupedScope.unmatchedCount;

    const ungroupedCollapsed = Boolean(pw.ungroupedCollapsed);
    if (ungroupedCollapsed) {
      recoveredCollapsed.add(ungroupedSectionNodeId(liveWin.windowId));
    }

    return {
      windowId: liveWin.windowId,
      focused: liveWin.focused,
      pinnedTabs,
      groups,
      ungrouped: ungroupedScope.nodes,
      ...(ungroupedCollapsed ? { ungroupedCollapsed: true } : {}),
    };
  });

  const unmatchedWindowIndexes: number[] = [];
  input.persisted.windows.forEach((pw, idx) => {
    if (usedPersistedWindows.has(idx)) return;
    unmatchedWindowIndexes.push(idx);
    for (const pg of pw.groups) {
      unmatchedCount += countPersistedItems(pg.children);
    }
    unmatchedCount += countPersistedItems(pw.ungrouped);
  });

  return {
    windows,
    bindings,
    collapsedNodeIds: recoveredCollapsed,
    ambiguous,
    unmatchedCount,
    unmatchedWindowIndexes,
  };
}
