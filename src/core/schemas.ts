import * as v from 'valibot';
import type { GroupingRule, PartialPreferences, Preferences } from './types';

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

export const DensityPresetSchema = v.picklist(['ultra', 'compact', 'native', 'comfortable']);
export const RowActionModeSchema = v.picklist(['hover', 'always']);
export const ActiveRowStyleSchema = v.picklist(['pill', 'accent-bar']);
export const ThemePreferenceSchema = v.picklist(['auto', 'dark', 'light']);
export const CloseParentPolicySchema = v.picklist(['promote', 'close-subtree']);
export const GroupingModeSchema = v.picklist(['manual', 'assisted', 'auto']);
export const MoveModeSchema = v.picklist(['subtree', 'node-only']);

export const UndoSummarySchema = v.object({
  canUndo: v.boolean(),
  canRedo: v.boolean(),
  undoLabel: v.optional(v.string()),
  redoLabel: v.optional(v.string()),
});

export const AppearanceSettingsSchema = v.object({
  density: DensityPresetSchema,
  showConnectors: v.boolean(),
  rowActions: RowActionModeSchema,
  activeRowStyle: ActiveRowStyleSchema,
  theme: ThemePreferenceSchema,
});

export const BehaviorSettingsSchema = v.object({
  closeParentPolicy: CloseParentPolicySchema,
  nestUnderOpener: v.boolean(),
});

export const FocusSettingsSchema = v.object({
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

export const GroupingSettingsSchema = v.pipe(
  GroupingSettingsObjectSchema,
  v.check(
    (g) => g.suggestThreshold <= g.autoThreshold,
    'suggestThreshold must not exceed autoThreshold.',
  ),
);

export const LifecycleSettingsSchema = v.object({
  idleDiscardEnabled: v.boolean(),
  idleDiscardMinutes: v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(240)),
  showDuplicateBadges: v.boolean(),
});

export const DecisionSignalContributionSchema = v.object({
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

export const SimulatedUrlDecisionSchema = v.object({
  url: v.string(),
  verdict: v.picklist([
    'excluded',
    'deferred-transit',
    'rule-match',
    'auto-assign',
    'would-auto',
    'suggest',
    'no-action',
  ]),
  targetGroupNodeId: v.optional(v.string()),
  targetGroupTitle: v.optional(v.string()),
  targetFolderTitle: v.optional(v.string()),
  score: v.number(),
  runnerUpScore: v.number(),
  margin: v.number(),
  reasons: v.array(v.string()),
  signals: v.array(DecisionSignalContributionSchema),
  note: v.optional(v.string()),
});

export const AssistedSuggestionSchema = v.object({
  id: v.string(),
  windowId: v.number(),
  tabNodeId: v.string(),
  tabId: v.number(),
  tabTitle: v.string(),
  tabUrl: v.string(),
  targetGroupNodeId: v.optional(v.string()),
  targetGroupTitle: v.string(),
  targetGroupColor: TabGroupColorSchema,
  targetFolderNodeId: v.optional(v.string()),
  targetFolderTitle: v.optional(v.string()),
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

export const PreferencesSchema = v.object({
  appearance: AppearanceSettingsSchema,
  behavior: BehaviorSettingsSchema,
  focus: FocusSettingsSchema,
  grouping: v.optional(GroupingSettingsSchema, DEFAULT_GROUPING_SETTINGS),
  lifecycle: v.optional(LifecycleSettingsSchema, DEFAULT_LIFECYCLE_SETTINGS),
});

export const PartialPreferencesSchema = v.object({
  appearance: v.optional(v.partial(AppearanceSettingsSchema)),
  behavior: v.optional(v.partial(BehaviorSettingsSchema)),
  focus: v.optional(v.partial(FocusSettingsSchema)),
  grouping: v.optional(v.partial(GroupingSettingsObjectSchema)),
  lifecycle: v.optional(v.partial(LifecycleSettingsSchema)),
});

export const PinnedTabItemSchema = v.object({
  nodeId: v.string(),
  tabId: v.number(),
  title: v.string(),
  url: v.string(),
  favIconUrl: v.optional(v.string()),
  active: v.boolean(),
  audible: v.boolean(),
  muted: v.boolean(),
  discarded: v.boolean(),
});

export interface TreeNodeSchemaShape {
  nodeId: string;
  kind: 'tab' | 'folder';
  title: string;
  collapsed: boolean;
  children: TreeNodeSchemaShape[];
  tabId?: number;
  url?: string;
  favIconUrl?: string;
  active?: boolean;
  audible?: boolean;
  muted?: boolean;
  discarded?: boolean;
  splitViewId?: number;
}

const BaseTreeNodeSchema: v.GenericSchema<TreeNodeSchemaShape> = v.lazy(() =>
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
      favIconUrl: v.optional(v.string()),
      active: v.boolean(),
      audible: v.boolean(),
      muted: v.boolean(),
      discarded: v.boolean(),
      collapsed: v.boolean(),
      splitViewId: v.optional(v.number()),
      children: v.array(BaseTreeNodeSchema),
    }),
  ]),
);

export const GroupNodeSchema = v.object({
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
  ungroupedCollapsed: v.optional(v.boolean()),
});

export const RecoverySnapshotMetaSchema = v.object({
  id: v.string(),
  createdAt: v.number(),
  reason: v.picklist(['ambiguous_restart', 'manual', 'imported']),
  label: v.optional(v.string()),
  scrubbedQueryParams: v.optional(v.boolean()),
  windowCount: v.number(),
  tabCount: v.number(),
  folderCount: v.number(),
});

export const GroupingRuleSchema = v.object({
  id: v.string(),
  pattern: v.string(),
  groupTitle: v.string(),
  folderTitle: v.optional(v.string()),
  color: TabGroupColorSchema,
  priority: v.number(),
  enabled: v.boolean(),
});

export const GroupingRulePatchSchema = v.object({
  pattern: v.optional(v.string()),
  groupTitle: v.optional(v.string()),
  folderTitle: v.optional(v.nullable(v.string())),
  color: v.optional(TabGroupColorSchema),
  priority: v.optional(v.number()),
  enabled: v.optional(v.boolean()),
});

export const WorkspaceStateSchema = v.object({
  revision: v.number(),
  windows: v.array(WindowTreeSnapshotSchema),
  preferences: PreferencesSchema,
  lastUpdatedAt: v.number(),
  recoverySnapshots: v.optional(v.array(RecoverySnapshotMetaSchema)),
  undoSummary: v.optional(UndoSummarySchema),
  groupingRules: v.optional(v.array(GroupingRuleSchema)),
  suggestions: v.optional(v.array(AssistedSuggestionSchema)),
  rulePromotions: v.optional(v.array(RulePromotionCandidateSchema)),
  lockedTabNodeIds: v.optional(v.array(v.string())),
});

export function parseGroupingRules(input: unknown): GroupingRule[] {
  if (!Array.isArray(input)) return [];
  const valid: GroupingRule[] = [];
  for (const item of input) {
    const res = v.safeParse(GroupingRuleSchema, item);
    if (res.success) {
      valid.push(res.output as GroupingRule);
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
  }),
  focus: Object.freeze({
    enabled: false,
    keepOpenGroupIds: Object.freeze([]) as unknown as string[],
  }),
  grouping: DEFAULT_GROUPING_SETTINGS,
  lifecycle: DEFAULT_LIFECYCLE_SETTINGS,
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
  };
}

export function parsePreferencesPatch(input: unknown): PartialPreferences | null {
  const result = v.safeParse(PartialPreferencesSchema, input);
  return result.success ? result.output : null;
}
