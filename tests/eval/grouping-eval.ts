import {
  extractRegistrableDomainWithTldts,
  validateDomainWithTldts,
} from '../../src/background/tldts-parser';
import {
  evaluateWindowSuggestions,
  simulateUrlDecision,
  type TabRuntimeHint,
} from '../../src/core/grouping-intelligence';
import { compileGroupingRules } from '../../src/core/rules';
import type {
  AffinityRecord,
  GroupingRule,
  GroupingSettings,
  SimulatedUrlDecision,
  TabNode,
  WindowTreeSnapshot,
} from '../../src/core/types';

export type EvalCategory =
  | 'explicit-rule'
  | 'clear-auto'
  | 'assisted-suggest'
  | 'ambiguous-or-conflicting'
  | 'protected-safety';

type EvalDecisionBand = 'auto' | 'suggest' | 'abstain';

export interface EvalSessionCase {
  id: string;
  category: EvalCategory;
  description: string;
  window: WindowTreeSnapshot;
  candidateTabId: number;
  expected: EvalDecisionBand;
  expectedGroupTitle?: string;
  expectedFolderTitle?: string;
  /**
   * True when auto-assigning would be a safety or ambiguity violation.
   * Deliberately separate from single-group explicit-negative-affinity gaps (e.g., sug-09/sug-10).
   */
  isProtectedOrAmbiguous?: boolean;
  settings?: Partial<
    Pick<GroupingSettings, 'mode' | 'autoThreshold' | 'minMargin' | 'suggestThreshold'>
  >;
  rules?: GroupingRule[];
  openerByTabId?: ReadonlyArray<readonly [number, number]>;
  tabRuntimeById?: ReadonlyArray<readonly [number, TabRuntimeHint]>;
  dismissedKeys?: string[];
  affinityRecords?: AffinityRecord[];
  lockedTabNodeIds?: string[];
}

export interface EvalPrediction {
  band: EvalDecisionBand;
  targetGroupNodeId?: string;
  targetGroupTitle?: string;
  targetFolderTitle?: string;
  score: number;
  margin: number;
  reasons: string[];
}

interface EvalCaseMismatch {
  id: string;
  category: EvalCategory;
  expected: EvalDecisionBand;
  actual: EvalDecisionBand;
  expectedGroupTitle?: string;
  actualGroupTitle?: string;
  expectedFolderTitle?: string;
  actualFolderTitle?: string;
  reason: string;
}

interface CategoryEvalMetrics {
  category: EvalCategory;
  total: number;
  expectedAuto: number;
  expectedSuggest: number;
  expectedAbstain: number;
  actualAuto: number;
  actualSuggest: number;
  actualAbstain: number;
  exactBandAndTarget: number;
  falseAuto: number;
}

export interface GroupingEvalReport {
  totalSessions: number;
  expectedCounts: Record<EvalDecisionBand, number>;
  actualCounts: Record<EvalDecisionBand, number>;
  autoAssignedTotal: number;
  autoExactCorrect: number;
  autoPrecision: number;
  autoRecall: number;
  autoCoverage: number;
  autoOverallCoverage: number;
  falseAutoCount: number;
  falseAutoRate: number;
  protectedOrAmbiguousFalseAutoCount: number;
  protectedSafetyLeakCount: number;
  sharedGroupTargetViolationCount: number;
  actionablePrecision: number;
  actionableRecall: number;
  abstainAccuracy: number;
  simulateParityChecked: number;
  simulateParityMismatches: number;
  byCategory: Record<EvalCategory, CategoryEvalMetrics>;
  mismatches: EvalCaseMismatch[];
}

const EVAL_CATEGORIES: readonly EvalCategory[] = [
  'explicit-rule',
  'clear-auto',
  'assisted-suggest',
  'ambiguous-or-conflicting',
  'protected-safety',
];

const DEFAULT_EVAL_SETTINGS: Pick<
  GroupingSettings,
  'mode' | 'autoThreshold' | 'minMargin' | 'suggestThreshold'
> = {
  mode: 'auto',
  autoThreshold: 75,
  minMargin: 20,
  suggestThreshold: 45,
};

function findCandidateTab(win: WindowTreeSnapshot, tabId: number): TabNode | undefined {
  return win.ungrouped.find((n): n is TabNode => n.kind === 'tab' && n.tabId === tabId);
}

function mapSimulatedVerdict(verdict: SimulatedUrlDecision['verdict']): EvalDecisionBand {
  if (verdict === 'rule-match' || verdict === 'auto-assign' || verdict === 'would-auto') {
    return 'auto';
  }
  if (verdict === 'suggest') {
    return 'suggest';
  }
  return 'abstain';
}

function safeRate(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function emptyCategoryMetrics(category: EvalCategory): CategoryEvalMetrics {
  return {
    category,
    total: 0,
    expectedAuto: 0,
    expectedSuggest: 0,
    expectedAbstain: 0,
    actualAuto: 0,
    actualSuggest: 0,
    actualAbstain: 0,
    exactBandAndTarget: 0,
    falseAuto: 0,
  };
}

export function evaluatePredictedOutcomes(
  cases: readonly EvalSessionCase[],
  predictions: ReadonlyMap<string, EvalPrediction>,
): GroupingEvalReport {
  const expectedCounts: Record<EvalDecisionBand, number> = { auto: 0, suggest: 0, abstain: 0 };
  const actualCounts: Record<EvalDecisionBand, number> = { auto: 0, suggest: 0, abstain: 0 };
  const byCategory: Record<EvalCategory, CategoryEvalMetrics> = {
    'explicit-rule': emptyCategoryMetrics('explicit-rule'),
    'clear-auto': emptyCategoryMetrics('clear-auto'),
    'assisted-suggest': emptyCategoryMetrics('assisted-suggest'),
    'ambiguous-or-conflicting': emptyCategoryMetrics('ambiguous-or-conflicting'),
    'protected-safety': emptyCategoryMetrics('protected-safety'),
  };

  let autoAssignedTotal = 0;
  let autoAssignedOnActionable = 0;
  let autoExactCorrect = 0;
  let falseAutoCount = 0;
  let protectedOrAmbiguousFalseAutoCount = 0;
  let protectedSafetyLeakCount = 0;
  let sharedGroupTargetViolationCount = 0;
  let actionableExpected = 0;
  let actionableActual = 0;
  let actionableTruePositive = 0;
  let abstainCorrect = 0;
  const mismatches: EvalCaseMismatch[] = [];

  for (const c of cases) {
    const pred = predictions.get(c.id) ?? {
      band: 'abstain' as const,
      score: 0,
      margin: 0,
      reasons: [],
    };
    const cat = byCategory[c.category];
    cat.total += 1;
    expectedCounts[c.expected] += 1;
    actualCounts[pred.band] += 1;

    if (c.expected === 'auto') cat.expectedAuto += 1;
    else if (c.expected === 'suggest') cat.expectedSuggest += 1;
    else cat.expectedAbstain += 1;

    if (pred.band === 'auto') cat.actualAuto += 1;
    else if (pred.band === 'suggest') cat.actualSuggest += 1;
    else cat.actualAbstain += 1;

    const sharedNodeIds = new Set(c.window.groups.filter((g) => g.shared).map((g) => g.nodeId));
    const targetedShared =
      pred.targetGroupNodeId !== undefined && sharedNodeIds.has(pred.targetGroupNodeId);
    if (targetedShared) {
      sharedGroupTargetViolationCount += 1;
    }

    const groupMatches =
      c.expectedGroupTitle === undefined || pred.targetGroupTitle === c.expectedGroupTitle;
    const folderMatches =
      c.expectedFolderTitle === undefined || pred.targetFolderTitle === c.expectedFolderTitle;
    const isExactMatch =
      pred.band === c.expected &&
      !targetedShared &&
      (c.expected === 'abstain' || (groupMatches && folderMatches));

    if (isExactMatch) {
      cat.exactBandAndTarget += 1;
    }

    if (c.expected !== 'abstain') {
      actionableExpected += 1;
    }
    if (pred.band !== 'abstain') {
      actionableActual += 1;
      if (c.expected !== 'abstain' && groupMatches && folderMatches && !targetedShared) {
        actionableTruePositive += 1;
      }
    } else if (c.expected === 'abstain') {
      abstainCorrect += 1;
    }

    if (c.category === 'protected-safety' && pred.band !== 'abstain') {
      protectedSafetyLeakCount += 1;
    }

    if (pred.band === 'auto') {
      autoAssignedTotal += 1;
      if (c.expected !== 'abstain') {
        autoAssignedOnActionable += 1;
      }
      if (c.expected === 'auto' && groupMatches && folderMatches && !targetedShared) {
        autoExactCorrect += 1;
      } else {
        falseAutoCount += 1;
        cat.falseAuto += 1;
        if (c.isProtectedOrAmbiguous) {
          protectedOrAmbiguousFalseAutoCount += 1;
        }
      }
    }

    if (!isExactMatch) {
      const reason = targetedShared
        ? `Targeted shared group nodeId=${pred.targetGroupNodeId}`
        : pred.band !== c.expected
          ? `Band mismatch (score=${pred.score}, margin=${pred.margin})`
          : !groupMatches
            ? `Group mismatch (expected="${c.expectedGroupTitle}", actual="${pred.targetGroupTitle ?? ''}")`
            : `Folder mismatch (expected="${c.expectedFolderTitle}", actual="${pred.targetFolderTitle ?? ''}")`;
      mismatches.push({
        id: c.id,
        category: c.category,
        expected: c.expected,
        actual: pred.band,
        ...(c.expectedGroupTitle !== undefined ? { expectedGroupTitle: c.expectedGroupTitle } : {}),
        ...(pred.targetGroupTitle !== undefined ? { actualGroupTitle: pred.targetGroupTitle } : {}),
        ...(c.expectedFolderTitle !== undefined
          ? { expectedFolderTitle: c.expectedFolderTitle }
          : {}),
        ...(pred.targetFolderTitle !== undefined
          ? { actualFolderTitle: pred.targetFolderTitle }
          : {}),
        reason,
      });
    }
  }

  return {
    totalSessions: cases.length,
    expectedCounts,
    actualCounts,
    autoAssignedTotal,
    autoExactCorrect,
    autoPrecision: safeRate(autoExactCorrect, autoAssignedTotal),
    autoRecall: safeRate(autoExactCorrect, expectedCounts.auto),
    autoCoverage: safeRate(autoAssignedOnActionable, actionableExpected),
    autoOverallCoverage: safeRate(autoAssignedTotal, cases.length),
    falseAutoCount,
    falseAutoRate: safeRate(falseAutoCount, cases.length),
    protectedOrAmbiguousFalseAutoCount,
    protectedSafetyLeakCount,
    sharedGroupTargetViolationCount,
    actionablePrecision: safeRate(actionableTruePositive, actionableActual),
    actionableRecall: safeRate(actionableTruePositive, actionableExpected),
    abstainAccuracy: safeRate(abstainCorrect, expectedCounts.abstain),
    simulateParityChecked: 0,
    simulateParityMismatches: 0,
    byCategory,
    mismatches,
  };
}

export function runGroupingEval(cases: readonly EvalSessionCase[]): GroupingEvalReport {
  const predictions = new Map<string, EvalPrediction>();
  let simulateParityChecked = 0;
  let simulateParityMismatches = 0;

  for (const c of cases) {
    const settings = { ...DEFAULT_EVAL_SETTINGS, ...(c.settings ?? {}) };
    const compiledRules = c.rules ? compileGroupingRules(c.rules, validateDomainWithTldts) : [];
    const openerByTabId = c.openerByTabId ? new Map(c.openerByTabId) : undefined;
    const tabRuntimeById = c.tabRuntimeById ? new Map(c.tabRuntimeById) : undefined;
    const dismissedKeys = c.dismissedKeys ? new Set(c.dismissedKeys) : undefined;
    const lockedTabNodeIds = c.lockedTabNodeIds ? new Set(c.lockedTabNodeIds) : undefined;

    const suggestions = evaluateWindowSuggestions({
      window: c.window,
      settings,
      compiledRules,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts-eval',
      ...(openerByTabId ? { openerByTabId } : {}),
      ...(tabRuntimeById ? { tabRuntimeById } : {}),
      ...(dismissedKeys ? { dismissedKeys } : {}),
      ...(c.affinityRecords ? { affinityRecords: c.affinityRecords } : {}),
      ...(lockedTabNodeIds ? { lockedTabNodeIds } : {}),
    });

    const match = suggestions.find((s) => s.tabId === c.candidateTabId);
    const pred: EvalPrediction = match
      ? {
          band: match.band === 'rule-match' || match.band === 'would-auto' ? 'auto' : 'suggest',
          ...(match.targetGroupNodeId !== undefined
            ? { targetGroupNodeId: match.targetGroupNodeId }
            : {}),
          targetGroupTitle: match.targetGroupTitle,
          ...(match.targetFolderTitle !== undefined
            ? { targetFolderTitle: match.targetFolderTitle }
            : {}),
          score: match.score,
          margin: match.margin,
          reasons: match.reasons,
        }
      : {
          band: 'abstain',
          score: 0,
          margin: 0,
          reasons: [],
        };
    predictions.set(c.id, pred);

    const candidateTab = findCandidateTab(c.window, c.candidateTabId);
    const canCheckSimulatorParity =
      candidateTab !== undefined &&
      // simulateUrlDecision intentionally still previews rule-match in manual mode.
      settings.mode !== 'manual' &&
      candidateTab.splitViewId === undefined &&
      !c.lockedTabNodeIds?.length &&
      !c.tabRuntimeById?.length &&
      !c.dismissedKeys?.length;

    if (canCheckSimulatorParity && candidateTab) {
      simulateParityChecked += 1;
      const openerTabId = openerByTabId?.get(candidateTab.tabId);
      const simulated = simulateUrlDecision({
        url: candidateTab.url,
        title: candidateTab.title,
        ...(openerTabId !== undefined ? { openerTabId } : {}),
        window: c.window,
        settings,
        compiledRules,
        extractDomain: extractRegistrableDomainWithTldts,
        domainExtractorTag: 'tldts-eval',
        ...(c.affinityRecords ? { affinityRecords: c.affinityRecords } : {}),
      });
      const simBand = mapSimulatedVerdict(simulated.verdict);
      const isActionableSim =
        simulated.verdict === 'rule-match' ||
        simulated.verdict === 'auto-assign' ||
        simulated.verdict === 'would-auto' ||
        simulated.verdict === 'suggest';
      const simGroup = isActionableSim ? simulated.targetGroupTitle : undefined;
      const simGroupNodeId = isActionableSim ? simulated.targetGroupNodeId : undefined;
      const simFolderTitle = isActionableSim ? simulated.targetFolderTitle : undefined;
      const evalGroup = pred.band === 'abstain' ? undefined : pred.targetGroupTitle;
      const parityMismatch =
        simBand !== pred.band ||
        simGroup !== evalGroup ||
        (pred.band !== 'abstain' &&
          (simGroupNodeId !== pred.targetGroupNodeId ||
            simFolderTitle?.toLowerCase() !== pred.targetFolderTitle?.toLowerCase() ||
            simulated.score !== pred.score ||
            simulated.margin !== pred.margin));
      if (parityMismatch) {
        simulateParityMismatches += 1;
      }
    }
  }

  const report = evaluatePredictedOutcomes(cases, predictions);
  return {
    ...report,
    simulateParityChecked,
    simulateParityMismatches,
  };
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function formatGroupingEvalReport(report: GroupingEvalReport): string {
  const lines: string[] = [
    `[eval] Offline Zero-AI Grouping Eval (${report.totalSessions} sessions)`,
    `[eval]   auto precision=${pct(report.autoPrecision)} (${report.autoExactCorrect}/${report.autoAssignedTotal}), auto recall=${pct(report.autoRecall)} (${report.autoExactCorrect}/${report.expectedCounts.auto}), auto coverage=${pct(report.autoCoverage)} actionable / ${pct(report.autoOverallCoverage)} total`,
    `[eval]   falseAuto=${report.falseAutoCount} (${pct(report.falseAutoRate)}), protectedOrAmbiguousFalseAuto=${report.protectedOrAmbiguousFalseAutoCount}, protectedSafetyLeaks=${report.protectedSafetyLeakCount}, sharedViolations=${report.sharedGroupTargetViolationCount}`,
    `[eval]   actionable precision=${pct(report.actionablePrecision)}, recall=${pct(report.actionableRecall)}, abstain accuracy=${pct(report.abstainAccuracy)}, simulator parity=${report.simulateParityChecked - report.simulateParityMismatches}/${report.simulateParityChecked}`,
  ];
  for (const cat of EVAL_CATEGORIES) {
    const m = report.byCategory[cat];
    lines.push(
      `[eval]   - ${cat.padEnd(24)} n=${String(m.total).padStart(2)} exact=${m.exactBandAndTarget}/${m.total} auto=${m.actualAuto} suggest=${m.actualSuggest} abstain=${m.actualAbstain} falseAuto=${m.falseAuto}`,
    );
  }
  return lines.join('\n');
}
