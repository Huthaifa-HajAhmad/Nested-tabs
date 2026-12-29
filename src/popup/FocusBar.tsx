import type { FocusedRootContainer } from '../core/focus';
import styles from './PopupApp.module.css';

interface FocusBarProps {
  focusedRoot: FocusedRootContainer;
  onApply: () => void;
  onDisable: () => void;
}

export function FocusBar({ focusedRoot, onApply, onDisable }: FocusBarProps) {
  return (
    <div className={styles.focusBar} role="status">
      <span className={styles.focusLabel}>
        <strong>Focus:</strong>{' '}
        {focusedRoot.kind === 'group'
          ? focusedRoot.title || 'Untitled'
          : focusedRoot.kind === 'ungrouped'
            ? 'Ungrouped'
            : 'Paused (Pinned)'}
      </span>
      <span className={styles.bannerBtns}>
        <button type="button" className={styles.bannerBtn} onClick={onApply}>
          Apply
        </button>
        <button type="button" className={styles.bannerBtn} onClick={onDisable}>
          Off
        </button>
      </span>
    </div>
  );
}
