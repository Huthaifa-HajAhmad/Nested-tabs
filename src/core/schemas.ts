import * as v from 'valibot';
import type { AffinityRecord, GroupingRule, Preferences, TreeNode } from './types';

export const TabGroupColorSchema = v.picklist([
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
]);

const DensityPresetSchema = v.picklist(['ultra', 'compact', 'native', 'comfortable']);
const RowActionModeSchema = v.picklist(['hover', 'always']);
const ActiveRowStyleSchema = v.picklist(['pill', 'accent-bar']);
const ThemePreferenceSchema = v.picklist(['auto', 'dark', 'light']);
const CloseParentPolicySchema = v.picklist(['promote', 'close-subtree']);
const GroupingModeSchema = v.picklist(['manual', 'assisted', 'auto']);
export const MoveModeSchema = v.picklist(['subtree', 'node-only']);

export const UndoSummarySchema = v.object({
  canUndo: v.boolean(),
  canRedo: v.boolean(),
  undoLabel: v.exactOptional(v.string()),
  redoLabel: v.exactOptional(v.string()),
});

const AppearanceSettingsSchema = v.object({
  density: DensityPresetSchema,
  showConnectors: v.boolean(),
  rowActions: RowActionModeSchema,
  activeRowStyle: ActiveRowStyleSchema,
  theme: ThemePreferenceSchema,
});

const BehaviorSettingsSchema = v.object({
  closeParentPolicy: CloseParentPolicySchema,
  nestUnderOpener: v.boolean(),
  groupNewTabs: v.optional(v.boolean(), false),
});

const FocusSettingsSchema = v.object({
  enabled: v.boolean(),
  keepOpenGroupIds: v.array(v.string()),
});

const GroupingSettingsObjectSchema = v.object({
  mode: GroupingModeSchema,
  autoThreshold: v.pipe(v.number(), v.integer(), v.minValue(55), v.maxValue(95)),
  minMargin: v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(40)),
  suggestThreshold: v.pipe(v.number(), v.integer(), v.minValue(20), v.maxValue(70)),
  settleDebounceMs: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(250), v.maxValue(2000)),
    750,
  ),
  rulePromotionPrompts: v.optional(v.boolean(), true),
});

const GroupingSettingsSchema = v.pipe(
  GroupingSettingsObjectSchema,
  v.check(
    (g) => g.suggestThreshold <= g.autoThreshold,
    'suggestThreshold must not exceed autoThreshold.',
  ),
);

const LifecycleSettingsSchema = v.object({
  idleDiscardEnabled: v.boolean(),
  idleDiscardMinutes: v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(240)),
  showDuplicateBadges: v.boolean(),
});

const SnapshotIntervalSchema = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(168));

const SnapshotSettingsSchema = v.object({
  scheduleEnabled: v.boolean(),
  intervalHours: SnapshotIntervalSchema,
});

export const RestorePreviewSchema = v.object({
  allTabs: v.number(),
  allWindows: v.number(),
  missingTabs: v.number(),
  missingWindows: v.number(),
  blockedTabs: v.number(),
});

const DecisionSignalContributionSchema = v.object({
  id: v.picklist(['rule', 'workspace', 'opener', 'domain', 'lexical', 'affinity', 'conflict']),
  label: v.string(),
  points: v.number(),
  max: v.number(),
});

export const RulePromotionCandidateSchema = v.object({
  id: v.string(),
  pattern: v.string(),
  groupTitle: v.string(),
  color: TabGroupColorSchema,
  accepted: v.number(),
  rejected: v.number(),
  ratio: v.number(),
});

const SimulatedDecisionBaseEntries = {
  url: v.string(),
  score: v.number(),
  runnerUpScore: v.number(),
  margin: v.number(),
  reasons: v.array(v.string()),
  signals: v.array(DecisionSignalContributionSchema),
  note: v.exactOptional(v.string()),
};

export const SimulatedUrlDecisionSchema = v.variant('verdict', [
  v.strictObject({
    ...SimulatedDecisionBaseEntries,
    verdict: v.literal('excluded'),
  }),
  v.strictObject({
    ...SimulatedDecisionBaseEntries,
    verdict: v.literal('deferred-transit'),
  }),
  v.object({
    ...SimulatedDecisionBaseEntries,
    verdict: v.literal('rule-match'),
    targetGroupNodeId: v.exactOptional(v.string()),
    targetGroupTitle: v.string(),
    targetFolderTitle: v.exactOptional(v.string()),
  }),
  v.object({
    ...SimulatedDecisionBaseEntries,
    verdict: v.literal('auto-assign'),
    targetGroupNodeId: v.string(),
    targetGroupTitle: v.string(),
    targetFolderTitle: v.exactOptional(v.string()),
  }),
  v.object({
    ...SimulatedDecisionBaseEntries,
    verdict: v.literal('would-auto'),
    targetGroupNodeId: v.string(),
    targetGroupTitle: v.string(),
    targetFolderTitle: v.exactOptional(v.string()),
  }),
  v.object({
    ...SimulatedDecisionBaseEntries,
    verdict: v.literal('suggest'),
    targetGroupNodeId: v.string(),
    targetGroupTitle: v.string(),
    targetFolderTitle: v.exactOptional(v.string()),
  }),
  v.object({
    ...SimulatedDecisionBaseEntries,
    verdict: v.literal('no-action'),
    targetGroupNodeId: v.exactOptional(v.string()),
    targetGroupTitle: v.exactOptional(v.string()),
    targetFolderTitle: v.exactOptional(v.string()),
  }),
]);

export const AssistedSuggestionSchema = v.object({
  id: v.string(),
  windowId: v.number(),
  tabNodeId: v.string(),
  tabId: v.number(),
  tabTitle: v.string(),
  tabUrl: v.string(),
  targetGroupNodeId: v.exactOptional(v.string()),
  targetGroupTitle: v.string(),
  targetGroupColor: TabGroupColorSchema,
  targetFolderNodeId: v.exactOptional(v.string()),
  targetFolderTitle: v.exactOptional(v.string()),
  score: v.number(),
  runnerUpScore: v.number(),
  margin: v.number(),
  band: v.picklist(['rule-match', 'would-auto', 'suggest']),
  reasons: v.array(v.string()),
  signals: v.array(DecisionSignalContributionSchema),
  dismissKey: v.string(),
});

export const DEFAULT_GROUPING_SETTINGS = Object.freeze({
  mode: 'assisted' as const,
  autoThreshold: 75,
  minMargin: 20,
  suggestThreshold: 45,
  settleDebounceMs: 750,
  rulePromotionPrompts: true,
});

export const DEFAULT_LIFECYCLE_SETTINGS = Object.freeze({
  idleDiscardEnabled: false,
  idleDiscardMinutes: 30,
  showDuplicateBadges: true,
});

const DEFAULT_SNAPSHOT_SETTINGS = Object.freeze({
  scheduleEnabled: true,
  intervalHours: 24,
});

export const PreferencesSchema = v.object({
  appearance: AppearanceSettingsSchema,
  behavior: BehaviorSettingsSchema,
  focus: FocusSettingsSchema,
  grouping: v.optional(GroupingSettingsSchema, DEFAULT_GROUPING_SETTINGS),
  lifecycle: v.optional(LifecycleSettingsSchema, DEFAULT_LIFECYCLE_SETTINGS),
  snapshots: v.optional(SnapshotSettingsSchema, DEFAULT_SNAPSHOT_SETTINGS),
});

export const PartialPreferencesSchema = v.object({
  appearance: v.exactOptional(
    v.object({
      density: v.exactOptional(DensityPresetSchema),
      showConnectors: v.exactOptional(v.boolean()),
      rowActions: v.exactOptional(RowActionModeSchema),
      activeRowStyle: v.exactOptional(ActiveRowStyleSchema),
      theme: v.exactOptional(ThemePreferenceSchema),
    }),
  ),
  behavior: v.exactOptional(
    v.object({
      closeParentPolicy: v.exactOptional(CloseParentPolicySchema),
      nestUnderOpener: v.exactOptional(v.boolean()),
      groupNewTabs: v.exactOptional(v.boolean()),
    }),
  ),
  focus: v.exactOptional(
    v.object({
      enabled: v.exactOptional(v.boolean()),
      keepOpenGroupIds: v.exactOptional(v.array(v.string())),
    }),
  ),
  grouping: v.exactOptional(
    v.object({
      mode: v.exactOptional(GroupingModeSchema),
      autoThreshold: v.exactOptional(v.pipe(v.number(), v.integer(), v.minValue(55), v.maxValue(95))),
      minMargin: v.exactOptional(v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(40))),
      suggestThreshold: v.exactOptional(
        v.pipe(v.number(), v.integer(), v.minValue(20), v.maxValue(70)),
      ),
      settleDebounceMs: v.exactOptional(
        v.pipe(v.number(), v.integer(), v.minValue(250), v.maxValue(2000)),
      ),
      rulePromotionPrompts: v.exactOptional(v.boolean()),
    }),
  ),
  lifecycle: v.exactOptional(
    v.object({
      idleDiscardEnabled: v.exactOptional(v.boolean()),
      idleDiscardMinutes: v.exactOptional(
        v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(240)),
      ),
      showDuplicateBadges: v.exactOptional(v.boolean()),
    }),
  ),
  snapshots: v.exactOptional(
    v.object({
      scheduleEnabled: v.exactOptional(v.boolean()),
      intervalHours: v.exactOptional(SnapshotIntervalSchema),
    }),
  ),
});

const PinnedTabItemSchema = v.object({
  nodeId: v.string(),
  tabId: v.number(),
  title: v.string(),
  url: v.string(),
  favIconUrl: v.exactOptional(v.string()),
  active: v.boolean(),
  audible: v.boolean(),
  muted: v.boolean(),
  discarded: v.boolean(),
});

const BaseTreeNodeSchema: v.GenericSchema<TreeNode> = v.lazy(() =>
  v.union([
    v.object({
      nodeId: v.string(),
      kind: v.literal('folder'),
      title: v.string(),
      collapsed: v.boolean(),
      children: v.array(BaseTreeNodeSchema),
    }),
    v.object({
      nodeId: v.string(),
      kind: v.literal('tab'),
      tabId: v.number(),
      title: v.string(),
      url: v.string(),
      favIconUrl: v.exactOptional(v.string()),
      active: v.boolean(),
      audible: v.boolean(),
      muted: v.boolean(),
      discarded: v.boolean(),
      collapsed: v.boolean(),
      splitViewId: v.exactOptional(v.number()),
      children: v.array(BaseTreeNodeSchema),
    }),
  ]),
);

const GroupNodeSchema = v.object({
  nodeId: v.string(),
  kind: v.literal('group'),
  chromeGroupId: v.number(),
  title: v.string(),
  color: TabGroupColorSchema,
  collapsed: v.boolean(),
  shared: v.boolean(),
  children: v.array(BaseTreeNodeSchema),
});

export const WindowTreeSnapshotSchema = v.object({
  windowId: v.number(),
  focused: v.boolean(),
  pinnedTabs: v.array(PinnedTabItemSchema),
  groups: v.array(GroupNodeSchema),
  ungrouped: v.array(BaseTreeNodeSchema),
  ungroupedCollapsed: v.exactOptional(v.boolean()),
});

export const RecoverySnapshotMetaSchema = v.object({
  id: v.string(),
  createdAt: v.number(),
  reason: v.picklist(['ambiguous_restart', 'manual', 'imported', 'baseline', 'scheduled']),
  label: v.exactOptional(v.string()),
  scrubbedQueryParams: v.exactOptional(v.boolean()),
  windowCount: v.number(),
  tabCount: v.number(),
  folderCount: v.number(),
});

export const GroupingRuleSchema = v.object({
  id: v.string(),
  pattern: v.string(),
  groupTitle: v.string(),
  folderTitle: v.exactOptional(v.string()),
  color: TabGroupColorSchema,
  priority: v.number(),
  enabled: v.boolean(),
});

export const GroupingRulePatchSchema = v.object({
  pattern: v.exactOptional(v.string()),
  groupTitle: v.exactOptional(v.string()),
  folderTitle: v.exactOptional(v.nullable(v.string())),
  color: v.exactOptional(TabGroupColorSchema),
  priority: v.exactOptional(v.number()),
  enabled: v.exactOptional(v.boolean()),
});

export const WorkspaceStateSchema = v.object({
  revision: v.number(),
  windows: v.array(WindowTreeSnapshotSchema),
  preferences: PreferencesSchema,
  lastUpdatedAt: v.number(),
  recoverySnapshots: v.exactOptional(v.array(RecoverySnapshotMetaSchema)),
  undoSummary: v.exactOptional(UndoSummarySchema),
  groupingRules: v.exactOptional(v.array(GroupingRuleSchema)),
  suggestions: v.exactOptional(v.array(AssistedSuggestionSchema)),
  rulePromotions: v.exactOptional(v.array(RulePromotionCandidateSchema)),
  lockedTabNodeIds: v.exactOptional(v.array(v.string())),
});

const NonNegativeFiniteNumberSchema = v.pipe(
  v.number(),
  v.check((n) => Number.isFinite(n) && n >= 0, 'Expected non-negative finite number.'),
);

const AffinityRecordSchema = v.object({
  key: v.string(),
  source: v.picklist(['workspace', 'domain']),
  pattern: v.string(),
  groupTitle: v.string(),
  color: TabGroupColorSchema,
  accepted: NonNegativeFiniteNumberSchema,
  rejected: NonNegativeFiniteNumberSchema,
  updatedAt: NonNegativeFiniteNumberSchema,
});

export function parseAffinityRecords(raw: unknown): AffinityRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: AffinityRecord[] = [];
  for (const item of raw) {
    const res = v.safeParse(AffinityRecordSchema, item);
    if (res.success) {
      out.push({
        key: res.output.key,
        source: res.output.source,
        pattern: res.output.pattern,
        groupTitle: res.output.groupTitle,
        color: res.output.color,
        accepted: Math.floor(res.output.accepted),
        rejected: Math.floor(res.output.rejected),
        updatedAt: Math.floor(res.output.updatedAt),
      });
    }
  }
  if (out.length > 500) {
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out.slice(0, 500);
  }
  return out;
}

export function parseGroupingRules(input: unknown): GroupingRule[] {
  if (!Array.isArray(input)) return [];
  const valid: GroupingRule[] = [];
  for (const item of input) {
    const res = v.safeParse(GroupingRuleSchema, item);
    if (res.success) {
      valid.push(res.output);
    }
  }
  return valid;
}

export const DEFAULT_PREFERENCES: Preferences = Object.freeze({
  appearance: Object.freeze({
    density: 'compact',
    showConnectors: true,
    rowActions: 'hover',
    activeRowStyle: 'pill',
    theme: 'auto',
  }),
  behavior: Object.freeze({
    closeParentPolicy: 'promote',
    nestUnderOpener: true,
    groupNewTabs: false,
  }),
  focus: Object.freeze({
    enabled: false,
    keepOpenGroupIds: Object.freeze([]) as unknown as string[],
  }),
  grouping: DEFAULT_GROUPING_SETTINGS,
  lifecycle: DEFAULT_LIFECYCLE_SETTINGS,
  snapshots: DEFAULT_SNAPSHOT_SETTINGS,
});

function pickValid<T>(schema: v.GenericSchema<unknown, T>, value: unknown, fallback: T): T {
  const result = v.safeParse(schema, value);
  return result.success ? result.output : fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function mergePreferences(input: unknown, base: Preferences = DEFAULT_PREFERENCES): Preferences {
  const root = asRecord(input);
  const appearance = asRecord(root.appearance);
  const behavior = asRecord(root.behavior);
  const focus = asRecord(root.focus);
  const grouping = asRecord(root.grouping);
  const lifecycle = asRecord(root.lifecycle);
  const snapshots = asRecord(root.snapshots);

  const rawKeepOpen = focus.keepOpenGroupIds;
  const keepOpenGroupIds = Array.isArray(rawKeepOpen)
    ? rawKeepOpen.filter((item): item is string => typeof item === 'string')
    : [...base.focus.keepOpenGroupIds];

  const autoThreshold = pickValid(
    v.pipe(v.number(), v.integer(), v.minValue(55), v.maxValue(95)),
    grouping.autoThreshold,
    base.grouping.autoThreshold,
  );
  const minMargin = pickValid(
    v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(40)),
    grouping.minMargin,
    base.grouping.minMargin,
  );
  const rawSuggest = pickValid(
    v.pipe(v.number(), v.integer(), v.minValue(20), v.maxValue(70)),
    grouping.suggestThreshold,
    base.grouping.suggestThreshold,
  );

  return {
    appearance: {
      density: pickValid(DensityPresetSchema, appearance.density, base.appearance.density),
      showConnectors: pickValid(v.boolean(), appearance.showConnectors, base.appearance.showConnectors),
      rowActions: pickValid(RowActionModeSchema, appearance.rowActions, base.appearance.rowActions),
      activeRowStyle: pickValid(ActiveRowStyleSchema, appearance.activeRowStyle, base.appearance.activeRowStyle),
      theme: pickValid(ThemePreferenceSchema, appearance.theme, base.appearance.theme),
    },
    behavior: {
      closeParentPolicy: pickValid(
        CloseParentPolicySchema,
        behavior.closeParentPolicy,
        base.behavior.closeParentPolicy,
      ),
      nestUnderOpener: pickValid(
        v.boolean(),
        behavior.nestUnderOpener,
        base.behavior.nestUnderOpener,
      ),
      groupNewTabs: pickValid(v.boolean(), behavior.groupNewTabs, base.behavior.groupNewTabs),
    },
    focus: {
      enabled: pickValid(v.boolean(), focus.enabled, base.focus.enabled),
      keepOpenGroupIds,
    },
    grouping: {
      mode: pickValid(GroupingModeSchema, grouping.mode, base.grouping.mode),
      autoThreshold,
      minMargin,
      suggestThreshold: Math.min(rawSuggest, autoThreshold),
      settleDebounceMs: pickValid(
        v.pipe(v.number(), v.integer(), v.minValue(250), v.maxValue(2000)),
        grouping.settleDebounceMs,
        base.grouping.settleDebounceMs,
      ),
      rulePromotionPrompts: pickValid(
        v.boolean(),
        grouping.rulePromotionPrompts,
        base.grouping.rulePromotionPrompts,
      ),
    },
    lifecycle: {
      idleDiscardEnabled: pickValid(
        v.boolean(),
        lifecycle.idleDiscardEnabled,
        base.lifecycle.idleDiscardEnabled,
      ),
      idleDiscardMinutes: pickValid(
        v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(240)),
        lifecycle.idleDiscardMinutes,
        base.lifecycle.idleDiscardMinutes,
      ),
      showDuplicateBadges: pickValid(
        v.boolean(),
        lifecycle.showDuplicateBadges,
        base.lifecycle.showDuplicateBadges,
      ),
    },
    snapshots: {
      scheduleEnabled: pickValid(
        v.boolean(),
        snapshots.scheduleEnabled,
        base.snapshots.scheduleEnabled,
      ),
      intervalHours: pickValid(
        SnapshotIntervalSchema,
        snapshots.intervalHours,
        base.snapshots.intervalHours,
      ),
    },
  };
}
