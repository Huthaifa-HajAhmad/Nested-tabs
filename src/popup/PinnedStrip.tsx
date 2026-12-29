import type { WindowTreeSnapshot } from '../core/types';
import styles from './PopupApp.module.css';
import { SafeFavicon } from './SafeFavicon';

interface PinnedStripProps {
  pinnedTabs: WindowTreeSnapshot['pinnedTabs'];
  onActivate: (tabId: number) => void;
}

export function PinnedStrip({ pinnedTabs, onActivate }: PinnedStripProps) {
  if (pinnedTabs.length === 0) return null;

  return (
    <div className={styles.pinnedStrip} role="group" aria-label="Pinned tabs">
      {pinnedTabs.map((pin) => (
        <button
          key={pin.nodeId}
          type="button"
          className={`${styles.pinBtn} ${pin.active ? styles.pinBtnActive : ''}`}
          aria-current={pin.active ? 'true' : undefined}
          title={pin.title}
          onClick={() => onActivate(pin.tabId)}
        >
          <SafeFavicon url={pin.favIconUrl} size={11} />
          <span className={styles.pinLabel}>{pin.title}</span>
        </button>
      ))}
    </div>
  );
}
