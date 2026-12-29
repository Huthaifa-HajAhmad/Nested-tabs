import { dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { useEffect, useRef } from 'react';
import styles from './PopupApp.module.css';

interface WindowPillProps {
  windowId: number;
  label: string;
  tabCount: number;
  isActive: boolean;
  isDropOver: boolean;
  canDropSource: (sourceWindowId: number, sourceNodeId: string) => boolean;
  onSelect: () => void;
}

export function WindowPill({
  windowId,
  label,
  tabCount,
  isActive,
  isDropOver,
  canDropSource,
  onSelect,
}: WindowPillProps) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const canDropRef = useRef(canDropSource);
  canDropRef.current = canDropSource;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return dropTargetForElements({
      element: el,
      getData: () => ({ kind: 'window-pill', windowId }),
      canDrop: ({ source }) => {
        if (source.data.kind !== 'tree-node') return false;
        const srcWinId = Number(source.data.windowId);
        if (srcWinId === windowId) return false;
        return canDropRef.current(srcWinId, String(source.data.nodeId ?? ''));
      },
    });
  }, [windowId]);

  return (
    <button
      ref={ref}
      type="button"
      className={`${styles.winPill} ${isActive ? styles.winPillActive : ''} ${
        isDropOver ? styles.winPillDropOver : ''
      }`}
      aria-pressed={isActive}
      onClick={onSelect}
    >
      {label} ({tabCount})
    </button>
  );
}
