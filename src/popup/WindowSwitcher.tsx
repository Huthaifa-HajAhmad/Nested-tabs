import type { RefObject } from 'react';
import { canDragNode } from '../core/dnd';
import { countTabsInWindow } from '../core/tree';
import type { WindowTreeSnapshot } from '../core/types';
import styles from './PopupApp.module.css';
import type { DropState } from './useTreeDnd';
import { WindowPill } from './WindowPill';

interface WindowSwitcherProps {
  windows: WindowTreeSnapshot[];
  activeWindowId: number | null;
  dropState: DropState;
  windowsRef: RefObject<WindowTreeSnapshot[]>;
  onSelectWindow: (windowId: number) => void;
}

export function WindowSwitcher({
  windows,
  activeWindowId,
  dropState,
  windowsRef,
  onSelectWindow,
}: WindowSwitcherProps) {
  if (windows.length <= 1) return null;

  return (
    <div className={styles.windowBar} role="group" aria-label="Browser windows">
      {windows.map((win, idx) => (
        <WindowPill
          key={win.windowId}
          windowId={win.windowId}
          label={`Window ${idx + 1}`}
          tabCount={countTabsInWindow(win)}
          isActive={activeWindowId === win.windowId}
          isDropOver={dropState?.kind === 'window' && dropState.targetWindowId === win.windowId}
          canDropSource={(srcWinId, srcNodeId) => {
            const srcWin = windowsRef.current.find((w) => w.windowId === srcWinId);
            return Boolean(srcWin && canDragNode(srcWin, srcNodeId));
          }}
          onSelect={() => onSelectWindow(win.windowId)}
        />
      ))}
    </div>
  );
}
