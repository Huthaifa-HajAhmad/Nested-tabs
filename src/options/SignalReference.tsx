import { DEFERRED_OAUTH_HOSTS } from '../core/url-policy';
import styles from './OptionsApp.module.css';

export function SignalReference() {
  return (
    <>
      <div className={styles.subSection}>
        <h2 className={styles.subTitle}>Signal Weight Reference</h2>
        <table className={styles.rulesTable} aria-label="Zero-AI scoring signals">
          <thead>
            <tr>
              <th scope="col">Signal</th>
              <th scope="col">Weight</th>
              <th scope="col">Purpose</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Explicit Rule</td>
              <td>95</td>
              <td>Priority-compiled host/path rule match (highest precedence)</td>
            </tr>
            <tr>
              <td>Structured Workspace</td>
              <td>+35</td>
              <td>Repo owner/repo, localhost:port, or ticket prefix (Jira/Linear)</td>
            </tr>
            <tr>
              <td>Opener Lineage</td>
              <td>+25</td>
              <td>Tab opened from an existing tab in the candidate group</td>
            </tr>
            <tr>
              <td>eTLD+1 Domain</td>
              <td>+15</td>
              <td>Registrable domain match (multi-purpose domains require stronger context)</td>
            </tr>
            <tr>
              <td>Path / Title Lexical</td>
              <td>+15</td>
              <td>Shared non-stopword tokens across title and path</td>
            </tr>
            <tr>
              <td>Feedback Affinity</td>
              <td>-10..+10</td>
              <td>Beta-smoothed explicit accept/reject/move feedback (never trains on auto)</td>
            </tr>
            <tr>
              <td>Conflicting Workspace</td>
              <td>-25</td>
              <td>Penalizes matching domain when repo, port, or ticket conflicts</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className={styles.exclusionsBox}>
        <span className={styles.subTitle}>OAuth / SSO Redirect Deferral</span>
        <div className={styles.exclusionsList}>
          {DEFERRED_OAUTH_HOSTS.map((h) => (
            <code key={h} className={styles.codeChip}>
              {h}/*
            </code>
          ))}
          <code className={styles.codeChip}>sso.*/*</code>
          <code className={styles.codeChip}>*/oauth/authorize</code>
          <code className={styles.codeChip}>*/oauth2/v*/authorize</code>
          <code className={styles.codeChip}>*/saml*</code>
        </div>
      </div>
    </>
  );
}
