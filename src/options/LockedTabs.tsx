import type { TabNode } from '../core/types';
import styles from './OptionsApp.module.css';

interface LockedTabsProps {
  lockedTabNodeIds: string[];
  allTabsByNodeId: Map<string, TabNode>;
  onUnlock: (nodeId: string) => void;
}

export function LockedTabs({ lockedTabNodeIds, allTabsByNodeId, onUnlock }: LockedTabsProps) {
  return (
    <div className={styles.subSection}>
      <h2 className={styles.subTitle}>Manual Override Locks ({lockedTabNodeIds.length})</h2>
      {lockedTabNodeIds.length === 0 ? (
        <p className={styles.subtitle}>
          Tabs undone or dragged to Ungrouped are locked out of Smart Auto.
        </p>
      ) : (
        <div className={styles.keepOpenList}>
          {lockedTabNodeIds.map((nodeId) => {
            const tab = allTabsByNodeId.get(nodeId);
            return (
              <div key={nodeId} className={styles.keepOpenRow}>
                <div className={styles.keepOpenMeta}>
                  <strong>{tab?.title || nodeId}</strong>
                  {tab?.url && <span className={styles.subtitle}>{tab.url}</span>}
                </div>
                <button
                  type="button"
                  className={styles.smallBtn}
                  aria-label={`Unlock ${tab?.title || nodeId}`}
                  onClick={() => onUnlock(nodeId)}
                >
                  Unlock
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
