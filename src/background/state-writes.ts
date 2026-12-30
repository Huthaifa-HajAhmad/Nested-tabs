import type { DiagnosticRecordInput } from '../core/diagnostics';
import {
  LOCAL_AFFINITY_KEY,
  SESSION_BINDINGS_KEY,
  SESSION_COLLAPSED_KEY,
  SESSION_DISMISSED_PROMOTIONS_KEY,
  SESSION_DISMISSED_SUGGESTIONS_KEY,
  SESSION_FOCUS_ROOTS_KEY,
  SESSION_MANUAL_LOCKS_KEY,
  SESSION_TAB_ACTIVITY_KEY,
} from '../core/protocol';
import type { AffinityRecord, LiveBindingMap } from '../core/types';
import type { ChromePlatformAdapter } from './chrome-adapter';

/** The parts of the worker state that this module writes to extension storage. */
export interface SavedState {
  bindings: LiveBindingMap;
  collapsedNodeIds: Set<string>;
  readonly lastFocusedRootByWindow: Map<number, string>;
  dismissedSuggestions: Set<string>;
  dismissedPromotions: Set<string>;
  manualLockedNodeIds: Set<string>;
  affinityRecords: AffinityRecord[];
  readonly tabLastActiveAt: Map<number, number>;
}

/** Saves parts of the worker state. A failed write is reported but never stops a command. */
export function createStateWrites(
  adapter: ChromePlatformAdapter,
  data: SavedState,
  recordDiagnostic: (input: Omit<DiagnosticRecordInput, 'seq' | 'nowMs'>) => void,
) {
  function reportWriteFailure(): void {
    recordDiagnostic({ kind: 'sw.storage', outcome: 'error', errorCode: 'STORAGE_WRITE_FAILED' });
  }

  async function safeSetSession(key: string, value: unknown): Promise<void> {
    try {
      await adapter.setSessionStorage(key, value);
    } catch (err) {
      reportWriteFailure();
      console.warn(`[nested-tabs] Failed to write session key "${key}":`, err);
    }
  }

  async function persistBindings(): Promise<void> {
    await safeSetSession(SESSION_BINDINGS_KEY, data.bindings);
  }

  async function persistCollapsed(): Promise<void> {
    await safeSetSession(SESSION_COLLAPSED_KEY, Array.from(data.collapsedNodeIds));
  }

  async function persistFocusRoots(): Promise<void> {
    await safeSetSession(
      SESSION_FOCUS_ROOTS_KEY,
      Object.fromEntries(data.lastFocusedRootByWindow.entries()),
    );
  }

  async function persistDismissedSuggestions(): Promise<void> {
    await safeSetSession(SESSION_DISMISSED_SUGGESTIONS_KEY, Array.from(data.dismissedSuggestions));
  }

  async function persistManualLocks(): Promise<void> {
    await safeSetSession(SESSION_MANUAL_LOCKS_KEY, Array.from(data.manualLockedNodeIds));
  }

  async function persistDismissedPromotions(): Promise<void> {
    await safeSetSession(SESSION_DISMISSED_PROMOTIONS_KEY, Array.from(data.dismissedPromotions));
  }

  async function persistTabActivity(): Promise<void> {
    await safeSetSession(
      SESSION_TAB_ACTIVITY_KEY,
      Object.fromEntries(data.tabLastActiveAt.entries()),
    );
  }

  async function persistAffinityRecords(): Promise<void> {
    try {
      await adapter.setLocalStorage(LOCAL_AFFINITY_KEY, data.affinityRecords);
    } catch (err) {
      reportWriteFailure();
      console.warn('[nested-tabs] Failed to persist affinity records:', err);
    }
  }

  return {
    reportWriteFailure,
    safeSetSession,
    persistBindings,
    persistCollapsed,
    persistFocusRoots,
    persistDismissedSuggestions,
    persistManualLocks,
    persistDismissedPromotions,
    persistTabActivity,
    persistAffinityRecords,
  };
}
