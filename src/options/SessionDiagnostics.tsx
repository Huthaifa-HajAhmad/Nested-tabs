import { MAX_DIAGNOSTIC_RECORDS } from '../core/diagnostics';
import styles from './OptionsApp.module.css';
import type { useSessionDiagnostics } from './useSessionDiagnostics';

interface SessionDiagnosticsProps {
  diagnostics: ReturnType<typeof useSessionDiagnostics>;
}

export function SessionDiagnostics({ diagnostics }: SessionDiagnosticsProps) {
  const {
    diagnosticRecords,
    diagnosticErrorCount,
    recentDiagnostics,
    extensionVersion,
    diagPreviewOpen,
    diagPreviewJson,
    diagStatus,
    handleRefreshDiagnostics,
    handleCopyDiagnostics,
    handleToggleDiagPreview,
  } = diagnostics;

  return (
    <section className={styles.diagSection} aria-labelledby="nt-diag-title">
      <div className={styles.diagHeader}>
        <div>
          <h2 id="nt-diag-title" className={styles.subTitle}>
            Session Diagnostics
          </h2>
          <p className={styles.diagSubtitle}>
            Strict allowlist telemetry stored in RAM-only <code>chrome.storage.session</code>. Never
            records URLs, domains, tab titles, node IDs, or stack traces.
          </p>
        </div>
        <span className={styles.diagPrivacyPill}>
          RAM-only · Zero URLs · Zero titles · Max {MAX_DIAGNOSTIC_RECORDS}
        </span>
      </div>

      <div className={styles.diagStatsGrid}>
        <div className={styles.diagStatCard}>
          <span className={styles.diagStatValue}>
            {diagnosticRecords.length} / {MAX_DIAGNOSTIC_RECORDS}
          </span>
          <span className={styles.diagStatLabel}>Buffered Events</span>
        </div>
        <div className={styles.diagStatCard}>
          <span className={styles.diagStatValue}>{diagnosticErrorCount}</span>
          <span className={styles.diagStatLabel}>Error Events</span>
        </div>
        <div className={styles.diagStatCard}>
          <span className={styles.diagStatValue}>storage.session</span>
          <span className={styles.diagStatLabel}>Backing Store</span>
        </div>
        <div className={styles.diagStatCard}>
          <span className={styles.diagStatValue}>
            {extensionVersion === 'unknown' ? 'unknown' : `v${extensionVersion}`}
          </span>
          <span className={styles.diagStatLabel}>Extension Version</span>
        </div>
      </div>

      <div className={styles.diagToolbar}>
        <button
          type="button"
          className={styles.smallBtn}
          onClick={() => void handleRefreshDiagnostics()}
        >
          Refresh
        </button>
        <button
          type="button"
          className={styles.primaryBtn}
          onClick={() => void handleCopyDiagnostics()}
        >
          Copy Diagnostics
        </button>
        <button
          type="button"
          className={styles.smallBtn}
          aria-expanded={diagPreviewOpen}
          aria-controls={diagPreviewOpen ? 'nt-diag-json-preview' : undefined}
          onClick={handleToggleDiagPreview}
        >
          {diagPreviewOpen ? 'Hide JSON Preview' : 'Show JSON Preview'}
        </button>
        <span className={styles.diagStatus} role="status" aria-live="polite">
          {diagStatus ?? 'Ready — zero PII collected'}
        </span>
      </div>

      <div className={styles.diagTableWrap}>
        <table className={styles.diagTable}>
          <thead>
            <tr>
              <th scope="col">Seq</th>
              <th scope="col">Time (UTC)</th>
              <th scope="col">Kind</th>
              <th scope="col">Outcome</th>
              <th scope="col">Detail</th>
              <th scope="col">Duration</th>
              <th scope="col">Counts</th>
              <th scope="col">Code</th>
            </tr>
          </thead>
          <tbody>
            {recentDiagnostics.length === 0 ? (
              <tr>
                <td colSpan={8} className={styles.diagEmptyCell}>
                  No buffered diagnostic events yet.
                </td>
              </tr>
            ) : (
              recentDiagnostics.map((rec) => {
                const countsParts: string[] = [];
                if (rec.windowCount !== undefined) countsParts.push(`${rec.windowCount}w`);
                if (rec.tabCount !== undefined) countsParts.push(`${rec.tabCount}t`);
                if (rec.groupCount !== undefined) countsParts.push(`${rec.groupCount}g`);
                if (rec.eventCount !== undefined) countsParts.push(`${rec.eventCount} ev`);
                if (rec.retryAttempts !== undefined) {
                  countsParts.push(`${rec.retryAttempts} try`);
                }
                const badgeClass =
                  rec.outcome === 'error'
                    ? styles.diagBadgeErr
                    : rec.outcome === 'skipped' || rec.outcome === 'deferred'
                      ? styles.diagBadgeSkip
                      : styles.diagBadgeOk;
                return (
                  <tr key={rec.seq}>
                    <td className={styles.diagMono}>{rec.seq}</td>
                    <td className={styles.diagMono}>
                      {new Date(rec.tsSec * 1000).toISOString().slice(11, 19)}
                    </td>
                    <td className={styles.diagMono}>{rec.kind}</td>
                    <td>
                      <span className={`${styles.diagBadge} ${badgeClass}`}>{rec.outcome}</span>
                    </td>
                    <td className={styles.diagMono}>{rec.command ?? '—'}</td>
                    <td className={styles.diagMono}>
                      {rec.durationMs !== undefined ? `${rec.durationMs} ms` : '—'}
                    </td>
                    <td className={styles.diagMono}>
                      {countsParts.length > 0 ? countsParts.join(' · ') : '—'}
                    </td>
                    <td className={styles.diagMono}>{rec.errorCode ?? '—'}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {diagPreviewOpen && (
        <textarea
          id="nt-diag-json-preview"
          readOnly
          rows={7}
          className={styles.jsonTextarea}
          aria-label="Diagnostics JSON preview"
          value={diagPreviewJson}
        />
      )}
    </section>
  );
}
