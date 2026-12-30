import * as v from 'valibot';
import type { WorkspaceCommand } from './protocol';

export const MAX_DIAGNOSTIC_RECORDS = 200;

const DIAGNOSTIC_KINDS = [
  'sw.hydrate',
  'sw.reconcile',
  'sw.command',
  'sw.event',
  'sw.alarm',
  'sw.smart_auto',
  'sw.port',
  'sw.retry',
  'sw.storage',
] as const;

const DIAGNOSTIC_OUTCOMES = [
  'ok',
  'error',
  'skipped',
  'deferred',
  'connected',
  'disconnected',
  'warm',
  'cold_recovery',
  'ambiguous_recovery',
] as const;

export const DIAGNOSTIC_COMMAND_NAMES = [
  'activateTab',
  'toggleMuteTab',
  'closeTab',
  'toggleChromeGroupCollapse',
  'toggleNodeCollapse',
  'updatePreferences',
  'resync',
  'createFolder',
  'renameFolder',
  'deleteFolder',
  'indentNode',
  'outdentNode',
  'moveNodeToParent',
  'moveNodeAcrossWindows',
  'undo',
  'redo',
  'closeSubtree',
  'restoreRecoverySnapshot',
  'previewSnapshotRestore',
  'dismissRecoverySnapshot',
  'toggleGroupKeepOpen',
  'applyFocusMode',
  'setWindowGroupsCollapsed',
  'createTabInNewGroup',
  'addGroupingRule',
  'updateGroupingRule',
  'deleteGroupingRule',
  'reorderGroupingRules',
  'applyGroupingRules',
  'createManualSnapshot',
  'exportSnapshotJson',
  'importSnapshotJson',
  'acceptSuggestion',
  'dismissSuggestion',
  'dismissAllSuggestions',
  'simulateUrlDecision',
  'promoteAffinityToRule',
  'dismissRulePromotion',
  'toggleTabManualLock',
  'discardIdleTabs',
  'closeDuplicateTabs',
] as const satisfies readonly WorkspaceCommand['type'][];

const DIAGNOSTIC_ERROR_CODES = [
  'CANNOT_INDENT',
  'CANNOT_OUTDENT',
  'CHROME_ERROR',
  'CHROME_TAB_OP_FAILED',
  'COMMAND_FAILED',
  'COMMAND_TIMEOUT',
  'CREATE_TAB_FAILED',
  'CYCLE_DETECTED',
  'DRAG_LOCK_TIMEOUT',
  'FOLDER_CREATE_FAILED',
  'GROUP_API_UNAVAILABLE',
  'GROUP_CREATE_FAILED',
  'GROUP_FAILED',
  'GROUP_META_FAILED',
  'GROUP_NOT_FOUND',
  'GROUP_NOT_MUTABLE',
  'GROUP_SYNC_FAILED',
  'GROUP_UNAVAILABLE',
  'HYDRATION_FAILED',
  'INVALID_PRIORITY',
  'INVALID_RULE_PATTERN',
  'INVALID_SNAPSHOT_JSON',
  'INVALID_TARGET',
  'INVALID_TITLE',
  'INVALID_URL',
  'NODE_NOT_FOUND',
  'NO_RESPONSE',
  'NOTHING_TO_REDO',
  'NOTHING_TO_UNDO',
  'PARTIAL_RESTORE_FAILED',
  'PROMOTION_NOT_FOUND',
  'RESTORE_FAILED',
  'RULE_NOT_FOUND',
  'SHARED_GROUP',
  'SNAPSHOT_NOT_FOUND',
  'SPLIT_VIEW_PROTECTED',
  'STORAGE_WRITE_FAILED',
  'SUGGESTION_NOT_FOUND',
  'UNSAFE_SNAPSHOT_URL',
  'UNSUPPORTED',
  'UNSUPPORTED_OP',
  'WINDOW_NOT_FOUND',
  'UNKNOWN_ERROR',
] as const;

type DiagnosticKind = (typeof DIAGNOSTIC_KINDS)[number];
type DiagnosticOutcome = (typeof DIAGNOSTIC_OUTCOMES)[number];
type DiagnosticErrorCode = (typeof DIAGNOSTIC_ERROR_CODES)[number];

const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

const NonNegIntSchema = v.pipe(v.number(), v.integer(), v.minValue(0));

const DiagnosticRecordSchema = v.strictObject({
  seq: NonNegIntSchema,
  tsSec: NonNegIntSchema,
  kind: v.picklist(DIAGNOSTIC_KINDS),
  outcome: v.picklist(DIAGNOSTIC_OUTCOMES),
  command: v.exactOptional(v.picklist(DIAGNOSTIC_COMMAND_NAMES)),
  errorCode: v.exactOptional(v.picklist(DIAGNOSTIC_ERROR_CODES)),
  durationMs: v.exactOptional(NonNegIntSchema),
  windowCount: v.exactOptional(NonNegIntSchema),
  tabCount: v.exactOptional(NonNegIntSchema),
  groupCount: v.exactOptional(NonNegIntSchema),
  eventCount: v.exactOptional(NonNegIntSchema),
  retryAttempts: v.exactOptional(NonNegIntSchema),
});

const DiagnosticBufferSchema = v.strictObject({
  version: v.literal(1),
  records: v.array(DiagnosticRecordSchema),
});

export type DiagnosticRecord = v.InferOutput<typeof DiagnosticRecordSchema>;

export interface DiagnosticRecordInput {
  seq: number;
  nowMs: number;
  kind: DiagnosticKind;
  outcome: DiagnosticOutcome;
  command?: WorkspaceCommand['type'];
  errorCode?: string;
  durationMs?: number;
  windowCount?: number;
  tabCount?: number;
  groupCount?: number;
  eventCount?: number;
  retryAttempts?: number;
}

interface DiagnosticExportPayload {
  format: 'nested-tabs-diagnostics';
  version: 1;
  extensionVersion: string;
  exportedAtSec: number;
  summary: {
    recordCount: number;
    errorCount: number;
  };
  records: DiagnosticRecord[];
}

function toSafeNonNegInt(raw: number | undefined, round: 'floor' | 'round'): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
  return round === 'round' ? Math.round(raw) : Math.floor(raw);
}

function toSafeCommand(raw: string | undefined): WorkspaceCommand['type'] | undefined {
  const allCommandsCovered: Exclude<
    WorkspaceCommand['type'],
    (typeof DIAGNOSTIC_COMMAND_NAMES)[number]
  > extends never
    ? true
    : never = true;
  if (!allCommandsCovered || raw === undefined) return undefined;
  return DIAGNOSTIC_COMMAND_NAMES.find((name) => name === raw);
}

export function normalizeDiagnosticErrorCode(raw: string | undefined): DiagnosticErrorCode {
  if (typeof raw !== 'string') return 'UNKNOWN_ERROR';
  return DIAGNOSTIC_ERROR_CODES.find((code) => code === raw) ?? 'UNKNOWN_ERROR';
}

export function createDiagnosticRecord(input: DiagnosticRecordInput): DiagnosticRecord {
  const seq = toSafeNonNegInt(input.seq, 'floor') ?? 0;
  const tsSec = toSafeNonNegInt(input.nowMs / 1000, 'floor') ?? 0;
  const command = toSafeCommand(input.command);
  const errorCode =
    input.errorCode !== undefined ? normalizeDiagnosticErrorCode(input.errorCode) : undefined;
  const durationMs = toSafeNonNegInt(input.durationMs, 'round');
  const windowCount = toSafeNonNegInt(input.windowCount, 'floor');
  const tabCount = toSafeNonNegInt(input.tabCount, 'floor');
  const groupCount = toSafeNonNegInt(input.groupCount, 'floor');
  const eventCount = toSafeNonNegInt(input.eventCount, 'floor');
  const retryAttempts = toSafeNonNegInt(input.retryAttempts, 'floor');

  return {
    seq,
    tsSec,
    kind: input.kind,
    outcome: input.outcome,
    ...(command !== undefined ? { command } : {}),
    ...(errorCode !== undefined ? { errorCode } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(windowCount !== undefined ? { windowCount } : {}),
    ...(tabCount !== undefined ? { tabCount } : {}),
    ...(groupCount !== undefined ? { groupCount } : {}),
    ...(eventCount !== undefined ? { eventCount } : {}),
    ...(retryAttempts !== undefined ? { retryAttempts } : {}),
  };
}

export function appendDiagnosticRecord(
  existing: readonly DiagnosticRecord[],
  record: DiagnosticRecord,
): DiagnosticRecord[] {
  const next = [...existing, record];
  return next.length > MAX_DIAGNOSTIC_RECORDS ? next.slice(-MAX_DIAGNOSTIC_RECORDS) : next;
}

export function parseDiagnosticBuffer(raw: unknown): DiagnosticRecord[] {
  const parsed = v.safeParse(DiagnosticBufferSchema, raw);
  if (!parsed.success) return [];
  const records = parsed.output.records;
  return records.length > MAX_DIAGNOSTIC_RECORDS ? records.slice(-MAX_DIAGNOSTIC_RECORDS) : records;
}

export function sanitizeExtensionVersion(raw: string | undefined): string {
  const versionCandidate = raw?.trim() ?? '';
  return versionCandidate && versionCandidate.length <= 32 && SEMVER_RE.test(versionCandidate)
    ? versionCandidate
    : 'unknown';
}

export function buildDiagnosticExportPayload(input: {
  records: readonly DiagnosticRecord[];
  extensionVersion?: string;
  nowMs: number;
}): DiagnosticExportPayload {
  const validated = parseDiagnosticBuffer({ version: 1, records: input.records });
  const extensionVersion = sanitizeExtensionVersion(input.extensionVersion);
  const errorCount = validated.reduce((sum, rec) => sum + (rec.outcome === 'error' ? 1 : 0), 0);
  return {
    format: 'nested-tabs-diagnostics',
    version: 1,
    extensionVersion,
    exportedAtSec: toSafeNonNegInt(input.nowMs / 1000, 'floor') ?? 0,
    summary: {
      recordCount: validated.length,
      errorCount,
    },
    records: validated,
  };
}

export function formatDiagnosticsJson(payload: DiagnosticExportPayload): string {
  return JSON.stringify(payload, null, 2);
}
