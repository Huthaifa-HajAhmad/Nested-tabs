import type { RulePromotionCandidate } from '../core/types';
import { GROUP_COLOR_VARS } from '../ui/group-colors';
import styles from './PopupApp.module.css';

interface PromotionBannerProps {
  promotion: RulePromotionCandidate;
  isBusy: boolean;
  onPromote: (promotionId: string) => void;
  onDismiss: (promotionId: string) => void;
}

export function PromotionBanner({ promotion, isBusy, onPromote, onDismiss }: PromotionBannerProps) {
  return (
    <section className={styles.promoTray} aria-label="Rule promotion suggestion">
      <div className={styles.promoMeta}>
        <span
          className={styles.groupDot}
          style={{ background: GROUP_COLOR_VARS[promotion.color] }}
          aria-hidden="true"
        />
        <span className={styles.promoText}>
          Promote <code className={styles.promoCode}>{promotion.pattern}</code> →{' '}
          <strong>{promotion.groupTitle}</strong> ({promotion.accepted} accepted)
        </span>
      </div>
      <div className={styles.suggestionBtns}>
        <button
          type="button"
          className={styles.suggestionAcceptBtn}
          disabled={isBusy}
          onClick={() => onPromote(promotion.id)}
        >
          Promote to Rule
        </button>
        <button
          type="button"
          className={styles.suggestionDismissBtn}
          disabled={isBusy}
          onClick={() => onDismiss(promotion.id)}
        >
          Dismiss
        </button>
      </div>
    </section>
  );
}
