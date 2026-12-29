import type { RuleDiagnostic } from '../core/rules';
import type { GroupingRule } from '../core/types';
import { GROUP_COLOR_VARS } from '../ui/group-colors';
import styles from './OptionsApp.module.css';

interface RuleListProps {
  sortedRules: GroupingRule[];
  ruleDiagnostics: Map<string, RuleDiagnostic>;
  onToggleRule: (ruleId: string, enabled: boolean) => void;
  onMoveRule: (idx: number, delta: -1 | 1) => void;
  onDeleteRule: (ruleId: string) => void;
}

export function RuleList({
  sortedRules,
  ruleDiagnostics,
  onToggleRule,
  onMoveRule,
  onDeleteRule,
}: RuleListProps) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.rulesTable} aria-label="Explicit grouping rules">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Pattern</th>
            <th scope="col">Target</th>
            <th scope="col">Status</th>
            <th scope="col">On</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {sortedRules.length === 0 ? (
            <tr>
              <td colSpan={6} className={styles.emptyCell}>
                No rules yet. Add a pattern like <code>github.com/acme/nested-tabs/*</code> below.
              </td>
            </tr>
          ) : (
            sortedRules.map((rule, idx) => {
              const diag = ruleDiagnostics.get(rule.id);
              const badgeClass =
                diag?.kind === 'shadowed' || diag?.kind === 'duplicate' || diag?.kind === 'invalid'
                  ? styles.badgeWarn
                  : styles.phaseTag;
              return (
                <tr key={rule.id}>
                  <td className={styles.monoCell}>{idx + 1}</td>
                  <td>
                    <code className={styles.codeChip}>{rule.pattern}</code>
                  </td>
                  <td>
                    <span className={styles.targetCell}>
                      <span
                        className={styles.groupDot}
                        style={{ background: GROUP_COLOR_VARS[rule.color] }}
                        aria-hidden="true"
                      />
                      <span>
                        {rule.folderTitle
                          ? `${rule.groupTitle} › ${rule.folderTitle}`
                          : rule.groupTitle}
                      </span>
                    </span>
                  </td>
                  <td>
                    <span className={badgeClass}>{diag?.message ?? 'OK'}</span>
                  </td>
                  <td>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.enabled}
                      aria-label={`Toggle rule ${idx + 1}`}
                      className={`${styles.switchBtn} ${rule.enabled ? styles.switchOn : ''}`}
                      onClick={() => onToggleRule(rule.id, !rule.enabled)}
                    >
                      <span className={styles.switchThumb} />
                    </button>
                  </td>
                  <td>
                    <div className={styles.rowBtnGroup}>
                      <button
                        type="button"
                        className={styles.smallBtn}
                        aria-label={`Move rule ${idx + 1} up`}
                        disabled={idx === 0}
                        onClick={() => onMoveRule(idx, -1)}
                      >
                        Up
                      </button>
                      <button
                        type="button"
                        className={styles.smallBtn}
                        aria-label={`Move rule ${idx + 1} down`}
                        disabled={idx === sortedRules.length - 1}
                        onClick={() => onMoveRule(idx, 1)}
                      >
                        Down
                      </button>
                      <button
                        type="button"
                        className={styles.smallBtn}
                        aria-label={`Delete rule ${idx + 1}`}
                        onClick={() => onDeleteRule(rule.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
