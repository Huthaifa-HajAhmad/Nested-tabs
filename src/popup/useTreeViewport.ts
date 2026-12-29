import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { FlatTreeRow } from '../core/types';

export function useTreeViewport(
  rows: FlatTreeRow[],
  rowHeight: number,
  scrollRef: RefObject<HTMLDivElement | null>,
) {
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const rowElementsRef = useRef(new Map<string, HTMLDivElement>());
  const pendingFocusNodeIdRef = useRef<string | null>(null);

  const effectiveFocusedId = useMemo(() => {
    if (focusedNodeId && rows.some((r) => r.nodeId === focusedNodeId)) {
      return focusedNodeId;
    }
    return rows[0]?.nodeId ?? null;
  }, [focusedNodeId, rows]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 8,
    useFlushSync: false,
    initialRect: { width: 420, height: 420 },
    getItemKey: (index) => rows[index]?.nodeId ?? index,
  });

  const prevRowHRef = useRef(rowHeight);
  useEffect(() => {
    if (prevRowHRef.current !== rowHeight) {
      prevRowHRef.current = rowHeight;
      virtualizer.measure();
    }
  }, [rowHeight, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();

  useEffect(() => {
    const pendingId = pendingFocusNodeIdRef.current;
    if (!pendingId) return;
    if (!rows.some((r) => r.nodeId === pendingId)) {
      pendingFocusNodeIdRef.current = null;
      return;
    }
    const target = rowElementsRef.current.get(pendingId);
    if (target) {
      pendingFocusNodeIdRef.current = null;
      target.focus();
    }
  }, [virtualItems, focusedNodeId, rows]);

  function registerRowEl(nodeId: string, el: HTMLDivElement | null) {
    if (el) rowElementsRef.current.set(nodeId, el);
    else rowElementsRef.current.delete(nodeId);
  }

  function clearPendingFocus() {
    pendingFocusNodeIdRef.current = null;
  }

  function focusNodeById(nodeId: string) {
    setFocusedNodeId(nodeId);
    const idx = rows.findIndex((r) => r.nodeId === nodeId);
    if (idx >= 0) {
      virtualizer.scrollToIndex(idx, { align: 'auto' });
    }
    const target = rowElementsRef.current.get(nodeId);
    if (target) {
      pendingFocusNodeIdRef.current = null;
      target.focus();
    } else {
      pendingFocusNodeIdRef.current = nodeId;
    }
  }

  return {
    effectiveFocusedId,
    setFocusedNodeId,
    virtualItems,
    totalSize: virtualizer.getTotalSize(),
    registerRowEl,
    clearPendingFocus,
    focusNodeById,
  };
}
