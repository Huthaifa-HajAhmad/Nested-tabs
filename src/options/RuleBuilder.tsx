import { TRANSIT_HOSTS } from '../core/url-policy';
import { GROUP_COLORS } from '../ui/group-colors';
import styles from './OptionsApp.module.css';
import type { useGroupingRules } from './useGroupingRules';

interface RuleBuilderProps {
  rules: ReturnType<typeof useGroupingRules>;
}

export function RuleBuilder({ rules }: RuleBuilderProps) {
  const {
    rulePattern,
    setRulePattern,
    ruleTarget,
    setRuleTarget,
    ruleColor,
    setRuleColorValue,
    rulePriority,
    setRulePriority,
    ruleFormError,
    testUrl,
    setTestUrl,
    testUrlEvaluation,
    handleAddRule,
  } = rules;

  return (
    <>
      <form className={styles.ruleForm} noValidate onSubmit={(e) => void handleAddRule(e)}>
        <div className={styles.formField}>
          <label htmlFor="nt-rule-pattern">Rule URL pattern</label>
          <input
            id="nt-rule-pattern"
            type="text"
            className={styles.textInput}
            placeholder="figma.com/file/*"
            value={rulePattern}
            onChange={(e) => setRulePattern(e.target.value)}
          />
        </div>
        <div className={styles.formField}>
          <label htmlFor="nt-rule-target">Target group or folder</label>
          <input
            id="nt-rule-target"
            type="text"
            className={styles.textInput}
            placeholder="Development › PR #42"
            value={ruleTarget}
            onChange={(e) => setRuleTarget(e.target.value)}
          />
        </div>
        <div className={styles.formField}>
          <label htmlFor="nt-rule-color">Target group color</label>
          <select
            id="nt-rule-color"
            className={styles.selectInput}
            value={ruleColor}
            onChange={(e) => setRuleColorValue(e.target.value)}
          >
            {GROUP_COLORS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div className={styles.formField}>
          <label htmlFor="nt-rule-priority">Rule priority</label>
          <input
            id="nt-rule-priority"
            type="number"
            min={1}
            max={9999}
            step={1}
            className={styles.textInput}
            placeholder="Auto"
            value={rulePriority}
            onChange={(e) => setRulePriority(e.target.value)}
          />
        </div>
        <button type="submit" className={styles.primaryBtn}>
          Add Rule
        </button>
      </form>
      {ruleFormError && (
        <div className={styles.errorBanner} role="alert">
          <span>{ruleFormError}</span>
        </div>
      )}

      <div className={styles.subSection}>
        <label htmlFor="nt-test-url" className={styles.subTitle}>
          Test URL against rules
        </label>
        <div className={styles.testUrlRow}>
          <input
            id="nt-test-url"
            type="url"
            className={styles.textInput}
            placeholder="https://github.com/acme/nested-tabs/issues/51"
            value={testUrl}
            onChange={(e) => setTestUrl(e.target.value)}
          />
          {testUrlEvaluation && (
            <span
              className={
                testUrlEvaluation.kind === 'match'
                  ? styles.badgeOk
                  : testUrlEvaluation.kind === 'excluded'
                    ? styles.badgeWarn
                    : styles.phaseTag
              }
            >
              {testUrlEvaluation.text}
            </span>
          )}
        </div>
      </div>

      <div className={styles.exclusionsBox}>
        <span className={styles.subTitle}>Transit &amp; Protected Exclusions</span>
        <div className={styles.exclusionsList}>
          {TRANSIT_HOSTS.map((h) => (
            <code key={h} className={styles.codeChip}>
              {h}/*
            </code>
          ))}
          <code className={styles.codeChip}>chrome://*</code>
          <code className={styles.codeChip}>chrome-extension://*</code>
        </div>
      </div>
    </>
  );
}
