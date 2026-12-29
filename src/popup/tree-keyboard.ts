import type { KeyboardEvent } from 'react';
import type { FlatTreeRow } from '../core/types';

export interface TreeKeyboardHandlers {
  focusNodeById: (nodeId: string) => void;
  toggleRowExpand: (row: FlatTreeRow) => void;
  activateRow: (row: FlatTreeRow) => void;
  startRenameFolder: (row: FlatTreeRow) => void;
  indentOrOutdent: (nodeId: string, direction: 'indent' | 'outdent') => void;
}

function handleTreeNavigationKey(
  event: KeyboardEvent<HTMLDivElement>,
  rows: FlatTreeRow[],
  idx: number,
  focusNodeById: (nodeId: string) => void,
): boolean {
  if (event.key === 'ArrowDown') {
    if (idx < rows.length - 1) {
      event.preventDefault();
      focusNodeById(rows[idx + 1]!.nodeId);
    }
    return true;
  }
  if (event.key === 'ArrowUp') {
    if (idx > 0) {
      event.preventDefault();
      focusNodeById(rows[idx - 1]!.nodeId);
    }
    return true;
  }
  if (event.key === 'Home') {
    if (rows.length > 0) {
      event.preventDefault();
      focusNodeById(rows[0]!.nodeId);
    }
    return true;
  }
  if (event.key === 'End') {
    if (rows.length > 0) {
      event.preventDefault();
      focusNodeById(rows[rows.length - 1]!.nodeId);
    }
    return true;
  }
  return false;
}

function handleTreeExpandKey(
  event: KeyboardEvent<HTMLDivElement>,
  rows: FlatTreeRow[],
  row: FlatTreeRow,
  handlers: TreeKeyboardHandlers,
): boolean {
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    if (row.hasChildren && row.isExpanded) {
      handlers.toggleRowExpand(row);
    } else if (row.parentId) {
      handlers.focusNodeById(row.parentId);
    }
    return true;
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    if (row.hasChildren && !row.isExpanded) {
      handlers.toggleRowExpand(row);
    } else if (row.firstChildId) {
      handlers.focusNodeById(row.firstChildId);
    }
    return true;
  }
  if (event.key === '*') {
    event.preventDefault();
    for (const sib of rows) {
      if (sib.parentId !== row.parentId || !sib.hasChildren || sib.isExpanded) continue;
      if (sib.kind === 'group' && sib.shared) continue;
      handlers.toggleRowExpand(sib);
    }
    return true;
  }
  return false;
}

function handleTreeTypeAhead(
  event: KeyboardEvent<HTMLDivElement>,
  rows: FlatTreeRow[],
  idx: number,
  focusNodeById: (nodeId: string) => void,
): void {
  if (
    event.key.length !== 1 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    !/\S/.test(event.key)
  ) {
    return;
  }
  const needle = event.key.toLowerCase();
  for (let step = 1; step <= rows.length; step++) {
    const candidate = rows[(idx + step) % rows.length]!;
    if (candidate.label.toLowerCase().startsWith(needle)) {
      event.preventDefault();
      focusNodeById(candidate.nodeId);
      break;
    }
  }
}

export function handleTreeRowKeyDown(
  event: KeyboardEvent<HTMLDivElement>,
  rows: FlatTreeRow[],
  row: FlatTreeRow,
  idx: number,
  handlers: TreeKeyboardHandlers,
): void {
  if (event.target !== event.currentTarget) return;

  if (event.altKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
    if (row.kind === 'folder' || row.kind === 'tab') {
      event.preventDefault();
      handlers.indentOrOutdent(row.nodeId, event.key === 'ArrowRight' ? 'indent' : 'outdent');
    }
    return;
  }

  if (event.key === 'F2' && row.kind === 'folder') {
    event.preventDefault();
    handlers.startRenameFolder(row);
    return;
  }

  if (handleTreeNavigationKey(event, rows, idx, handlers.focusNodeById)) return;
  if (handleTreeExpandKey(event, rows, row, handlers)) return;

  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    handlers.activateRow(row);
    return;
  }

  handleTreeTypeAhead(event, rows, idx, handlers.focusNodeById);
}
