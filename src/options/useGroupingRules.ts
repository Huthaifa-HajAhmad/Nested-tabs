import { type FormEvent, useMemo, useState } from 'react';
import {
  analyzeRuleDiagnostics,
  compileGroupingRules,
  evaluateUrlAgainstRules,
  parseRuleTargetInput,
  sortGroupingRules,
} from '../core/rules';
import type { GroupingRule, TabGroupColor } from '../core/types';
import type { WorkspaceClientStore } from '../ui/client-store';
import { GROUP_COLORS } from '../ui/group-colors';

export function useGroupingRules(store: WorkspaceClientStore, groupingRules: GroupingRule[]) {
  const [rulePattern, setRulePattern] = useState('');
  const [ruleTarget, setRuleTarget] = useState('');
  const [ruleColor, setRuleColor] = useState<TabGroupColor>('blue');
  const [rulePriority, setRulePriority] = useState('');
  const [ruleFormError, setRuleFormError] = useState<string | null>(null);
  const [testUrl, setTestUrl] = useState('');
  const [applyStatus, setApplyStatus] = useState<string | null>(null);

  const sortedRules = useMemo(() => sortGroupingRules(groupingRules), [groupingRules]);
  const ruleDiagnostics = useMemo(() => analyzeRuleDiagnostics(sortedRules), [sortedRules]);
  const compiledEnabledRules = useMemo(() => compileGroupingRules(sortedRules), [sortedRules]);
  const testUrlEvaluation = useMemo(() => {
    if (!testUrl.trim()) return null;
    const res = evaluateUrlAgainstRules(testUrl, compiledEnabledRules);
    if (res.kind === 'match') {
      const idx = sortedRules.findIndex((r) => r.id === res.rule.id) + 1;
      const target = res.rule.folderTitle
        ? `${res.rule.groupTitle} › ${res.rule.folderTitle}`
        : res.rule.groupTitle;
      return { kind: 'match' as const, text: `Matches #${idx}: ${target}` };
    }
    if (res.kind === 'excluded') {
      return {
        kind: 'excluded' as const,
        text:
          res.reason === 'transit_host'
            ? 'Excluded (OAuth/SSO transit host)'
            : res.reason === 'protected_scheme'
              ? 'Excluded (protected browser scheme)'
              : 'Excluded (invalid URL)',
      };
    }
    return { kind: 'no_match' as const, text: 'No rule match (remains ungrouped)' };
  }, [testUrl, compiledEnabledRules, sortedRules]);

  function setRuleColorValue(rawColor: string) {
    const valid = GROUP_COLORS.find((c) => c === rawColor);
    if (valid) setRuleColor(valid);
  }

  async function handleAddRule(event: FormEvent) {
    event.preventDefault();
    const pattern = rulePattern.trim();
    if (!pattern) {
      setRuleFormError('Rule URL pattern is required.');
      return;
    }
    const parsedTarget = parseRuleTargetInput(ruleTarget);
    if (!parsedTarget.ok) {
      setRuleFormError(parsedTarget.message);
      return;
    }
    const parsedPriority = rulePriority.trim() ? Number(rulePriority.trim()) : undefined;
    if (
      parsedPriority !== undefined &&
      (!Number.isInteger(parsedPriority) || parsedPriority < 1 || parsedPriority > 9999)
    ) {
      setRuleFormError('Priority must be an integer between 1 and 9999.');
      return;
    }
    setRuleFormError(null);
    const res = await store.sendCommand({
      type: 'addGroupingRule',
      pattern,
      groupTitle: parsedTarget.groupTitle,
      ...(parsedTarget.folderTitle ? { folderTitle: parsedTarget.folderTitle } : {}),
      color: ruleColor,
      ...(parsedPriority !== undefined ? { priority: parsedPriority } : {}),
      enabled: true,
    });
    if (res.ok) {
      setRulePattern('');
      setRuleTarget('');
      setRulePriority('');
    }
  }

  function moveRule(idx: number, delta: -1 | 1) {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= sortedRules.length) return;
    const ids = sortedRules.map((r) => r.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(nextIdx, 0, moved!);
    void store.sendCommand({ type: 'reorderGroupingRules', orderedRuleIds: ids });
  }

  async function handleRunRules() {
    setApplyStatus(null);
    const res = await store.sendCommand({ type: 'applyGroupingRules', scope: 'ungrouped' });
    if (res.ok) {
      const count = res.affectedCount ?? 0;
      setApplyStatus(
        count === 0
          ? 'No ungrouped tabs matched active rules.'
          : `Grouped ${count} tab${count === 1 ? '' : 's'} (undoable from Popup).`,
      );
    }
  }

  function toggleRule(ruleId: string, enabled: boolean) {
    void store.sendCommand({
      type: 'updateGroupingRule',
      ruleId,
      patch: { enabled },
    });
  }

  function deleteRule(ruleId: string) {
    void store.sendCommand({ type: 'deleteGroupingRule', ruleId });
  }

  return {
    rulePattern,
    setRulePattern,
    ruleTarget,
    setRuleTarget,
    ruleColor,
    setRuleColorValue,
    rulePriority,
    setRulePriority,
    ruleFormError,
    testUrl,
    setTestUrl,
    applyStatus,
    sortedRules,
    ruleDiagnostics,
    testUrlEvaluation,
    handleAddRule,
    moveRule,
    handleRunRules,
    toggleRule,
    deleteRule,
  };
}
