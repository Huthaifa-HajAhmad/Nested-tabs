import type { RefObject } from 'react';
import type { PaletteCommandItem } from '../core/command-palette';
import styles from './PopupApp.module.css';

interface CommandPaletteProps {
  paletteItems: PaletteCommandItem[];
  activePaletteIdx: number;
  paletteOptionRefs: RefObject<Map<string, HTMLDivElement>>;
  onHoverIndex: (idx: number) => void;
  onExecute: (item: PaletteCommandItem) => void;
}

export function CommandPalette({
  paletteItems,
  activePaletteIdx,
  paletteOptionRefs,
  onHoverIndex,
  onExecute,
}: CommandPaletteProps) {
  return (
    <div
      id="nt-command-palette"
      role="listbox"
      aria-label="Command palette"
      className={styles.paletteMenu}
    >
      {paletteItems.length === 0 ? (
        <div className={styles.paletteEmpty}>No matching commands</div>
      ) : (
        paletteItems.map((item, idx) => {
          const isSelected = idx === activePaletteIdx;
          return (
            <div
              key={item.id}
              ref={(el) => {
                if (el) paletteOptionRefs.current.set(item.id, el);
                else paletteOptionRefs.current.delete(item.id);
              }}
              id={`nt-palette-opt-${item.id}`}
              tabIndex={-1}
              role="option"
              aria-selected={isSelected}
              className={`${styles.paletteOption} ${isSelected ? styles.paletteOptionActive : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHoverIndex(idx)}
              onClick={() => onExecute(item)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onExecute(item);
                }
              }}
            >
              <span className={styles.paletteLabel}>{item.label}</span>
              {item.subtitle && <span className={styles.paletteSub}>{item.subtitle}</span>}
            </div>
          );
        })
      )}
    </div>
  );
}
