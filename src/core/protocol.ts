import * as v from 'valibot';
import {
  AssistedSuggestionSchema,
  GroupingRulePatchSchema,
  GroupingRuleSchema,
  MoveModeSchema,
  PartialPreferencesSchema,
  PreferencesSchema,
  RecoverySnapshotMetaSchema,
  RulePromotionCandidateSchema,
  SimulatedUrlDecisionSchema,
  TabGroupColorSchema,
  UndoSummarySchema,
  WindowTreeSnapshotSchema,
  WorkspaceStateSchema,
} from './schemas';
import type {
  AssistedSuggestion,
  GroupingRule,
  MoveMode,
  PartialPreferences,
  Preferences,
  RecoverySnapshotMeta,
  RulePromotionCandidate,
  SimulatedUrlDecision,
  TabGroupColor,
  UndoSummary,
  WindowTreeSnapshot,
  WorkspaceState,
} from './types';

export const PORT_NAME = 'nested-tabs-ui';
export const LOCAL_PREFERENCES_KEY = 'nt_preferences_v1';
export const LOCAL_RULES_KEY = 'nt_grouping_rules_v1';
export const SESSION_SUMMARY_KEY = 'nt_session_summary_v1';
export const SESSION_BINDINGS_KEY = 'nt_bindings_v1';
export const SESSION_COLLAPSED_KEY = 'nt_collapsed_v1';
export const SESSION_FOCUS_ROOTS_KEY = 'nt_focus_roots_v1';
export const SESSION_DISMISSED_SUGGESTIONS_KEY = 'nt_dismissed_suggestions_v1';
export const LOCAL_AFFINITY_KEY = 'nt_affinity_v1';
export const SESSION_MANUAL_LOCKS_KEY = 'nt_manual_locks_v1';
export const SESSION_TAB_ACTIVITY_KEY = 'nt_tab_activity_v1';
export const SESSION_DISMISSED_PROMOTIONS_KEY = 'nt_dismissed_promotions_v1';
export const IDLE_DISCARD_ALARM_NAME = 'nt-idle-discard-v1';

export type WorkspaceCommand =
  | { type: 'activateTab'; tabId: number; windowId: number }
  | { type: 'toggleMuteTab'; tabId: number }
  | { type: 'closeTab'; tabId: number }
  | { type: 'toggleChromeGroupCollapse'; groupId: number; collapsed: boolean }
  | { type: 'toggleNodeCollapse'; nodeId: string; collapsed: boolean }
  | { type: 'updatePreferences'; patch: PartialPreferences }
  | { type: 'resync' }
  | { type: 'createFolder'; windowId: number; parentId?: string | null; title?: string }
  | { type: 'renameFolder'; nodeId: string; title: string }
  | { type: 'deleteFolder'; nodeId: string }
  | { type: 'indentNode'; nodeId: string }
  | { type: 'outdentNode'; nodeId: string }
  | {
      type: 'moveNodeToParent';
      nodeId: string;
      targetParentId: string | null;
      targetIndex?: number;
      moveMode?: MoveMode;
    }
  | {
      type: 'moveNodeAcrossWindows';
      nodeId: string;
      targetWindowId: number;
      targetParentId: string | null;
      targetIndex?: number;
      moveMode?: MoveMode;
    }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'closeSubtree'; nodeId: string }
  | { type: 'restoreRecoverySnapshot'; snapshotId: string }
  | { type: 'dismissRecoverySnapshot'; snapshotId: string }
  | { type: 'toggleGroupKeepOpen'; groupNodeId: string; keepOpen?: boolean }
  | { type: 'applyFocusMode'; windowId?: number }
  | { type: 'setWindowGroupsCollapsed'; windowId: number; collapsed: boolean }
  | {
      type: 'createTabInNewGroup';
      windowId: number;
      title?: string;
      color?: TabGroupColor;
      url?: string;
      active?: boolean;
    }
  | {
      type: 'addGroupingRule';
      pattern: string;
      groupTitle: string;
      folderTitle?: string;
      color?: TabGroupColor;
      priority?: number;
      enabled?: boolean;
    }
  | {
      type: 'updateGroupingRule';
      ruleId: string;
      patch: {
        pattern?: string;
        groupTitle?: string;
        folderTitle?: string | null;
        color?: TabGroupColor;
        priority?: number;
        enabled?: boolean;
      };
    }
  | { type: 'deleteGroupingRule'; ruleId: string }
  | { type: 'reorderGroupingRules'; orderedRuleIds: string[] }
  | { type: 'applyGroupingRules'; windowId?: number; scope?: 'ungrouped' | 'all' }
  | { type: 'createManualSnapshot'; label?: string; scrubQueryParams?: boolean }
  | {
      type: 'exportSnapshotJson';
      snapshotId?: string;
      scrubQueryParams?: boolean;
      includeRules?: boolean;
    }
  | {
      type: 'importSnapshotJson';
      json: string;
      label?: string;
      scrubQueryParams?: boolean;
      importRules?: boolean;
    }
  | { type: 'acceptSuggestion'; suggestionId: string }
  | { type: 'dismissSuggestion'; suggestionId: string }
  | { type: 'dismissAllSuggestions'; windowId?: number }
  | { type: 'simulateUrlDecision'; url: string; windowId?: number; openerTabId?: number }
  | { type: 'promoteAffinityToRule'; promotionId: string }
  | { type: 'dismissRulePromotion'; promotionId: string }
  | { type: 'toggleTabManualLock'; nodeId: string; locked?: boolean }
  | { type: 'discardIdleTabs'; windowId?: number }
  | { type: 'closeDuplicateTabs'; windowId?: number };

export type ClientMessage =
  | { type: 'subscribe'; lastKnownRevision?: number }
  | { type: 'command'; commandId: string; payload: WorkspaceCommand };

export interface CommandError {
  code: string;
  message: string;
}

export type ServerMessage =
  | { type: 'snapshot'; state: WorkspaceState }
  | {
      type: 'patch';
      baseRevision: number;
      revision: number;
      windows: WindowTreeSnapshot[];
      preferences: Preferences;
      lastUpdatedAt: number;
      recoverySnapshots?: RecoverySnapshotMeta[];
      undoSummary?: UndoSummary;
      groupingRules?: GroupingRule[];
      suggestions?: AssistedSuggestion[];
      rulePromotions?: RulePromotionCandidate[];
      lockedTabNodeIds?: string[];
    }
  | {
      type: 'ack';
      commandId: string;
      ok: boolean;
      revision: number;
      affectedCount?: number;
      exportedJson?: string;
      snapshotId?: string;
      simulation?: SimulatedUrlDecision;
      error?: CommandError;
    };

export const WorkspaceCommandSchema = v.variant('type', [
  v.object({ type: v.literal('activateTab'), tabId: v.number(), windowId: v.number() }),
  v.object({ type: v.literal('toggleMuteTab'), tabId: v.number() }),
  v.object({ type: v.literal('closeTab'), tabId: v.number() }),
  v.object({
    type: v.literal('toggleChromeGroupCollapse'),
    groupId: v.number(),
    collapsed: v.boolean(),
  }),
  v.object({
    type: v.literal('toggleNodeCollapse'),
    nodeId: v.string(),
    collapsed: v.boolean(),
  }),
  v.object({ type: v.literal('updatePreferences'), patch: PartialPreferencesSchema }),
  v.object({ type: v.literal('resync') }),
  v.object({
    type: v.literal('createFolder'),
    windowId: v.number(),
    parentId: v.optional(v.nullable(v.string())),
    title: v.optional(v.string()),
  }),
  v.object({ type: v.literal('renameFolder'), nodeId: v.string(), title: v.string() }),
  v.object({ type: v.literal('deleteFolder'), nodeId: v.string() }),
  v.object({ type: v.literal('indentNode'), nodeId: v.string() }),
  v.object({ type: v.literal('outdentNode'), nodeId: v.string() }),
  v.object({
    type: v.literal('moveNodeToParent'),
    nodeId: v.string(),
    targetParentId: v.nullable(v.string()),
    targetIndex: v.optional(v.number()),
    moveMode: v.optional(MoveModeSchema),
  }),
  v.object({
    type: v.literal('moveNodeAcrossWindows'),
    nodeId: v.string(),
    targetWindowId: v.number(),
    targetParentId: v.nullable(v.string()),
    targetIndex: v.optional(v.number()),
    moveMode: v.optional(MoveModeSchema),
  }),
  v.object({ type: v.literal('undo') }),
  v.object({ type: v.literal('redo') }),
  v.object({ type: v.literal('closeSubtree'), nodeId: v.string() }),
  v.object({ type: v.literal('restoreRecoverySnapshot'), snapshotId: v.string() }),
  v.object({ type: v.literal('dismissRecoverySnapshot'), snapshotId: v.string() }),
  v.object({
    type: v.literal('toggleGroupKeepOpen'),
    groupNodeId: v.string(),
    keepOpen: v.optional(v.boolean()),
  }),
  v.object({ type: v.literal('applyFocusMode'), windowId: v.optional(v.number()) }),
  v.object({
    type: v.literal('setWindowGroupsCollapsed'),
    windowId: v.number(),
    collapsed: v.boolean(),
  }),
  v.object({
    type: v.literal('createTabInNewGroup'),
    windowId: v.number(),
    title: v.optional(v.string()),
    color: v.optional(TabGroupColorSchema),
    url: v.optional(v.string()),
    active: v.optional(v.boolean()),
  }),
  v.object({
    type: v.literal('addGroupingRule'),
    pattern: v.string(),
    groupTitle: v.string(),
    folderTitle: v.optional(v.string()),
    color: v.optional(TabGroupColorSchema),
    priority: v.optional(v.number()),
    enabled: v.optional(v.boolean()),
  }),
  v.object({
    type: v.literal('updateGroupingRule'),
    ruleId: v.string(),
    patch: GroupingRulePatchSchema,
  }),
  v.object({ type: v.literal('deleteGroupingRule'), ruleId: v.string() }),
  v.object({ type: v.literal('reorderGroupingRules'), orderedRuleIds: v.array(v.string()) }),
  v.object({
    type: v.literal('applyGroupingRules'),
    windowId: v.optional(v.number()),
    scope: v.optional(v.picklist(['ungrouped', 'all'])),
  }),
  v.object({
    type: v.literal('createManualSnapshot'),
    label: v.optional(v.string()),
    scrubQueryParams: v.optional(v.boolean()),
  }),
  v.object({
    type: v.literal('exportSnapshotJson'),
    snapshotId: v.optional(v.string()),
    scrubQueryParams: v.optional(v.boolean()),
    includeRules: v.optional(v.boolean()),
  }),
  v.object({
    type: v.literal('importSnapshotJson'),
    json: v.string(),
    label: v.optional(v.string()),
    scrubQueryParams: v.optional(v.boolean()),
    importRules: v.optional(v.boolean()),
  }),
  v.object({ type: v.literal('acceptSuggestion'), suggestionId: v.string() }),
  v.object({ type: v.literal('dismissSuggestion'), suggestionId: v.string() }),
  v.object({ type: v.literal('dismissAllSuggestions'), windowId: v.optional(v.number()) }),
  v.object({
    type: v.literal('simulateUrlDecision'),
    url: v.string(),
    windowId: v.optional(v.number()),
    openerTabId: v.optional(v.number()),
  }),
  v.object({ type: v.literal('promoteAffinityToRule'), promotionId: v.string() }),
  v.object({ type: v.literal('dismissRulePromotion'), promotionId: v.string() }),
  v.object({
    type: v.literal('toggleTabManualLock'),
    nodeId: v.string(),
    locked: v.optional(v.boolean()),
  }),
  v.object({ type: v.literal('discardIdleTabs'), windowId: v.optional(v.number()) }),
  v.object({ type: v.literal('closeDuplicateTabs'), windowId: v.optional(v.number()) }),
]);

export const ClientMessageSchema = v.variant('type', [
  v.object({
    type: v.literal('subscribe'),
    lastKnownRevision: v.optional(v.number()),
  }),
  v.object({
    type: v.literal('command'),
    commandId: v.string(),
    payload: WorkspaceCommandSchema,
  }),
]);

export const ServerMessageSchema = v.variant('type', [
  v.object({
    type: v.literal('snapshot'),
    state: WorkspaceStateSchema,
  }),
  v.object({
    type: v.literal('patch'),
    baseRevision: v.number(),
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
  }),
  v.object({
    type: v.literal('ack'),
    commandId: v.string(),
    ok: v.boolean(),
    revision: v.number(),
    affectedCount: v.optional(v.number()),
    exportedJson: v.optional(v.string()),
    snapshotId: v.optional(v.string()),
    simulation: v.optional(SimulatedUrlDecisionSchema),
    error: v.optional(
      v.object({
        code: v.string(),
        message: v.string(),
      }),
    ),
  }),
]);

export function parseClientMessage(input: unknown): ClientMessage | null {
  const result = v.safeParse(ClientMessageSchema, input);
  return result.success ? result.output : null;
}

export function parseServerMessage(input: unknown): ServerMessage | null {
  const result = v.safeParse(ServerMessageSchema, input);
  return result.success ? (result.output as ServerMessage) : null;
}
