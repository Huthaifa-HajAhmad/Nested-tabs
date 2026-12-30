import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES } from '../../src/core/schemas';
import type { ClientMessage, ServerMessage } from '../../src/core/protocol';
import type { WorkspaceState } from '../../src/core/types';
import {
  createChromeClientBridge,
  createWorkspaceClientStore,
  type ExtensionClientBridge,
  type UiPortLike,
} from '../../src/ui/client-store';

function makeState(revision: number, title = 'Tab A'): WorkspaceState {
  return {
    revision,
    lastUpdatedAt: 1700000000000 + revision,
    preferences: DEFAULT_PREFERENCES,
    windows: [
      {
        windowId: 1,
        focused: true,
        pinnedTabs: [],
        groups: [],
        ungrouped: [
          {
            nodeId: 't-1',
            kind: 'tab',
            tabId: 1,
            title,
            url: 'https://example.com',
            active: true,
            audible: false,
            muted: false,
            discarded: false,
            collapsed: false,
            children: [],
          },
        ],
      },
    ],
  };
}

function createFakeBridge(sessionSummary: WorkspaceState | null = null) {
  const ports: Array<{
    sent: ClientMessage[];
    emitMessage: (msg: ServerMessage) => void;
    emitDisconnect: () => void;
    disconnected: boolean;
  }> = [];
  const runtimeCommands: ClientMessage[] = [];
  const optionsOpened = vi.fn();

  const bridge: ExtensionClientBridge = {
    connect() {
      const msgListeners: Array<(m: unknown) => void> = [];
      const discListeners: Array<() => void> = [];
      const rec = {
        sent: [] as ClientMessage[],
        disconnected: false,
        emitMessage(msg: ServerMessage) {
          msgListeners.forEach((fn) => fn(msg));
        },
        emitDisconnect() {
          rec.disconnected = true;
          discListeners.forEach((fn) => fn());
        },
      };
      ports.push(rec);
      const port: UiPortLike = {
        postMessage(msg) {
          rec.sent.push(msg);
        },
        disconnect() {
          rec.disconnected = true;
        },
        onMessage: {
          addListener(fn) {
            msgListeners.push(fn);
          },
        },
        onDisconnect: {
          addListener(fn) {
            discListeners.push(fn);
          },
        },
      };
      return port;
    },
    async getSessionSummary() {
      return sessionSummary;
    },
    async sendRuntimeCommand(payload, commandId) {
      runtimeCommands.push({ type: 'command', commandId, payload });
      return { type: 'ack', commandId, ok: true, revision: 9 };
    },
    openOptionsPage: optionsOpened,
  };

  return { bridge, ports, runtimeCommands, optionsOpened };
}

describe('createWorkspaceClientStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('hydrates instantly from session summary before port snapshot arrives', async () => {
    const cached = makeState(3, 'Cached Tab');
    const fake = createFakeBridge(cached);
    const store = createWorkspaceClientStore(fake.bridge, { reconnectDelayMs: 50 });

    store.start();
    await Promise.resolve();
    expect(store.getSnapshot().state?.revision).toBe(3);
    expect(store.getSnapshot().state?.windows[0]?.ungrouped[0]?.title).toBe('Cached Tab');

    fake.ports[0]?.emitMessage({ type: 'snapshot', state: makeState(4, 'Live Tab') });
    expect(store.getSnapshot().connectionState).toBe('connected');
    expect(store.getSnapshot().state?.revision).toBe(4);
    store.dispose();
  });

  it('applies contiguous patches and triggers resync on revision gaps', async () => {
    const fake = createFakeBridge();
    const store = createWorkspaceClientStore(fake.bridge, { reconnectDelayMs: 50 });
    const listener = vi.fn();
    store.subscribe(listener);
    store.start();

    fake.ports[0]?.emitMessage({ type: 'snapshot', state: makeState(1, 'v1') });
    fake.ports[0]?.emitMessage({
      type: 'patch',
      baseRevision: 1,
      revision: 2,
      windows: makeState(2, 'v2').windows,
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 2,
    });

    expect(store.getSnapshot().state?.revision).toBe(2);
    expect(store.getSnapshot().state?.windows[0]?.ungrouped[0]?.title).toBe('v2');
    expect(listener).toHaveBeenCalled();

    const sentBefore = fake.ports[0]!.sent.length;
    // Non-contiguous gap: expects baseRevision 2, receives 4
    fake.ports[0]?.emitMessage({
      type: 'patch',
      baseRevision: 4,
      revision: 5,
      windows: makeState(5, 'gap').windows,
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 5,
    });

    expect(store.getSnapshot().state?.revision).toBe(2);
    expect(fake.ports[0]!.sent.length).toBe(sentBefore + 1);
    expect(fake.ports[0]!.sent[sentBefore]).toEqual({ type: 'subscribe' });
    store.dispose();
  });

  it('transitions to reconnecting on port disconnect and reconnects cleanly', async () => {
    const fake = createFakeBridge();
    const store = createWorkspaceClientStore(fake.bridge, { reconnectDelayMs: 100 });
    store.start();

    fake.ports[0]?.emitMessage({ type: 'snapshot', state: makeState(1) });
    expect(store.getSnapshot().connectionState).toBe('connected');

    fake.ports[0]?.emitDisconnect();
    expect(store.getSnapshot().connectionState).toBe('reconnecting');

    await vi.advanceTimersByTimeAsync(110);
    expect(fake.ports).toHaveLength(2);
    fake.ports[1]?.emitMessage({ type: 'snapshot', state: makeState(2) });
    expect(store.getSnapshot().connectionState).toBe('connected');
    expect(store.getSnapshot().state?.revision).toBe(2);
    store.dispose();
  });

  it('resolves sendCommand via port ack or falls back to runtime message when disconnected', async () => {
    const fake = createFakeBridge();
    const store = createWorkspaceClientStore(fake.bridge, { reconnectDelayMs: 500 });
    store.start();
    fake.ports[0]?.emitMessage({ type: 'snapshot', state: makeState(1) });

    const p = store.sendCommand({ type: 'closeTab', tabId: 1 });
    const sentCmd = fake.ports[0]!.sent[1];
    expect(sentCmd?.type).toBe('command');
    if (sentCmd?.type === 'command') {
      fake.ports[0]?.emitMessage({
        type: 'ack',
        commandId: sentCmd.commandId,
        ok: true,
        revision: 2,
      });
    }
    expect(await p).toEqual({ ok: true, revision: 2 });

    fake.ports[0]?.emitDisconnect();
    const fallbackRes = await store.sendCommand({ type: 'toggleMuteTab', tabId: 1 });
    expect(fallbackRes).toEqual({ ok: true, revision: 9 });
    expect(fake.runtimeCommands).toHaveLength(1);
    store.dispose();
  });

  it('rejects pendingAcks on disconnect and times out unanswered commands', async () => {
    const fake = createFakeBridge();
    const store = createWorkspaceClientStore(fake.bridge, {
      reconnectDelayMs: 500,
      commandTimeoutMs: 200,
    });
    store.start();
    fake.ports[0]?.emitMessage({ type: 'snapshot', state: makeState(1) });

    const pDisconnect = store.sendCommand({ type: 'closeTab', tabId: 1 });
    fake.ports[0]?.emitDisconnect();
    expect(await pDisconnect).toMatchObject({ ok: false, error: { code: 'DISCONNECTED' } });

    await vi.advanceTimersByTimeAsync(510);
    fake.ports[1]?.emitMessage({ type: 'snapshot', state: makeState(1) });
    const pTimeout = store.sendCommand({ type: 'closeTab', tabId: 1 });
    await vi.advanceTimersByTimeAsync(250);
    expect(await pTimeout).toMatchObject({ ok: false, error: { code: 'COMMAND_TIMEOUT' } });
    expect(store.getSnapshot().lastError).toMatch(/did not answer in time/);
    store.dispose();
  });

  it('gives a restore much more time than a quick command', async () => {
    const fake = createFakeBridge();
    const store = createWorkspaceClientStore(fake.bridge, { commandTimeoutMs: 200 });
    store.start();
    fake.ports[0]?.emitMessage({ type: 'snapshot', state: makeState(1) });
    let result: unknown;
    void store
      .sendCommand({ type: 'restoreRecoverySnapshot', snapshotId: 's' })
      .then((res) => (result = res));

    await vi.advanceTimersByTimeAsync(2_500);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(result).toMatchObject({ ok: false, error: { code: 'COMMAND_TIMEOUT' } });
    store.dispose();
  });

  it('never lets a late getSessionSummary overwrite a live snapshot', async () => {
    let resolveSummary!: (s: WorkspaceState | null) => void;
    const fake = createFakeBridge();
    fake.bridge.getSessionSummary = () =>
      new Promise((res) => {
        resolveSummary = res;
      });
    const store = createWorkspaceClientStore(fake.bridge);
    store.start();
    fake.ports[0]?.emitMessage({ type: 'snapshot', state: makeState(5, 'Live Newer') });

    resolveSummary(makeState(1, 'Stale Cached'));
    await Promise.resolve();
    expect(store.getSnapshot().state?.revision).toBe(5);
    expect(store.getSnapshot().state?.windows[0]?.ungrouped[0]?.title).toBe('Live Newer');
    store.dispose();
  });

  it('uses bounded exponential reconnect backoff and stops when extension context is invalidated', async () => {
    let valid = true;
    const fake = createFakeBridge();
    fake.bridge.isContextValid = () => valid;
    const store = createWorkspaceClientStore(fake.bridge, {
      reconnectDelayMs: 100,
      maxReconnectDelayMs: 400,
    });
    store.start();
    fake.ports[0]?.emitDisconnect();
    await vi.advanceTimersByTimeAsync(110);
    expect(fake.ports).toHaveLength(2);

    fake.ports[1]?.emitDisconnect();
    await vi.advanceTimersByTimeAsync(150);
    expect(fake.ports).toHaveLength(2); // backoff doubled to 200ms
    await vi.advanceTimersByTimeAsync(70);
    expect(fake.ports).toHaveLength(3);

    valid = false;
    fake.ports[2]?.emitDisconnect();
    await vi.advanceTimersByTimeAsync(2000);
    expect(fake.ports).toHaveLength(3);
    store.dispose();
  });

  it('resyncs on non-increasing patch revisions and manages lastError lifecycle', async () => {
    const fake = createFakeBridge();
    const store = createWorkspaceClientStore(fake.bridge);
    store.start();
    fake.ports[0]?.emitMessage({ type: 'snapshot', state: makeState(5, 'v5') });

    const sentBefore = fake.ports[0]!.sent.length;
    fake.ports[0]?.emitMessage({
      type: 'patch',
      baseRevision: 5,
      revision: 5,
      windows: makeState(5, 'bad').windows,
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 5,
    });
    expect(store.getSnapshot().state?.windows[0]?.ungrouped[0]?.title).toBe('v5');
    expect(fake.ports[0]!.sent[sentBefore]).toEqual({ type: 'subscribe' });

    const pErr = store.sendCommand({
      type: 'toggleChromeGroupCollapse',
      groupId: 9,
      collapsed: true,
    });
    const cmd = fake.ports[0]!.sent[fake.ports[0]!.sent.length - 1];
    if (cmd?.type === 'command') {
      fake.ports[0]?.emitMessage({
        type: 'ack',
        commandId: cmd.commandId,
        ok: false,
        revision: 5,
        error: { code: 'SHARED_GROUP', message: 'Read-only shared group' },
      });
    }
    await pErr;
    expect(store.getSnapshot().lastError).toBe('Read-only shared group');
    store.clearError();
    expect(store.getSnapshot().lastError).toBeNull();
    store.dispose();
  });

  it('merges/preserves groupingRules on patch and forwards affectedCount on ack', async () => {
    const rule = {
      id: 'r-1',
      pattern: 'github.com/acme/*',
      groupTitle: 'Dev',
      color: 'blue' as const,
      priority: 1,
      enabled: true,
    };
    const fake = createFakeBridge();
    const store = createWorkspaceClientStore(fake.bridge);
    store.start();
    fake.ports[0]?.emitMessage({
      type: 'snapshot',
      state: { ...makeState(1, 'v1'), groupingRules: [rule] },
    });
    expect(store.getSnapshot().state?.groupingRules).toEqual([rule]);

    // Patch without groupingRules preserves existing rules
    fake.ports[0]?.emitMessage({
      type: 'patch',
      baseRevision: 1,
      revision: 2,
      windows: makeState(2, 'v2').windows,
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 2,
    });
    expect(store.getSnapshot().state?.groupingRules).toEqual([rule]);

    // Patch with empty groupingRules replaces existing rules
    fake.ports[0]?.emitMessage({
      type: 'patch',
      baseRevision: 2,
      revision: 3,
      windows: makeState(3, 'v3').windows,
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 3,
      groupingRules: [],
    });
    expect(store.getSnapshot().state?.groupingRules).toEqual([]);

    const pApply = store.sendCommand({ type: 'applyGroupingRules', scope: 'ungrouped' });
    const sentCmd = fake.ports[0]!.sent[fake.ports[0]!.sent.length - 1];
    if (sentCmd?.type === 'command') {
      fake.ports[0]?.emitMessage({
        type: 'ack',
        commandId: sentCmd.commandId,
        ok: true,
        revision: 4,
        affectedCount: 3,
      });
    }
    expect(await pApply).toEqual({ ok: true, revision: 4, affectedCount: 3 });

    const pExport = store.sendCommand({ type: 'exportSnapshotJson', scrubQueryParams: true });
    const expCmd = fake.ports[0]!.sent[fake.ports[0]!.sent.length - 1];
    if (expCmd?.type === 'command') {
      fake.ports[0]?.emitMessage({
        type: 'ack',
        commandId: expCmd.commandId,
        ok: true,
        revision: 5,
        exportedJson: '{"format":"nested-tabs-snapshot"}',
        snapshotId: 'snap-1',
      });
    }
    expect(await pExport).toEqual({
      ok: true,
      revision: 5,
      exportedJson: '{"format":"nested-tabs-snapshot"}',
      snapshotId: 'snap-1',
    });
    store.dispose();
  });

  it('preserves and replaces suggestions on patch messages', () => {
    const sug = {
      id: 'sug-1',
      windowId: 1,
      tabNodeId: 't-1',
      tabId: 1,
      tabTitle: 'Issue',
      tabUrl: 'https://github.com/acme/nested-tabs/issues/51',
      targetGroupNodeId: 'g-1',
      targetGroupTitle: 'Dev',
      targetGroupColor: 'blue' as const,
      score: 86,
      runnerUpScore: 18,
      margin: 68,
      band: 'would-auto' as const,
      reasons: ['Same repo acme/nested-tabs'],
      signals: [{ id: 'workspace' as const, label: 'Structured Workspace', points: 35, max: 35 }],
      dismissKey: 't-1|https://github.com/acme/nested-tabs/issues/51|grp:g-1',
    };
    const fake = createFakeBridge();
    const store = createWorkspaceClientStore(fake.bridge);
    store.start();
    fake.ports[0]?.emitMessage({
      type: 'snapshot',
      state: { ...makeState(1, 'v1'), suggestions: [sug] },
    });
    expect(store.getSnapshot().state?.suggestions).toEqual([sug]);

    // Patch omitting suggestions preserves existing list
    fake.ports[0]?.emitMessage({
      type: 'patch',
      baseRevision: 1,
      revision: 2,
      windows: makeState(2, 'v2').windows,
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 2,
    });
    expect(store.getSnapshot().state?.suggestions).toEqual([sug]);

    // Patch with empty suggestions clears list
    fake.ports[0]?.emitMessage({
      type: 'patch',
      baseRevision: 2,
      revision: 3,
      windows: makeState(3, 'v3').windows,
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 3,
      suggestions: [],
    });
    expect(store.getSnapshot().state?.suggestions).toEqual([]);
    store.dispose();
  });

  it('preserves and replaces rulePromotions/lockedTabNodeIds on patch and forwards simulation on ack', async () => {
    const promo = {
      id: 'promo:1',
      pattern: 'figma.com/*',
      groupTitle: 'Design',
      color: 'pink' as const,
      accepted: 5,
      rejected: 0,
      ratio: 0.78,
    };
    const fake = createFakeBridge();
    const store = createWorkspaceClientStore(fake.bridge);
    store.start();
    fake.ports[0]?.emitMessage({
      type: 'snapshot',
      state: { ...makeState(1, 'v1'), rulePromotions: [promo], lockedTabNodeIds: ['t-1'] },
    });
    expect(store.getSnapshot().state?.rulePromotions).toEqual([promo]);
    expect(store.getSnapshot().state?.lockedTabNodeIds).toEqual(['t-1']);

    fake.ports[0]?.emitMessage({
      type: 'patch',
      baseRevision: 1,
      revision: 2,
      windows: makeState(2, 'v2').windows,
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 2,
    });
    expect(store.getSnapshot().state?.rulePromotions).toEqual([promo]);
    expect(store.getSnapshot().state?.lockedTabNodeIds).toEqual(['t-1']);

    fake.ports[0]?.emitMessage({
      type: 'patch',
      baseRevision: 2,
      revision: 3,
      windows: makeState(3, 'v3').windows,
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 3,
      rulePromotions: [],
      lockedTabNodeIds: [],
    });
    expect(store.getSnapshot().state?.rulePromotions).toEqual([]);
    expect(store.getSnapshot().state?.lockedTabNodeIds).toEqual([]);

    const pSim = store.sendCommand({
      type: 'simulateUrlDecision',
      url: 'https://example.com',
      windowId: 1,
    });
    const sent = fake.ports[0]!.sent[fake.ports[0]!.sent.length - 1];
    const simPayload = {
      url: 'https://example.com',
      verdict: 'no-action' as const,
      score: 0,
      runnerUpScore: 0,
      margin: 0,
      reasons: ['No match'],
      signals: [],
    };
    if (sent?.type === 'command') {
      fake.ports[0]?.emitMessage({
        type: 'ack',
        commandId: sent.commandId,
        ok: true,
        revision: 3,
        simulation: simPayload,
      });
    }
    expect(await pSim).toEqual({ ok: true, revision: 3, simulation: simPayload });
    store.dispose();
  });

  it('forwards simulation payload when falling back to runtime.sendMessage while disconnected', async () => {
    const simPayload = {
      url: 'https://example.com/fallback',
      verdict: 'no-action' as const,
      score: 0,
      runnerUpScore: 0,
      margin: 0,
      reasons: ['No match'],
      signals: [],
    };
    const fake = createFakeBridge();
    fake.bridge.sendRuntimeCommand = vi.fn(async (_payload, commandId) => ({
      type: 'ack' as const,
      commandId,
      ok: true as const,
      revision: 7,
      simulation: simPayload,
    }));
    const store = createWorkspaceClientStore(fake.bridge);

    const res = await store.sendCommand({
      type: 'simulateUrlDecision',
      url: 'https://example.com/fallback',
      windowId: 1,
    });
    expect(fake.bridge.sendRuntimeCommand).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ ok: true, revision: 7, simulation: simPayload });
    store.dispose();
  });

  it('resolves getCurrentWindowId via bridge and returns null when omitted or rejected', async () => {
    const omitted = createFakeBridge();
    const storeOmitted = createWorkspaceClientStore(omitted.bridge);
    expect(await storeOmitted.getCurrentWindowId()).toBeNull();
    storeOmitted.dispose();

    const okBridge = createFakeBridge();
    okBridge.bridge.getCurrentWindowId = vi.fn(async () => 42);
    const storeOk = createWorkspaceClientStore(okBridge.bridge);
    expect(await storeOk.getCurrentWindowId()).toBe(42);
    expect(okBridge.bridge.getCurrentWindowId).toHaveBeenCalledTimes(1);
    storeOk.dispose();

    const failBridge = createFakeBridge();
    failBridge.bridge.getCurrentWindowId = vi.fn(async () => {
      throw new Error('windows unavailable');
    });
    const storeFail = createWorkspaceClientStore(failBridge.bridge);
    expect(await storeFail.getCurrentWindowId()).toBeNull();
    storeFail.dispose();
  });

  it('swallows rejected promises from chrome.runtime.openOptionsPage() in createChromeClientBridge', async () => {
    const openOptionsPage = vi.fn(() => Promise.reject(new Error('Extension context invalidated')));
    vi.stubGlobal('chrome', {
      runtime: {
        openOptionsPage,
      },
    });
    try {
      const bridge = createChromeClientBridge();
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        bridge.openOptionsPage();
        await Promise.resolve();
        await Promise.resolve();
        expect(openOptionsPage).toHaveBeenCalledTimes(1);
        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads allowlisted diagnostics and manifest version safely via store and Chrome bridge', async () => {
    const validRecord = {
      seq: 1,
      tsSec: 1_798_539_100,
      kind: 'sw.hydrate' as const,
      outcome: 'warm' as const,
      durationMs: 12,
      windowCount: 1,
      tabCount: 4,
      groupCount: 1,
    };

    const okBridge = createFakeBridge();
    okBridge.bridge.getDiagnostics = vi.fn(async () => [validRecord]);
    okBridge.bridge.getExtensionVersion = vi.fn(() => '1.2.0');
    const okStore = createWorkspaceClientStore(okBridge.bridge);
    expect(await okStore.getDiagnostics()).toEqual([validRecord]);
    expect(okStore.getExtensionVersion()).toBe('1.2.0');
    okStore.dispose();

    const failBridge = createFakeBridge();
    failBridge.bridge.getDiagnostics = vi.fn(async () => {
      throw new Error('session unavailable');
    });
    failBridge.bridge.getExtensionVersion = vi.fn(() => {
      throw new Error('manifest unavailable');
    });
    const failStore = createWorkspaceClientStore(failBridge.bridge);
    expect(await failStore.getDiagnostics()).toEqual([]);
    expect(failStore.getExtensionVersion()).toBe('unknown');
    failStore.dispose();

    const defaultBridge = createFakeBridge();
    const defaultStore = createWorkspaceClientStore(defaultBridge.bridge);
    expect(await defaultStore.getDiagnostics()).toEqual([]);
    expect(defaultStore.getExtensionVersion()).toBe('unknown');
    defaultStore.dispose();

    const sessionGet = vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
      nt_diagnostics_v1: { version: 1, records: [validRecord] },
    }));
    vi.stubGlobal('chrome', {
      storage: { session: { get: sessionGet } },
      runtime: { getManifest: vi.fn(() => ({ version: '1.2.0' })) },
    });
    try {
      const bridge = createChromeClientBridge();
      expect(await bridge.getDiagnostics?.()).toEqual([validRecord]);
      expect(bridge.getExtensionVersion?.()).toBe('1.2.0');
      expect(sessionGet).toHaveBeenCalledWith('nt_diagnostics_v1');

      sessionGet.mockResolvedValueOnce({
        nt_diagnostics_v1: {
          version: 1,
          records: [{ ...validRecord, url: 'https://secret.example/leak' }],
        },
      });
      expect(await bridge.getDiagnostics?.()).toEqual([]);

      vi.stubGlobal('chrome', undefined);
      await expect(createChromeClientBridge().getDiagnostics?.()).resolves.toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
