import type { RulePromotionCandidate } from '../core/types';
import styles from './OptionsApp.module.css';

interface PromotionListProps {
  promotions: RulePromotionCandidate[];
  busyPromotionId: string | null;
  onPromote: (promotionId: string) => void;
  onDismiss: (promotionId: string) => void;
}

export function PromotionList({
  promotions,
  busyPromotionId,
  onPromote,
  onDismiss,
}: PromotionListProps) {
  return (
    <div className={styles.subSection}>
      <h2 className={styles.subTitle}>Rule Promotions ({promotions.length})</h2>
      {promotions.length === 0 ? (
        <p className={styles.subtitle}>
          Repeated explicit accept/move actions surface promotion prompts here.
        </p>
      ) : (
        <div className={styles.keepOpenList}>
          {promotions.map((promo) => (
            <div key={promo.id} className={styles.keepOpenRow}>
              <div className={styles.keepOpenMeta}>
                <code className={styles.codeChip}>{promo.pattern}</code>
                <span>→ {promo.groupTitle}</span>
                <span className={styles.badgeOk}>
                  {promo.accepted} accepted · {Math.round(promo.ratio * 100)}%
                </span>
              </div>
              <div className={styles.rowBtnGroup}>
                <button
                  type="button"
                  className={styles.smallBtn}
                  aria-label={`Promote to Rule: ${promo.pattern} → ${promo.groupTitle}`}
                  disabled={busyPromotionId !== null}
                  onClick={() => onPromote(promo.id)}
                >
                  Promote to Rule
                </button>
                <button
                  type="button"
                  className={styles.smallBtn}
                  aria-label={`Dismiss promotion ${promo.pattern} → ${promo.groupTitle}`}
                  disabled={busyPromotionId !== null}
                  onClick={() => onDismiss(promo.id)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
