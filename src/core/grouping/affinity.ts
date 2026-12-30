import type {
  AffinityRecord,
  GroupingRule,
  RulePromotionCandidate,
  TabGroupColor,
} from '../types';
import { analyzeUrl } from './signals';
import type { CachedUrlFeature } from './types';

const MAX_AFFINITY_RECORDS = 500;

export function computeAffinityPoints(rec: AffinityRecord): number {
  const total = rec.accepted + rec.rejected;
  if (total < 5) return 0;
  const smoothed = (rec.accepted + 2) / (total + 4);
  const raw = Math.round((smoothed - 0.5) * 24);
  return raw > 10 ? 10 : raw < -10 ? -10 : raw;
}

function deriveAffinitySourceAndPattern(
  rawUrl: string,
): { source: 'workspace' | 'domain'; pattern: string } | null {
  const feat = analyzeUrl(rawUrl, () => null, 'affinity');
  if (feat.status !== 'ready' || !feat.hostname) return null;
  for (const wk of feat.workspaceKeys) {
    if (wk.startsWith('repo:')) {
      return { source: 'workspace', pattern: `${wk.slice(5)}/*` };
    }
    if (wk.startsWith('local:')) {
      return { source: 'workspace', pattern: `${wk.slice(6)}/*` };
    }
  }
  const bareHost = feat.hostname.startsWith('www.') ? feat.hostname.slice(4) : feat.hostname;
  return { source: 'domain', pattern: `${bareHost}/*` };
}

function matchesAffinityRecord(
  rec: AffinityRecord,
  feat: CachedUrlFeature,
  bareHost: string,
  candidateWs: string[],
): boolean {
  const patHostPath = rec.pattern.replace(/\/\*$/, '').toLowerCase();
  if (rec.source === 'workspace') {
    for (const wk of candidateWs) {
      if (wk.slice(wk.indexOf(':') + 1).toLowerCase() === patHostPath) return true;
    }
    return false;
  }
  return bareHost === patHostPath || feat.hostname === patHostPath;
}

export function matchAffinityPointsForGroup(
  records: AffinityRecord[] | undefined,
  feat: CachedUrlFeature,
  candidateWs: string[],
): number {
  if (!records || records.length === 0) return 0;
  const bareHost = feat.hostname.startsWith('www.') ? feat.hostname.slice(4) : feat.hostname;
  let best = 0;
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]!;
    if (!matchesAffinityRecord(rec, feat, bareHost, candidateWs)) continue;
    const pts = computeAffinityPoints(rec);
    if (Math.abs(pts) > Math.abs(best)) best = pts;
  }
  return best;
}

export function recordExplicitUserAffinity(
  records: readonly AffinityRecord[],
  input: {
    url: string;
    groupTitle: string;
    color: TabGroupColor;
    accepted: boolean;
    now: number;
  },
): AffinityRecord[] {
  const cleanTitle = input.groupTitle.trim();
  if (!cleanTitle) return [...records];
  const derived = deriveAffinitySourceAndPattern(input.url);
  if (!derived) return [...records];
  const key = `${derived.source}|${derived.pattern.toLowerCase()}|${cleanTitle.toLowerCase()}`;
  const next = records.map((r) => ({ ...r }));
  const existing = next.find((r) => r.key === key);
  if (existing) {
    if (input.accepted) existing.accepted += 1;
    else existing.rejected += 1;
    existing.color = input.color;
    existing.updatedAt = input.now;
  } else {
    next.push({
      key,
      source: derived.source,
      pattern: derived.pattern,
      groupTitle: cleanTitle,
      color: input.color,
      accepted: input.accepted ? 1 : 0,
      rejected: input.accepted ? 0 : 1,
      updatedAt: input.now,
    });
  }
  if (next.length > MAX_AFFINITY_RECORDS) {
    next.sort((a, b) => b.updatedAt - a.updatedAt);
    return next.slice(0, MAX_AFFINITY_RECORDS);
  }
  return next;
}

export function computeRulePromotions(
  records: readonly AffinityRecord[],
  existingRules: readonly GroupingRule[],
  dismissedPromotionIds: ReadonlySet<string>,
): RulePromotionCandidate[] {
  const covered = new Set(
    existingRules.map(
      (r) => `${r.pattern.trim().toLowerCase()}|${r.groupTitle.trim().toLowerCase()}`,
    ),
  );
  const out: RulePromotionCandidate[] = [];
  for (const rec of records) {
    if (rec.accepted < 5) continue;
    const total = rec.accepted + rec.rejected;
    const ratio = (rec.accepted + 2) / (total + 4);
    if (ratio < 0.75) continue;
    const id = `promo:${rec.key}`;
    if (dismissedPromotionIds.has(id)) continue;
    if (covered.has(`${rec.pattern.toLowerCase()}|${rec.groupTitle.toLowerCase()}`)) continue;
    out.push({
      id,
      pattern: rec.pattern,
      groupTitle: rec.groupTitle,
      color: rec.color,
      accepted: rec.accepted,
      rejected: rec.rejected,
      ratio: Number(ratio.toFixed(2)),
    });
  }
  out.sort((a, b) => b.accepted - a.accepted || b.ratio - a.ratio || a.id.localeCompare(b.id));
  return out.slice(0, 10);
}
