import { monitorForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { resolveTreeDrop, type DropZone } from '../core/dnd';
import type { FlatTreeRow, WindowTreeSnapshot } from '../core/types';
import type { WorkspaceClientStore } from '../ui/client-store';

export type DropState =
  | { kind: 'row'; targetNodeId: string; zone: DropZone }
  | { kind: 'window'; targetWindowId: number }
  | null;

function toDropZone(value: unknown): DropZone {
  if (value === 'before' || value === 'after' || value === 'inside') return value;
  return 'inside';
}

export function useTreeDnd(
  store: WorkspaceClientStore,
  activeWindow: WindowTreeSnapshot | null,
  rows: FlatTreeRow[],
  scrollRef: RefObject<HTMLDivElement | null>,
) {
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [dropState, setDropState] = useState<DropState>(null);

  const rowsRef = useRef(rows);
  const activeWindowRef = useRef(activeWindow);
  rowsRef.current = rows;
  activeWindowRef.current = activeWindow;

  useEffect(() => {
    return monitorForElements({
      canMonitor: ({ source }) => source.data.kind === 'tree-node',
      onDragStart: ({ source }) => {
        setDraggingNodeId(String(source.data.nodeId ?? ''));
      },
      onDrag: ({ location }) => {
        const scrollEl = scrollRef.current;
        if (scrollEl) {
          const rect = scrollEl.getBoundingClientRect();
          const y = location.current.input.clientY;
          if (y < rect.top + 28) {
            scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop - 10);
          } else if (y > rect.bottom - 28) {
            scrollEl.scrollTop += 10;
          }
        }
        const topTarget = location.current.dropTargets[0];
        if (!topTarget) {
          setDropState((prev) => (prev === null ? prev : null));
          return;
        }
        if (topTarget.data.kind === 'window-pill') {
          const nextWinId = Number(topTarget.data.windowId);
          setDropState((prev) =>
            prev?.kind === 'window' && prev.targetWindowId === nextWinId
              ? prev
              : { kind: 'window', targetWindowId: nextWinId },
          );
          return;
        }
        if (topTarget.data.kind === 'tree-row') {
          const nextNodeId = String(topTarget.data.nodeId);
          const nextZone = toDropZone(topTarget.data.zone);
          setDropState((prev) =>
            prev?.kind === 'row' && prev.targetNodeId === nextNodeId && prev.zone === nextZone
              ? prev
              : { kind: 'row', targetNodeId: nextNodeId, zone: nextZone },
          );
          return;
        }
        setDropState((prev) => (prev === null ? prev : null));
      },
      onDrop: ({ source, location }) => {
        setDraggingNodeId(null);
        setDropState(null);
        const topTarget = location.current.dropTargets[0];
        if (!topTarget) return;
        const sourceNodeId = String(source.data.nodeId ?? '');
        const moveMode = location.current.input.altKey ? 'node-only' : 'subtree';

        if (topTarget.data.kind === 'window-pill') {
          const targetWindowId = Number(topTarget.data.windowId);
          void store.sendCommand({
            type: 'moveNodeAcrossWindows',
            nodeId: sourceNodeId,
            targetWindowId,
            targetParentId: null,
            moveMode,
          });
          return;
        }

        if (topTarget.data.kind === 'tree-row') {
          const win = activeWindowRef.current;
          if (!win) return;
          const targetNodeId = String(topTarget.data.nodeId);
          const targetRow = rowsRef.current.find((r) => r.nodeId === targetNodeId);
          if (!targetRow) return;
          const zone = toDropZone(topTarget.data.zone);
          const instruction = resolveTreeDrop(win, sourceNodeId, targetRow, zone);
          if (!instruction) return;
          void store.sendCommand({
            type: 'moveNodeToParent',
            nodeId: sourceNodeId,
            targetParentId: instruction.targetParentId,
            targetIndex: instruction.targetIndex,
            moveMode,
          });
        }
      },
    });
  }, [store, scrollRef]);

  return { draggingNodeId, dropState };
}
