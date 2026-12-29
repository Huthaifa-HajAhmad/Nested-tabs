import { type Dispatch, type SetStateAction, useEffect, useMemo, useRef } from 'react';
import {
  buildPaletteCommands,
  filterPaletteCommands,
  type PaletteCommandItem,
} from '../core/command-palette';
import type {
  AssistedSuggestion,
  FlatTreeRow,
  Preferences,
  UndoSummary,
  WindowTreeSnapshot,
} from '../core/types';
import type { WorkspaceClientStore } from '../ui/client-store';

interface UseCommandPaletteOptions {
  store: WorkspaceClientStore;
  isPaletteOpen: boolean;
  paletteQuery: string;
  activePaletteIdx: number;
  setActivePaletteIdx: Dispatch<SetStateAction<number>>;
  setSearchQuery: Dispatch<SetStateAction<string>>;
  activeWindow: WindowTreeSnapshot | null;
  preferences: Preferences | undefined;
  undoSummary: UndoSummary | undefined;
  ruleCount: number;
  rows: FlatTreeRow[];
  effectiveFocusedId: string | null;
  windowSuggestions: AssistedSuggestion[];
  duplicateExtraCount: number;
}

export function useCommandPalette({
  store,
  isPaletteOpen,
  paletteQuery,
  activePaletteIdx,
  setActivePaletteIdx,
  setSearchQuery,
  activeWindow,
  preferences,
  undoSummary,
  ruleCount,
  rows,
  effectiveFocusedId,
  windowSuggestions,
  duplicateExtraCount,
}: UseCommandPaletteOptions) {
  const paletteOptionRefs = useRef(new Map<string, HTMLDivElement>());

  const paletteItems = useMemo(() => {
    if (!isPaletteOpen || !activeWindow || !preferences) return [];
    const focusedRow = rows.find((r) => r.nodeId === effectiveFocusedId);
    const focusedParentId = !focusedRow || focusedRow.kind === 'section' ? null : focusedRow.nodeId;
    const built = buildPaletteCommands(
      {
        activeWindow,
        preferences,
        ...(undoSummary !== undefined ? { undoSummary } : {}),
        ruleCount,
        focusedParentId,
        ...(windowSuggestions[0] ? { topSuggestion: windowSuggestions[0] } : {}),
        windowSuggestionCount: windowSuggestions.length,
        duplicateExtraCount,
      },
      paletteQuery,
    );
    return filterPaletteCommands(built, paletteQuery);
  }, [
    isPaletteOpen,
    activeWindow,
    preferences,
    undoSummary,
    ruleCount,
    rows,
    effectiveFocusedId,
    paletteQuery,
    windowSuggestions,
    duplicateExtraCount,
  ]);

  useEffect(() => {
    setActivePaletteIdx((prev) =>
      paletteItems.length === 0 ? 0 : Math.min(prev, paletteItems.length - 1),
    );
  }, [paletteItems.length, setActivePaletteIdx]);

  useEffect(() => {
    if (!isPaletteOpen) return;
    const item = paletteItems[activePaletteIdx];
    if (!item) return;
    const el = paletteOptionRefs.current.get(item.id);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [isPaletteOpen, activePaletteIdx, paletteItems]);

  function executePaletteItem(item: PaletteCommandItem) {
    setSearchQuery('');
    setActivePaletteIdx(0);
    if (item.action.type === 'open-options') {
      store.openOptionsPage();
      return;
    }
    void store.sendCommand(item.action.command);
  }

  return {
    paletteItems,
    paletteOptionRefs,
    executePaletteItem,
  };
}
