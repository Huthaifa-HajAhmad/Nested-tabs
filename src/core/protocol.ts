import * as v from 'valibot';
import {
  AssistedSuggestionSchema,
  GroupingRulePatchSchema,
  GroupingRuleSchema,
  MoveModeSchema,
  PartialPreferencesSchema,
  PreferencesSchema,
  RecoverySnapshotMetaSchema,
  RestorePreviewSchema,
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
  RestoreMode,
  RestorePreview,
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
export const SESSION_DIAGNOSTICS_KEY = 'nt_diagnostics_v1';
export const IDLE_DISCARD_ALARM_NAME = 'nt-idle-discard-v1';
export const SCHEDULED_SNAPSHOT_ALARM_NAME = 'nt-scheduled-snapshot-v1';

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
  | { type: 'restoreRecoverySnapshot'; snapshotId: string; mode?: RestoreMode }
  | { type: 'previewSnapshotRestore'; snapshotId: string }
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
      includePreferences?: boolean;
    }
  | {
      type: 'importSnapshotJson';
      json: string;
      label?: string;
      scrubQueryParams?: boolean;
      importRules?: boolean;
      importPreferences?: boolean;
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

interface CommandSuccessPayload {
  affectedCount?: number;
  exportedJson?: string;
  snapshotId?: string;
  simulation?: SimulatedUrlDecision;
  restorePreview?: RestorePreview;
}

export type CommandOutcome =
  | ({ ok: true; revision: number } & CommandSuccessPayload)
  | { ok: false; revision: number; error: CommandError };

export type CommandResult =
  | ({ ok: true; revision: number } & CommandSuccessPayload)
  | { ok: false; revision?: number; error: CommandError };

type AckMessage =
  | ({ type: 'ack'; commandId: string; ok: true; revision: number } & CommandSuccessPayload)
  | { type: 'ack'; commandId: string; ok: false; revision: number; error: CommandError };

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
  | AckMessage;

const CommandErrorSchema = v.object({
  code: v.string(),
  message: v.string(),
});

const WorkspaceCommandSchema = v.variant('type', [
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
    parentId: v.exactOptional(v.nullable(v.string())),
    title: v.exactOptional(v.string()),
  }),
  v.object({ type: v.literal('renameFolder'), nodeId: v.string(), title: v.string() }),
  v.object({ type: v.literal('deleteFolder'), nodeId: v.string() }),
  v.object({ type: v.literal('indentNode'), nodeId: v.string() }),
  v.object({ type: v.literal('outdentNode'), nodeId: v.string() }),
  v.object({
    type: v.literal('moveNodeToParent'),
    nodeId: v.string(),
    targetParentId: v.nullable(v.string()),
    targetIndex: v.exactOptional(v.number()),
    moveMode: v.exactOptional(MoveModeSchema),
  }),
  v.object({
    type: v.literal('moveNodeAcrossWindows'),
    nodeId: v.string(),
    targetWindowId: v.number(),
    targetParentId: v.nullable(v.string()),
    targetIndex: v.exactOptional(v.number()),
    moveMode: v.exactOptional(MoveModeSchema),
  }),
  v.object({ type: v.literal('undo') }),
  v.object({ type: v.literal('redo') }),
  v.object({ type: v.literal('closeSubtree'), nodeId: v.string() }),
  v.object({
    type: v.literal('restoreRecoverySnapshot'),
    snapshotId: v.string(),
    mode: v.exactOptional(v.picklist(['all', 'missing'])),
  }),
  v.object({ type: v.literal('previewSnapshotRestore'), snapshotId: v.string() }),
  v.object({ type: v.literal('dismissRecoverySnapshot'), snapshotId: v.string() }),
  v.object({
    type: v.literal('toggleGroupKeepOpen'),
    groupNodeId: v.string(),
    keepOpen: v.exactOptional(v.boolean()),
  }),
  v.object({ type: v.literal('applyFocusMode'), windowId: v.exactOptional(v.number()) }),
  v.object({
    type: v.literal('setWindowGroupsCollapsed'),
    windowId: v.number(),
    collapsed: v.boolean(),
  }),
  v.object({
    type: v.literal('createTabInNewGroup'),
    windowId: v.number(),
    title: v.exactOptional(v.string()),
    color: v.exactOptional(TabGroupColorSchema),
    url: v.exactOptional(v.string()),
    active: v.exactOptional(v.boolean()),
  }),
  v.object({
    type: v.literal('addGroupingRule'),
    pattern: v.string(),
    groupTitle: v.string(),
    folderTitle: v.exactOptional(v.string()),
    color: v.exactOptional(TabGroupColorSchema),
    priority: v.exactOptional(v.number()),
    enabled: v.exactOptional(v.boolean()),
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
    windowId: v.exactOptional(v.number()),
    scope: v.exactOptional(v.picklist(['ungrouped', 'all'])),
  }),
  v.object({
    type: v.literal('createManualSnapshot'),
    label: v.exactOptional(v.string()),
    scrubQueryParams: v.exactOptional(v.boolean()),
  }),
  v.object({
    type: v.literal('exportSnapshotJson'),
    snapshotId: v.exactOptional(v.string()),
    scrubQueryParams: v.exactOptional(v.boolean()),
    includeRules: v.exactOptional(v.boolean()),
    includePreferences: v.exactOptional(v.boolean()),
  }),
  v.object({
    type: v.literal('importSnapshotJson'),
    json: v.string(),
    label: v.exactOptional(v.string()),
    scrubQueryParams: v.exactOptional(v.boolean()),
    importRules: v.exactOptional(v.boolean()),
    importPreferences: v.exactOptional(v.boolean()),
  }),
  v.object({ type: v.literal('acceptSuggestion'), suggestionId: v.string() }),
  v.object({ type: v.literal('dismissSuggestion'), suggestionId: v.string() }),
  v.object({ type: v.literal('dismissAllSuggestions'), windowId: v.exactOptional(v.number()) }),
  v.object({
    type: v.literal('simulateUrlDecision'),
    url: v.string(),
    windowId: v.exactOptional(v.number()),
    openerTabId: v.exactOptional(v.number()),
  }),
  v.object({ type: v.literal('promoteAffinityToRule'), promotionId: v.string() }),
  v.object({ type: v.literal('dismissRulePromotion'), promotionId: v.string() }),
  v.object({
    type: v.literal('toggleTabManualLock'),
    nodeId: v.string(),
    locked: v.exactOptional(v.boolean()),
  }),
  v.object({ type: v.literal('discardIdleTabs'), windowId: v.exactOptional(v.number()) }),
  v.object({ type: v.literal('closeDuplicateTabs'), windowId: v.exactOptional(v.number()) }),
]);

const ClientMessageSchema = v.variant('type', [
  v.object({
    type: v.literal('subscribe'),
    lastKnownRevision: v.exactOptional(v.number()),
  }),
  v.object({
    type: v.literal('command'),
    commandId: v.string(),
    payload: WorkspaceCommandSchema,
  }),
]);

const SnapshotServerMessageSchema = v.object({
  type: v.literal('snapshot'),
  state: WorkspaceStateSchema,
});

const PatchServerMessageSchema = v.object({
  type: v.literal('patch'),
  baseRevision: v.number(),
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

const AckOkServerMessageSchema = v.strictObject({
  type: v.literal('ack'),
  commandId: v.string(),
  ok: v.literal(true),
  revision: v.number(),
  affectedCount: v.exactOptional(v.number()),
  exportedJson: v.exactOptional(v.string()),
  snapshotId: v.exactOptional(v.string()),
  simulation: v.exactOptional(SimulatedUrlDecisionSchema),
  restorePreview: v.exactOptional(RestorePreviewSchema),
});

const AckErrorServerMessageSchema = v.strictObject({
  type: v.literal('ack'),
  commandId: v.string(),
  ok: v.literal(false),
  revision: v.number(),
  error: CommandErrorSchema,
});

const ServerMessageSchema = v.union([
  SnapshotServerMessageSchema,
  PatchServerMessageSchema,
  AckOkServerMessageSchema,
  AckErrorServerMessageSchema,
]);

export function buildAckMessage(commandId: string, outcome: CommandOutcome): AckMessage {
  if (outcome.ok) {
    return {
      type: 'ack',
      commandId,
      ok: true,
      revision: outcome.revision,
      ...(outcome.affectedCount !== undefined ? { affectedCount: outcome.affectedCount } : {}),
      ...(outcome.exportedJson !== undefined ? { exportedJson: outcome.exportedJson } : {}),
      ...(outcome.snapshotId !== undefined ? { snapshotId: outcome.snapshotId } : {}),
      ...(outcome.simulation !== undefined ? { simulation: outcome.simulation } : {}),
      ...(outcome.restorePreview !== undefined ? { restorePreview: outcome.restorePreview } : {}),
    };
  }
  return {
    type: 'ack',
    commandId,
    ok: false,
    revision: outcome.revision,
    error: outcome.error,
  };
}

export function ackToCommandResult(ack: AckMessage): CommandResult {
  if (ack.ok) {
    return {
      ok: true,
      revision: ack.revision,
      ...(ack.affectedCount !== undefined ? { affectedCount: ack.affectedCount } : {}),
      ...(ack.exportedJson !== undefined ? { exportedJson: ack.exportedJson } : {}),
      ...(ack.snapshotId !== undefined ? { snapshotId: ack.snapshotId } : {}),
      ...(ack.simulation !== undefined ? { simulation: ack.simulation } : {}),
      ...(ack.restorePreview !== undefined ? { restorePreview: ack.restorePreview } : {}),
    };
  }
  return {
    ok: false,
    revision: ack.revision,
    error: ack.error,
  };
}

export function parseClientMessage(input: unknown): ClientMessage | null {
  const result = v.safeParse(ClientMessageSchema, input);
  return result.success ? result.output : null;
}

export function parseServerMessage(input: unknown): ServerMessage | null {
  const result = v.safeParse(ServerMessageSchema, input);
  return result.success ? result.output : null;
}
