import { type Dispatch, type RefObject, type SetStateAction, useEffect, useRef } from 'react';
import type { UndoSummary } from '../core/types';
import type { WorkspaceClientStore } from '../ui/client-store';

interface UsePopupShortcutsOptions {
  store: WorkspaceClientStore;
  undoSummary: UndoSummary | undefined;
  searchInputRef: RefObject<HTMLInputElement | null>;
  renameInputRef: RefObject<HTMLInputElement | null>;
  setSearchQuery: Dispatch<SetStateAction<string>>;
  setActivePaletteIdx: Dispatch<SetStateAction<number>>;
}

export function usePopupShortcuts({
  store,
  undoSummary,
  searchInputRef,
  renameInputRef,
  setSearchQuery,
  setActivePaletteIdx,
}: UsePopupShortcutsOptions): void {
  const undoSummaryRef = useRef(undoSummary);
  undoSummaryRef.current = undoSummary;

  useEffect(() => {
    const onGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const mod = event.ctrlKey || event.metaKey;
      if (
        mod &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k' &&
        target !== renameInputRef.current
      ) {
        event.preventDefault();
        setSearchQuery((prev) => (prev.trimStart().startsWith('>') ? '' : '>'));
        setActivePaletteIdx(0);
        searchInputRef.current?.focus();
        return;
      }

      const inEditable =
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (inEditable) return;

      if (event.key === '/') {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (event.key === '>') {
        event.preventDefault();
        setSearchQuery('>');
        setActivePaletteIdx(0);
        searchInputRef.current?.focus();
        return;
      }

      if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          if (undoSummaryRef.current?.canRedo) {
            void store.sendCommand({ type: 'redo' });
          }
        } else if (undoSummaryRef.current?.canUndo) {
          void store.sendCommand({ type: 'undo' });
        }
        return;
      }
      if (mod && !event.altKey && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        if (undoSummaryRef.current?.canRedo) {
          void store.sendCommand({ type: 'redo' });
        }
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [store, searchInputRef, renameInputRef, setSearchQuery, setActivePaletteIdx]);
}
