import styles from './OptionsApp.module.css';

interface SettingSwitchProps {
  label: string;
  checked: boolean;
  onToggle: () => void;
}

export function SettingSwitch({ label, checked, onToggle }: SettingSwitchProps) {
  return (
    <div className={styles.snapSwitchGroup}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        className={`${styles.switchBtn} ${checked ? styles.switchOn : ''}`}
        onClick={onToggle}
      >
        <span className={styles.switchThumb} />
      </button>
      <span className={styles.snapSwitchLabel}>{label}</span>
    </div>
  );
}
