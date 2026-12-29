import type { CSSProperties } from 'react';
import type {
  ActiveRowStyle,
  PartialPreferences,
  Preferences,
  RowActionMode,
  ThemePreference,
} from '../core/types';
import { DENSITY_CONFIG, DENSITY_OPTIONS } from '../ui/density';
import styles from './OptionsApp.module.css';

interface AppearancePanelProps {
  appearance: Preferences['appearance'];
  updatePrefs: (patch: PartialPreferences) => void;
}

export function AppearancePanel({ appearance, updatePrefs }: AppearancePanelProps) {
  const densityMeta = DENSITY_CONFIG[appearance.density];
  const previewStyle = {
    '--nt-row-h': `${densityMeta.rowH}px`,
    '--nt-indent': `${densityMeta.indent}px`,
    '--nt-font-size': densityMeta.fontSize,
  } as CSSProperties;

  return (
    <section
      id="studio-panel-appearance"
      tabIndex={-1}
      className={styles.card}
      role="tabpanel"
      aria-labelledby="studio-tab-appearance"
    >
      <div>
        <h1 className={styles.title}>Appearance</h1>
        <p className={styles.subtitle}>
          Preferences sync instantly to the Toolbar Popup over the revisioned Service Worker port
          and persist in chrome.storage.local.
        </p>
      </div>

      <div className={styles.fieldRow}>
        <div className={styles.fieldLabel}>
          <strong>Row Density</strong>
          <span>Height and indentation step for virtualized tree rows</span>
        </div>
        <div className={styles.seg} role="group" aria-label="Row density">
          {DENSITY_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={`${styles.segBtn} ${appearance.density === opt.value ? styles.segBtnActive : ''}`}
              aria-pressed={appearance.density === opt.value}
              onClick={() => updatePrefs({ appearance: { density: opt.value } })}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.fieldRow}>
        <div className={styles.fieldLabel}>
          <strong>Tree Connectors</strong>
          <span>Show subtle vertical hierarchy guide lines</span>
        </div>
        <div className={styles.seg} role="group" aria-label="Tree connectors">
          {([true, false] as const).map((show) => (
            <button
              key={String(show)}
              type="button"
              className={`${styles.segBtn} ${appearance.showConnectors === show ? styles.segBtnActive : ''}`}
              aria-pressed={appearance.showConnectors === show}
              onClick={() => updatePrefs({ appearance: { showConnectors: show } })}
            >
              {show ? 'On' : 'Off'}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.fieldRow}>
        <div className={styles.fieldLabel}>
          <strong>Row Actions</strong>
          <span>Show tab close action on hover or always</span>
        </div>
        <div className={styles.seg} role="group" aria-label="Row actions">
          {(['hover', 'always'] as RowActionMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`${styles.segBtn} ${appearance.rowActions === mode ? styles.segBtnActive : ''}`}
              aria-pressed={appearance.rowActions === mode}
              onClick={() => updatePrefs({ appearance: { rowActions: mode } })}
            >
              {mode === 'hover' ? 'Hover' : 'Always'}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.fieldRow}>
        <div className={styles.fieldLabel}>
          <strong>Active Row Style</strong>
          <span>Highlight active tab with a soft pill or left accent bar</span>
        </div>
        <div className={styles.seg} role="group" aria-label="Active row style">
          {(['pill', 'accent-bar'] as ActiveRowStyle[]).map((style) => (
            <button
              key={style}
              type="button"
              className={`${styles.segBtn} ${appearance.activeRowStyle === style ? styles.segBtnActive : ''}`}
              aria-pressed={appearance.activeRowStyle === style}
              onClick={() => updatePrefs({ appearance: { activeRowStyle: style } })}
            >
              {style === 'pill' ? 'Pill' : 'Accent Bar'}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.fieldRow}>
        <div className={styles.fieldLabel}>
          <strong>Theme</strong>
          <span>Follow browser color scheme or override explicitly</span>
        </div>
        <div className={styles.seg} role="group" aria-label="Theme">
          {(['auto', 'dark', 'light'] as ThemePreference[]).map((theme) => (
            <button
              key={theme}
              type="button"
              className={`${styles.segBtn} ${appearance.theme === theme ? styles.segBtnActive : ''}`}
              aria-pressed={appearance.theme === theme}
              onClick={() => updatePrefs({ appearance: { theme } })}
            >
              {theme.charAt(0).toUpperCase() + theme.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.previewBox} style={previewStyle} aria-label="Live row preview">
        <div className={styles.previewRow}>
          <span
            style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--nt-grp-cyan)' }}
          />
          <strong>Research</strong>
        </div>
        <div
          className={`${styles.previewRow} ${styles.previewRowActive} ${
            appearance.activeRowStyle === 'accent-bar' ? styles.previewRowBar : ''
          }`}
        >
          {appearance.showConnectors && <span className={styles.guide} aria-hidden="true" />}
          <span>Active nested tab ({densityMeta.label})</span>
        </div>
        <div className={styles.previewRow}>
          {appearance.showConnectors && <span className={styles.guide} aria-hidden="true" />}
          <span style={{ color: 'var(--nt-muted-fg)' }}>Sibling reference tab</span>
        </div>
      </div>
    </section>
  );
}
