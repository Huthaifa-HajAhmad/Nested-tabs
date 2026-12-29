import { FolderMinus, Pencil, Pin, Volume2, VolumeX, X } from 'lucide-react';
import type { CloseParentPolicy, FlatTreeRow, RowActionMode } from '../core/types';
import styles from './PopupApp.module.css';

interface RowActionsProps {
  row: FlatTreeRow;
  isEditing: boolean;
  isKeepOpen: boolean;
  rowActions: RowActionMode;
  closeParentPolicy: CloseParentPolicy;
  onToggleKeepOpen: (groupNodeId: string, keepOpen: boolean) => void;
  onStartRename: (row: FlatTreeRow) => void;
  onDeleteFolder: (nodeId: string) => void;
  onToggleMute: (tabId: number) => void;
  onCloseRow: (row: FlatTreeRow) => void;
}

export function RowActions({
  row,
  isEditing,
  isKeepOpen,
  rowActions,
  closeParentPolicy,
  onToggleKeepOpen,
  onStartRename,
  onDeleteFolder,
  onToggleMute,
  onCloseRow,
}: RowActionsProps) {
  const actionVisClass = rowActions === 'always' ? styles.alwaysShow : styles.hoverOnly;

  if (row.kind === 'group' && !row.shared && !isEditing) {
    return (
      <span className={styles.rowActions}>
        <button
          type="button"
          tabIndex={-1}
          className={`${styles.actionBtn} ${isKeepOpen ? styles.actionBtnPinned : actionVisClass}`}
          aria-pressed={isKeepOpen}
          aria-label={
            isKeepOpen ? `Unpin Keep Open for ${row.label}` : `Keep ${row.label} open in Focus Mode`
          }
          title={isKeepOpen ? 'Pinned open in Focus Mode' : 'Keep open in Focus Mode'}
          onClick={(e) => {
            e.stopPropagation();
            onToggleKeepOpen(row.nodeId, !isKeepOpen);
          }}
        >
          <Pin size={11} />
        </button>
      </span>
    );
  }

  if (row.kind === 'folder' && !isEditing) {
    return (
      <span className={styles.rowActions}>
        <button
          type="button"
          tabIndex={-1}
          className={`${styles.actionBtn} ${actionVisClass}`}
          aria-label={`Rename ${row.label}`}
          onClick={(e) => {
            e.stopPropagation();
            onStartRename(row);
          }}
        >
          <Pencil size={11} />
        </button>
        <button
          type="button"
          tabIndex={-1}
          className={`${styles.actionBtn} ${actionVisClass}`}
          aria-label={`Remove folder ${row.label}`}
          onClick={(e) => {
            e.stopPropagation();
            onDeleteFolder(row.nodeId);
          }}
        >
          <FolderMinus size={11} />
        </button>
      </span>
    );
  }

  if (row.kind === 'tab') {
    return (
      <span className={styles.rowActions}>
        {(row.audible || row.muted) && (
          <button
            type="button"
            tabIndex={-1}
            className={`${styles.actionBtn} ${styles.actionBtnAudible}`}
            aria-label={`${row.muted ? 'Unmute' : 'Mute'} ${row.label}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleMute(row.tabId);
            }}
          >
            {row.muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
          </button>
        )}
        <button
          type="button"
          tabIndex={-1}
          className={`${styles.actionBtn} ${actionVisClass}`}
          aria-label={
            row.hasChildren && closeParentPolicy === 'close-subtree'
              ? `Close ${row.label} and nested tabs`
              : `Close ${row.label}`
          }
          onClick={(e) => {
            e.stopPropagation();
            onCloseRow(row);
          }}
        >
          <X size={12} />
        </button>
      </span>
    );
  }

  return null;
}
