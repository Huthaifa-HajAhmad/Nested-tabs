import { type CommandOutcome, LOCAL_RULES_KEY, type WorkspaceCommand } from '../core/protocol';
import { computeSnapshotCounts } from '../core/recovery';
import { compileGroupingRule } from '../core/rules';
import { parseGroupingRules } from '../core/schemas';
import { MAX_GROUPING_RULES, parseImportedWorkspaceBundle } from '../core/snapshots';
import type { GroupingRule, RecoverySnapshotMeta } from '../core/types';
import { type ControllerContext, validateRulePriority } from './controller-context';
import type { WorkspacePersistence } from './persistence';
import { validateDomainWithTldts } from './tldts-parser';
import type { WorkspaceReconcile } from './workspace-reconcile';

export interface SnapshotImportHooks {
  recordLocalRuleEcho: (sig: string) => void;
  consumeLocalRuleEcho: (sig: string) => boolean;
  applyPreferencePatch: (patch: Record<string, unknown>) => Promise<void>;
}

type ParsedBundle = Extract<ReturnType<typeof parseImportedWorkspaceBundle>, { ok: true }>;
type RuleWrite = { ok: true; rules: GroupingRule[] } | { ok: false; message: string };

function findInvalidRule(rules: GroupingRule[]): { code: string; message: string } | null {
  for (const rule of rules) {
    const priority = validateRulePriority(rule.priority);
    if (!priority.ok) return { code: 'INVALID_PRIORITY', message: priority.message };
    if (!rule.groupTitle.trim()) {
      return { code: 'INVALID_TITLE', message: 'Imported rule group title is required.' };
    }
    const compiled = compileGroupingRule(rule, validateDomainWithTldts);
    if (!compiled.ok) return { code: 'INVALID_RULE_PATTERN', message: compiled.message };
  }
  return null;
}

function ruleKey(rule: GroupingRule): string {
  return [rule.pattern, rule.groupTitle, rule.folderTitle ?? '']
    .map((part) => part.trim().toLowerCase())
    .join('|');
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createSnapshotImport(
  ctx: ControllerContext,
  reconcile: WorkspaceReconcile,
  hooks: SnapshotImportHooks,
) {
  const fail = (code: string, message: string): CommandOutcome => ({
    ok: false,
    revision: ctx.data.state.revision,
    error: { code, message },
  });

  function mergeRules(existing: GroupingRule[], incoming: GroupingRule[]): GroupingRule[] {
    const usedIds = new Set(existing.map((r) => r.id));
    const seenKeys = new Set(existing.map(ruleKey));
    const merged = [...existing];
    for (const rule of incoming) {
      if (merged.length >= MAX_GROUPING_RULES) break;
      const key = ruleKey(rule);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const id = usedIds.has(rule.id)
        ? ctx.nextId(() => `imp-rule-${ctx.adapter.now()}-${merged.length}`)
        : rule.id;
      usedIds.add(id);
      merged.push({ ...rule, id });
    }
    return merged;
  }

  /** Writes the rules only when they changed. The echo stops our own write from coming back. */
  async function writeRules(next: GroupingRule[]): Promise<RuleWrite> {
    const rules = parseGroupingRules(next);
    const signature = JSON.stringify(rules);
    if (signature === JSON.stringify(ctx.data.state.groupingRules ?? [])) {
      return { ok: true, rules };
    }
    hooks.recordLocalRuleEcho(signature);
    try {
      await ctx.adapter.setLocalStorage(LOCAL_RULES_KEY, rules);
      return { ok: true, rules };
    } catch (err) {
      hooks.consumeLocalRuleEcho(signature);
      return { ok: false, message: errorMessage(err) };
    }
  }

  async function rollBackRules(previous: GroupingRule[]): Promise<void> {
    const signature = JSON.stringify(previous);
    hooks.recordLocalRuleEcho(signature);
    try {
      await ctx.adapter.setLocalStorage(LOCAL_RULES_KEY, previous);
    } catch (err) {
      hooks.consumeLocalRuleEcho(signature);
      console.warn('[nested-tabs] Failed to roll back grouping rules:', err);
    }
  }

  async function saveImported(
    persistence: WorkspacePersistence,
    parsed: ParsedBundle,
    label: string | undefined,
  ): Promise<RecoverySnapshotMeta | null> {
    const now = ctx.adapter.now();
    const counts = computeSnapshotCounts(parsed.snapshot);
    const id = ctx.nextId(() => `imp-${now}-${counts.tabCount}`);
    const recoverySnapshots = await persistence.saveRecoverySnapshot({
      meta: {
        id,
        createdAt: now,
        reason: 'imported',
        label: label?.trim() || parsed.label || 'Imported snapshot',
        scrubbedQueryParams: parsed.scrubbedQueryParams,
        ...counts,
      },
      snapshot: parsed.snapshot,
    });
    const saved = recoverySnapshots.find((meta) => meta.id === id);
    if (saved) ctx.data.state = { ...ctx.data.state, recoverySnapshots };
    return saved ?? null;
  }

  async function publishImport(
    groupingRules: GroupingRule[],
    preferencePatch: Record<string, unknown> | undefined,
  ): Promise<void> {
    if (preferencePatch) await hooks.applyPreferencePatch(preferencePatch);
    const { windows, preferences } = ctx.data.state;
    await ctx.publishState({
      groupingRules,
      suggestions: reconcile.computeWorkspaceSuggestions(windows, preferences, groupingRules),
      rulePromotions: reconcile.computePromotions(groupingRules, preferences),
    });
  }

  return async function handleImportSnapshotJson(
    command: Extract<WorkspaceCommand, { type: 'importSnapshotJson' }>,
  ): Promise<CommandOutcome> {
    if (!ctx.persistence) return fail('UNSUPPORTED', 'Snapshot persistence is unavailable.');
    const parsed = parseImportedWorkspaceBundle(command.json, {
      scrubQueryParams: Boolean(command.scrubQueryParams),
    });
    if (!parsed.ok) return fail(parsed.code, parsed.message);

    const previousRules = ctx.data.state.groupingRules ?? [];
    const incomingRules = command.importRules ? parsed.groupingRules : [];
    // All rules are checked before anything is written, so a bad file changes nothing.
    const invalid = findInvalidRule(incomingRules);
    if (invalid) return fail(invalid.code, invalid.message);
    const written = await writeRules(mergeRules(previousRules, incomingRules));
    if (!written.ok) return fail('STORAGE_WRITE_FAILED', written.message);

    const saved = await saveImported(ctx.persistence, parsed, command.label);
    if (!saved) {
      if (written.rules.length !== previousRules.length) await rollBackRules(previousRules);
      return fail('STORAGE_WRITE_FAILED', 'Failed to persist imported snapshot to IndexedDB.');
    }
    await publishImport(written.rules, command.importPreferences ? parsed.preferences : undefined);
    return {
      ok: true,
      revision: ctx.data.state.revision,
      snapshotId: saved.id,
      affectedCount: saved.tabCount,
    };
  };
}
