import { countTabsInWindow } from '../core/tree';
import type { WindowTreeSnapshot } from '../core/types';
import styles from './OptionsApp.module.css';
import type { useSimulator } from './useSimulator';

interface SimulatorPanelProps {
  windows: WindowTreeSnapshot[];
  simulator: ReturnType<typeof useSimulator>;
}

export function SimulatorPanel({ windows, simulator }: SimulatorPanelProps) {
  const {
    simUrl,
    setSimUrl,
    setSimWindowId,
    simOpenerTabId,
    setSimOpenerTabId,
    simResult,
    simBusy,
    simTargetWindow,
    simWindowTabs,
    handleSimulate,
  } = simulator;

  return (
    <section
      id="studio-panel-simulator"
      tabIndex={-1}
      className={styles.card}
      role="tabpanel"
      aria-labelledby="studio-tab-simulator"
    >
      <div>
        <h1 className={styles.title}>Live URL Decision Simulator</h1>
        <p className={styles.subtitle}>
          Dry-run any candidate URL against the live window state, compiled rules, opener lineage,
          OAuth/SSO transit exclusions, and explicit feedback affinity.
        </p>
      </div>

      <div className={styles.simPresets} role="group" aria-label="Simulator presets">
        <button
          type="button"
          className={styles.smallBtn}
          onClick={() => setSimUrl('https://github.com/acme/nested-tabs/issues/77')}
        >
          GitHub issue link
        </button>
        <button
          type="button"
          className={styles.smallBtn}
          onClick={() => setSimUrl('https://accounts.google.com/o/oauth2/v2/auth?client_id=demo')}
        >
          OAuth redirect
        </button>
        <button
          type="button"
          className={styles.smallBtn}
          onClick={() => setSimUrl('https://docs.google.com/document/d/demo/edit')}
        >
          Google Docs
        </button>
        <button
          type="button"
          className={styles.smallBtn}
          onClick={() => setSimUrl('http://localhost:5173/dashboard')}
        >
          Localhost dev server
        </button>
      </div>

      <form className={styles.simForm} onSubmit={handleSimulate}>
        <div className={styles.formField}>
          <label htmlFor="nt-sim-url">Candidate URL</label>
          <input
            id="nt-sim-url"
            type="text"
            className={styles.textInput}
            value={simUrl}
            onChange={(e) => setSimUrl(e.target.value)}
            placeholder="https://github.com/acme/repo/issues/1"
          />
        </div>
        <div className={styles.simMetaRow}>
          {windows.length > 1 && (
            <div className={styles.formField}>
              <label htmlFor="nt-sim-window">Window</label>
              <select
                id="nt-sim-window"
                className={styles.selectInput}
                value={simTargetWindow?.windowId ?? ''}
                onChange={(e) => setSimWindowId(Number(e.target.value))}
              >
                {windows.map((w, i) => (
                  <option key={w.windowId} value={w.windowId}>
                    Window {i + 1} ({countTabsInWindow(w)} tabs)
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className={styles.formField} style={{ flex: 1 }}>
            <label htmlFor="nt-sim-opener">Opener tab (optional)</label>
            <select
              id="nt-sim-opener"
              className={styles.selectInput}
              value={simOpenerTabId}
              onChange={(e) => setSimOpenerTabId(e.target.value)}
            >
              <option value="">None</option>
              {simWindowTabs.map((t) => (
                <option key={t.nodeId} value={String(t.tabId)}>
                  {t.title || t.url}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className={styles.primaryBtn} disabled={simBusy}>
            Evaluate URL
          </button>
        </div>
      </form>

      {simResult && (
        <div className={styles.simResultCard} role="region" aria-label="Simulation result">
          <div className={styles.simScoreRow}>
            <div className={styles.keepOpenMeta}>
              <span className={styles.verdictPill}>{simResult.verdict}</span>
              {'targetGroupTitle' in simResult && simResult.targetGroupTitle && (
                <strong>
                  →{' '}
                  {simResult.targetFolderTitle
                    ? `${simResult.targetGroupTitle} › ${simResult.targetFolderTitle}`
                    : simResult.targetGroupTitle}
                </strong>
              )}
            </div>
            <div className={styles.simScoreReadout}>
              <span className={styles.simScoreValue}>{simResult.score}</span>
              <span className={styles.subtitle}>
                / 100 · runner-up {simResult.runnerUpScore} (margin +{simResult.margin})
              </span>
            </div>
          </div>
          <div className={styles.simBar} aria-hidden="true">
            <div
              className={styles.simBarFill}
              style={{ width: `${Math.max(0, Math.min(100, simResult.score))}%` }}
            />
          </div>
          {simResult.note && <p className={styles.subtitle}>{simResult.note}</p>}
          {simResult.reasons.length > 0 && (
            <div className={styles.exclusionsList}>
              {simResult.reasons.map((r) => (
                <span key={r} className={styles.codeChip}>
                  {r}
                </span>
              ))}
            </div>
          )}
          {simResult.signals.length > 0 && (
            <table className={styles.rulesTable} aria-label="Simulated signal breakdown">
              <thead>
                <tr>
                  <th scope="col">Signal</th>
                  <th scope="col">Points</th>
                  <th scope="col">Max</th>
                </tr>
              </thead>
              <tbody>
                {simResult.signals.map((sig) => (
                  <tr key={`${sig.id}-${sig.label}`}>
                    <td>{sig.label}</td>
                    <td>{sig.points > 0 ? `+${sig.points}` : sig.points}</td>
                    <td>{sig.max}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
