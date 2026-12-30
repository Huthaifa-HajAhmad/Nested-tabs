import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ackToCommandResult,
  buildAckMessage,
  parseClientMessage,
  parseServerMessage,
  type ServerMessage,
  type WorkspaceCommand,
} from '../../src/core/protocol';
import type { SimulatedUrlDecision, WorkspaceState } from '../../src/core/types';
import {
  createWorkspaceClientStore,
  type ExtensionClientBridge,
  type UiPortLike,
} from '../../src/ui/client-store';

const ALL_COMMANDS = {
  activateTab: { type: 'activateTab', tabId: 1, windowId: 1 },
  toggleMuteTab: { type: 'toggleMuteTab', tabId: 1 },
  closeTab: { type: 'closeTab', tabId: 1 },
  toggleChromeGroupCollapse: { type: 'toggleChromeGroupCollapse', groupId: 10, collapsed: true },
  toggleNodeCollapse: { type: 'toggleNodeCollapse', nodeId: 'n1', collapsed: false },
  updatePreferences: {
    type: 'updatePreferences',
    patch: { appearance: { density: 'ultra' } },
  },
  resync: { type: 'resync' },
  createFolder: { type: 'createFolder', windowId: 1, parentId: null, title: 'Docs' },
  renameFolder: { type: 'renameFolder', nodeId: 'f1', title: 'Specs' },
  deleteFolder: { type: 'deleteFolder', nodeId: 'f1' },
  indentNode: { type: 'indentNode', nodeId: 'n1' },
  outdentNode: { type: 'outdentNode', nodeId: 'n1' },
  moveNodeToParent: {
    type: 'moveNodeToParent',
    nodeId: 'n1',
    targetParentId: 'f1',
    targetIndex: 0,
    moveMode: 'subtree',
  },
  moveNodeAcrossWindows: {
    type: 'moveNodeAcrossWindows',
    nodeId: 'n1',
    targetWindowId: 2,
    targetParentId: null,
    targetIndex: 1,
    moveMode: 'node-only',
  },
  undo: { type: 'undo' },
  redo: { type: 'redo' },
  closeSubtree: { type: 'closeSubtree', nodeId: 'f1' },
  restoreRecoverySnapshot: {
    type: 'restoreRecoverySnapshot',
    snapshotId: 'snap-1',
    mode: 'missing',
  },
  previewSnapshotRestore: { type: 'previewSnapshotRestore', snapshotId: 'snap-1' },
  dismissRecoverySnapshot: { type: 'dismissRecoverySnapshot', snapshotId: 'snap-1' },
  toggleGroupKeepOpen: { type: 'toggleGroupKeepOpen', groupNodeId: 'grp-1', keepOpen: true },
  applyFocusMode: { type: 'applyFocusMode', windowId: 1 },
  setWindowGroupsCollapsed: { type: 'setWindowGroupsCollapsed', windowId: 1, collapsed: true },
  createTabInNewGroup: {
    type: 'createTabInNewGroup',
    windowId: 1,
    title: 'New',
    color: 'cyan',
    url: 'https://example.com',
    active: true,
  },
  addGroupingRule: {
    type: 'addGroupingRule',
    pattern: 'github.com',
    groupTitle: 'Code',
    folderTitle: 'PRs',
    color: 'purple',
    priority: 10,
    enabled: true,
  },
  updateGroupingRule: {
    type: 'updateGroupingRule',
    ruleId: 'r1',
    patch: { enabled: false, folderTitle: null },
  },
  deleteGroupingRule: { type: 'deleteGroupingRule', ruleId: 'r1' },
  reorderGroupingRules: { type: 'reorderGroupingRules', orderedRuleIds: ['r2', 'r1'] },
  applyGroupingRules: { type: 'applyGroupingRules', windowId: 1, scope: 'ungrouped' },
  createManualSnapshot: { type: 'createManualSnapshot', label: 'Backup', scrubQueryParams: true },
  exportSnapshotJson: {
    type: 'exportSnapshotJson',
    snapshotId: 'snap-1',
    scrubQueryParams: true,
    includeRules: false,
  },
  importSnapshotJson: {
    type: 'importSnapshotJson',
    json: '{}',
    label: 'Imported',
    scrubQueryParams: true,
    importRules: true,
  },
  acceptSuggestion: { type: 'acceptSuggestion', suggestionId: 'sug-1' },
  dismissSuggestion: { type: 'dismissSuggestion', suggestionId: 'sug-1' },
  dismissAllSuggestions: { type: 'dismissAllSuggestions', windowId: 1 },
  simulateUrlDecision: {
    type: 'simulateUrlDecision',
    url: 'https://github.com/org/repo',
    windowId: 1,
    openerTabId: 2,
  },
  promoteAffinityToRule: { type: 'promoteAffinityToRule', promotionId: 'promo-1' },
  dismissRulePromotion: { type: 'dismissRulePromotion', promotionId: 'promo-1' },
  toggleTabManualLock: { type: 'toggleTabManualLock', nodeId: 't1', locked: true },
  discardIdleTabs: { type: 'discardIdleTabs', windowId: 1 },
  closeDuplicateTabs: { type: 'closeDuplicateTabs', windowId: 1 },
} satisfies Record<WorkspaceCommand['type'], WorkspaceCommand>;

function createFakeClientBridge(options: {
  onPortCommand?: (
    commandId: string,
    payload: WorkspaceCommand,
    emit: (msg: unknown) => void,
  ) => void;
  sendRuntimeCommand?: (
    payload: WorkspaceCommand,
    commandId: string,
  ) => Promise<ServerMessage | null>;
}) {
  let messageListener: ((msg: unknown) => void) | null = null;
  let disconnectListener: (() => void) | null = null;

  const port: UiPortLike = {
    postMessage: vi.fn((msg) => {
      if (msg.type === 'command' && options.onPortCommand && messageListener) {
        options.onPortCommand(msg.commandId, msg.payload, messageListener);
      }
    }),
    disconnect: vi.fn(),
    onMessage: {
      addListener(fn) {
        messageListener = fn;
      },
    },
    onDisconnect: {
      addListener(fn) {
        disconnectListener = fn;
      },
    },
  };

  const bridge: ExtensionClientBridge = {
    connect: vi.fn(() => port),
    getSessionSummary: vi.fn(async (): Promise<WorkspaceState | null> => null),
    sendRuntimeCommand: vi.fn(options.sendRuntimeCommand ?? (async () => null)),
    openOptionsPage: vi.fn(),
    isContextValid: vi.fn(() => true),
  };

  return {
    bridge,
    port,
    emitDisconnect: () => disconnectListener?.(),
  };
}

describe('protocol contracts (41 commands)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('round-trips all 41 WorkspaceCommand variants through client parsing, ack building, server parsing, and port vs fallback parity', async () => {
    const entries = Object.entries(ALL_COMMANDS) as Array<
      [WorkspaceCommand['type'], WorkspaceCommand]
    >;
    expect(entries).toHaveLength(41);

    for (const [cmdType, payload] of entries) {
      const commandId = `cmd-${cmdType}`;
      const parsedClient = parseClientMessage({ type: 'command', commandId, payload });
      expect(parsedClient).not.toBeNull();
      expect(parsedClient?.type).toBe('command');
      if (parsedClient?.type === 'command') {
        expect(parsedClient.payload.type).toBe(cmdType);
      }

      const okAck = buildAckMessage(commandId, { ok: true, revision: 5, affectedCount: 1 });
      const parsedOkAck = parseServerMessage(okAck);
      expect(parsedOkAck?.type).toBe('ack');
      if (parsedOkAck?.type === 'ack') {
        expect(ackToCommandResult(parsedOkAck)).toEqual({
          ok: true,
          revision: 5,
          affectedCount: 1,
        });
      }

      const errAck = buildAckMessage(commandId, {
        ok: false,
        revision: 5,
        error: { code: 'TEST_ERR', message: 'fail' },
      });
      const parsedErrAck = parseServerMessage(errAck);
      expect(parsedErrAck?.type).toBe('ack');
      if (parsedErrAck?.type === 'ack') {
        expect(ackToCommandResult(parsedErrAck)).toEqual({
          ok: false,
          revision: 5,
          error: { code: 'TEST_ERR', message: 'fail' },
        });
      }
    }

    const simulation: SimulatedUrlDecision = {
      url: 'https://github.com/org/repo',
      verdict: 'would-auto',
      targetGroupNodeId: 'grp-1',
      targetGroupTitle: 'Code',
      targetFolderTitle: 'PRs',
      score: 80,
      runnerUpScore: 20,
      margin: 60,
      reasons: ['Workspace org/repo'],
      signals: [{ id: 'workspace', label: 'Structured Workspace', points: 35, max: 35 }],
    };

    const richPayloads = [
      {
        ok: true as const,
        revision: 9,
        affectedCount: 3,
        exportedJson: '{"ok":true}',
        snapshotId: 'snap-9',
        simulation,
      },
      {
        ok: false as const,
        revision: 9,
        error: { code: 'LOCKED', message: 'Tab is locked.' },
      },
    ];

    for (const outcome of richPayloads) {
      const portFake = createFakeClientBridge({
        onPortCommand: (id, _payload, emit) => emit(buildAckMessage(id, outcome)),
      });
      const portStore = createWorkspaceClientStore(portFake.bridge);
      portStore.start();
      const portRes = await portStore.sendCommand({ type: 'resync' });
      portStore.dispose();

      const fallbackFake = createFakeClientBridge({
        sendRuntimeCommand: async (_payload, id) => buildAckMessage(id, outcome),
      });
      const fallbackStore = createWorkspaceClientStore(fallbackFake.bridge);
      const fallbackRes = await fallbackStore.sendCommand({ type: 'resync' });
      fallbackStore.dispose();

      expect(portRes).toEqual(outcome);
      expect(fallbackRes).toEqual(portRes);
    }
  });

  it('rejects malformed ack shapes', () => {
    expect(
      parseServerMessage({
        type: 'ack',
        commandId: 'c1',
        ok: true,
        revision: 1,
        error: { code: 'E', message: 'M' },
      }),
    ).toBeNull();

    expect(
      parseServerMessage({
        type: 'ack',
        commandId: 'c1',
        ok: false,
        revision: 1,
      }),
    ).toBeNull();

    expect(
      parseServerMessage({
        type: 'ack',
        commandId: 'c1',
        ok: false,
        revision: 1,
        affectedCount: 2,
        error: { code: 'E', message: 'M' },
      }),
    ).toBeNull();

    expect(
      parseServerMessage({
        type: 'ack',
        commandId: 'c1',
        ok: true,
        revision: 1,
        extra: 1,
      }),
    ).toBeNull();

    expect(
      parseServerMessage({
        type: 'ack',
        commandId: 'c1',
        ok: false,
        revision: 1,
        exportedJson: '{}',
        error: { code: 'E', message: 'M' },
      }),
    ).toBeNull();

    expect(
      parseServerMessage({
        type: 'ack',
        commandId: 'c1',
        ok: false,
        revision: 1,
        snapshotId: 'snap-1',
        error: { code: 'E', message: 'M' },
      }),
    ).toBeNull();

    expect(
      parseServerMessage({
        type: 'ack',
        commandId: 'c1',
        ok: false,
        revision: 1,
        simulation: {
          url: 'https://example.com',
          verdict: 'excluded',
          score: 0,
          runnerUpScore: 0,
          margin: 0,
          reasons: [],
          signals: [],
        },
        error: { code: 'E', message: 'M' },
      }),
    ).toBeNull();
  });

  it('enforces discriminated SimulatedUrlDecision variants inside ack messages', () => {
    const base = {
      url: 'https://example.com',
      score: 50,
      runnerUpScore: 10,
      margin: 40,
      reasons: [],
      signals: [],
    };
    const wrap = (simulation: unknown) => ({
      type: 'ack',
      commandId: 'sim-1',
      ok: true,
      revision: 1,
      simulation,
    });

    expect(
      parseServerMessage(wrap({ ...base, verdict: 'excluded', targetGroupTitle: 'Nope' })),
    ).toBeNull();
    expect(
      parseServerMessage(wrap({ ...base, verdict: 'deferred-transit', targetGroupTitle: 'Nope' })),
    ).toBeNull();
    expect(parseServerMessage(wrap({ ...base, verdict: 'rule-match' }))).toBeNull();
    expect(
      parseServerMessage(wrap({ ...base, verdict: 'rule-match', targetGroupTitle: 'Work' })),
    ).not.toBeNull();

    for (const verdict of ['auto-assign', 'would-auto', 'suggest'] as const) {
      expect(parseServerMessage(wrap({ ...base, verdict, targetGroupTitle: 'Work' }))).toBeNull();
      expect(parseServerMessage(wrap({ ...base, verdict, targetGroupNodeId: 'grp-1' }))).toBeNull();
      expect(
        parseServerMessage(
          wrap({ ...base, verdict, targetGroupNodeId: 'grp-1', targetGroupTitle: 'Work' }),
        ),
      ).not.toBeNull();
    }

    expect(parseServerMessage(wrap({ ...base, verdict: 'no-action' }))).not.toBeNull();
    expect(
      parseServerMessage(
        wrap({
          ...base,
          verdict: 'no-action',
          targetGroupNodeId: 'grp-1',
          targetGroupTitle: 'Work',
          targetFolderTitle: 'Sub',
        }),
      ),
    ).not.toBeNull();
  });

  it('returns revision: undefined for local timeout, disconnect, and NO_RESPONSE failures', async () => {
    const timeoutFake = createFakeClientBridge({});
    const timeoutStore = createWorkspaceClientStore(timeoutFake.bridge, { commandTimeoutMs: 50 });
    timeoutStore.start();
    const timeoutPromise = timeoutStore.sendCommand({ type: 'resync' });
    await vi.advanceTimersByTimeAsync(60);
    const timeoutRes = await timeoutPromise;
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.revision).toBeUndefined();
    if (!timeoutRes.ok) expect(timeoutRes.error.code).toBe('COMMAND_TIMEOUT');
    timeoutStore.dispose();

    const dcFake = createFakeClientBridge({});
    const dcStore = createWorkspaceClientStore(dcFake.bridge);
    dcStore.start();
    const dcPromise = dcStore.sendCommand({ type: 'resync' });
    dcFake.emitDisconnect();
    const dcRes = await dcPromise;
    expect(dcRes.ok).toBe(false);
    expect(dcRes.revision).toBeUndefined();
    if (!dcRes.ok) expect(dcRes.error.code).toBe('DISCONNECTED');
    dcStore.dispose();

    const noRespFake = createFakeClientBridge({ sendRuntimeCommand: async () => null });
    const noRespStore = createWorkspaceClientStore(noRespFake.bridge);
    const noRespRes = await noRespStore.sendCommand({ type: 'resync' });
    expect(noRespRes.ok).toBe(false);
    expect(noRespRes.revision).toBeUndefined();
    if (!noRespRes.ok) expect(noRespRes.error.code).toBe('NO_RESPONSE');
    noRespStore.dispose();
  });
});
