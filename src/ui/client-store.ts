import { useSyncExternalStore } from 'react';
import * as v from 'valibot';
import { parseDiagnosticBuffer, type DiagnosticRecord } from '../core/diagnostics';
import {
  ackToCommandResult,
  parseServerMessage,
  PORT_NAME,
  SESSION_DIAGNOSTICS_KEY,
  SESSION_SUMMARY_KEY,
  type ClientMessage,
  type CommandResult,
  type ServerMessage,
  type WorkspaceCommand,
} from '../core/protocol';
import { WorkspaceStateSchema } from '../core/schemas';
import type { WorkspaceState } from '../core/types';

/** These commands touch many tabs, one after the other, so they may take much longer. */
const LONG_COMMANDS = new Set<WorkspaceCommand['type']>([
  'restoreRecoverySnapshot',
  'importSnapshotJson',
  'applyGroupingRules',
]);
const LONG_COMMAND_FACTOR = 15;

type ConnectionState = 'connecting' | 'connected' | 'reconnecting';

export interface UiPortLike {
  postMessage(msg: ClientMessage): void;
  disconnect(): void;
  onMessage: { addListener(fn: (msg: unknown) => void): void };
  onDisconnect: { addListener(fn: () => void): void };
}

export interface ExtensionClientBridge {
  connect(name: string): UiPortLike;
  getSessionSummary(): Promise<WorkspaceState | null>;
  getCurrentWindowId?(): Promise<number | null>;
  getDiagnostics?(): Promise<DiagnosticRecord[]>;
  getExtensionVersion?(): string;
  sendRuntimeCommand(command: WorkspaceCommand, commandId: string): Promise<ServerMessage | null>;
  openOptionsPage(): void;
  isContextValid?(): boolean;
}

export interface ClientStoreSnapshot {
  state: WorkspaceState | null;
  connectionState: ConnectionState;
  lastError: string | null;
}

export interface WorkspaceClientStoreOptions {
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  commandTimeoutMs?: number;
}

export interface WorkspaceClientStore {
  start(): void;
  dispose(): void;
  getSnapshot(): ClientStoreSnapshot;
  subscribe(listener: () => void): () => void;
  sendCommand(payload: WorkspaceCommand): Promise<CommandResult>;
  clearError(): void;
  openOptionsPage(): void;
  getCurrentWindowId(): Promise<number | null>;
  getDiagnostics(): Promise<DiagnosticRecord[]>;
  getExtensionVersion(): string;
}

interface PendingAck {
  resolve: (result: CommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createChromeClientBridge(): ExtensionClientBridge {
  return {
    connect(name) {
      return chrome.runtime.connect({ name });
    },
    async getSessionSummary() {
      const sessionArea = chrome.storage?.session;
      if (!sessionArea) return null;
      try {
        const result = await sessionArea.get(SESSION_SUMMARY_KEY);
        const parsed = v.safeParse(WorkspaceStateSchema, result[SESSION_SUMMARY_KEY]);
        return parsed.success ? parsed.output : null;
      } catch {
        return null;
      }
    },
    async getCurrentWindowId() {
      if (typeof chrome === 'undefined' || !chrome.windows?.getCurrent) return null;
      try {
        const win = await chrome.windows.getCurrent();
        return typeof win.id === 'number' ? win.id : null;
      } catch {
        return null;
      }
    },
    async getDiagnostics() {
      if (typeof chrome === 'undefined' || !chrome.storage?.session) return [];
      try {
        const result = await chrome.storage.session.get(SESSION_DIAGNOSTICS_KEY);
        return parseDiagnosticBuffer(result[SESSION_DIAGNOSTICS_KEY]);
      } catch {
        return [];
      }
    },
    getExtensionVersion() {
      try {
        const manifest = chrome.runtime?.getManifest?.();
        return typeof manifest?.version === 'string' && manifest.version.length > 0
          ? manifest.version
          : 'unknown';
      } catch {
        return 'unknown';
      }
    },
    async sendRuntimeCommand(payload, commandId) {
      try {
        const response: unknown = await chrome.runtime.sendMessage({
          type: 'command',
          commandId,
          payload,
        });
        return parseServerMessage(response);
      } catch {
        return null;
      }
    },
    openOptionsPage() {
      void Promise.resolve(chrome.runtime.openOptionsPage()).catch(() => {});
    },
    isContextValid() {
      return Boolean(typeof chrome !== 'undefined' && chrome.runtime?.id);
    },
  };
}

export function createWorkspaceClientStore(
  bridge: ExtensionClientBridge,
  options: WorkspaceClientStoreOptions = {},
): WorkspaceClientStore {
  const baseReconnectDelayMs = options.reconnectDelayMs ?? 150;
  const maxReconnectDelayMs = options.maxReconnectDelayMs ?? 5_000;
  const commandTimeoutMs = options.commandTimeoutMs ?? 8_000;
  const listeners = new Set<() => void>();

  let snapshot: ClientStoreSnapshot = {
    state: null,
    connectionState: 'connecting',
    lastError: null,
  };
  let started = false;
  let disposed = false;
  let port: UiPortLike | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let commandSeq = 0;
  const pendingAcks = new Map<string, PendingAck>();

  function emit() {
    for (const listener of listeners) {
      listener();
    }
  }

  function updateSnapshot(partial: Partial<ClientStoreSnapshot>) {
    snapshot = { ...snapshot, ...partial };
    emit();
  }

  function contextIsValid(): boolean {
    return bridge.isContextValid ? bridge.isContextValid() : true;
  }

  function failPendingAcks(code: string, reason: string) {
    for (const [id, entry] of pendingAcks) {
      pendingAcks.delete(id);
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, error: { code, message: reason } });
    }
  }

  function connectPort() {
    if (disposed || !contextIsValid()) return;
    let nextPort: UiPortLike;
    try {
      nextPort = bridge.connect(PORT_NAME);
    } catch {
      updateSnapshot({ connectionState: 'reconnecting' });
      scheduleReconnect();
      return;
    }

    port = nextPort;
    nextPort.onMessage.addListener((raw) => {
      const msg = parseServerMessage(raw);
      if (!msg) return;

      if (msg.type === 'snapshot') {
        reconnectAttempt = 0;
        updateSnapshot({
          state: msg.state,
          connectionState: 'connected',
        });
        return;
      }

      if (msg.type === 'patch') {
        if (
          !snapshot.state ||
          msg.baseRevision !== snapshot.state.revision ||
          msg.revision <= msg.baseRevision
        ) {
          try {
            nextPort.postMessage({ type: 'subscribe' });
          } catch {
            // handled onDisconnect
          }
          return;
        }
        reconnectAttempt = 0;
        updateSnapshot({
          state: {
            revision: msg.revision,
            windows: msg.windows,
            preferences: msg.preferences,
            lastUpdatedAt: msg.lastUpdatedAt,
            ...(msg.recoverySnapshots !== undefined
              ? { recoverySnapshots: msg.recoverySnapshots }
              : snapshot.state.recoverySnapshots !== undefined
                ? { recoverySnapshots: snapshot.state.recoverySnapshots }
                : {}),
            ...(msg.undoSummary !== undefined
              ? { undoSummary: msg.undoSummary }
              : snapshot.state.undoSummary !== undefined
                ? { undoSummary: snapshot.state.undoSummary }
                : {}),
            ...(msg.groupingRules !== undefined
              ? { groupingRules: msg.groupingRules }
              : snapshot.state.groupingRules !== undefined
                ? { groupingRules: snapshot.state.groupingRules }
                : {}),
            ...(msg.suggestions !== undefined
              ? { suggestions: msg.suggestions }
              : snapshot.state.suggestions !== undefined
                ? { suggestions: snapshot.state.suggestions }
                : {}),
            ...(msg.rulePromotions !== undefined
              ? { rulePromotions: msg.rulePromotions }
              : snapshot.state.rulePromotions !== undefined
                ? { rulePromotions: snapshot.state.rulePromotions }
                : {}),
            ...(msg.lockedTabNodeIds !== undefined
              ? { lockedTabNodeIds: msg.lockedTabNodeIds }
              : snapshot.state.lockedTabNodeIds !== undefined
                ? { lockedTabNodeIds: snapshot.state.lockedTabNodeIds }
                : {}),
          },
          connectionState: 'connected',
        });
        return;
      }

      if (msg.type === 'ack') {
        const entry = pendingAcks.get(msg.commandId);
        if (entry) {
          pendingAcks.delete(msg.commandId);
          clearTimeout(entry.timer);
          entry.resolve(ackToCommandResult(msg));
        }
        if (!msg.ok) {
          updateSnapshot({ lastError: msg.error.message });
        } else if (snapshot.lastError !== null) {
          updateSnapshot({ lastError: null });
        }
      }
    });

    nextPort.onDisconnect.addListener(() => {
      if (port === nextPort) {
        port = null;
      }
      if (disposed) return;
      failPendingAcks('DISCONNECTED', 'Service worker disconnected; command may still complete.');
      updateSnapshot({ connectionState: 'reconnecting' });
      scheduleReconnect();
    });

    try {
      nextPort.postMessage({ type: 'subscribe' });
    } catch {
      port = null;
      updateSnapshot({ connectionState: 'reconnecting' });
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    if (disposed || reconnectTimer !== null || !contextIsValid()) return;
    const delay = Math.min(maxReconnectDelayMs, baseReconnectDelayMs * 2 ** reconnectAttempt);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectPort();
    }, delay);
  }

  async function sendFallback(
    payload: WorkspaceCommand,
    commandId: string,
  ): Promise<CommandResult> {
    const resp = await bridge.sendRuntimeCommand(payload, commandId);
    if (resp && resp.type === 'ack') {
      if (!resp.ok) {
        updateSnapshot({ lastError: resp.error.message });
      } else if (snapshot.lastError !== null) {
        updateSnapshot({ lastError: null });
      }
      return ackToCommandResult(resp);
    }
    const message = 'The extension did not answer. Please try again.';
    updateSnapshot({ lastError: message });
    return { ok: false, error: { code: 'NO_RESPONSE', message } };
  }

  return {
    start() {
      if (started || disposed) return;
      started = true;

      void bridge.getSessionSummary().then((summary) => {
        if (disposed || !summary) return;
        // Never overwrite a live snapshot that already arrived over the port
        if (snapshot.state === null) {
          updateSnapshot({ state: summary });
        }
      });

      connectPort();
    },

    dispose() {
      disposed = true;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (port) {
        const active = port;
        port = null;
        try {
          active.disconnect();
        } catch {
          // ignore
        }
      }
      failPendingAcks('DISPOSED', 'Store disposed.');
      listeners.clear();
    },

    getSnapshot() {
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    sendCommand(payload) {
      const commandId = `cmd-${++commandSeq}-${Date.now()}`;
      if (!port) {
        return sendFallback(payload, commandId);
      }

      const timeoutMs =
        commandTimeoutMs * (LONG_COMMANDS.has(payload.type) ? LONG_COMMAND_FACTOR : 1);
      return new Promise<CommandResult>((resolve) => {
        const timer = setTimeout(() => {
          const entry = pendingAcks.get(commandId);
          if (!entry) return;
          pendingAcks.delete(commandId);
          const message = 'The extension did not answer in time. The action may still finish.';
          updateSnapshot({ lastError: message });
          entry.resolve({ ok: false, error: { code: 'COMMAND_TIMEOUT', message } });
        }, timeoutMs);

        pendingAcks.set(commandId, { resolve, timer });
        try {
          port!.postMessage({ type: 'command', commandId, payload });
        } catch {
          pendingAcks.delete(commandId);
          clearTimeout(timer);
          void sendFallback(payload, commandId).then(resolve);
        }
      });
    },

    clearError() {
      if (snapshot.lastError !== null) {
        updateSnapshot({ lastError: null });
      }
    },

    openOptionsPage() {
      bridge.openOptionsPage();
    },

    async getCurrentWindowId() {
      if (!bridge.getCurrentWindowId) return null;
      try {
        return await bridge.getCurrentWindowId();
      } catch {
        return null;
      }
    },

    async getDiagnostics() {
      if (!bridge.getDiagnostics) return [];
      try {
        return await bridge.getDiagnostics();
      } catch {
        return [];
      }
    },

    getExtensionVersion() {
      if (!bridge.getExtensionVersion) return 'unknown';
      try {
        const ver = bridge.getExtensionVersion();
        return typeof ver === 'string' && ver.length > 0 ? ver : 'unknown';
      } catch {
        return 'unknown';
      }
    },
  };
}

export function useWorkspaceStore(store: WorkspaceClientStore): ClientStoreSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
