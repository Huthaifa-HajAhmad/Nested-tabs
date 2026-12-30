import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findManifestProblems } from '../../scripts/manifest-policy.mjs';

const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8')) as Record<
  string,
  unknown
>;

describe('manifest policy', () => {
  it('accepts the manifest of the extension', () => {
    expect(findManifestProblems(manifest)).toEqual([]);
  });

  it.each([
    ['an extra permission', { permissions: [...(manifest.permissions as string[]), 'history'] }],
    ['a missing permission', { permissions: ['tabs'] }],
    ['a content script', { content_scripts: [{ matches: ['https://a.test/*'], js: ['a.js'] }] }],
    ['access to web pages', { host_permissions: ['<all_urls>'] }],
    ['an optional permission', { optional_permissions: ['bookmarks'] }],
    ['optional access to web pages', { optional_host_permissions: ['<all_urls>'] }],
    ['messages from web pages', { externally_connectable: { matches: ['https://a.test/*'] } }],
    ['access to private windows', { incognito: 'spanning' }],
    ['an older browser', { minimum_chrome_version: '120' }],
    ['no keyboard shortcut', { commands: undefined }],
    ['another popup', { action: { default_popup: 'other.html' } }],
    ['another worker', { background: { service_worker: 'other.js' } }],
    ['another manifest version', { manifest_version: 2 }],
  ])('rejects %s', (_name, change) => {
    expect(findManifestProblems({ ...manifest, ...change })).toHaveLength(1);
  });
});
