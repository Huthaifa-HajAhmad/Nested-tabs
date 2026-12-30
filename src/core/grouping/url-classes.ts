import { isDeferredOAuthHost } from '../url-policy';

export const MULTI_PURPOSE_DOMAINS = new Set([
  'google.com',
  'docs.google.com',
  'drive.google.com',
  'mail.google.com',
  'calendar.google.com',
  'github.com',
  'gitlab.com',
  'bitbucket.org',
  'notion.so',
  'atlassian.net',
  'linear.app',
  'slack.com',
  'figma.com',
  'youtube.com',
  'reddit.com',
  'medium.com',
  'wikipedia.org',
  'stackoverflow.com',
  'amazon.com',
]);

export const GIT_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org']);

export const GIT_RESERVED_SEGMENTS = new Set([
  'settings',
  'notifications',
  'pulls',
  'issues',
  'explore',
  'marketplace',
  'topics',
  'trending',
  'orgs',
  'users',
  'login',
  'signup',
  'features',
  'pricing',
  'enterprise',
  'about',
  'sponsors',
  'search',
  'dashboard',
  'new',
  'gist',
  'watch',
  'stars',
]);

const IGNORED_TICKET_PREFIXES = new Set([
  'UTF',
  'SHA',
  'HTTP',
  'HTTPS',
  'ISO',
  'RFC',
  'TLS',
  'SSL',
  'AES',
  'RSA',
  'MD',
  'CSS',
  'HTML',
  'JSON',
  'XML',
  'SQL',
  'API',
  'SDK',
  'CLI',
  'URL',
  'URI',
  'DNS',
  'TCP',
  'UDP',
  'IPC',
  'MV',
  'ES',
  'TS',
  'JS',
  'NODE',
  'DOM',
  'ARIA',
  'WCAG',
  'CPU',
  'GPU',
  'RAM',
  'SSD',
  'USB',
  'HDMI',
  'PNG',
  'JPEG',
  'SVG',
  'PDF',
  'CSV',
  'YAML',
  'TOML',
  'WIN',
  'MAC',
  'LNX',
  'ECMA',
  'CVE',
  'CWE',
  'PR',
  'MR',
  'ID',
  'UUID',
  'GUID',
  'ERROR',
  'WARN',
  'INFO',
  'DEBUG',
]);

export const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'tab',
  'page',
  'new',
  'doc',
  'docs',
  'home',
  'app',
  'web',
  'com',
  'org',
  'net',
  'www',
  'html',
  'http',
  'https',
]);

export const GIT_PATH_STOPWORDS = new Set([
  'issue',
  'issues',
  'pull',
  'pulls',
  'blob',
  'tree',
  'commit',
  'commits',
  'src',
]);

export const GITLAB_EXTRA_PATH_STOPWORDS = new Set(['merge', 'requests']);

export const DOCS_GOOGLE_PATH_STOPWORDS = new Set([
  'document',
  'spreadsheets',
  'presentation',
  'edit',
  'view',
]);

export const TICKET_PATH_STOPWORDS = new Set(['browse', 'issue', 'issues']);

const TICKET_RE = /\b([A-Z]{2,10})-(\d{1,6})\b/g;

const TRANSIT_PATH_SUBSTRINGS = [
  '/login/oauth',
  '/oauth/authorize',
  '/oauth2/authorize',
  '/saml',
  '/sso/',
  '/auth/realms/',
];

const OAUTH_VERSIONED_PATH_RE =
  /\/oauth2\/v\d+(?:\.\d+)*\/(?:auth|authorize|login|logout|token)(?:\/|$)/;

export function isTransitHost(hostname: string): boolean {
  return isDeferredOAuthHost(hostname);
}

export function isTransitPathOrQuery(parsed: URL): boolean {
  const path = parsed.pathname.toLowerCase();
  if (
    TRANSIT_PATH_SUBSTRINGS.some((sub) => path.includes(sub)) ||
    OAUTH_VERSIONED_PATH_RE.test(path)
  ) {
    return true;
  }
  if (parsed.searchParams.has('SAMLRequest') || parsed.searchParams.has('samlrequest')) {
    return true;
  }
  if (
    parsed.searchParams.has('redirect_uri') &&
    (path.includes('oauth') || path.includes('auth') || path.includes('login'))
  ) {
    return true;
  }
  return false;
}

export function stripExtractedTickets(raw: string): string {
  TICKET_RE.lastIndex = 0;
  return raw.replace(TICKET_RE, (full, prefix: string) =>
    IGNORED_TICKET_PREFIXES.has(prefix) ? full : ' ',
  );
}

export function extractTickets(text: string, out: string[], seen: Set<string>): void {
  TICKET_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TICKET_RE.exec(text)) !== null) {
    const prefix = match[1]!;
    if (IGNORED_TICKET_PREFIXES.has(prefix)) continue;
    const key = `ticket:${prefix}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
}

export function keyKind(key: string): string {
  const idx = key.indexOf(':');
  return idx === -1 ? key : key.slice(0, idx);
}

export function formatWorkspaceReason(key: string): string {
  if (key.startsWith('repo:')) return `Same repo ${key.slice(5)}`;
  if (key.startsWith('local:')) return `Same local server ${key.slice(6)}`;
  if (key.startsWith('ticket:')) return `Same ticket ${key.slice(7)}`;
  return `Workspace ${key}`;
}
