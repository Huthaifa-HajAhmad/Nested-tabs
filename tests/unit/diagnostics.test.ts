import { describe, expect, it } from 'vitest';
import {
  appendDiagnosticRecord,
  buildDiagnosticExportPayload,
  createDiagnosticRecord,
  DIAGNOSTIC_COMMAND_NAMES,
  formatDiagnosticsJson,
  MAX_DIAGNOSTIC_RECORDS,
  normalizeDiagnosticErrorCode,
  parseDiagnosticBuffer,
  sanitizeExtensionVersion,
  type DiagnosticRecord,
} from '../../src/core/diagnostics';
import { SESSION_DIAGNOSTICS_KEY, type WorkspaceCommand } from '../../src/core/protocol';

describe('strict allowlist session diagnostics', () => {
  it('exposes the dedicated session storage key', () => {
    expect(SESSION_DIAGNOSTICS_KEY).toBe('nt_diagnostics_v1');
  });

  it('covers every WorkspaceCommand type in DIAGNOSTIC_COMMAND_NAMES', () => {
    const exhaustive = {
      activateTab: true,
      toggleMuteTab: true,
      closeTab: true,
      toggleChromeGroupCollapse: true,
      toggleNodeCollapse: true,
      updatePreferences: true,
      resync: true,
      createFolder: true,
      renameFolder: true,
      deleteFolder: true,
      indentNode: true,
      outdentNode: true,
      moveNodeToParent: true,
      moveNodeAcrossWindows: true,
      undo: true,
      redo: true,
      closeSubtree: true,
      restoreRecoverySnapshot: true,
      previewSnapshotRestore: true,
      dismissRecoverySnapshot: true,
      toggleGroupKeepOpen: true,
      applyFocusMode: true,
      setWindowGroupsCollapsed: true,
      createTabInNewGroup: true,
      addGroupingRule: true,
      updateGroupingRule: true,
      deleteGroupingRule: true,
      reorderGroupingRules: true,
      applyGroupingRules: true,
      createManualSnapshot: true,
      exportSnapshotJson: true,
      importSnapshotJson: true,
      acceptSuggestion: true,
      dismissSuggestion: true,
      dismissAllSuggestions: true,
      simulateUrlDecision: true,
      promoteAffinityToRule: true,
      dismissRulePromotion: true,
      toggleTabManualLock: true,
      discardIdleTabs: true,
      closeDuplicateTabs: true,
    } satisfies Record<WorkspaceCommand['type'], true>;

    expect(new Set(DIAGNOSTIC_COMMAND_NAMES)).toEqual(new Set(Object.keys(exhaustive)));
  });

  it('strips arbitrary keys, URLs, credentials, stack traces, and unknown error codes while coarsening timestamps', () => {
    const sensitiveUrl = 'https://user:secret@private.corp.internal/payroll?token=abc123';
    const rawStack = 'Error: boom at chrome-extension://abc/background.js:42:9';
    const rawInput = {
      seq: 7.9,
      nowMs: 1_798_539_262_987,
      kind: 'sw.command' as const,
      outcome: 'error' as const,
      command: 'simulateUrlDecision' as const,
      errorCode: `${sensitiveUrl} ${rawStack}`,
      durationMs: 14.7,
      windowCount: -2,
      tabCount: Number.NaN,
      groupCount: Number.POSITIVE_INFINITY,
      eventCount: 3.4,
      retryAttempts: 2,
      url: sensitiveUrl,
      title: 'Confidential Payroll',
      message: rawStack,
      nodeId: 'secret-node-uuid',
    };

    const rec = createDiagnosticRecord(rawInput);
    const json = JSON.stringify(rec);

    expect(rec.seq).toBe(7);
    expect(rec.tsSec).toBe(1_798_539_262);
    expect(rec.errorCode).toBe('UNKNOWN_ERROR');
    expect(rec.durationMs).toBe(15);
    expect(rec.eventCount).toBe(3);
    expect(rec.retryAttempts).toBe(2);
    expect(rec.windowCount).toBeUndefined();
    expect(rec.tabCount).toBeUndefined();
    expect(rec.groupCount).toBeUndefined();

    expect(json).not.toContain('private.corp.internal');
    expect(json).not.toContain('secret');
    expect(json).not.toContain('payroll');
    expect(json).not.toContain('abc123');
    expect(json).not.toContain('Confidential');
    expect(json).not.toContain('background.js');
    expect(json).not.toContain('secret-node-uuid');
  });

  it('normalizes known error codes and coerces anything else to UNKNOWN_ERROR', () => {
    expect(normalizeDiagnosticErrorCode('SHARED_GROUP')).toBe('SHARED_GROUP');
    expect(normalizeDiagnosticErrorCode('DRAG_LOCK_TIMEOUT')).toBe('DRAG_LOCK_TIMEOUT');
    expect(normalizeDiagnosticErrorCode('INVALID_SNAPSHOT_JSON')).toBe('INVALID_SNAPSHOT_JSON');
    expect(normalizeDiagnosticErrorCode('ARBITRARY_SECRET_ERROR')).toBe('UNKNOWN_ERROR');
    expect(normalizeDiagnosticErrorCode('')).toBe('UNKNOWN_ERROR');
    expect(normalizeDiagnosticErrorCode(undefined)).toBe('UNKNOWN_ERROR');
  });

  it('caps the ring buffer at MAX_DIAGNOSTIC_RECORDS (200) keeping the newest records', () => {
    let buffer: DiagnosticRecord[] = [];
    for (let i = 1; i <= 250; i++) {
      buffer = appendDiagnosticRecord(
        buffer,
        createDiagnosticRecord({
          seq: i,
          nowMs: 1_798_539_000_000 + i * 1_000,
          kind: 'sw.event',
          outcome: 'ok',
          eventCount: 1,
        }),
      );
    }

    expect(MAX_DIAGNOSTIC_RECORDS).toBe(200);
    expect(buffer).toHaveLength(200);
    expect(buffer[0]?.seq).toBe(51);
    expect(buffer.at(-1)?.seq).toBe(250);
  });

  it('parseDiagnosticBuffer rejects extra keys, arbitrary errorCode strings, and non-integer metrics', () => {
    const valid = createDiagnosticRecord({
      seq: 1,
      nowMs: 1_798_539_000_000,
      kind: 'sw.hydrate',
      outcome: 'warm',
      windowCount: 2,
      tabCount: 12,
      groupCount: 3,
      durationMs: 9,
    });

    expect(parseDiagnosticBuffer({ version: 1, records: [valid] })).toEqual([valid]);
    expect(
      parseDiagnosticBuffer({ version: 1, records: [{ ...valid, url: 'https://leak.example' }] }),
    ).toEqual([]);
    expect(
      parseDiagnosticBuffer({ version: 1, records: [{ ...valid, errorCode: 'LEAK_TOKEN_123' }] }),
    ).toEqual([]);
    expect(parseDiagnosticBuffer({ version: 1, records: [{ ...valid, durationMs: 1.5 }] })).toEqual(
      [],
    );
    expect(parseDiagnosticBuffer({ version: 2, records: [valid] })).toEqual([]);
    expect(parseDiagnosticBuffer(null)).toEqual([]);
    expect(parseDiagnosticBuffer('corrupt')).toEqual([]);
  });

  it('buildDiagnosticExportPayload clamps invalid extensionVersion and serializes strict v1 export JSON', () => {
    const recOk = createDiagnosticRecord({
      seq: 1,
      nowMs: 1_798_539_100_000,
      kind: 'sw.command',
      outcome: 'ok',
      command: 'resync',
      durationMs: 5,
    });
    const recErr = createDiagnosticRecord({
      seq: 2,
      nowMs: 1_798_539_101_000,
      kind: 'sw.command',
      outcome: 'error',
      command: 'closeTab',
      errorCode: 'CHROME_ERROR',
      durationMs: 3,
    });

    const badVerPayload = buildDiagnosticExportPayload({
      records: [recOk, recErr],
      extensionVersion: 'https://evil.example/version?token=1',
      nowMs: 1_798_539_200_999,
    });
    expect(badVerPayload.extensionVersion).toBe('unknown');
    expect(badVerPayload.exportedAtSec).toBe(1_798_539_200);
    expect(badVerPayload.format).toBe('nested-tabs-diagnostics');
    expect(badVerPayload.version).toBe(1);
    expect(badVerPayload.summary).toEqual({ recordCount: 2, errorCount: 1 });

    const goodVerPayload = buildDiagnosticExportPayload({
      records: [recOk, recErr],
      extensionVersion: '1.2.0',
      nowMs: 1_798_539_200_000,
    });
    expect(goodVerPayload.extensionVersion).toBe('1.2.0');

    const formatted = formatDiagnosticsJson(goodVerPayload);
    expect(JSON.parse(formatted)).toEqual(goodVerPayload);
    expect(formatted).not.toContain('evil.example');
    expect(formatted).not.toContain('token=');
  });

  it('sanitizeExtensionVersion allows valid semver up to 32 chars and clamps everything else to unknown', () => {
    expect(sanitizeExtensionVersion('1.2.0')).toBe('1.2.0');
    expect(sanitizeExtensionVersion(' 1.2.0-beta.1 ')).toBe('1.2.0-beta.1');
    expect(sanitizeExtensionVersion('https://evil.example/version?token=1')).toBe('unknown');
    expect(sanitizeExtensionVersion('')).toBe('unknown');
    expect(sanitizeExtensionVersion(undefined)).toBe('unknown');
    expect(sanitizeExtensionVersion('1'.repeat(33) + '.0.0')).toBe('unknown');
  });
});
