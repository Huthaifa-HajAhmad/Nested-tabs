import { describe, expect, it } from 'vitest';
import type { TreeNode } from '../../src/core/types';
import { GROUPING_EVAL_CORPUS } from './grouping-corpus';
import {
  evaluatePredictedOutcomes,
  formatGroupingEvalReport,
  runGroupingEval,
  type EvalCategory,
  type EvalPrediction,
} from './grouping-eval';

describe('Offline Zero-AI Grouping Eval harness', () => {
  it('flags false auto-assignments, protected leaks, shared-group targeting, wrong destinations, and always-abstain collapses', () => {
    const miniCorpus = [
      GROUPING_EVAL_CORPUS.find((c) => c.category === 'clear-auto')!,
      GROUPING_EVAL_CORPUS.find(
        (c) => c.category === 'assisted-suggest' && c.isProtectedOrAmbiguous,
      )!,
      GROUPING_EVAL_CORPUS.find(
        (c) => c.category === 'protected-safety' && c.window.groups.some((g) => g.shared),
      )!,
      GROUPING_EVAL_CORPUS.find((c) => c.category === 'ambiguous-or-conflicting')!,
    ];
    const sharedGroupNodeId = miniCorpus[2]!.window.groups.find((g) => g.shared)!.nodeId;

    const badPredictions = new Map<string, EvalPrediction>([
      [
        miniCorpus[0]!.id,
        {
          band: 'auto',
          targetGroupTitle: 'Wrong Group',
          score: 90,
          margin: 40,
          reasons: [],
        },
      ],
      [
        miniCorpus[1]!.id,
        {
          band: 'auto',
          targetGroupTitle: miniCorpus[1]!.expectedGroupTitle ?? 'Group',
          score: 80,
          margin: 25,
          reasons: [],
        },
      ],
      [
        miniCorpus[2]!.id,
        {
          band: 'auto',
          targetGroupNodeId: sharedGroupNodeId,
          targetGroupTitle: 'Shared',
          score: 85,
          margin: 30,
          reasons: [],
        },
      ],
      [
        miniCorpus[3]!.id,
        {
          band: 'auto',
          targetGroupTitle: 'Guess',
          score: 78,
          margin: 22,
          reasons: [],
        },
      ],
    ]);

    const badReport = evaluatePredictedOutcomes(miniCorpus, badPredictions);
    expect(badReport.autoExactCorrect).toBe(0);
    expect(badReport.autoPrecision).toBe(0);
    expect(badReport.falseAutoCount).toBe(4);
    expect(badReport.protectedOrAmbiguousFalseAutoCount).toBe(3);
    expect(badReport.protectedSafetyLeakCount).toBe(1);
    expect(badReport.sharedGroupTargetViolationCount).toBe(1);
    expect(badReport.autoCoverage).toBeLessThanOrEqual(1);
    expect(badReport.mismatches).toHaveLength(4);

    const alwaysAbstain = evaluatePredictedOutcomes(miniCorpus, new Map());
    expect(alwaysAbstain.autoRecall).toBe(0);
    expect(alwaysAbstain.autoCoverage).toBe(0);
    expect(alwaysAbstain.actionableRecall).toBe(0);
  });

  it('maintains a clean 72-session anonymized corpus covering all 5 categories without sensitive query tokens', () => {
    expect(GROUPING_EVAL_CORPUS).toHaveLength(72);

    const ids = new Set<string>();
    const counts: Record<EvalCategory, number> = {
      'explicit-rule': 0,
      'clear-auto': 0,
      'assisted-suggest': 0,
      'ambiguous-or-conflicting': 0,
      'protected-safety': 0,
    };

    const collectUrls = (nodes: readonly TreeNode[], out: string[]) => {
      for (const n of nodes) {
        if (n.kind === 'tab') out.push(n.url);
        collectUrls(n.children, out);
      }
    };

    for (const c of GROUPING_EVAL_CORPUS) {
      expect(ids.has(c.id)).toBe(false);
      ids.add(c.id);
      counts[c.category] += 1;

      const candidate = c.window.ungrouped.find(
        (n) => n.kind === 'tab' && n.tabId === c.candidateTabId,
      );
      expect(
        candidate,
        `${c.id} candidate tab ${c.candidateTabId} must be in window.ungrouped`,
      ).toBeDefined();

      const allUrls: string[] = c.window.pinnedTabs.map((p) => p.url);
      for (const g of c.window.groups) collectUrls(g.children, allUrls);
      collectUrls(c.window.ungrouped, allUrls);
      for (const url of allUrls) {
        expect(url, `${c.id} must not contain credential URL`).not.toMatch(/\/\/[^/]+:[^/]+@/);
        expect(url, `${c.id} must not contain secret query key`).not.toMatch(
          /(?:api[_-]?key|secret|bearer|password)=/i,
        );
      }
    }

    expect(counts).toEqual({
      'explicit-rule': 8,
      'clear-auto': 16,
      'assisted-suggest': 14,
      'ambiguous-or-conflicting': 12,
      'protected-safety': 22,
    });
  });

  it('evaluates the 72-session corpus with zero safety leaks, zero protected/ambiguous false auto-assignments, and full simulator parity', () => {
    const report = runGroupingEval(GROUPING_EVAL_CORPUS);
    console.log(formatGroupingEvalReport(report));

    if (report.mismatches.length > 0) {
      console.log('[eval] Mismatches:\n' + JSON.stringify(report.mismatches, null, 2));
    }

    expect(report.protectedOrAmbiguousFalseAutoCount).toBe(0);
    expect(report.protectedSafetyLeakCount).toBe(0);
    expect(report.sharedGroupTargetViolationCount).toBe(0);
    expect(report.simulateParityMismatches).toBe(0);

    // Monotonic v1.2 baseline floors. Three known gaps remain documented rather than hidden:
    // sug-09 (score 75), sug-10 (score 80), and amb-12 (score 50) show URL workspace-path tokens
    // double-counting as +10..+15 lexical points, neutralizing -10 explicit negative affinity.
    expect(report.autoPrecision).toBeGreaterThanOrEqual(24 / 26);
    expect(report.autoRecall).toBe(1);
    expect(report.autoCoverage).toBeGreaterThanOrEqual(24 / 38);
    expect(report.falseAutoCount).toBeLessThanOrEqual(2);
    expect(report.actionablePrecision).toBeGreaterThanOrEqual(38 / 39);
    expect(report.actionableRecall).toBe(1);
    expect(report.abstainAccuracy).toBeGreaterThanOrEqual(33 / 34);
  });

  it('produces deeply identical reports across consecutive runs (deterministic)', () => {
    const first = runGroupingEval(GROUPING_EVAL_CORPUS);
    const second = runGroupingEval(GROUPING_EVAL_CORPUS);
    expect(second).toEqual(first);
  });
});
