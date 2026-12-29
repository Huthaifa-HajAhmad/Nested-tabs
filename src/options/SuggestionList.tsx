import type { AssistedSuggestion } from '../core/types';
import styles from './OptionsApp.module.css';

interface SuggestionListProps {
  suggestions: AssistedSuggestion[];
  busySuggestionId: string | null;
  onAccept: (suggestionId: string) => void;
  onDismiss: (suggestionId: string) => void;
}

export function SuggestionList({
  suggestions,
  busySuggestionId,
  onAccept,
  onDismiss,
}: SuggestionListProps) {
  return (
    <div className={styles.subSection}>
      <h2 className={styles.subTitle}>Pending Suggestions ({suggestions.length})</h2>
      {suggestions.length === 0 ? (
        <p className={styles.subtitle}>No pending grouping suggestions right now.</p>
      ) : (
        <div className={styles.keepOpenList}>
          {suggestions.map((sug) => {
            const dest = sug.targetFolderTitle
              ? `${sug.targetGroupTitle} › ${sug.targetFolderTitle}`
              : sug.targetGroupTitle;
            return (
              <div key={sug.id} className={styles.keepOpenRow}>
                <div className={styles.keepOpenMeta}>
                  <strong>{sug.tabTitle || sug.tabUrl}</strong>
                  <span className={styles.badgeOk}>
                    {sug.score} · +{sug.margin}
                  </span>
                  <span className={styles.subtitle}>
                    → {dest} ({sug.reasons.join(', ')})
                  </span>
                </div>
                <div className={styles.rowBtnGroup}>
                  <button
                    type="button"
                    className={styles.smallBtn}
                    disabled={busySuggestionId !== null}
                    aria-label={`Accept ${sug.tabTitle || sug.tabUrl}`}
                    onClick={() => onAccept(sug.id)}
                  >
                    Accept
                  </button>
                  <button
                    type="button"
                    className={styles.smallBtn}
                    disabled={busySuggestionId !== null}
                    aria-label={`Dismiss ${sug.tabTitle || sug.tabUrl}`}
                    onClick={() => onDismiss(sug.id)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
