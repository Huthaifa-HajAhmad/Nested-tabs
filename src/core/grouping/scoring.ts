import type { CompiledGroupingRule } from '../rules';
import type { AffinityRecord } from '../types';
import { matchAffinityPointsForGroup } from './affinity';
import { analyzeUrl } from './signals';
import type {
  CachedTitleFeature,
  CachedUrlFeature,
  GroupProfile,
  RegistrableDomainExtractor,
  TabRuntimeHint,
} from './types';
import { formatWorkspaceReason } from './url-classes';

export interface GroupScoreBreakdown {
  net: number;
  wsPts: number;
  wsKey: string | undefined;
  openerPts: number;
  domainPts: number;
  lexPts: number;
  affinityPts: number;
  conflictPts: number;
}

export interface RuleHostBuckets {
  exactRuleHosts: Map<string, CompiledGroupingRule[]>;
  wildcardRules: CompiledGroupingRule[];
}

export function bucketCompiledRules(compiledRules: CompiledGroupingRule[]): RuleHostBuckets {
  const exactRuleHosts = new Map<string, CompiledGroupingRule[]>();
  const wildcardRules: CompiledGroupingRule[] = [];
  for (let i = 0; i < compiledRules.length; i++) {
    const cr = compiledRules[i]!;
    if (cr.subdomainWildcard) {
      wildcardRules.push(cr);
      continue;
    }
    let arr = exactRuleHosts.get(cr.host);
    if (!arr) {
      arr = [cr];
      exactRuleHosts.set(cr.host, arr);
    } else {
      arr.push(cr);
    }
  }
  return { exactRuleHosts, wildcardRules };
}

export function isTabDeferredByRuntime(
  tabUrl: string,
  runtime: TabRuntimeHint | undefined,
  extractDomain: RegistrableDomainExtractor,
  domainExtractorTag: string,
): boolean {
  if (runtime?.status !== 'loading' || !runtime.pendingUrl) return false;
  const pendingTrimmed = runtime.pendingUrl.trim();
  if (pendingTrimmed && pendingTrimmed !== tabUrl.trim()) return true;
  const pendingFeat = analyzeUrl(pendingTrimmed, extractDomain, domainExtractorTag);
  return pendingFeat.status === 'deferred-transit';
}

function findMatchingWorkspaceKey(
  profile: GroupProfile,
  candidateWs: string[],
): string | undefined {
  for (const wk of candidateWs) {
    if (profile.workspaceKeys.has(wk)) return wk;
  }
  return undefined;
}

function computeWorkspaceConflict(
  profile: GroupProfile,
  feat: CachedUrlFeature,
  titleFeat: CachedTitleFeature | null,
  matchedWs: string | undefined,
): number {
  if (matchedWs) return 0;
  for (let i = 0; i < feat.workspaceKinds.length; i++) {
    if (profile.workspaceKinds.has(feat.workspaceKinds[i]!)) return -25;
  }
  if (titleFeat && titleFeat.ticketKeys.length > 0 && profile.workspaceKinds.has('ticket')) {
    return -25;
  }
  return 0;
}

function computeLexicalPoints(
  profileTokens: ReadonlySet<string>,
  candidateTokens: string[],
): number {
  let overlap = 0;
  for (let i = 0; i < candidateTokens.length; i++) {
    if (profileTokens.has(candidateTokens[i]!)) overlap += 1;
  }
  return overlap > 0 ? Math.min(15, overlap * 5) : 0;
}

function clampScore(raw: number): number {
  if (raw < 0) return 0;
  return raw > 100 ? 100 : raw;
}

function scoreCandidateGroup(
  profile: GroupProfile,
  feat: CachedUrlFeature,
  titleFeat: CachedTitleFeature | null,
  candidateWs: string[],
  candidateTokens: string[],
  openerGroupIdx: number | undefined,
  affinityByGroupTitle: ReadonlyMap<string, AffinityRecord[]>,
): GroupScoreBreakdown {
  const matchedWs = findMatchingWorkspaceKey(profile, candidateWs);
  const wsPts = matchedWs ? 35 : 0;
  const openerPts = openerGroupIdx === profile.index ? 25 : 0;
  const domainMatch =
    matchedWs !== undefined ||
    (feat.domain !== null && !feat.isMultiPurposeDomain && profile.domains.has(feat.domain));
  const domainPts = domainMatch ? 15 : 0;
  const lexPts = computeLexicalPoints(profile.tokens, candidateTokens);
  const affinityPts = matchAffinityPointsForGroup(
    affinityByGroupTitle.get(profile.group.title.trim().toLowerCase()),
    feat,
    candidateWs,
  );
  const conflictPts = computeWorkspaceConflict(profile, feat, titleFeat, matchedWs);
  const net = clampScore(wsPts + openerPts + domainPts + lexPts + affinityPts + conflictPts);
  return { net, wsPts, wsKey: matchedWs, openerPts, domainPts, lexPts, affinityPts, conflictPts };
}

export interface BestGroupMatch {
  bestIdx: number;
  bestScore: number;
  runnerScore: number;
  bestBreakdown: GroupScoreBreakdown | null;
}

export function selectBestCandidateGroup(
  profiles: GroupProfile[],
  candidateIndices: Iterable<number>,
  feat: CachedUrlFeature,
  titleFeat: CachedTitleFeature | null,
  candidateWs: string[],
  candidateTokens: string[],
  openerGroupIdx: number | undefined,
  affinityByGroupTitle: ReadonlyMap<string, AffinityRecord[]>,
): BestGroupMatch {
  let bestIdx = -1;
  let bestScore = -1;
  let runnerScore = 0;
  let bestBreakdown: GroupScoreBreakdown | null = null;
  for (const gIdx of candidateIndices) {
    const breakdown = scoreCandidateGroup(
      profiles[gIdx]!,
      feat,
      titleFeat,
      candidateWs,
      candidateTokens,
      openerGroupIdx,
      affinityByGroupTitle,
    );
    if (breakdown.net > bestScore || (breakdown.net === bestScore && gIdx < bestIdx)) {
      if (bestScore > 0) runnerScore = bestScore;
      bestScore = breakdown.net;
      bestIdx = gIdx;
      bestBreakdown = breakdown;
    } else if (breakdown.net > runnerScore) {
      runnerScore = breakdown.net;
    }
  }
  return { bestIdx, bestScore, runnerScore, bestBreakdown };
}

export function collectMatchReasons(
  score: GroupScoreBreakdown,
  domain: string | null,
): string[] {
  const reasons: string[] = [];
  if (score.wsPts > 0 && score.wsKey) reasons.push(formatWorkspaceReason(score.wsKey));
  if (score.openerPts > 0) reasons.push('Opened from tab in group');
  if (score.domainPts > 0 && domain) reasons.push(`Domain ${domain}`);
  if (score.lexPts > 0) reasons.push('Title/path keyword match');
  if (score.affinityPts !== 0) {
    reasons.push(score.affinityPts > 0 ? 'Positive user affinity' : 'Prior user rejections');
  }
  return reasons;
}
