import type { AssistedSuggestion } from '../core/types';
import { GROUP_COLOR_VARS } from '../ui/group-colors';
import styles from './PopupApp.module.css';

interface SuggestionTrayProps {
  suggestions: AssistedSuggestion[];
  isBusy: boolean;
  canDismissAll: boolean;
  onAccept: (suggestionId: string) => void;
  onDismiss: (suggestionId: string) => void;
  onDismissAll: () => void;
}

export function SuggestionTray({
  suggestions,
  isBusy,
  canDismissAll,
  onAccept,
  onDismiss,
  onDismissAll,
}: SuggestionTrayProps) {
  const top = suggestions[0];
  if (!top) return null;

  const destLabel = top.targetFolderTitle
    ? `${top.targetGroupTitle} › ${top.targetFolderTitle}`
    : top.targetGroupTitle;

  return (
    <section className={styles.suggestionTray} aria-label="Assisted grouping suggestions">
      <div className={styles.suggestionHead}>
        <span>Assisted Grouping</span>
        <span className={styles.suggestionHeadRight}>
          <span className={styles.suggestionCount}>{suggestions.length} pending</span>
          {suggestions.length > 1 && canDismissAll && (
            <button
              type="button"
              className={styles.suggestionLinkBtn}
              disabled={isBusy}
              onClick={onDismissAll}
            >
              Dismiss all
            </button>
          )}
        </span>
      </div>
      <div className={styles.suggestionCard}>
        <div className={styles.suggestionTop}>
          <span className={styles.suggestionDest}>
            <span
              className={styles.groupDot}
              style={{ background: GROUP_COLOR_VARS[top.targetGroupColor] }}
              aria-hidden="true"
            />
            <strong>{destLabel}</strong>
          </span>
          <span className={styles.suggestionScore}>
            {top.score} · +{top.margin}
          </span>
        </div>
        <span className={styles.suggestionUrl} title={top.tabUrl}>
          {top.tabUrl}
        </span>
        {top.reasons.length > 0 && (
          <div className={styles.suggestionReasons}>
            {top.reasons.slice(0, 3).map((reason) => (
              <span key={reason} className={styles.suggestionChip}>
                {reason}
              </span>
            ))}
          </div>
        )}
        <div className={styles.suggestionBtns}>
          <button
            type="button"
            className={styles.suggestionAcceptBtn}
            disabled={isBusy}
            onClick={() => onAccept(top.id)}
          >
            Accept
          </button>
          <button
            type="button"
            className={styles.suggestionDismissBtn}
            disabled={isBusy}
            onClick={() => onDismiss(top.id)}
          >
            Dismiss
          </button>
        </div>
      </div>
    </section>
  );
}
