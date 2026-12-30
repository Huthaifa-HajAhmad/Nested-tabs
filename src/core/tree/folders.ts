import { ungroupedSectionNodeId } from '../url-policy';
import type { FolderNode, TreeMutationResult, WindowTreeSnapshot } from '../types';
import { cloneWindow, collectSubtreeTabIds, defaultCreateId, findNodeLocation } from './lookup';

function insertFolderIntoNode(
  next: WindowTreeSnapshot,
  folder: FolderNode,
  parentId: string,
): TreeMutationResult {
  const loc = findNodeLocation(next, parentId);
  if (!loc) {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown parent node: ${parentId}` },
    };
  }
  if (loc.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot create folders in a shared tab group.' },
    };
  }
  loc.node.children.push(folder);
  const expandedNodeIds = loc.node.collapsed ? [loc.node.nodeId] : [];
  if (loc.node.collapsed) loc.node.collapsed = false;
  return {
    ok: true,
    window: next,
    createdNodeId: folder.nodeId,
    targetChromeGroupId: loc.chromeGroupId,
    ...(expandedNodeIds.length > 0 ? { expandedNodeIds } : {}),
  };
}

function insertFolderIntoParent(
  next: WindowTreeSnapshot,
  folder: FolderNode,
  parentId: string | null,
  ungroupedSecId: string,
): TreeMutationResult {
  if (parentId === null || parentId === ungroupedSecId) {
    next.ungrouped.push(folder);
    const expandedNodeIds = next.ungroupedCollapsed ? [ungroupedSecId] : [];
    if (next.ungroupedCollapsed) next.ungroupedCollapsed = false;
    return {
      ok: true,
      window: next,
      createdNodeId: folder.nodeId,
      targetChromeGroupId: null,
      ...(expandedNodeIds.length > 0 ? { expandedNodeIds } : {}),
    };
  }

  const group = next.groups.find((g) => g.nodeId === parentId);
  if (group) {
    if (group.shared) {
      return {
        ok: false,
        error: { code: 'SHARED_GROUP', message: 'Cannot create folders in a shared tab group.' },
      };
    }
    group.children.push(folder);
    return {
      ok: true,
      window: next,
      createdNodeId: folder.nodeId,
      targetChromeGroupId: group.chromeGroupId,
    };
  }

  return insertFolderIntoNode(next, folder, parentId);
}

export function createFolderInWindow(
  win: WindowTreeSnapshot,
  opts: { parentId?: string | null; title?: string; createId?: () => string },
): TreeMutationResult {
  const createId = opts.createId ?? defaultCreateId;
  const trimmed = (opts.title ?? '').trim();
  const folder: FolderNode = {
    nodeId: createId(),
    kind: 'folder',
    title: trimmed.length > 0 ? trimmed : 'New folder',
    collapsed: false,
    children: [],
  };
  const next = cloneWindow(win);
  return insertFolderIntoParent(next, folder, opts.parentId ?? null, ungroupedSectionNodeId(win.windowId));
}

export function renameFolderInWindow(
  win: WindowTreeSnapshot,
  nodeId: string,
  rawTitle: string,
): TreeMutationResult {
  const title = rawTitle.trim();
  if (!title) {
    return {
      ok: false,
      error: { code: 'INVALID_TITLE', message: 'Folder name cannot be empty.' },
    };
  }
  const next = cloneWindow(win);
  const loc = findNodeLocation(next, nodeId);
  if (!loc || loc.node.kind !== 'folder') {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown folder node: ${nodeId}` },
    };
  }
  if (loc.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot rename folders inside a shared tab group.' },
    };
  }
  loc.node.title = title;
  return { ok: true, window: next };
}

export function deleteFolderInWindow(
  win: WindowTreeSnapshot,
  nodeId: string,
): TreeMutationResult {
  const next = cloneWindow(win);
  const loc = findNodeLocation(next, nodeId);
  if (!loc || loc.node.kind !== 'folder') {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown folder node: ${nodeId}` },
    };
  }
  if (loc.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot dissolve folders inside a shared tab group.' },
    };
  }
  loc.list.splice(loc.index, 1, ...loc.node.children);
  return { ok: true, window: next };
}

export function closeSubtreeInWindow(
  win: WindowTreeSnapshot,
  nodeId: string,
): TreeMutationResult {
  const next = cloneWindow(win);
  const loc = findNodeLocation(next, nodeId);
  if (!loc) {
    return {
      ok: false,
      error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${nodeId}` },
    };
  }
  if (loc.inSharedGroup) {
    return {
      ok: false,
      error: { code: 'SHARED_GROUP', message: 'Cannot close a subtree inside a shared tab group.' },
    };
  }
  const closedTabIds = collectSubtreeTabIds(loc.node);
  loc.list.splice(loc.index, 1);
  return { ok: true, window: next, closedTabIds };
}
