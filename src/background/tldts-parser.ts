import { parse } from 'tldts';
import type { DomainValidationResult } from '../core/rules';

export function validateDomainWithTldts(rawHost: string): DomainValidationResult {
  const host = rawHost.trim().toLowerCase();
  if (!host) {
    return { ok: false, message: 'Hostname cannot be empty.' };
  }
  if (/\s/.test(host) || host.includes('*')) {
    return { ok: false, message: `Invalid hostname "${rawHost}".` };
  }

  const parsed = parse(host, {
    allowPrivateDomains: true,
    validHosts: ['localhost'],
  });

  if (parsed.isIp && parsed.hostname) {
    return { ok: true, hostname: parsed.hostname, domain: parsed.hostname, isPrivate: false };
  }

  if (parsed.hostname === 'localhost') {
    return { ok: true, hostname: 'localhost', domain: 'localhost', isPrivate: false };
  }

  if (!parsed.hostname || !parsed.domain) {
    return {
      ok: false,
      message: `"${rawHost}" is a bare public or private suffix. Add a specific subdomain or host.`,
    };
  }

  return {
    ok: true,
    hostname: parsed.hostname,
    domain: parsed.domain,
    isPrivate: Boolean(parsed.isPrivate),
  };
}

export function extractRegistrableDomainWithTldts(rawHost: string): string | null {
  const host = rawHost.trim().toLowerCase();
  if (!host) return null;
  const parsed = parse(host, {
    allowPrivateDomains: true,
    validHosts: ['localhost'],
  });
  if (parsed.isIp || parsed.hostname === 'localhost') {
    return parsed.hostname || null;
  }
  return parsed.domain || parsed.hostname || null;
}
