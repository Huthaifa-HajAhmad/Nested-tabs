import * as v from 'valibot';
import {
  collectPersistedWindowUrls,
  normalizeUrlForFingerprint,
  PersistedWorkspaceSnapshotSchema,
  urlOverlapScore,
  type PersistedNodeRecord,
  type PersistedWorkspaceSnapshot,
} from './recovery';

const MAX_CLOSED_WINDOWS = 10;
const CLOSED_WINDOW_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Share of pages that must be equal on both sides before a window counts as reopened.
 * Lower values would put old folders into unrelated windows that share a few pages.
 */
const MIN_MATCH_RATIO = 0.6;

/** Each record is a snapshot that holds exactly one window. The newest record comes first. */
export const ClosedWindowsSchema = v.array(PersistedWorkspaceSnapshotSchema);

export function splitIntoWindowRecords(
  snapshot: PersistedWorkspaceSnapshot,
  indexes: number[],
): PersistedWorkspaceSnapshot[] {
  return indexes.map((idx) => ({ ...snapshot, windows: [snapshot.windows[idx]!] }));
}

export function pruneClosedWindows(
  records: PersistedWorkspaceSnapshot[],
  now: number,
): PersistedWorkspaceSnapshot[] {
  return records
    .filter((r) => now - r.savedAt <= CLOSED_WINDOW_TTL_MS)
    .slice(0, MAX_CLOSED_WINDOWS);
}

export function collectRecordNodeIds(record: PersistedWorkspaceSnapshot): string[] {
  const walk = (nodes: PersistedNodeRecord[]): string[] =>
    nodes.flatMap((n) => [n.nodeId, ...walk(n.children)]);
  return record.windows.flatMap((w) => [
    ...w.groups.flatMap((g) => [g.nodeId, ...walk(g.children)]),
    ...walk(w.ungrouped),
  ]);
}

export function recordSharesNode(
  record: PersistedWorkspaceSnapshot,
  nodeIds: ReadonlySet<string>,
): boolean {
  return collectRecordNodeIds(record).some((id) => nodeIds.has(id));
}

export function findReopenedWindow(
  records: PersistedWorkspaceSnapshot[],
  liveUrls: string[],
): PersistedWorkspaceSnapshot | undefined {
  const live = liveUrls.map(normalizeUrlForFingerprint);
  let best: PersistedWorkspaceSnapshot | undefined;
  let bestScore = 0;
  for (const record of records) {
    const saved = record.windows.flatMap(collectPersistedWindowUrls);
    const score = urlOverlapScore(saved, live);
    const ratio = score / Math.max(saved.length, live.length, 1);
    if (ratio >= MIN_MATCH_RATIO && score > bestScore) {
      best = record;
      bestScore = score;
    }
  }
  return best;
}
