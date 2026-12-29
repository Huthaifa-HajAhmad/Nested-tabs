import { hasSplitViewTab } from '../core/dnd';
import {
  computeRulePromotions,
  recordExplicitUserAffinity,
  simulateUrlDecision,
} from '../core/grouping-intelligence';
import {
  type CommandOutcome,
  LOCAL_PREFERENCES_KEY,
  LOCAL_RULES_KEY,
  type WorkspaceCommand,
} from '../core/protocol';
import { compileGroupingRule, compileGroupingRules, evaluateUrlAgainstRules } from '../core/rules';
import { mergePreferences, parseGroupingRules } from '../core/schemas';
import { createFolderInWindow, moveNodeInWindow } from '../core/tree';
import {
  type AssistedSuggestion,
  type GroupingRule,
  type Preferences,
  type TreeNode,
  type WindowTreeSnapshot,
} from '../core/types';
import { normalizeSplitViewId } from '../core/url-policy';
import { extractRegistrableDomainWithTldts, validateDomainWithTldts } from './tldts-parser';
import { validateRulePriority, type ControllerContext } from './controller-context';
import {
  collectDfsTabIds,
  findFolderByIdInTree,
  findFolderByTitleInTree,
  findNodeInWindow,
  type WorkspaceProjection,
} from './workspace-projection';
import { type WorkspaceReconcile } from './workspace-reconcile';
import { type HistoryCommands } from './history-commands';
import { type TreeCommands } from './tree-commands';
function preferencesSignature(prefs: Preferences): string {
  return JSON.stringify([
    prefs.appearance.density,
    prefs.appearance.showConnectors,
    prefs.appearance.rowActions,
    prefs.appearance.activeRowStyle,
    prefs.appearance.theme,
    prefs.behavior.closeParentPolicy,
    prefs.behavior.nestUnderOpener,
    prefs.focus.enabled,
    prefs.focus.keepOpenGroupIds,
    prefs.grouping.mode,
    prefs.grouping.autoThreshold,
    prefs.grouping.minMargin,
    prefs.grouping.suggestThreshold,
    prefs.grouping.settleDebounceMs,
    prefs.grouping.rulePromotionPrompts,
    prefs.lifecycle.idleDiscardEnabled,
    prefs.lifecycle.idleDiscardMinutes,
    prefs.lifecycle.showDuplicateBadges,
  ]);
}

function preferencesEqual(a: Preferences, b: Preferences): boolean {
  return preferencesSignature(a) === preferencesSignature(b);
}

const ECHO_TTL_MS = 5_000;

export function createGroupingCommands(
  ctx: ControllerContext,
  projection: WorkspaceProjection,
  reconcile: WorkspaceReconcile,
  history: HistoryCommands,
  tree: TreeCommands,
) {
  const pendingLocalPrefEchoes = new Map<string, { count: number; expiresAt: number }>();
  const pendingLocalRuleEchoes = new Map<string, { count: number; expiresAt: number }>();

  function recordLocalEcho(map: Map<string, { count: number; expiresAt: number }>, sig: string) {
    const now = ctx.adapter.now();
    for (const [k, entry] of map) {
      if (entry.expiresAt <= now) map.delete(k);
    }
    const existing = map.get(sig);
    map.set(sig, {
      count: (existing?.count ?? 0) + 1,
      expiresAt: now + ECHO_TTL_MS,
    });
  }

  function consumeLocalEcho(
    map: Map<string, { count: number; expiresAt: number }>,
    sig: string,
  ): boolean {
    const now = ctx.adapter.now();
    const entry = map.get(sig);
    if (!entry) return false;
    if (entry.expiresAt <= now) {
      map.delete(sig);
      return false;
    }
    if (entry.count <= 1) {
      map.delete(sig);
    } else {
      map.set(sig, { count: entry.count - 1, expiresAt: entry.expiresAt });
    }
    return true;
  }

  function recordLocalPrefEcho(sig: string) {
    recordLocalEcho(pendingLocalPrefEchoes, sig);
  }

  function consumeLocalPrefEcho(sig: string): boolean {
    return consumeLocalEcho(pendingLocalPrefEchoes, sig);
  }

  async function applyRulesUpdateLocked(rawInput: unknown, persistLocal: boolean): Promise<void> {
    const nextRules = parseGroupingRules(rawInput);
    const sig = JSON.stringify(nextRules);
    const curSig = JSON.stringify(ctx.data.state.groupingRules ?? []);
    if (!persistLocal) {
      if (consumeLocalEcho(pendingLocalRuleEchoes, sig) || sig === curSig) {
        return;
      }
    } else if (sig === curSig) {
      return;
    }

    if (persistLocal) {
      recordLocalEcho(pendingLocalRuleEchoes, sig);
      try {
        await ctx.adapter.setLocalStorage(LOCAL_RULES_KEY, nextRules);
      } catch (err) {
        consumeLocalEcho(pendingLocalRuleEchoes, sig);
        throw err;
      }
    }

    const baseRevision = ctx.data.state.revision;
    const nextSuggestions = reconcile.computeWorkspaceSuggestions(
      ctx.data.state.windows,
      ctx.data.state.preferences,
      nextRules,
    );
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      groupingRules: nextRules,
      suggestions: nextSuggestions,
      rulePromotions: reconcile.computePromotions(nextRules, ctx.data.state.preferences),
      lastUpdatedAt: ctx.adapter.now(),
    };
    await ctx.persistSessionSummary();
    ctx.broadcastPatch(baseRevision);
  }

  async function applyPreferenceUpdateLocked(
    rawInput: unknown,
    isPartialPatch: boolean,
  ): Promise<void> {
    const nextPreferences: Preferences = isPartialPatch
      ? mergePreferences(
          {
            appearance: {
              ...ctx.data.state.preferences.appearance,
              ...((rawInput as { appearance?: Record<string, unknown> })?.appearance ?? {}),
            },
            behavior: {
              ...ctx.data.state.preferences.behavior,
              ...((rawInput as { behavior?: Record<string, unknown> })?.behavior ?? {}),
            },
            focus: {
              ...ctx.data.state.preferences.focus,
              ...((rawInput as { focus?: Record<string, unknown> })?.focus ?? {}),
            },
            grouping: {
              ...ctx.data.state.preferences.grouping,
              ...((rawInput as { grouping?: Record<string, unknown> })?.grouping ?? {}),
            },
            lifecycle: {
              ...ctx.data.state.preferences.lifecycle,
              ...((rawInput as { lifecycle?: Record<string, unknown> })?.lifecycle ?? {}),
            },
          },
          ctx.data.state.preferences,
        )
      : mergePreferences(rawInput);

    const nextSig = preferencesSignature(nextPreferences);
    if (!isPartialPatch) {
      if (
        consumeLocalPrefEcho(nextSig) ||
        preferencesEqual(nextPreferences, ctx.data.state.preferences)
      ) {
        return;
      }
    } else if (preferencesEqual(nextPreferences, ctx.data.state.preferences)) {
      return;
    }

    if (isPartialPatch) {
      recordLocalPrefEcho(nextSig);
      try {
        await ctx.adapter.setLocalStorage(LOCAL_PREFERENCES_KEY, nextPreferences);
      } catch (err) {
        consumeLocalPrefEcho(nextSig);
        throw err;
      }
    }

    const prevFocusEnabled = ctx.data.state.preferences.focus.enabled;
    if (nextPreferences.grouping.mode !== 'auto') {
      reconcile.clearSmartAutoTimersAndEligibility();
    }
    const baseRevision = ctx.data.state.revision;
    const nextRevision = baseRevision + 1;
    const lastUpdatedAt = ctx.adapter.now();
    const nextSuggestions = reconcile.computeWorkspaceSuggestions(
      ctx.data.state.windows,
      nextPreferences,
      ctx.data.state.groupingRules ?? [],
    );

    ctx.data.state = {
      ...ctx.data.state,
      revision: nextRevision,
      preferences: nextPreferences,
      suggestions: nextSuggestions,
      rulePromotions: reconcile.computePromotions(
        ctx.data.state.groupingRules ?? [],
        nextPreferences,
      ),
      lockedTabNodeIds: Array.from(ctx.data.manualLockedNodeIds),
      lastUpdatedAt,
    };

    await Promise.all([ctx.persistSessionSummary(), reconcile.syncIdleDiscardAlarm()]);
    ctx.broadcastPatch(baseRevision);

    if (!prevFocusEnabled && nextPreferences.focus.enabled) {
      await reconcile.applyFocusModeLocked();
    }
  }

  function recordLocalRuleEcho(sig: string) {
    recordLocalEcho(pendingLocalRuleEchoes, sig);
  }

  function consumeLocalRuleEcho(sig: string): boolean {
    return consumeLocalEcho(pendingLocalRuleEchoes, sig);
  }

  async function handleAddGroupingRule(
    command: Extract<WorkspaceCommand, { type: 'addGroupingRule' }>,
  ): Promise<CommandOutcome> {
    const groupTitle = command.groupTitle.trim();
    if (!groupTitle) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'INVALID_TITLE', message: 'Target group title is required.' },
      };
    }
    const prioCheck = validateRulePriority(command.priority);
    if (!prioCheck.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'INVALID_PRIORITY', message: prioCheck.message },
      };
    }
    const current = ctx.data.state.groupingRules ?? [];
    const maxPriority = current.reduce((m, r) => Math.max(m, r.priority), 0);
    const id = ctx.nextId(() => `rule-${ctx.adapter.now()}-${current.length}`);
    const folderTitle = command.folderTitle?.trim();
    const candidate: GroupingRule = {
      id,
      pattern: command.pattern.trim(),
      groupTitle,
      ...(folderTitle ? { folderTitle } : {}),
      color: command.color ?? 'blue',
      priority: command.priority ?? Math.min(9999, maxPriority + 1),
      enabled: command.enabled ?? true,
    };
    const compiled = compileGroupingRule(candidate, validateDomainWithTldts);
    if (!compiled.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'INVALID_RULE_PATTERN', message: compiled.message },
      };
    }
    await applyRulesUpdateLocked([...current, candidate], true);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleUpdateGroupingRule(
    command: Extract<WorkspaceCommand, { type: 'updateGroupingRule' }>,
  ): Promise<CommandOutcome> {
    const current = ctx.data.state.groupingRules ?? [];
    const idx = current.findIndex((r) => r.id === command.ruleId);
    if (idx === -1) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'RULE_NOT_FOUND', message: 'Grouping rule not found.' },
      };
    }
    const prioCheck = validateRulePriority(command.patch.priority);
    if (!prioCheck.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'INVALID_PRIORITY', message: prioCheck.message },
      };
    }
    const prev = current[idx]!;
    const nextGroupTitle =
      command.patch.groupTitle !== undefined ? command.patch.groupTitle.trim() : prev.groupTitle;
    if (!nextGroupTitle) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'INVALID_TITLE', message: 'Target group title is required.' },
      };
    }
    const rawFolder =
      command.patch.folderTitle === null
        ? undefined
        : command.patch.folderTitle !== undefined
          ? command.patch.folderTitle.trim() || undefined
          : prev.folderTitle;
    const candidate: GroupingRule = {
      id: prev.id,
      pattern: command.patch.pattern !== undefined ? command.patch.pattern.trim() : prev.pattern,
      groupTitle: nextGroupTitle,
      ...(rawFolder ? { folderTitle: rawFolder } : {}),
      color: command.patch.color ?? prev.color,
      priority: command.patch.priority ?? prev.priority,
      enabled: command.patch.enabled ?? prev.enabled,
    };
    const compiled = compileGroupingRule(candidate, validateDomainWithTldts);
    if (!compiled.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'INVALID_RULE_PATTERN', message: compiled.message },
      };
    }
    const nextRules = current.map((r, i) => (i === idx ? candidate : r));
    await applyRulesUpdateLocked(nextRules, true);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleDeleteGroupingRule(
    command: Extract<WorkspaceCommand, { type: 'deleteGroupingRule' }>,
  ): Promise<CommandOutcome> {
    const current = ctx.data.state.groupingRules ?? [];
    if (!current.some((r) => r.id === command.ruleId)) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'RULE_NOT_FOUND', message: 'Grouping rule not found.' },
      };
    }
    const nextRules = current.filter((r) => r.id !== command.ruleId);
    await applyRulesUpdateLocked(nextRules, true);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleReorderGroupingRules(
    command: Extract<WorkspaceCommand, { type: 'reorderGroupingRules' }>,
  ): Promise<CommandOutcome> {
    const current = ctx.data.state.groupingRules ?? [];
    const byId = new Map(current.map((r) => [r.id, r]));
    const reordered: GroupingRule[] = [];
    const seen = new Set<string>();
    for (const id of command.orderedRuleIds) {
      const rule = byId.get(id);
      if (rule && !seen.has(id)) {
        seen.add(id);
        reordered.push(rule);
      }
    }
    for (const rule of current) {
      if (!seen.has(rule.id)) {
        reordered.push(rule);
      }
    }
    const nextRules = reordered.map((r, idx) => ({ ...r, priority: idx + 1 }));
    await applyRulesUpdateLocked(nextRules, true);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleApplyGroupingRules(
    command: Extract<WorkspaceCommand, { type: 'applyGroupingRules' }>,
  ): Promise<CommandOutcome> {
    return history.runUndoable('Apply grouping rules', async () => {
      const compiled = compileGroupingRules(
        ctx.data.state.groupingRules ?? [],
        validateDomainWithTldts,
      );
      if (compiled.length === 0) {
        return { ok: true, revision: ctx.data.state.revision, affectedCount: 0 };
      }
      const targetWindows =
        command.windowId !== undefined
          ? ctx.data.state.windows.filter((w) => w.windowId === command.windowId)
          : ctx.data.state.windows;
      const scope = command.scope ?? 'ungrouped';

      interface MatchedMove {
        windowId: number;
        tabId: number;
        tabNodeId: string;
        rule: GroupingRule;
      }
      const matches: MatchedMove[] = [];
      const collectTabs = (
        nodes: TreeNode[],
        winId: number,
        curGroupTitle?: string,
        curFolderTitle?: string,
      ) => {
        for (const n of nodes) {
          if (n.kind === 'folder') {
            collectTabs(n.children, winId, curGroupTitle, n.title);
            continue;
          }
          if (normalizeSplitViewId(n.splitViewId) === undefined) {
            const evalRes = evaluateUrlAgainstRules(n.url, compiled);
            if (evalRes.kind === 'match') {
              const r = evalRes.rule;
              const sameGroup =
                curGroupTitle !== undefined &&
                curGroupTitle.trim().toLowerCase() === r.groupTitle.trim().toLowerCase();
              const sameFolder =
                (r.folderTitle?.trim().toLowerCase() ?? '') ===
                (curFolderTitle?.trim().toLowerCase() ?? '');
              if (!(sameGroup && sameFolder)) {
                matches.push({ windowId: winId, tabId: n.tabId, tabNodeId: n.nodeId, rule: r });
              }
            }
          }
          collectTabs(n.children, winId, curGroupTitle, curFolderTitle);
        }
      };

      for (const win of targetWindows) {
        collectTabs(win.ungrouped, win.windowId);
        if (scope === 'all') {
          for (const g of win.groups) {
            if (g.shared) continue;
            collectTabs(g.children, win.windowId, g.title);
          }
        }
      }

      if (matches.length === 0 || !ctx.adapter.groupTabs) {
        return { ok: true, revision: ctx.data.state.revision, affectedCount: 0 };
      }

      const buckets = new Map<
        string,
        { windowId: number; rule: GroupingRule; items: MatchedMove[] }
      >();
      for (const m of matches) {
        const key = `${m.windowId}:${m.rule.groupTitle.trim().toLowerCase()}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { windowId: m.windowId, rule: m.rule, items: [] };
          buckets.set(key, bucket);
        }
        bucket.items.push(m);
      }

      const movedItems: Array<MatchedMove & { chromeGroupId: number }> = [];
      for (const bucket of buckets.values()) {
        const win = ctx.data.state.windows.find((w) => w.windowId === bucket.windowId);
        if (!win) continue;
        const existingGroup = win.groups.find(
          (g) => g.title.trim().toLowerCase() === bucket.rule.groupTitle.trim().toLowerCase(),
        );
        const tabIds = bucket.items.map((x) => x.tabId);
        if (existingGroup) {
          const mutability = await projection.resolveGroupMutability(
            existingGroup.chromeGroupId,
            existingGroup,
          );
          if (mutability !== 'mutable') continue;
          const res = await ctx.runTabOp(() =>
            ctx.adapter.groupTabs!(tabIds, existingGroup.chromeGroupId),
          );
          if (res.ok) {
            for (const item of bucket.items) {
              movedItems.push({ ...item, chromeGroupId: existingGroup.chromeGroupId });
            }
          }
        } else {
          let newGroupId = -1;
          const res = await ctx.runTabOp(async () => {
            newGroupId = await ctx.adapter.groupTabs!(tabIds);
          });
          if (res.ok && newGroupId !== -1) {
            if (ctx.adapter.updateTabGroupMeta) {
              await ctx.runTabOp(() =>
                ctx.adapter.updateTabGroupMeta!(newGroupId, {
                  title: bucket.rule.groupTitle,
                  color: bucket.rule.color,
                  collapsed: false,
                }),
              );
            }
            for (const item of bucket.items) {
              movedItems.push({ ...item, chromeGroupId: newGroupId });
            }
          }
        }
      }

      if (movedItems.length === 0) {
        return { ok: true, revision: ctx.data.state.revision, affectedCount: 0 };
      }

      await reconcile.reconcileFromChromeLocked(undefined, false);

      let nextWindows = ctx.data.state.windows;
      const touchedWindowIds = new Set<number>();
      let collapsedChanged = false;
      for (const item of movedItems) {
        const folderTitle = item.rule.folderTitle?.trim();
        const winIdx = nextWindows.findIndex((w) => w.windowId === item.windowId);
        if (winIdx === -1) continue;
        let win = nextWindows[winIdx]!;
        const grp = win.groups.find((g) => g.chromeGroupId === item.chromeGroupId);
        if (!grp || grp.shared) continue;

        if (!folderTitle) {
          // Rule targets group root: flatten tab out of any enclosing folder/parent if needed
          if (!grp.children.some((n) => n.nodeId === item.tabNodeId)) {
            const moveRootRes = moveNodeInWindow(win, {
              nodeId: item.tabNodeId,
              targetParentId: grp.nodeId,
              moveMode: 'node-only',
            });
            if (moveRootRes.ok) {
              win = moveRootRes.window;
              for (const id of moveRootRes.expandedNodeIds ?? []) {
                if (ctx.data.collapsedNodeIds.delete(id)) collapsedChanged = true;
              }
              nextWindows = nextWindows.map((w, i) => (i === winIdx ? win : w));
              touchedWindowIds.add(item.windowId);
            }
          }
          continue;
        }

        let folderNode = grp.children.find(
          (n) => n.kind === 'folder' && n.title.trim().toLowerCase() === folderTitle.toLowerCase(),
        );
        if (!folderNode) {
          const createRes = createFolderInWindow(win, {
            parentId: grp.nodeId,
            title: folderTitle,
            ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
          });
          if (!createRes.ok || !createRes.createdNodeId) continue;
          win = createRes.window;
          for (const id of createRes.expandedNodeIds ?? []) {
            if (ctx.data.collapsedNodeIds.delete(id)) collapsedChanged = true;
          }
          const updatedGrp = win.groups.find((g) => g.chromeGroupId === item.chromeGroupId);
          folderNode = updatedGrp?.children.find((n) => n.nodeId === createRes.createdNodeId);
        }
        if (!folderNode) continue;

        const moveRes = moveNodeInWindow(win, {
          nodeId: item.tabNodeId,
          targetParentId: folderNode.nodeId,
          moveMode: 'node-only',
        });
        if (moveRes.ok) {
          win = moveRes.window;
          for (const id of moveRes.expandedNodeIds ?? []) {
            if (ctx.data.collapsedNodeIds.delete(id)) collapsedChanged = true;
          }
          nextWindows = nextWindows.map((w, i) => (i === winIdx ? win : w));
          touchedWindowIds.add(item.windowId);
        }
      }

      if (touchedWindowIds.size > 0) {
        for (const winId of touchedWindowIds) {
          const w = nextWindows.find((x) => x.windowId === winId);
          if (w) await projection.syncPhysicalTabProjection(w, undefined, undefined);
        }
        const baseRevision = ctx.data.state.revision;
        const nextSuggestions = reconcile.computeWorkspaceSuggestions(
          nextWindows,
          ctx.data.state.preferences,
          ctx.data.state.groupingRules ?? [],
        );
        ctx.data.state = {
          ...ctx.data.state,
          revision: baseRevision + 1,
          windows: nextWindows,
          suggestions: nextSuggestions,
          lastUpdatedAt: ctx.adapter.now(),
        };
        const writes: Promise<void>[] = [ctx.persistSessionSummary(), ctx.saveDurableNow()];
        if (collapsedChanged) writes.push(ctx.persistCollapsed());
        await Promise.all(writes);
        ctx.broadcastPatch(baseRevision);
      }

      return {
        ok: true,
        revision: ctx.data.state.revision,
        affectedCount: movedItems.length,
      };
    });
  }

  async function handleAcceptSuggestion(
    command: Extract<WorkspaceCommand, { type: 'acceptSuggestion' }>,
  ): Promise<CommandOutcome> {
    const sug = (ctx.data.state.suggestions ?? []).find((s) => s.id === command.suggestionId);
    if (!sug) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: {
          code: 'SUGGESTION_NOT_FOUND',
          message: 'Suggestion is no longer available.',
        },
      };
    }
    return history.runUndoable('Accept grouping suggestion', async () => {
      const win = ctx.data.state.windows.find((w) => w.windowId === sug.windowId);
      if (!win) {
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: { code: 'WINDOW_NOT_FOUND', message: 'Window not found.' },
        };
      }
      const tabNode = win.ungrouped.find((n) => n.kind === 'tab' && n.nodeId === sug.tabNodeId);
      if (!tabNode || tabNode.kind !== 'tab') {
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: { code: 'NODE_NOT_FOUND', message: 'Suggested tab is no longer ungrouped.' },
        };
      }
      if (hasSplitViewTab(tabNode)) {
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: {
            code: 'SPLIT_VIEW_PROTECTED',
            message: 'Split-view tabs cannot be auto-moved.',
          },
        };
      }

      const recordAcceptedSuggestionAffinityLocked = async (
        tabUrl: string,
        acceptedSug: AssistedSuggestion,
      ) => {
        ctx.data.affinityRecords = recordExplicitUserAffinity(ctx.data.affinityRecords, {
          url: tabUrl,
          groupTitle: acceptedSug.targetGroupTitle,
          color: acceptedSug.targetGroupColor,
          accepted: true,
          now: ctx.adapter.now(),
        });
        const baseRev2 = ctx.data.state.revision;
        ctx.data.state = {
          ...ctx.data.state,
          revision: baseRev2 + 1,
          rulePromotions: reconcile.computePromotions(
            ctx.data.state.groupingRules ?? [],
            ctx.data.state.preferences,
          ),
          suggestions: reconcile.computeWorkspaceSuggestions(
            ctx.data.state.windows,
            ctx.data.state.preferences,
            ctx.data.state.groupingRules ?? [],
          ),
          lastUpdatedAt: ctx.adapter.now(),
        };
        await Promise.all([ctx.persistAffinityRecords(), ctx.persistSessionSummary()]);
        ctx.broadcastPatch(baseRev2);
      };

      if (sug.targetGroupNodeId) {
        const grp = win.groups.find((g) => g.nodeId === sug.targetGroupNodeId);
        if (!grp) {
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: { code: 'NODE_NOT_FOUND', message: 'Target group no longer exists.' },
          };
        }
        if (grp.shared) {
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: { code: 'SHARED_GROUP', message: 'Cannot move into a shared group.' },
          };
        }
        const mutability = await projection.resolveGroupMutability(grp.chromeGroupId, grp);
        if (mutability !== 'mutable') {
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: { code: 'SHARED_GROUP', message: 'Target group is no longer mutable.' },
          };
        }

        let workingWin = win;
        let targetParentId = grp.nodeId;
        const matchedById = sug.targetFolderNodeId
          ? findFolderByIdInTree(grp.children, sug.targetFolderNodeId)
          : undefined;
        if (matchedById) {
          targetParentId = matchedById.nodeId;
        } else if (sug.targetFolderTitle) {
          const lower = sug.targetFolderTitle.trim().toLowerCase();
          const existingFolder = findFolderByTitleInTree(grp.children, lower);
          if (existingFolder) {
            targetParentId = existingFolder.nodeId;
          } else {
            const created = createFolderInWindow(workingWin, {
              parentId: grp.nodeId,
              title: sug.targetFolderTitle.trim(),
              ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
            });
            if (!created.ok || !created.createdNodeId) {
              return {
                ok: false,
                revision: ctx.data.state.revision,
                error: created.ok
                  ? { code: 'INVALID_TARGET', message: 'Failed to create target folder.' }
                  : created.error,
              };
            }
            workingWin = created.window;
            targetParentId = created.createdNodeId;
          }
        }
        const moveRes = moveNodeInWindow(workingWin, {
          nodeId: tabNode.nodeId,
          targetParentId,
          moveMode: 'subtree',
        });
        const out = await tree.commitWindowMutation(moveRes, true);
        if (out.ok) {
          await recordAcceptedSuggestionAffinityLocked(tabNode.url, sug);
        }
        return out;
      }

      // Rule-backed suggestion creating a new native Chrome tab group
      if (!ctx.adapter.groupTabs) {
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: { code: 'UNSUPPORTED_OP', message: 'Tab grouping API unavailable.' },
        };
      }
      const subtreeTabIds = collectDfsTabIds([tabNode]);
      const groupRes = await ctx.runTabOp(() => ctx.adapter.groupTabs!(subtreeTabIds));
      if (!groupRes.ok || groupRes.value === -1) {
        if (groupRes.ok) {
          await reconcile.reconcileFromChromeLocked(undefined, false);
        }
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: {
            code: 'GROUP_FAILED',
            message: groupRes.ok ? 'Chrome returned invalid group ID (-1).' : groupRes.message,
          },
        };
      }
      const newGroupId = groupRes.value;
      const rollbackNewGroup = async () => {
        if (ctx.adapter.ungroupTabs) {
          await ctx.runTabOp(() => ctx.adapter.ungroupTabs!(subtreeTabIds));
        }
        await reconcile.reconcileFromChromeLocked(undefined, false);
      };
      if (ctx.adapter.updateTabGroupMeta) {
        const metaRes = await ctx.runTabOp(() =>
          ctx.adapter.updateTabGroupMeta!(newGroupId, {
            title: sug.targetGroupTitle,
            color: sug.targetGroupColor,
          }),
        );
        if (!metaRes.ok) {
          await rollbackNewGroup();
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: { code: 'GROUP_META_FAILED', message: metaRes.message },
          };
        }
      }
      await reconcile.reconcileFromChromeLocked(undefined, false);
      const updatedWin = ctx.data.state.windows.find((w) => w.windowId === sug.windowId);
      const newGrp = updatedWin?.groups.find((g) => g.chromeGroupId === newGroupId);
      if (!updatedWin || !newGrp) {
        await rollbackNewGroup();
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: {
            code: 'GROUP_FAILED',
            message: 'Newly created tab group could not be reconciled.',
          },
        };
      }
      if (sug.targetFolderTitle) {
        const created = createFolderInWindow(updatedWin, {
          parentId: newGrp.nodeId,
          title: sug.targetFolderTitle.trim(),
          ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
        });
        if (!created.ok || !created.createdNodeId) {
          await rollbackNewGroup();
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: created.ok
              ? { code: 'INVALID_TARGET', message: 'Failed to create target folder.' }
              : created.error,
          };
        }
        const moved = moveNodeInWindow(created.window, {
          nodeId: tabNode.nodeId,
          targetParentId: created.createdNodeId,
          moveMode: 'subtree',
        });
        const commitRes = await tree.commitWindowMutation(moved, true);
        if (!commitRes.ok) {
          await rollbackNewGroup();
          return commitRes;
        }
        await recordAcceptedSuggestionAffinityLocked(tabNode.url, sug);
        return commitRes;
      }
      await recordAcceptedSuggestionAffinityLocked(tabNode.url, sug);
      return { ok: true, revision: ctx.data.state.revision };
    });
  }

  async function handleDismissSuggestion(
    command: Extract<WorkspaceCommand, { type: 'dismissSuggestion' }>,
  ): Promise<CommandOutcome> {
    const sug = (ctx.data.state.suggestions ?? []).find((s) => s.id === command.suggestionId);
    if (!sug) {
      return { ok: true, revision: ctx.data.state.revision };
    }
    ctx.data.dismissedSuggestions.add(sug.dismissKey);
    ctx.data.affinityRecords = recordExplicitUserAffinity(ctx.data.affinityRecords, {
      url: sug.tabUrl,
      groupTitle: sug.targetGroupTitle,
      color: sug.targetGroupColor,
      accepted: false,
      now: ctx.adapter.now(),
    });
    const baseRevision = ctx.data.state.revision;
    const nextSuggestions = reconcile.computeWorkspaceSuggestions(
      ctx.data.state.windows,
      ctx.data.state.preferences,
      ctx.data.state.groupingRules ?? [],
    );
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      suggestions: nextSuggestions,
      rulePromotions: reconcile.computePromotions(
        ctx.data.state.groupingRules ?? [],
        ctx.data.state.preferences,
      ),
      lastUpdatedAt: ctx.adapter.now(),
    };
    await Promise.all([
      ctx.persistDismissedSuggestions(),
      ctx.persistAffinityRecords(),
      ctx.persistSessionSummary(),
    ]);
    ctx.broadcastPatch(baseRevision);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleDismissAllSuggestions(
    command: Extract<WorkspaceCommand, { type: 'dismissAllSuggestions' }>,
  ): Promise<CommandOutcome> {
    const targets = (ctx.data.state.suggestions ?? []).filter(
      (s) => command.windowId === undefined || s.windowId === command.windowId,
    );
    if (targets.length === 0) {
      return { ok: true, revision: ctx.data.state.revision, affectedCount: 0 };
    }
    for (const s of targets) {
      ctx.data.dismissedSuggestions.add(s.dismissKey);
    }
    const baseRevision = ctx.data.state.revision;
    const nextSuggestions = reconcile.computeWorkspaceSuggestions(
      ctx.data.state.windows,
      ctx.data.state.preferences,
      ctx.data.state.groupingRules ?? [],
    );
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      suggestions: nextSuggestions,
      lastUpdatedAt: ctx.adapter.now(),
    };
    await Promise.all([ctx.persistDismissedSuggestions(), ctx.persistSessionSummary()]);
    ctx.broadcastPatch(baseRevision);
    return { ok: true, revision: ctx.data.state.revision, affectedCount: targets.length };
  }

  async function handleSimulateUrlDecision(
    command: Extract<WorkspaceCommand, { type: 'simulateUrlDecision' }>,
  ): Promise<CommandOutcome> {
    const targetWin =
      (command.windowId !== undefined
        ? ctx.data.state.windows.find((w) => w.windowId === command.windowId)
        : undefined) ??
      ctx.data.state.windows.find((w) => w.focused) ??
      ctx.data.state.windows[0];
    const emptyWin: WindowTreeSnapshot = targetWin ?? {
      windowId: 0,
      focused: true,
      pinnedTabs: [],
      groups: [],
      ungrouped: [],
    };
    const compiledRules = compileGroupingRules(
      ctx.data.state.groupingRules ?? [],
      validateDomainWithTldts,
    );
    const simulation = simulateUrlDecision({
      url: command.url,
      ...(command.openerTabId !== undefined ? { openerTabId: command.openerTabId } : {}),
      window: emptyWin,
      settings: ctx.data.state.preferences.grouping,
      compiledRules,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      affinityRecords: ctx.data.affinityRecords,
    });
    return { ok: true, revision: ctx.data.state.revision, simulation };
  }

  async function handlePromoteAffinityToRule(
    command: Extract<WorkspaceCommand, { type: 'promoteAffinityToRule' }>,
  ): Promise<CommandOutcome> {
    const promo = computeRulePromotions(
      ctx.data.affinityRecords,
      ctx.data.state.groupingRules ?? [],
      ctx.data.dismissedPromotions,
    ).find((p) => p.id === command.promotionId);
    if (!promo) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'PROMOTION_NOT_FOUND', message: 'Rule promotion is no longer active.' },
      };
    }
    const maxPriority = (ctx.data.state.groupingRules ?? []).reduce(
      (max, r) => Math.max(max, r.priority),
      0,
    );
    const nextRule: GroupingRule = {
      id: ctx.nextId(() => `promo-rule-${ctx.adapter.now()}`),
      pattern: promo.pattern,
      groupTitle: promo.groupTitle,
      color: promo.color,
      priority: Math.min(9999, maxPriority + 1),
      enabled: true,
    };
    const compiled = compileGroupingRule(nextRule, validateDomainWithTldts);
    if (!compiled.ok) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'INVALID_RULE_PATTERN', message: compiled.message },
      };
    }
    await applyRulesUpdateLocked([...(ctx.data.state.groupingRules ?? []), nextRule], true);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleDismissRulePromotion(
    command: Extract<WorkspaceCommand, { type: 'dismissRulePromotion' }>,
  ): Promise<CommandOutcome> {
    ctx.data.dismissedPromotions.add(command.promotionId);
    const baseRevision = ctx.data.state.revision;
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      rulePromotions: reconcile.computePromotions(
        ctx.data.state.groupingRules ?? [],
        ctx.data.state.preferences,
      ),
      lastUpdatedAt: ctx.adapter.now(),
    };
    await Promise.all([ctx.persistDismissedPromotions(), ctx.persistSessionSummary()]);
    ctx.broadcastPatch(baseRevision);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleToggleTabManualLock(
    command: Extract<WorkspaceCommand, { type: 'toggleTabManualLock' }>,
  ): Promise<CommandOutcome> {
    const shouldLock =
      command.locked !== undefined
        ? command.locked
        : !ctx.data.manualLockedNodeIds.has(command.nodeId);
    if (shouldLock) {
      const isLiveTab = ctx.data.state.windows.some(
        (w) => findNodeInWindow(w, command.nodeId)?.kind === 'tab',
      );
      if (!isLiveTab) {
        return {
          ok: false,
          revision: ctx.data.state.revision,
          error: {
            code: 'NODE_NOT_FOUND',
            message: `Unknown tab node: ${command.nodeId}`,
          },
        };
      }
      ctx.data.manualLockedNodeIds.add(command.nodeId);
    } else {
      ctx.data.manualLockedNodeIds.delete(command.nodeId);
    }
    const baseRevision = ctx.data.state.revision;
    ctx.data.state = {
      ...ctx.data.state,
      revision: baseRevision + 1,
      lockedTabNodeIds: Array.from(ctx.data.manualLockedNodeIds),
      suggestions: reconcile.computeWorkspaceSuggestions(
        ctx.data.state.windows,
        ctx.data.state.preferences,
        ctx.data.state.groupingRules ?? [],
      ),
      lastUpdatedAt: ctx.adapter.now(),
    };
    await Promise.all([ctx.persistManualLocks(), ctx.persistSessionSummary()]);
    ctx.broadcastPatch(baseRevision);
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleUpdatePreferences(
    command: Extract<WorkspaceCommand, { type: 'updatePreferences' }>,
  ): Promise<CommandOutcome> {
    await applyPreferenceUpdateLocked(command.patch, true);
    return { ok: true, revision: ctx.data.state.revision };
  }

  return {
    recordLocalRuleEcho,
    consumeLocalRuleEcho,
    applyRulesUpdateLocked,
    applyPreferenceUpdateLocked,
    handleAddGroupingRule,
    handleUpdateGroupingRule,
    handleDeleteGroupingRule,
    handleReorderGroupingRules,
    handleApplyGroupingRules,
    handleAcceptSuggestion,
    handleDismissSuggestion,
    handleDismissAllSuggestions,
    handleSimulateUrlDecision,
    handlePromoteAffinityToRule,
    handleDismissRulePromotion,
    handleToggleTabManualLock,
    handleUpdatePreferences,
  };
}

export type GroupingCommands = ReturnType<typeof createGroupingCommands>;
