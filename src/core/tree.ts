export { flattenVisibleTree } from './tree/flatten';
export {
  closeSubtreeInWindow,
  createFolderInWindow,
  deleteFolderInWindow,
  renameFolderInWindow,
} from './tree/folders';
export { computeDesiredWindowTabOrder, countTabsInWindow } from './tree/lookup';
export { indentNodeInWindow, moveNodeInWindow, outdentNodeInWindow } from './tree/move';
export { nestNewTabUnderOpener } from './tree/opener';
import {
  rebindReplacedTab,
  reconcileWindowFromChrome as reconcileWindowFromChromeImpl,
  type ReconcileWindowInput,
  type ReconcileWindowResult,
} from './tree/reconcile';
import {
  transferNodeAcrossWindows as transferNodeAcrossWindowsImpl,
  type CrossWindowTransferResult,
} from './tree/transfer';
import type { MoveMode, WindowTreeSnapshot } from './types';

export {
  rebindReplacedTab,
  type CrossWindowTransferResult,
  type ReconcileWindowInput,
  type ReconcileWindowResult,
};

export const reconcileWindowFromChrome: (input: ReconcileWindowInput) => ReconcileWindowResult =
  reconcileWindowFromChromeImpl;

export const transferNodeAcrossWindows: (
  sourceWin: WindowTreeSnapshot,
  targetWin: WindowTreeSnapshot,
  opts: {
    nodeId: string;
    targetParentId: string | null;
    targetIndex?: number;
    moveMode?: MoveMode;
  },
) => CrossWindowTransferResult = transferNodeAcrossWindowsImpl;
