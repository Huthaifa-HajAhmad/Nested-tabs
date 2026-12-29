import { classifyCandidateUrl } from './grouping-intelligence';
import type { TreeNode, WindowTreeSnapshot } from './types';
import { normalizeSplitViewId } from './url-policy';

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'yclid',
  'igshid',
  'ref_src',
]);

export function canonicalizeDuplicateUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (classifyCandidateUrl(trimmed).status !== 'ready') return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') return null;

  parsed.username = '';
  parsed.password = '';
  parsed.hash = '';
  if ((protocol === 'http:' && parsed.port === '80') || (protocol === 'https:' && parsed.port === '443')) {
    parsed.port = '';
  }

  const hostname = parsed.hostname.toLowerCase();
  const portPart = parsed.port ? `:${parsed.port}` : '';
  let pathname = parsed.pathname || '/';
  if (pathname.length > 1) {
    pathname = pathname.replace(/\/+$/, '') || '/';
  }

  const kept: Array<[string, string]> = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    const lower = k.toLowerCase();
    if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) continue;
    kept.push([k, v]);
  }
  kept.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });

  const search = kept.length > 0 ? `?${new URLSearchParams(kept).toString()}` : '';
  return `${protocol}//${hostname}${portPart}${pathname}${search}`;
}

interface DuplicateTabEntry {
  nodeId: string;
  tabId: number;
  canonical: string;
  pinned: boolean;
  active: boolean;
  audible: boolean;
  shared: boolean;
  splitView: boolean;
  grouped: boolean;
  order: number;
}

function findWindowDuplicates(win: WindowTreeSnapshot): Map<string, DuplicateTabEntry[]> {
  const byKey = new Map<string, DuplicateTabEntry[]>();
  let order = 0;

  const push = (entry: DuplicateTabEntry) => {
    let bucket = byKey.get(entry.canonical);
    if (!bucket) {
      bucket = [entry];
      byKey.set(entry.canonical, bucket);
    } else {
      bucket.push(entry);
    }
  };

  for (const p of win.pinnedTabs) {
    const canonical = canonicalizeDuplicateUrl(p.url);
    if (!canonical) continue;
    push({
      nodeId: p.nodeId,
      tabId: p.tabId,
      canonical,
      pinned: true,
      active: p.active,
      audible: p.audible,
      shared: false,
      splitView: false,
      grouped: false,
      order: order++,
    });
  }

  const walk = (nodes: TreeNode[], grouped: boolean, shared: boolean) => {
    for (const node of nodes) {
      if (node.kind === 'tab') {
        const canonical = canonicalizeDuplicateUrl(node.url);
        if (canonical) {
          push({
            nodeId: node.nodeId,
            tabId: node.tabId,
            canonical,
            pinned: false,
            active: node.active,
            audible: node.audible,
            shared,
            splitView: normalizeSplitViewId(node.splitViewId) !== undefined,
            grouped,
            order: order++,
          });
        }
      }
      if (node.children.length > 0) {
        walk(node.children, grouped, shared);
      }
    }
  };

  for (const grp of win.groups) {
    walk(grp.children, true, grp.shared);
  }
  walk(win.ungrouped, false, false);

  for (const [k, entries] of byKey) {
    if (entries.length < 2) byKey.delete(k);
  }
  return byKey;
}

export function computeDuplicateBadgeCountByNodeId(win: WindowTreeSnapshot): Map<string, number> {
  const groups = findWindowDuplicates(win);
  const out = new Map<string, number>();
  for (const entries of groups.values()) {
    const count = entries.length;
    for (const entry of entries) {
      out.set(entry.nodeId, count);
    }
  }
  return out;
}

export function countWindowExtraDuplicates(win: WindowTreeSnapshot): number {
  const groups = findWindowDuplicates(win);
  let extra = 0;
  for (const entries of groups.values()) {
    extra += entries.length - 1;
  }
  return extra;
}

function survivorRank(e: DuplicateTabEntry): number {
  let score = 0;
  if (e.pinned) score += 1000;
  if (e.active) score += 500;
  if (e.audible) score += 200;
  if (e.shared) score += 100;
  if (e.splitView) score += 100;
  if (e.grouped) score += 50;
  return score;
}

export function planSafeDuplicateTabClosures(win: WindowTreeSnapshot): number[] {
  const groups = findWindowDuplicates(win);
  const toClose: number[] = [];
  for (const entries of groups.values()) {
    const sorted = [...entries].sort((a, b) => {
      const rankDiff = survivorRank(b) - survivorRank(a);
      return rankDiff !== 0 ? rankDiff : a.order - b.order;
    });
    // Always keep at least the highest-ranked survivor (sorted[0])
    for (let i = 1; i < sorted.length; i++) {
      const e = sorted[i]!;
      if (e.pinned || e.active || e.audible || e.shared || e.splitView) continue;
      toClose.push(e.tabId);
    }
  }
  return toClose;
}
