import styles from './OptionsApp.module.css';

interface WelcomePanelProps {
  onClose: () => void;
  onShowSnapshots: () => void;
}

export function WelcomePanel({ onClose, onShowSnapshots }: WelcomePanelProps) {
  return (
    <section className={styles.card} aria-labelledby="nt-welcome-title">
      <div>
        <h1 id="nt-welcome-title" className={styles.title}>
          Nested Tabs is ready
        </h1>
        <p className={styles.subtitle}>
          Your open tabs were not moved. A copy of all windows was saved under Snapshots.
        </p>
      </div>
      <ol className={styles.welcomeSteps}>
        <li>
          <strong>Turn off other tab group extensions.</strong> Two extensions that move the same
          tabs work against each other.
        </li>
        <li>
          <strong>Pin the icon.</strong> Open the Extensions menu in the toolbar and show Nested
          Tabs.
        </li>
        <li>
          <strong>Open the tree.</strong> Click the icon or press <kbd>Alt+Shift+N</kbd>.
        </li>
      </ol>
      <div className={styles.rowBtnGroup}>
        <button type="button" className={styles.primaryBtn} onClick={onClose}>
          Start using Nested Tabs
        </button>
        <button type="button" className={styles.actionBtn} onClick={onShowSnapshots}>
          Show saved snapshots
        </button>
      </div>
    </section>
  );
}
