import styles from './OptionsApp.module.css';
import { RuleBuilder } from './RuleBuilder';
import { RuleList } from './RuleList';
import type { useGroupingRules } from './useGroupingRules';

interface RulesPanelProps {
  rules: ReturnType<typeof useGroupingRules>;
}

export function RulesPanel({ rules }: RulesPanelProps) {
  return (
    <section
      id="studio-panel-rules"
      tabIndex={-1}
      className={styles.card}
      role="tabpanel"
      aria-labelledby="studio-tab-rules"
    >
      <div className={styles.rulesHeader}>
        <div>
          <h1 className={styles.title}>Grouping Rules</h1>
          <p className={styles.subtitle}>
            Deterministic zero-AI rules sorted by priority, specificity, and ID. Validated in the
            Service Worker with <code>tldts</code> (private suffixes enabled).
          </p>
        </div>
        <button
          type="button"
          className={styles.primaryBtn}
          onClick={() => void rules.handleRunRules()}
        >
          Run Rules on Ungrouped Tabs
        </button>
      </div>

      {rules.applyStatus && (
        <div className={styles.statusNote} role="status">
          {rules.applyStatus}
        </div>
      )}

      <RuleList
        sortedRules={rules.sortedRules}
        ruleDiagnostics={rules.ruleDiagnostics}
        onToggleRule={rules.toggleRule}
        onMoveRule={rules.moveRule}
        onDeleteRule={rules.deleteRule}
      />

      <RuleBuilder rules={rules} />
    </section>
  );
}
