import styles from './OptionsApp.module.css';

interface SettingSwitchProps {
  name: string;
  label: string;
  checked: boolean;
  onToggle: () => void;
}

/** `name` is what a screen reader says, `label` is the text next to the switch. */
export function SettingSwitch({ name, label, checked, onToggle }: SettingSwitchProps) {
  return (
    <div className={styles.snapSwitchGroup}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={name}
        className={`${styles.switchBtn} ${checked ? styles.switchOn : ''}`}
        onClick={onToggle}
      >
        <span className={styles.switchThumb} />
      </button>
      <span className={styles.snapSwitchLabel}>{label}</span>
    </div>
  );
}
