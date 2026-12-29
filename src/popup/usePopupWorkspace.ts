import { useEffect, useMemo, useRef, useState } from 'react';
import { countWindowExtraDuplicates } from '../core/duplicates';
import { findFocusedRootContainer } from '../core/focus';
import { DEFAULT_GROUPING_SETTINGS, DEFAULT_LIFECYCLE_SETTINGS } from '../core/schemas';
import { countTabsInWindow, flattenVisibleTree } from '../core/tree';
import type { DensityPreset, WorkspaceState } from '../core/types';
import type { WorkspaceClientStore } from '../ui/client-store';
import { DENSITY_CONFIG } from '../ui/density';

export function usePopupWorkspace(
  store: WorkspaceClientStore,
  state: WorkspaceState | null,
  currentWindowId: number | null | undefined,
  effectiveSearchQuery: string,
) {
  const [detectedWindowId, setDetectedWindowId] = useState<number | null>(null);
  const [selectedWindowId, setSelectedWindowId] = useState<number | null>(null);

  const resolvedWindowId = selectedWindowId ?? currentWindowId ?? detectedWindowId;

  useEffect(() => {
    if (currentWindowId !== undefined) return;
    let cancelled = false;
    void store
      .getCurrentWindowId()
      .then((winId) => {
        if (!cancelled && typeof winId === 'number') {
          setDetectedWindowId(winId);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentWindowId, store]);

  const preferences = state?.preferences;
  const appearance = preferences?.appearance ?? {
    density: 'compact' as DensityPreset,
    showConnectors: true,
    rowActions: 'hover' as const,
    activeRowStyle: 'pill' as const,
    theme: 'auto' as const,
  };
  const closeParentPolicy = preferences?.behavior.closeParentPolicy ?? 'promote';
  const focusSettings = preferences?.focus ?? { enabled: false, keepOpenGroupIds: [] };
  const groupingSettings = preferences?.grouping ?? DEFAULT_GROUPING_SETTINGS;
  const lifecycleSettings = preferences?.lifecycle ?? DEFAULT_LIFECYCLE_SETTINGS;
  const lockedTabNodeIdsSet = useMemo(
    () => new Set(state?.lockedTabNodeIds ?? []),
    [state?.lockedTabNodeIds],
  );
  const densityCfg = DENSITY_CONFIG[appearance.density];
  const undoSummary = state?.undoSummary;
  const windowsRef = useRef(state?.windows ?? []);
  windowsRef.current = state?.windows ?? [];

  const activeWindow = useMemo(() => {
    if (!state || state.windows.length === 0) return null;
    if (resolvedWindowId !== null) {
      const matched = state.windows.find((w) => w.windowId === resolvedWindowId);
      if (matched) return matched;
    }
    return state.windows.find((w) => w.focused) ?? state.windows[0] ?? null;
  }, [state, resolvedWindowId]);

  const rows = useMemo(() => {
    if (!activeWindow) return [];
    return flattenVisibleTree(activeWindow, {
      searchQuery: effectiveSearchQuery,
      showDuplicateBadges: lifecycleSettings.showDuplicateBadges,
      lockedTabNodeIds: lockedTabNodeIdsSet,
    });
  }, [
    activeWindow,
    effectiveSearchQuery,
    lifecycleSettings.showDuplicateBadges,
    lockedTabNodeIdsSet,
  ]);

  const totalTabCount = useMemo(
    () => (activeWindow ? countTabsInWindow(activeWindow) : 0),
    [activeWindow],
  );

  const duplicateExtraCount = useMemo(
    () => (activeWindow ? countWindowExtraDuplicates(activeWindow) : 0),
    [activeWindow],
  );

  const focusedRoot = useMemo(
    () => (activeWindow ? findFocusedRootContainer(activeWindow) : { kind: 'none' as const }),
    [activeWindow],
  );

  const windowSuggestions = useMemo(() => {
    if (
      !activeWindow ||
      (groupingSettings.mode !== 'assisted' && groupingSettings.mode !== 'auto')
    ) {
      return [];
    }
    return (state?.suggestions ?? []).filter((s) => s.windowId === activeWindow.windowId);
  }, [activeWindow, groupingSettings.mode, state?.suggestions]);

  const recoverySnapshots = (state?.recoverySnapshots ?? []).filter(
    (s) => s.reason === 'ambiguous_restart',
  );
  const latestRecovery = recoverySnapshots[0] ?? null;

  return {
    preferences,
    appearance,
    closeParentPolicy,
    focusSettings,
    groupingSettings,
    densityCfg,
    undoSummary,
    windowsRef,
    activeWindow,
    setSelectedWindowId,
    rows,
    totalTabCount,
    duplicateExtraCount,
    focusedRoot,
    windowSuggestions,
    recoverySnapshots,
    latestRecovery,
  };
}
