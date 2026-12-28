import * as v from 'valibot';
import {
  MoveModeSchema,
  PartialPreferencesSchema,
  PreferencesSchema,
  RecoverySnapshotMetaSchema,
  UndoSummarySchema,
  WindowTreeSnapshotSchema,
  WorkspaceStateSchema,
} from './schemas';
import type {
  MoveMode,
  PartialPreferences,
  Preferences,
  RecoverySnapshotMeta,
  UndoSummary,
  WindowTreeSnapshot,
  WorkspaceState,
} from './types';

export const PORT_NAME = 'nested-tabs-ui';
export const LOCAL_PREFERENCES_KEY = 'nt_preferences_v1';
export const SESSION_SUMMARY_KEY = 'nt_session_summary_v1';
export const SESSION_BINDINGS_KEY = 'nt_bindings_v1';
export const SESSION_COLLAPSED_KEY = 'nt_collapsed_v1';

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
  | { type: 'dismissRecoverySnapshot'; snapshotId: string };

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
    }
  | {
      type: 'ack';
      commandId: string;
      ok: boolean;
      revision: number;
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
  }),
  v.object({
    type: v.literal('ack'),
    commandId: v.string(),
    ok: v.boolean(),
    revision: v.number(),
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
