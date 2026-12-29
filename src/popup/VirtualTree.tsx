import type { VirtualItem } from '@tanstack/react-virtual';
import type { KeyboardEvent, RefObject } from 'react';
import { type FocusedRootContainer, isRowDimmedByFocus } from '../core/focus';
import type {
  CloseParentPolicy,
  FlatTreeRow,
  FocusSettings,
  Preferences,
  WindowTreeSnapshot,
} from '../core/types';
import styles from './PopupApp.module.css';
import type { useTreeActions } from './useTreeActions';
import type { DropState } from './useTreeDnd';
import { VirtualTreeRow } from './VirtualTreeRow';

interface VirtualTreeProps {
  scrollRef: RefObject<HTMLDivElement | null>;
  activeWindow: WindowTreeSnapshot | null;
  rows: FlatTreeRow[];
  virtualItems: VirtualItem[];
  totalSize: number;
  effectiveFocusedId: string | null;
  isSearching: boolean;
  appearance: Preferences['appearance'];
  closeParentPolicy: CloseParentPolicy;
  focusSettings: FocusSettings;
  focusedRoot: FocusedRootContainer;
  draggingNodeId: string | null;
  dropState: DropState;
  registerRowEl: (nodeId: string, el: HTMLDivElement | null) => void;
  onRowClick: (row: FlatTreeRow) => void;
  onRowKeyDown: (event: KeyboardEvent<HTMLDivElement>, row: FlatTreeRow, idx: number) => void;
  treeActions: ReturnType<typeof useTreeActions>;
}

export function VirtualTree({
  scrollRef,
  activeWindow,
  rows,
  virtualItems,
  totalSize,
  effectiveFocusedId,
  isSearching,
  appearance,
  closeParentPolicy,
  focusSettings,
  focusedRoot,
  draggingNodeId,
  dropState,
  registerRowEl,
  onRowClick,
  onRowKeyDown,
  treeActions,
}: VirtualTreeProps) {
  return (
    <div ref={scrollRef} className={styles.treeScroll}>
      {!activeWindow ? (
        <div className={styles.emptyState}>Connecting to browser workspace...</div>
      ) : rows.length === 0 ? (
        <div className={styles.emptyState}>
          {isSearching ? 'No matching tabs or groups' : 'No tabs in this window'}
        </div>
      ) : (
        <div
          role="tree"
          aria-label="Workspace tabs"
          className={styles.treeInner}
          style={{ height: `${totalSize}px` }}
        >
          {virtualItems.map((virtualRow) => {
            const row = rows[virtualRow.index]!;
            return (
              <VirtualTreeRow
                key={row.nodeId}
                row={row}
                index={virtualRow.index}
                size={virtualRow.size}
                start={virtualRow.start}
                activeWindow={activeWindow}
                isFocused={row.nodeId === effectiveFocusedId}
                isSearching={isSearching}
                isEditing={treeActions.editingFolderId === row.nodeId}
                editingTitle={treeActions.editingTitle}
                renameInputRef={treeActions.renameInputRef}
                showConnectors={appearance.showConnectors}
                rowActions={appearance.rowActions}
                activeRowStyle={appearance.activeRowStyle}
                closeParentPolicy={closeParentPolicy}
                isDragging={draggingNodeId === row.nodeId}
                isFocusDimmed={isRowDimmedByFocus(row, focusedRoot, focusSettings)}
                isKeepOpen={
                  row.kind === 'group' && focusSettings.keepOpenGroupIds.includes(row.nodeId)
                }
                dropZone={
                  dropState?.kind === 'row' && dropState.targetNodeId === row.nodeId
                    ? dropState.zone
                    : null
                }
                registerRowEl={registerRowEl}
                onRowClick={onRowClick}
                onRowKeyDown={onRowKeyDown}
                onToggleExpand={treeActions.toggleRowExpand}
                onToggleKeepOpen={treeActions.toggleKeepOpen}
                onToggleLock={treeActions.toggleLock}
                onStartRename={treeActions.startRenameFolder}
                onEditingTitleChange={treeActions.setEditingTitle}
                onCommitRename={treeActions.commitRenameFolder}
                onCancelRename={treeActions.cancelRenameFolder}
                onBlurRename={treeActions.blurRenameFolder}
                onDeleteFolder={treeActions.deleteFolder}
                onToggleMute={treeActions.toggleMute}
                onCloseRow={treeActions.closeRow}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
