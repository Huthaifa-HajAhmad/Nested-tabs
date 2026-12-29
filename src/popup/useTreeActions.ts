import { useEffect, useRef, useState } from 'react';
import type { CloseParentPolicy, FlatTreeRow, WindowTreeSnapshot } from '../core/types';
import type { WorkspaceClientStore } from '../ui/client-store';

interface UseTreeActionsOptions {
  store: WorkspaceClientStore;
  activeWindow: WindowTreeSnapshot | null;
  rows: FlatTreeRow[];
  effectiveFocusedId: string | null;
  closeParentPolicy: CloseParentPolicy;
  focusNodeById: (nodeId: string) => void;
}

export function useTreeActions({
  store,
  activeWindow,
  rows,
  effectiveFocusedId,
  closeParentPolicy,
  focusNodeById,
}: UseTreeActionsOptions) {
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editingFolderId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [editingFolderId]);

  function startRenameFolder(row: FlatTreeRow) {
    if (row.kind !== 'folder') return;
    setEditingFolderId(row.nodeId);
    setEditingTitle(row.label);
  }

  function commitRenameFolder(nodeId: string) {
    const trimmed = editingTitle.trim();
    setEditingFolderId(null);
    if (trimmed.length > 0) {
      void store.sendCommand({ type: 'renameFolder', nodeId, title: trimmed });
    }
    focusNodeById(nodeId);
  }

  function cancelRenameFolder(nodeId: string) {
    setEditingFolderId(null);
    focusNodeById(nodeId);
  }

  function blurRenameFolder() {
    setEditingFolderId(null);
  }

  function handleCreateFolder() {
    if (!activeWindow) return;
    const focusedRow = rows.find((r) => r.nodeId === effectiveFocusedId);
    const parentId = !focusedRow || focusedRow.kind === 'section' ? null : focusedRow.nodeId;
    void store.sendCommand({
      type: 'createFolder',
      windowId: activeWindow.windowId,
      parentId,
      title: 'New folder',
    });
  }

  function toggleRowExpand(row: FlatTreeRow) {
    if (row.kind === 'group') {
      void store.sendCommand({
        type: 'toggleChromeGroupCollapse',
        groupId: row.chromeGroupId,
        collapsed: row.isExpanded,
      });
      return;
    }
    void store.sendCommand({
      type: 'toggleNodeCollapse',
      nodeId: row.nodeId,
      collapsed: row.isExpanded,
    });
  }

  function activateRow(row: FlatTreeRow) {
    if (row.kind === 'tab' && activeWindow) {
      void store.sendCommand({
        type: 'activateTab',
        tabId: row.tabId,
        windowId: activeWindow.windowId,
      });
      return;
    }
    if (row.hasChildren) {
      toggleRowExpand(row);
    }
  }

  function indentOrOutdent(nodeId: string, direction: 'indent' | 'outdent') {
    void store.sendCommand({
      type: direction === 'indent' ? 'indentNode' : 'outdentNode',
      nodeId,
    });
  }

  function toggleKeepOpen(groupNodeId: string, keepOpen: boolean) {
    void store.sendCommand({ type: 'toggleGroupKeepOpen', groupNodeId, keepOpen });
  }

  function toggleLock(nodeId: string, locked: boolean) {
    void store.sendCommand({ type: 'toggleTabManualLock', nodeId, locked });
  }

  function deleteFolder(nodeId: string) {
    void store.sendCommand({ type: 'deleteFolder', nodeId });
  }

  function toggleMute(tabId: number) {
    void store.sendCommand({ type: 'toggleMuteTab', tabId });
  }

  function closeRow(row: FlatTreeRow) {
    if (row.hasChildren && closeParentPolicy === 'close-subtree') {
      void store.sendCommand({ type: 'closeSubtree', nodeId: row.nodeId });
    } else if (row.kind === 'tab') {
      void store.sendCommand({ type: 'closeTab', tabId: row.tabId });
    }
  }

  return {
    editingFolderId,
    editingTitle,
    setEditingTitle,
    renameInputRef,
    startRenameFolder,
    commitRenameFolder,
    cancelRenameFolder,
    blurRenameFolder,
    handleCreateFolder,
    toggleRowExpand,
    activateRow,
    indentOrOutdent,
    toggleKeepOpen,
    toggleLock,
    deleteFolder,
    toggleMute,
    closeRow,
  };
}
