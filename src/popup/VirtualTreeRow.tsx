import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
import {
  draggable,
  dropTargetForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { type KeyboardEvent, type RefObject, useEffect, useRef } from 'react';
import { canDragNode, canDropOnRow, computeDropZone, type DropZone } from '../core/dnd';
import type {
  ActiveRowStyle,
  CloseParentPolicy,
  FlatTreeRow,
  RowActionMode,
  WindowTreeSnapshot,
} from '../core/types';
import styles from './PopupApp.module.css';
import { RowActions } from './RowActions';
import { RowContent } from './RowContent';

interface VirtualTreeRowProps {
  row: FlatTreeRow;
  index: number;
  size: number;
  start: number;
  activeWindow: WindowTreeSnapshot;
  isFocused: boolean;
  isSearching: boolean;
  isEditing: boolean;
  editingTitle: string;
  renameInputRef: RefObject<HTMLInputElement | null>;
  showConnectors: boolean;
  rowActions: RowActionMode;
  activeRowStyle: ActiveRowStyle;
  closeParentPolicy: CloseParentPolicy;
  isDragging: boolean;
  isFocusDimmed: boolean;
  isKeepOpen: boolean;
  dropZone: DropZone | null;
  registerRowEl: (nodeId: string, el: HTMLDivElement | null) => void;
  onRowClick: (row: FlatTreeRow) => void;
  onRowKeyDown: (event: KeyboardEvent<HTMLDivElement>, row: FlatTreeRow, idx: number) => void;
  onToggleExpand: (row: FlatTreeRow) => void;
  onToggleKeepOpen: (groupNodeId: string, keepOpen: boolean) => void;
  onToggleLock: (nodeId: string, locked: boolean) => void;
  onStartRename: (row: FlatTreeRow) => void;
  onEditingTitleChange: (value: string) => void;
  onCommitRename: (nodeId: string) => void;
  onCancelRename: (nodeId: string) => void;
  onBlurRename: () => void;
  onDeleteFolder: (nodeId: string) => void;
  onToggleMute: (tabId: number) => void;
  onCloseRow: (row: FlatTreeRow) => void;
}

export function VirtualTreeRow({
  row,
  index,
  size,
  start,
  activeWindow,
  isFocused,
  isSearching,
  isEditing,
  editingTitle,
  renameInputRef,
  showConnectors,
  rowActions,
  activeRowStyle,
  closeParentPolicy,
  isDragging,
  isFocusDimmed,
  isKeepOpen,
  dropZone,
  registerRowEl,
  onRowClick,
  onRowKeyDown,
  onToggleExpand,
  onToggleKeepOpen,
  onToggleLock,
  onStartRename,
  onEditingTitleChange,
  onCommitRename,
  onCancelRename,
  onBlurRename,
  onDeleteFolder,
  onToggleMute,
  onCloseRow,
}: VirtualTreeRowProps) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const canDrag =
    !isSearching &&
    !isEditing &&
    (row.kind === 'tab' || row.kind === 'folder') &&
    canDragNode(activeWindow, row.nodeId);

  const latestRef = useRef({ activeWindow, canDrag, isSearching, row });
  latestRef.current = { activeWindow, canDrag, isSearching, row };

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    return combine(
      draggable({
        element: el,
        canDrag: () => latestRef.current.canDrag,
        getInitialData: () => ({
          kind: 'tree-node',
          nodeId: latestRef.current.row.nodeId,
          windowId: latestRef.current.activeWindow.windowId,
        }),
      }),
      dropTargetForElements({
        element: el,
        canDrop: ({ source }) => {
          const cur = latestRef.current;
          if (cur.isSearching || source.data.kind !== 'tree-node') return false;
          if (source.data.windowId !== cur.activeWindow.windowId) return false;
          const sourceNodeId = String(source.data.nodeId ?? '');
          return canDropOnRow(cur.activeWindow, sourceNodeId, cur.row);
        },
        getData: ({ input, element }) => {
          const cur = latestRef.current;
          return {
            kind: 'tree-row',
            nodeId: cur.row.nodeId,
            zone: computeDropZone(input.clientY, element.getBoundingClientRect(), cur.row.kind),
          };
        },
      }),
    );
  }, [row.nodeId, activeWindow.windowId]);

  const isGroupOrSection = row.kind === 'group' || row.kind === 'section';
  const isActiveTab = row.kind === 'tab' && row.active;
  const rowClasses = [styles.row];
  if (isGroupOrSection) rowClasses.push(styles.rowGroup);
  if (isActiveTab) {
    rowClasses.push(styles.rowActive);
    if (activeRowStyle === 'accent-bar') {
      rowClasses.push(styles.rowActiveBar);
    }
  }
  if (row.kind === 'tab' && row.discarded) rowClasses.push(styles.rowDiscarded);
  if (isFocusDimmed) rowClasses.push(styles.rowFocusDimmed);
  if (isDragging) rowClasses.push(styles.rowDragging);
  if (dropZone === 'inside') rowClasses.push(styles.rowDropInside);
  if (dropZone === 'before') rowClasses.push(styles.rowDropBefore);
  if (dropZone === 'after') rowClasses.push(styles.rowDropAfter);

  return (
    <div
      ref={(node) => {
        rowRef.current = node;
        registerRowEl(row.nodeId, node);
      }}
      role="treeitem"
      data-node-id={row.nodeId}
      tabIndex={isFocused ? 0 : -1}
      aria-level={row.ariaLevel}
      aria-setsize={row.ariaSetSize}
      aria-posinset={row.ariaPosInSet}
      aria-selected={isActiveTab}
      aria-expanded={row.hasChildren ? row.isExpanded : undefined}
      className={rowClasses.join(' ')}
      style={{
        height: `${size}px`,
        transform: `translateY(${start}px)`,
      }}
      onClick={() => {
        if (isEditing) return;
        onRowClick(row);
      }}
      onKeyDown={(e) => onRowKeyDown(e, row, index)}
    >
      <RowContent
        row={row}
        isSearching={isSearching}
        isEditing={isEditing}
        editingTitle={editingTitle}
        renameInputRef={renameInputRef}
        showConnectors={showConnectors}
        onToggleExpand={onToggleExpand}
        onToggleLock={onToggleLock}
        onEditingTitleChange={onEditingTitleChange}
        onCommitRename={onCommitRename}
        onCancelRename={onCancelRename}
        onBlurRename={onBlurRename}
      />
      <RowActions
        row={row}
        isEditing={isEditing}
        isKeepOpen={isKeepOpen}
        rowActions={rowActions}
        closeParentPolicy={closeParentPolicy}
        onToggleKeepOpen={onToggleKeepOpen}
        onStartRename={onStartRename}
        onDeleteFolder={onDeleteFolder}
        onToggleMute={onToggleMute}
        onCloseRow={onCloseRow}
      />
    </div>
  );
}
