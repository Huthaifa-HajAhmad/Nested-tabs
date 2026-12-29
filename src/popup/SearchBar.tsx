import { Search } from 'lucide-react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { PaletteCommandItem } from '../core/command-palette';
import { CommandPalette } from './CommandPalette';
import styles from './PopupApp.module.css';

interface SearchBarProps {
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  setSearchQuery: Dispatch<SetStateAction<string>>;
  isPaletteOpen: boolean;
  paletteItems: PaletteCommandItem[];
  activePaletteIdx: number;
  setActivePaletteIdx: Dispatch<SetStateAction<number>>;
  paletteOptionRefs: RefObject<Map<string, HTMLDivElement>>;
  onExecutePaletteItem: (item: PaletteCommandItem) => void;
  firstRowNodeId: string | null;
  onFocusNode: (nodeId: string) => void;
  onClearPendingFocus: () => void;
}

export function SearchBar({
  searchInputRef,
  searchQuery,
  setSearchQuery,
  isPaletteOpen,
  paletteItems,
  activePaletteIdx,
  setActivePaletteIdx,
  paletteOptionRefs,
  onExecutePaletteItem,
  firstRowNodeId,
  onFocusNode,
  onClearPendingFocus,
}: SearchBarProps) {
  return (
    <div className={styles.searchBar}>
      <div className={styles.searchBox}>
        <Search size={13} aria-hidden="true" />
        <input
          ref={searchInputRef}
          type="search"
          role={isPaletteOpen ? 'combobox' : undefined}
          aria-autocomplete={isPaletteOpen ? 'list' : undefined}
          aria-expanded={isPaletteOpen ? true : undefined}
          aria-controls={isPaletteOpen ? 'nt-command-palette' : undefined}
          aria-activedescendant={
            isPaletteOpen && paletteItems[activePaletteIdx]
              ? `nt-palette-opt-${paletteItems[activePaletteIdx]!.id}`
              : undefined
          }
          className={styles.searchInput}
          aria-label="Search tabs or groups"
          placeholder="Search tabs or type > for commands..."
          value={searchQuery}
          onFocus={onClearPendingFocus}
          onChange={(e) => {
            onClearPendingFocus();
            setActivePaletteIdx(0);
            setSearchQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            if (isPaletteOpen) {
              if (e.key === 'ArrowDown' && paletteItems.length > 0) {
                e.preventDefault();
                setActivePaletteIdx((prev) => (prev + 1) % paletteItems.length);
              } else if (e.key === 'ArrowUp' && paletteItems.length > 0) {
                e.preventDefault();
                setActivePaletteIdx(
                  (prev) => (prev - 1 + paletteItems.length) % paletteItems.length,
                );
              } else if (e.key === 'Enter' && paletteItems[activePaletteIdx]) {
                e.preventDefault();
                onExecutePaletteItem(paletteItems[activePaletteIdx]!);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setSearchQuery('');
                setActivePaletteIdx(0);
              }
              return;
            }
            if (e.key === 'Escape' && searchQuery.length > 0) {
              e.preventDefault();
              e.stopPropagation();
              setSearchQuery('');
            } else if (e.key === 'ArrowDown' && firstRowNodeId !== null) {
              e.preventDefault();
              onFocusNode(firstRowNodeId);
            }
          }}
        />
        <span className={styles.kbd} aria-hidden="true">
          {isPaletteOpen ? '>' : '/'}
        </span>
      </div>
      {isPaletteOpen && (
        <CommandPalette
          paletteItems={paletteItems}
          activePaletteIdx={activePaletteIdx}
          paletteOptionRefs={paletteOptionRefs}
          onHoverIndex={setActivePaletteIdx}
          onExecute={onExecutePaletteItem}
        />
      )}
    </div>
  );
}
