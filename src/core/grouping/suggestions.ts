import { hasSplitViewTab } from '../dnd';
import type { CompiledGroupingRule } from '../rules';
import type { AffinityRecord, AssistedSuggestion, TabNode } from '../types';
import {
  buildCandidateFeatures,
  buildGroupProfiles,
  findBestFolder,
  indexAffinityByGroupTitle,
} from './profiles';
import {
  bucketCompiledRules,
  collectMatchReasons,
  isTabDeferredByRuntime,
  selectBestCandidateGroup,
  type RuleHostBuckets,
} from './scoring';
import { analyzeUrl, getTitleFeature } from './signals';
import { buildActiveSignals, tryBuildRuleSuggestion } from './suggestion-builders';
import {
  MAX_WINDOW_SUGGESTIONS,
  type CachedUrlFeature,
  type EvaluateWindowSuggestionsInput,
  type GroupProfile,
  type GroupProfileIndex,
} from './types';

function addGroupIndices(
  touched: Set<number>,
  list: number[] | undefined,
  maxListLen = Infinity,
): void {
  if (!list || list.length > maxListLen) return;
  for (let i = 0; i < list.length; i++) touched.add(list[i]!);
}

function gatherCandidateGroupIndices(
  indexed: GroupProfileIndex,
  feat: CachedUrlFeature,
  candidateWs: string[],
  candidateTokens: string[],
  openerGroupIdx: number | undefined,
  touched: Set<number>,
): void {
  // Use inverted indices to keep 500-tab scoring O(1) per ungrouped tab.
  touched.clear();
  if (openerGroupIdx !== undefined) touched.add(openerGroupIdx);
  for (const wk of candidateWs) addGroupIndices(touched, indexed.wsToGroupIndices.get(wk));
  if (feat.domain && !feat.isMultiPurposeDomain) {
    addGroupIndices(touched, indexed.domainToGroupIndices.get(feat.domain));
  }
  for (let i = 0; i < candidateTokens.length && i < 8; i++) {
    addGroupIndices(touched, indexed.tokenToGroupIndices.get(candidateTokens[i]!), 6);
  }
}

interface SuggestionContext {
  windowId: number;
  settings: EvaluateWindowSuggestionsInput['settings'];
  compiledRules: CompiledGroupingRule[];
  buckets: RuleHostBuckets;
  extractDomain: EvaluateWindowSuggestionsInput['extractDomain'];
  domainExtractorTag: string;
  indexed: GroupProfileIndex;
  groupByTitleLower: ReadonlyMap<string, GroupProfile>;
  openerByTabId: ReadonlyMap<number, number> | undefined;
  tabRuntimeById: EvaluateWindowSuggestionsInput['tabRuntimeById'];
  dismissedKeys: ReadonlySet<string> | undefined;
  affinityByGroupTitle: ReadonlyMap<string, AffinityRecord[]>;
  lockedTabNodeIds: ReadonlySet<string> | undefined;
  touched: Set<number>;
}

function buildScoredSuggestionRecord(
  ctx: SuggestionContext,
  tab: TabNode,
  feat: CachedUrlFeature,
  bestProfile: GroupProfile,
  bestScore: number,
  runnerScore: number,
  bestBreakdown: NonNullable<ReturnType<typeof selectBestCandidateGroup>['bestBreakdown']>,
  dismissKey: string,
  folder: { folderNodeId: string; folderTitle: string } | undefined,
): AssistedSuggestion {
  const margin = bestScore - runnerScore;
  const band =
    bestScore >= ctx.settings.autoThreshold && margin >= ctx.settings.minMargin
      ? 'would-auto'
      : 'suggest';
  return {
    id: `sug-${ctx.windowId}-${tab.nodeId}`,
    windowId: ctx.windowId,
    tabNodeId: tab.nodeId,
    tabId: tab.tabId,
    tabTitle: tab.title,
    tabUrl: tab.url,
    targetGroupNodeId: bestProfile.group.nodeId,
    targetGroupTitle: bestProfile.group.title || 'Untitled group',
    targetGroupColor: bestProfile.group.color,
    ...(folder
      ? { targetFolderNodeId: folder.folderNodeId, targetFolderTitle: folder.folderTitle }
      : {}),
    score: bestScore,
    runnerUpScore: runnerScore,
    margin,
    band,
    reasons: collectMatchReasons(bestBreakdown, bestBreakdown.domainPts > 0 ? feat.domain : null),
    signals: buildActiveSignals(bestBreakdown),
    dismissKey,
  };
}

function formatScoredSuggestion(
  ctx: SuggestionContext,
  tab: TabNode,
  feat: CachedUrlFeature,
  candidateWs: string[],
  candidateTokens: string[],
  openerTabId: number | undefined,
  openerGroupIdx: number | undefined,
): AssistedSuggestion | null {
  const { bestIdx, bestScore, runnerScore, bestBreakdown } = selectBestCandidateGroup(
    ctx.indexed.profiles,
    ctx.touched,
    feat,
    tab.title ? getTitleFeature(tab.title) : null,
    candidateWs,
    candidateTokens,
    openerGroupIdx,
    ctx.affinityByGroupTitle,
  );
  if (bestIdx === -1 || !bestBreakdown || bestScore < ctx.settings.suggestThreshold) return null;

  const bestProfile = ctx.indexed.profiles[bestIdx]!;
  const dismissKey = `${tab.nodeId}|${feat.normalizedUrlKey}|grp:${bestProfile.group.nodeId}`;
  if (ctx.dismissedKeys?.has(dismissKey)) return null;

  const openerFolder =
    openerGroupIdx === bestIdx && openerTabId !== undefined
      ? ctx.indexed.tabIdToFolder.get(openerTabId)
      : undefined;
  const folder = findBestFolder(bestProfile, candidateWs, candidateTokens, openerFolder);
  return buildScoredSuggestionRecord(
    ctx,
    tab,
    feat,
    bestProfile,
    bestScore,
    runnerScore,
    bestBreakdown,
    dismissKey,
    folder,
  );
}

function evaluateHeuristicTab(
  tab: TabNode,
  feat: CachedUrlFeature,
  ctx: SuggestionContext,
): AssistedSuggestion | null {
  if (ctx.indexed.profiles.length === 0) return null;
  const titleFeat = tab.title ? getTitleFeature(tab.title) : null;
  const { candidateWs, candidateTokens } = buildCandidateFeatures(feat, titleFeat);
  const openerTabId = ctx.openerByTabId?.get(tab.tabId);
  const openerGroupIdx =
    openerTabId !== undefined ? ctx.indexed.tabIdToGroupIdx.get(openerTabId) : undefined;
  gatherCandidateGroupIndices(ctx.indexed, feat, candidateWs, candidateTokens, openerGroupIdx, ctx.touched);
  if (ctx.touched.size === 0) return null;
  return formatScoredSuggestion(ctx, tab, feat, candidateWs, candidateTokens, openerTabId, openerGroupIdx);
}

function evaluateSingleTab(tab: TabNode, ctx: SuggestionContext): AssistedSuggestion | null {
  if (ctx.lockedTabNodeIds?.has(tab.nodeId) || hasSplitViewTab(tab)) return null;
  const runtime = ctx.tabRuntimeById?.get(tab.tabId);
  if (isTabDeferredByRuntime(tab.url, runtime, ctx.extractDomain, ctx.domainExtractorTag)) {
    return null;
  }
  const feat = analyzeUrl(tab.url, ctx.extractDomain, ctx.domainExtractorTag);
  if (feat.status !== 'ready') return null;

  // Explicit compiled rule matches take precedence over heuristic scoring.
  const ruleHit = tryBuildRuleSuggestion(
    ctx.windowId,
    tab,
    feat,
    ctx.compiledRules,
    ctx.buckets,
    ctx.groupByTitleLower,
    ctx.dismissedKeys,
  );
  if (ruleHit !== null) return ruleHit === 'dismissed' ? null : ruleHit;
  return evaluateHeuristicTab(tab, feat, ctx);
}

function compareSuggestions(a: AssistedSuggestion, b: AssistedSuggestion): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.margin !== b.margin) return b.margin - a.margin;
  return a.tabNodeId.localeCompare(b.tabNodeId);
}

function buildSuggestionContext(input: EvaluateWindowSuggestionsInput): SuggestionContext {
  const domainExtractorTag = input.domainExtractorTag ?? 'default';
  const compiledRules = input.compiledRules ?? [];
  const indexed = buildGroupProfiles(input.window.groups, input.extractDomain, domainExtractorTag);
  const groupByTitleLower = new Map<string, GroupProfile>();
  for (const p of indexed.profiles) {
    const key = p.group.title.trim().toLowerCase();
    if (key && !groupByTitleLower.has(key)) groupByTitleLower.set(key, p);
  }
  return {
    windowId: input.window.windowId,
    settings: input.settings,
    compiledRules,
    buckets: bucketCompiledRules(compiledRules),
    extractDomain: input.extractDomain,
    domainExtractorTag,
    indexed,
    groupByTitleLower,
    openerByTabId: input.openerByTabId,
    tabRuntimeById: input.tabRuntimeById,
    dismissedKeys: input.dismissedKeys,
    affinityByGroupTitle: indexAffinityByGroupTitle(input.affinityRecords ?? []),
    lockedTabNodeIds: input.lockedTabNodeIds,
    touched: new Set<number>(),
  };
}

export function evaluateWindowSuggestions(
  input: EvaluateWindowSuggestionsInput,
): AssistedSuggestion[] {
  if (input.settings.mode === 'manual') return [];
  const ctx = buildSuggestionContext(input);
  const results: AssistedSuggestion[] = [];
  for (const node of input.window.ungrouped) {
    if (node.kind !== 'tab') continue;
    const sug = evaluateSingleTab(node, ctx);
    if (sug) results.push(sug);
  }
  results.sort(compareSuggestions);
  return results.length > MAX_WINDOW_SUGGESTIONS
    ? results.slice(0, MAX_WINDOW_SUGGESTIONS)
    : results;
}
