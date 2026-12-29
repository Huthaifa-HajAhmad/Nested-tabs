import { ChevronDown, ChevronRight, Folder, Lock } from 'lucide-react';
import type { RefObject } from 'react';
import type { FlatTreeRow } from '../core/types';
import { GROUP_COLOR_VARS } from '../ui/group-colors';
import styles from './PopupApp.module.css';
import { SafeFavicon } from './SafeFavicon';

interface RowContentProps {
  row: FlatTreeRow;
  isSearching: boolean;
  isEditing: boolean;
  editingTitle: string;
  renameInputRef: RefObject<HTMLInputElement | null>;
  showConnectors: boolean;
  onToggleExpand: (row: FlatTreeRow) => void;
  onToggleLock: (nodeId: string, locked: boolean) => void;
  onEditingTitleChange: (value: string) => void;
  onCommitRename: (nodeId: string) => void;
  onCancelRename: (nodeId: string) => void;
  onBlurRename: () => void;
}

export function RowContent({
  row,
  isSearching,
  isEditing,
  editingTitle,
  renameInputRef,
  showConnectors,
  onToggleExpand,
  onToggleLock,
  onEditingTitleChange,
  onCommitRename,
  onCancelRename,
  onBlurRename,
}: RowContentProps) {
  return (
    <>
      {row.depth > 0 && (
        <span
          className={`${styles.guides} ${showConnectors ? styles.guidesVisible : ''}`}
          aria-hidden="true"
        >
          {Array.from({ length: row.depth }).map((_, i) => {
            const isEmpty = i < row.depth - 1 && row.ancestorIsLast[i] === true;
            return (
              <span
                key={i}
                className={`${styles.guideCol} ${isEmpty ? styles.guideColEmpty : ''}`}
              />
            );
          })}
        </span>
      )}

      {row.hasChildren ? (
        <button
          type="button"
          tabIndex={-1}
          className={styles.chevBtn}
          aria-label={`${row.isExpanded ? 'Collapse' : 'Expand'} ${row.label}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleExpand(row);
          }}
        >
          {row.isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
      ) : (
        <span className={styles.chevSpacer} aria-hidden="true" />
      )}

      {row.kind === 'group' && (
        <span
          className={styles.groupDot}
          style={{ background: GROUP_COLOR_VARS[row.color] }}
          aria-hidden="true"
        />
      )}
      {row.kind === 'folder' && <Folder size={13} aria-hidden="true" />}
      {row.kind === 'tab' && <SafeFavicon url={row.favIconUrl} size={12} />}

      {isEditing ? (
        <input
          ref={renameInputRef}
          type="text"
          aria-label="Rename folder"
          className={styles.renameInput}
          value={editingTitle}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => onEditingTitleChange(e.target.value)}
          onBlur={onBlurRename}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              onCommitRename(row.nodeId);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onCancelRename(row.nodeId);
            }
          }}
        />
      ) : (
        <span className={styles.rowTitle} title={row.kind === 'tab' ? row.url : row.label}>
          {row.label}
        </span>
      )}

      {!isEditing && isSearching && row.isMatchedBySearch && row.ancestorPath.length > 0 && (
        <span className={styles.ancestorHint} title={row.ancestorPath.join(' › ')}>
          {row.ancestorPath.join(' › ')}
        </span>
      )}

      {row.kind === 'group' && row.shared && (
        <span className={`${styles.pill} ${styles.pillShared}`}>
          <Lock size={9} aria-hidden="true" />
          Shared
        </span>
      )}

      {row.kind === 'tab' && row.duplicateCount !== undefined && row.duplicateCount >= 2 && (
        <span className={styles.dupBadge} title="Duplicate canonical URL">
          dup ×{row.duplicateCount}
        </span>
      )}

      {row.kind === 'tab' && row.manuallyLocked && (
        <button
          type="button"
          tabIndex={-1}
          className={styles.lockBadge}
          aria-label={`Unlock ${row.label}`}
          title="Manual override lock — click to unlock for Smart Auto"
          onClick={(e) => {
            e.stopPropagation();
            onToggleLock(row.nodeId, false);
          }}
        >
          <Lock size={9} aria-hidden="true" />
          Locked
        </button>
      )}

      {row.kind !== 'tab' && !isEditing && <span className={styles.pill}>{row.tabCount}</span>}
    </>
  );
}
