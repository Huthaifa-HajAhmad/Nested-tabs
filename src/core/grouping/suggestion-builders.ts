import { evaluateUrlAgainstRules, type CompiledGroupingRule } from '../rules';
import type { AssistedSuggestion, DecisionSignalContribution, TabNode } from '../types';
import type { GroupScoreBreakdown, RuleHostBuckets } from './scoring';
import type { CachedUrlFeature, GroupProfile } from './types';

function resolveRuleTargetFolder(
  existing: GroupProfile | undefined,
  rawFolderTitle: string | undefined,
): { targetFolderNodeId?: string; targetFolderTitle?: string } {
  const trimmed = rawFolderTitle?.trim() || undefined;
  if (!existing || !trimmed) {
    return trimmed ? { targetFolderTitle: trimmed } : {};
  }
  const matched = existing.folders.find(
    (f) => f.title.trim().toLowerCase() === trimmed.toLowerCase(),
  );
  if (matched) {
    return { targetFolderNodeId: matched.nodeId, targetFolderTitle: matched.title };
  }
  return { targetFolderTitle: trimmed };
}

function selectRulesForHost(
  hostname: string,
  compiledRules: CompiledGroupingRule[],
  buckets: RuleHostBuckets,
): CompiledGroupingRule[] | undefined {
  if (buckets.wildcardRules.length > 0) return compiledRules;
  return buckets.exactRuleHosts.get(hostname);
}

function buildRuleDismissKey(
  tabNodeId: string,
  normalizedUrlKey: string,
  existing: GroupProfile | undefined,
  targetTitle: string,
  rawFolderTitle: string | undefined,
): string {
  const folderSuffix = rawFolderTitle ? `|${rawFolderTitle.trim().toLowerCase()}` : '';
  const targetKey = existing
    ? `grp:${existing.group.nodeId}${folderSuffix}`
    : `new:${targetTitle.toLowerCase()}${folderSuffix}`;
  return `${tabNodeId}|${normalizedUrlKey}|${targetKey}`;
}

export function tryBuildRuleSuggestion(
  windowId: number,
  tab: TabNode,
  feat: CachedUrlFeature,
  compiledRules: CompiledGroupingRule[],
  buckets: RuleHostBuckets,
  groupByTitleLower: ReadonlyMap<string, GroupProfile>,
  dismissedKeys: ReadonlySet<string> | undefined,
): AssistedSuggestion | 'dismissed' | null {
  if (compiledRules.length === 0) return null;
  const maybeRules = selectRulesForHost(feat.hostname, compiledRules, buckets);
  const ruleEval = maybeRules ? evaluateUrlAgainstRules(tab.url, maybeRules) : null;
  if (!ruleEval || ruleEval.kind !== 'match') return null;

  const rule = ruleEval.rule;
  const targetTitle = rule.groupTitle.trim();
  const existing = groupByTitleLower.get(targetTitle.toLowerCase());
  const dismissKey = buildRuleDismissKey(
    tab.nodeId,
    feat.normalizedUrlKey,
    existing,
    targetTitle,
    rule.folderTitle,
  );
  if (dismissedKeys?.has(dismissKey)) return 'dismissed';

  return {
    id: `sug-${windowId}-${tab.nodeId}`,
    windowId,
    tabNodeId: tab.nodeId,
    tabId: tab.tabId,
    tabTitle: tab.title,
    tabUrl: tab.url,
    ...(existing ? { targetGroupNodeId: existing.group.nodeId } : {}),
    targetGroupTitle: existing ? existing.group.title || targetTitle : targetTitle,
    targetGroupColor: existing ? existing.group.color : rule.color,
    ...resolveRuleTargetFolder(existing, rule.folderTitle),
    score: 95,
    runnerUpScore: 0,
    margin: 95,
    band: 'rule-match',
    reasons: [`Rule match: ${rule.pattern}`],
    signals: [{ id: 'rule', label: 'Explicit Rule', points: 95, max: 95 }],
    dismissKey,
  };
}

export function buildActiveSignals(score: GroupScoreBreakdown): DecisionSignalContribution[] {
  const signals: DecisionSignalContribution[] = [];
  if (score.wsPts > 0 && score.wsKey) {
    signals.push({ id: 'workspace', label: 'Structured Workspace', points: score.wsPts, max: 35 });
  }
  if (score.openerPts > 0) {
    signals.push({ id: 'opener', label: 'Opener Lineage', points: score.openerPts, max: 25 });
  }
  if (score.domainPts > 0) {
    signals.push({ id: 'domain', label: 'eTLD+1 Domain', points: score.domainPts, max: 15 });
  }
  if (score.lexPts > 0) {
    signals.push({ id: 'lexical', label: 'Path / Title Lexical', points: score.lexPts, max: 15 });
  }
  if (score.affinityPts !== 0) {
    signals.push({
      id: 'affinity',
      label: 'Feedback Affinity',
      points: score.affinityPts,
      max: 10,
    });
  }
  if (score.conflictPts < 0) {
    signals.push({
      id: 'conflict',
      label: 'Conflicting Workspace',
      points: score.conflictPts,
      max: 25,
    });
  }
  return signals;
}
