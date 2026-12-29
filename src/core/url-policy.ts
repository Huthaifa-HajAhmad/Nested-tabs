const PROTECTED_SCHEMES = new Set([
  'chrome:',
  'chrome-extension:',
  'about:',
  'data:',
  'file:',
  'edge:',
  'brave:',
  'chrome-search:',
  'devtools:',
]);

export const TRANSIT_HOSTS = [
  'accounts.google.com',
  'login.microsoftonline.com',
  'auth0.com',
  'okta.com',
] as const;

const EXTRA_TRANSIT_HOSTS = [
  'login.live.com',
  'appleid.apple.com',
  'signin.aws.amazon.com',
] as const;

export const DEFERRED_OAUTH_HOSTS = [...TRANSIT_HOSTS, ...EXTRA_TRANSIT_HOSTS] as const;

export function isProtectedOrNonHttpProtocol(protocol: string): boolean {
  const lower = protocol.toLowerCase();
  return PROTECTED_SCHEMES.has(lower) || (lower !== 'http:' && lower !== 'https:');
}

export function isRuleTransitHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return TRANSIT_HOSTS.some((h) => lower === h || lower.endsWith(`.${h}`));
}

export function isDeferredOAuthHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower.startsWith('sso.')) return true;
  return DEFERRED_OAUTH_HOSTS.some((h) => lower === h || lower.endsWith(`.${h}`));
}

export function ungroupedSectionNodeId(windowId: number): string {
  return `sec-ungrouped-${windowId}`;
}

export function normalizeSplitViewId(raw: number | undefined): number | undefined {
  return typeof raw === 'number' && raw !== -1 ? raw : undefined;
}
