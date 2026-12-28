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

export const PreferencesSchema = v.object({
  appearance: AppearanceSettingsSchema,
  behavior: BehaviorSettingsSchema,
  focus: FocusSettingsSchema,
});

export const PartialPreferencesSchema = v.object({
  appearance: v.optional(v.partial(AppearanceSettingsSchema)),
  behavior: v.optional(v.partial(BehaviorSettingsSchema)),
  focus: v.optional(v.partial(FocusSettingsSchema)),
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

  const rawKeepOpen = focus.keepOpenGroupIds;
  const keepOpenGroupIds = Array.isArray(rawKeepOpen)
    ? rawKeepOpen.filter((item): item is string => typeof item === 'string')
    : [...base.focus.keepOpenGroupIds];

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
  };
}

export function parsePreferencesPatch(input: unknown): PartialPreferences | null {
  const result = v.safeParse(PartialPreferencesSchema, input);
  return result.success ? result.output : null;
}
