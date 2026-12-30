import { evaluateUrlAgainstRules } from '../rules';
import type { SimulatedUrlDecision, WindowTreeSnapshot } from '../types';
import {
  buildCandidateFeatures,
  buildGroupProfiles,
  findBestFolder,
  indexAffinityByGroupTitle,
} from './profiles';
import {
  collectMatchReasons,
  selectBestCandidateGroup,
  type BestGroupMatch,
} from './scoring';
import { analyzeUrl, getTitleFeature } from './signals';
import type {
  CachedUrlFeature,
  GroupProfileIndex,
  SimulateUrlDecisionInput,
} from './types';

function createZeroSignals(): SimulatedUrlDecision['signals'] {
  return [
    { id: 'workspace', label: 'Structured Workspace', points: 0, max: 35 },
    { id: 'opener', label: 'Opener Lineage', points: 0, max: 25 },
    { id: 'domain', label: 'eTLD+1 Domain', points: 0, max: 15 },
    { id: 'lexical', label: 'Path / Title Lexical', points: 0, max: 15 },
    { id: 'affinity', label: 'Feedback Affinity', points: 0, max: 10 },
    { id: 'conflict', label: 'Conflicting Workspace', points: 0, max: 25 },
  ];
}

function buildAllSixSignals(match: NonNullable<BestGroupMatch['bestBreakdown']>): SimulatedUrlDecision['signals'] {
  return [
    { id: 'workspace', label: 'Structured Workspace', points: match.wsPts, max: 35 },
    { id: 'opener', label: 'Opener Lineage', points: match.openerPts, max: 25 },
    { id: 'domain', label: 'eTLD+1 Domain', points: match.domainPts, max: 15 },
    { id: 'lexical', label: 'Path / Title Lexical', points: match.lexPts, max: 15 },
    { id: 'affinity', label: 'Feedback Affinity', points: match.affinityPts, max: 10 },
    { id: 'conflict', label: 'Conflicting Workspace', points: match.conflictPts, max: 25 },
  ];
}

function buildNonReadyDecision(
  trimmed: string,
  status: 'excluded' | 'deferred-transit',
): SimulatedUrlDecision {
  const zeroSignals = createZeroSignals();
  if (status === 'excluded') {
    return {
      url: trimmed,
      verdict: 'excluded',
      score: 0,
      runnerUpScore: 0,
      margin: 0,
      reasons: ['Protected or invalid URL scheme'],
      signals: zeroSignals,
      note: 'Protected browser URLs are never grouped.',
    };
  }
  return {
    url: trimmed,
    verdict: 'deferred-transit',
    score: 0,
    runnerUpScore: 0,
    margin: 0,
    reasons: ['OAuth / SSO redirect host'],
    signals: zeroSignals,
    note: 'Held until navigation commits to its final destination URL.',
  };
}

function tryBuildRuleDecision(
  trimmed: string,
  win: WindowTreeSnapshot,
  compiledRules: SimulateUrlDecisionInput['compiledRules'],
): SimulatedUrlDecision | null {
  if (!compiledRules || compiledRules.length === 0) return null;
  const ruleEval = evaluateUrlAgainstRules(trimmed, compiledRules);
  if (ruleEval.kind !== 'match') return null;

  const rule = ruleEval.rule;
  const existing = win.groups.find(
    (g) => !g.shared && g.title.trim().toLowerCase() === rule.groupTitle.trim().toLowerCase(),
  );
  return {
    url: trimmed,
    verdict: 'rule-match',
    ...(existing ? { targetGroupNodeId: existing.nodeId } : {}),
    targetGroupTitle: existing ? existing.title || rule.groupTitle : rule.groupTitle,
    ...(rule.folderTitle ? { targetFolderTitle: rule.folderTitle } : {}),
    score: 95,
    runnerUpScore: 0,
    margin: 95,
    reasons: [`Rule match: ${rule.pattern}`],
    signals: [{ id: 'rule', label: 'Explicit Rule', points: 95, max: 95 }],
    note: `Matched active rule: ${rule.pattern}`,
  };
}

function resolveVerdict(
  settings: SimulateUrlDecisionInput['settings'],
  score: number,
  margin: number,
): SimulatedUrlDecision['verdict'] {
  if (settings.mode === 'manual') return 'no-action';
  if (score >= settings.autoThreshold && margin >= settings.minMargin) {
    return settings.mode === 'auto' ? 'auto-assign' : 'would-auto';
  }
  return score >= settings.suggestThreshold ? 'suggest' : 'no-action';
}

function buildMatchedDecision(
  trimmed: string,
  settings: SimulateUrlDecisionInput['settings'],
  indexed: GroupProfileIndex,
  match: BestGroupMatch,
  feat: CachedUrlFeature,
  candidateWs: string[],
  candidateTokens: string[],
  openerTabId: number | undefined,
  openerGroupIdx: number | undefined,
  note: string,
): SimulatedUrlDecision {
  const bestProfile = indexed.profiles[match.bestIdx]!;
  const bestBreakdown = match.bestBreakdown!;
  const margin = match.bestScore - match.runnerScore;
  const reasons = collectMatchReasons(
    bestBreakdown,
    bestBreakdown.domainPts > 0 ? feat.domain : null,
  );
  const openerFolder =
    openerGroupIdx === match.bestIdx && openerTabId !== undefined
      ? indexed.tabIdToFolder.get(openerTabId)
      : undefined;
  const folder = findBestFolder(bestProfile, candidateWs, candidateTokens, openerFolder);

  return {
    url: trimmed,
    verdict: resolveVerdict(settings, match.bestScore, margin),
    targetGroupNodeId: bestProfile.group.nodeId,
    targetGroupTitle: bestProfile.group.title || 'Untitled group',
    ...(folder ? { targetFolderTitle: folder.folderTitle } : {}),
    score: match.bestScore,
    runnerUpScore: match.runnerScore,
    margin,
    reasons: reasons.length > 0 ? reasons : ['Weak match below gate'],
    signals: buildAllSixSignals(bestBreakdown),
    note,
  };
}

export function simulateUrlDecision(input: SimulateUrlDecisionInput): SimulatedUrlDecision {
  const trimmed = input.url.trim();
  const domainExtractorTag = input.domainExtractorTag ?? 'default';
  const feat = analyzeUrl(trimmed, input.extractDomain, domainExtractorTag);
  if (feat.status !== 'ready') return buildNonReadyDecision(trimmed, feat.status);

  const ruleDecision = tryBuildRuleDecision(trimmed, input.window, input.compiledRules);
  if (ruleDecision) return ruleDecision;

  const indexed = buildGroupProfiles(input.window.groups, input.extractDomain, domainExtractorTag);
  const titleFeat = input.title ? getTitleFeature(input.title) : null;
  const { candidateWs, candidateTokens } = buildCandidateFeatures(feat, titleFeat);
  const openerGroupIdx =
    input.openerTabId !== undefined ? indexed.tabIdToGroupIdx.get(input.openerTabId) : undefined;
  const match = selectBestCandidateGroup(
    indexed.profiles,
    indexed.profiles.map((_, i) => i),
    feat,
    titleFeat,
    candidateWs,
    candidateTokens,
    openerGroupIdx,
    indexAffinityByGroupTitle(input.affinityRecords ?? []),
  );
  const note = `Gate: score >= ${input.settings.autoThreshold} and margin >= ${input.settings.minMargin}`;
  if (match.bestIdx === -1 || !match.bestBreakdown || match.bestScore <= 0) {
    return {
      url: trimmed,
      verdict: 'no-action',
      score: 0,
      runnerUpScore: 0,
      margin: 0,
      reasons: ['No matching workspace, domain, or opener signal'],
      signals: createZeroSignals(),
      note,
    };
  }
  return buildMatchedDecision(
    trimmed,
    input.settings,
    indexed,
    match,
    feat,
    candidateWs,
    candidateTokens,
    input.openerTabId,
    openerGroupIdx,
    note,
  );
}
