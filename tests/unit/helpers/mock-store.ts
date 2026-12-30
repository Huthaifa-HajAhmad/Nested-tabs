import { vi } from 'vitest';
import type { WorkspaceState } from '../../../src/core/types';
import type { WorkspaceClientStore } from '../../../src/ui/client-store';

export function createMockStore(state: WorkspaceState) {
  const sendCommand = vi.fn<WorkspaceClientStore['sendCommand']>(async () => ({
    ok: true,
    revision: state.revision + 1,
  }));
  const openOptionsPage = vi.fn();
  const clearError = vi.fn();
  const getCurrentWindowId = vi.fn<WorkspaceClientStore['getCurrentWindowId']>(async () => null);
  const getDiagnostics = vi.fn<WorkspaceClientStore['getDiagnostics']>(async () => []);
  const getExtensionVersion = vi.fn<WorkspaceClientStore['getExtensionVersion']>(() => '1.2.0');
  let current = {
    state,
    connectionState: 'connected' as const,
    lastError: null as string | null,
  };
  const listeners = new Set<() => void>();

  const store: WorkspaceClientStore = {
    start: vi.fn(),
    dispose: vi.fn(),
    getSnapshot: () => current,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    sendCommand,
    clearError,
    openOptionsPage,
    getCurrentWindowId,
    getDiagnostics,
    getExtensionVersion,
  };

  return {
    store,
    sendCommand,
    clearError,
    openOptionsPage,
    getCurrentWindowId,
    getDiagnostics,
    getExtensionVersion,
    setState(next: WorkspaceState) {
      current = { ...current, state: next };
      listeners.forEach((fn) => fn());
    },
    setError(msg: string | null) {
      current = { ...current, lastError: msg };
      listeners.forEach((fn) => fn());
    },
  };
}
