import { Command, Crosshair, ExternalLink, FolderPlus, Redo2, Undo2 } from 'lucide-react';
import type { UndoSummary } from '../core/types';
import styles from './PopupApp.module.css';

interface PopupHeaderProps {
  hasActiveWindow: boolean;
  totalTabCount: number;
  connectionState: string;
  undoSummary: UndoSummary | undefined;
  focusEnabled: boolean;
  isPaletteOpen: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onToggleFocus: () => void;
  onTogglePalette: () => void;
  onCreateFolder: () => void;
  onOpenOptions: () => void;
}

export function PopupHeader({
  hasActiveWindow,
  totalTabCount,
  connectionState,
  undoSummary,
  focusEnabled,
  isPaletteOpen,
  onUndo,
  onRedo,
  onToggleFocus,
  onTogglePalette,
  onCreateFolder,
  onOpenOptions,
}: PopupHeaderProps) {
  const undoLabel = undoSummary?.undoLabel ? `Undo: ${undoSummary.undoLabel}` : 'Undo';
  const redoLabel = undoSummary?.redoLabel ? `Redo: ${undoSummary.redoLabel}` : 'Redo';

  return (
    <header className={styles.header}>
      <div className={styles.brand}>
        <span className={styles.mark} aria-hidden="true">
          NT
        </span>
        <span className={styles.brandTitle}>Nested Tabs</span>
        {hasActiveWindow && (
          <span className={styles.pill} data-testid="tab-count-pill">
            {totalTabCount} tabs
          </span>
        )}
        {connectionState !== 'connected' && (
          <span className={`${styles.pill} ${styles.pillWarn}`} data-testid="connection-pill">
            {connectionState === 'reconnecting' ? 'Reconnecting' : 'Syncing'}
          </span>
        )}
      </div>
      <div className={styles.headerActions}>
        <button
          type="button"
          className={styles.iconBtn}
          aria-label={undoLabel}
          title={undoLabel}
          disabled={!undoSummary?.canUndo}
          onClick={onUndo}
        >
          <Undo2 size={14} />
        </button>
        <button
          type="button"
          className={styles.iconBtn}
          aria-label={redoLabel}
          title={redoLabel}
          disabled={!undoSummary?.canRedo}
          onClick={onRedo}
        >
          <Redo2 size={14} />
        </button>
        <button
          type="button"
          className={`${styles.iconBtn} ${focusEnabled ? styles.iconBtnActive : ''}`}
          aria-label="Toggle Focus Mode"
          aria-pressed={focusEnabled}
          title="Toggle Focus Mode"
          onClick={onToggleFocus}
        >
          <Crosshair size={14} />
        </button>
        <button
          type="button"
          className={`${styles.iconBtn} ${isPaletteOpen ? styles.iconBtnActive : ''}`}
          aria-label="Open command palette"
          title="Command palette (> or Ctrl+K)"
          onClick={onTogglePalette}
        >
          <Command size={14} />
        </button>
        <button
          type="button"
          className={styles.iconBtn}
          aria-label="New folder"
          title="Create virtual folder"
          onClick={onCreateFolder}
        >
          <FolderPlus size={14} />
        </button>
        <button
          type="button"
          className={styles.iconBtn}
          aria-label="Open Decision Studio"
          title="Open Options & Decision Studio"
          onClick={onOpenOptions}
        >
          <ExternalLink size={14} />
        </button>
      </div>
    </header>
  );
}
