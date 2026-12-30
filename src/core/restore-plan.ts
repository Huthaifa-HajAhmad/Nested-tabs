import {
  normalizeUrlForFingerprint,
  type PersistedNodeRecord,
  type PersistedWindowRecord,
  type PersistedWorkspaceSnapshot,
} from './recovery';
import type { RestoreMode, RestorePreview } from './types';

/** Browser pages that are safe to open again. Pages such as edge://restart stay blocked. */
const SAFE_BROWSER_PAGES = new Set([
  'newtab',
  'settings',
  'history',
  'downloads',
  'bookmarks',
  'favorites',
  'extensions',
]);

function toRestorableUrl(raw: string): string | null {
  if (raw === 'about:blank') return raw;
  if (!URL.canParse(raw)) return null;
  const { protocol, hostname, href } = new URL(raw);
  if (protocol === 'http:' || protocol === 'https:') return href;
  const isBrowserPage = protocol === 'chrome:' || protocol === 'edge:';
  return isBrowserPage && SAFE_BROWSER_PAGES.has(hostname) ? raw : null;
}

export interface RestorePlan {
  windows: PersistedWindowRecord[];
  tabCount: number;
  /** Pages the extension may not open, for example file:// pages. */
  blockedCount: number;
}

export function planSnapshotRestore(
  snapshot: PersistedWorkspaceSnapshot,
  mode: RestoreMode,
  openUrls: string[],
): RestorePlan {
  const open = new Map<string, number>();
  if (mode === 'missing') {
    for (const url of openUrls.map(normalizeUrlForFingerprint)) {
      open.set(url, (open.get(url) ?? 0) + 1);
    }
  }
  let tabCount = 0;
  let blockedCount = 0;

  /** Each open tab stands in for one saved tab, so duplicates are counted correctly. */
  const takeUrl = (raw: string): string | null => {
    const key = normalizeUrlForFingerprint(raw);
    const copies = open.get(key) ?? 0;
    if (copies > 0) {
      open.set(key, copies - 1);
      return null;
    }
    const url = toRestorableUrl(raw);
    if (url === null) blockedCount += 1;
    else tabCount += 1;
    return url;
  };

  const planNodes = (nodes: PersistedNodeRecord[]): PersistedNodeRecord[] =>
    nodes.flatMap((node): PersistedNodeRecord[] => {
      const url = node.kind === 'tab' ? takeUrl(node.rawUrl || node.normalizedUrl) : null;
      const children = planNodes(node.children);
      if (node.kind === 'folder') {
        return mode === 'all' || children.length > 0 ? [{ ...node, children }] : [];
      }
      return url === null ? children : [{ ...node, rawUrl: url, children }];
    });

  const windows = snapshot.windows.flatMap((win): PersistedWindowRecord[] => {
    const before = tabCount;
    const planned = {
      ...win,
      pinnedUrls: win.pinnedUrls.flatMap((url) => takeUrl(url) ?? []),
      groups: win.groups.map((g) => ({ ...g, children: planNodes(g.children) })),
      ungrouped: planNodes(win.ungrouped),
    };
    return tabCount > before ? [planned] : [];
  });
  return { windows, tabCount, blockedCount };
}

export function previewSnapshotRestore(
  snapshot: PersistedWorkspaceSnapshot,
  openUrls: string[],
): RestorePreview {
  const all = planSnapshotRestore(snapshot, 'all', openUrls);
  const missing = planSnapshotRestore(snapshot, 'missing', openUrls);
  return {
    allTabs: all.tabCount,
    allWindows: all.windows.length,
    missingTabs: missing.tabCount,
    missingWindows: missing.windows.length,
    blockedTabs: all.blockedCount,
  };
}
