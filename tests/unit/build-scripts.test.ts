// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isMainModulePath } from '../../scripts/generate-icons.mjs';
import {
  verifyAssetsBundle,
  verifyNoDevInvariants,
  verifySwListeners,
} from '../../scripts/verify-build.mjs';

describe('scripts/generate-icons.mjs isMainModulePath', () => {
  it('matches exact paths, symlinks, and Windows drive-letter casing while rejecting empty or unrelated paths', () => {
    const winModuleUrl = 'file:///C:/repo/scripts/generate-icons.mjs';
    expect(isMainModulePath(undefined, winModuleUrl, 'win32', (p) => p)).toBe(false);
    expect(isMainModulePath('', winModuleUrl, 'win32', (p) => p)).toBe(false);
    expect(isMainModulePath('/a.mjs', 'http://localhost:3000/a.mjs', 'linux', (p) => p)).toBe(
      false,
    );
    expect(
      isMainModulePath('C:\\repo\\scripts\\generate-icons.mjs', winModuleUrl, 'win32', (p) => p),
    ).toBe(true);
    expect(
      isMainModulePath('c:\\repo\\scripts\\generate-icons.mjs', winModuleUrl, 'win32', (p) => p),
    ).toBe(true);
    expect(isMainModulePath('c:\\repo\\scripts\\other.mjs', winModuleUrl, 'win32', (p) => p)).toBe(
      false,
    );

    // Explicit POSIX symlink check (runs identically on Windows and Linux CI)
    const posixModuleUrl = 'file:///private/var/repo/scripts/generate-icons.mjs';
    const posixMap = new Map<string, string>([
      ['/var/repo/scripts/generate-icons.mjs', '/private/var/repo/scripts/generate-icons.mjs'],
    ]);
    expect(
      isMainModulePath(
        '/var/repo/scripts/generate-icons.mjs',
        posixModuleUrl,
        'darwin',
        (p) => posixMap.get(p) ?? p,
      ),
    ).toBe(true);
    expect(
      isMainModulePath(
        '/var/repo/scripts/verify-build.mjs',
        posixModuleUrl,
        'darwin',
        (p) => posixMap.get(p) ?? p,
      ),
    ).toBe(false);

    // Symlink canonicalization using host-OS tmpdir + pathToFileURL (percent-encodes spaces/specials)
    const linkTarget = join(tmpdir(), 'canonical-repo', 'scripts', 'generate-icons.mjs');
    const symlinkPath = join(tmpdir(), 'linked-repo', 'scripts', 'generate-icons.mjs');
    const canonicalUrl = pathToFileURL(linkTarget).href;
    const symlinkMap = new Map<string, string>([[symlinkPath, linkTarget]]);
    expect(
      isMainModulePath(symlinkPath, canonicalUrl, process.platform, (p) => symlinkMap.get(p) ?? p),
    ).toBe(true);
    expect(
      isMainModulePath(
        join(tmpdir(), 'linked-repo', 'scripts', 'verify-build.mjs'),
        canonicalUrl,
        process.platform,
        (p) => symlinkMap.get(p) ?? p,
      ),
    ).toBe(false);
  });
});

describe('scripts/verify-build.mjs helpers', () => {
  it('requires real .addListener( call expressions outside comments and string literals', () => {
    const valid = `
      chrome.webNavigation.onCreatedNavigationTarget.addListener(() => {});
      chrome.webNavigation.onCommitted.addListener(() => {});
      chrome.alarms.onAlarm.addListener(() => {});
    `;
    expect(verifySwListeners(valid)).toEqual({ ok: true });

    const onlyInString = `
      chrome.webNavigation.onCreatedNavigationTarget.addListener(() => {});
      const decoy = "chrome.webNavigation.onCommitted.addListener(() => {})";
      chrome.alarms.onAlarm.addListener(() => {});
    `;
    expect(verifySwListeners(onlyInString).ok).toBe(false);

    const propertyReadOnly = `
      chrome.webNavigation.onCreatedNavigationTarget.addListener(() => {});
      chrome.webNavigation.onCommitted.addListener(() => {});
      void chrome.alarms.onAlarm;
    `;
    expect(verifySwListeners(propertyReadOnly).ok).toBe(false);

    const onlyInComment = `
      chrome.webNavigation.onCreatedNavigationTarget.addListener(() => {});
      /* chrome.webNavigation.onCommitted.addListener(() => {}); */
      chrome.alarms.onAlarm.addListener(() => {});
    `;
    expect(verifySwListeners(onlyInComment).ok).toBe(false);

    const templateDecoy = `
      chrome.webNavigation.onCreatedNavigationTarget.addListener(() => {});
      const s = \`chrome.webNavigation.onCommitted.addListener(() => {})\`;
      chrome.alarms.onAlarm.addListener(() => {});
    `;
    expect(verifySwListeners(templateDecoy).ok).toBe(false);

    const lineCommentDecoy = `
      chrome.webNavigation.onCreatedNavigationTarget.addListener(() => {});
      // chrome.webNavigation.onCommitted.addListener(() => {});
      chrome.alarms.onAlarm.addListener(() => {});
    `;
    expect(verifySwListeners(lineCommentDecoy).ok).toBe(false);

    const templateInterpolationReal = `
      chrome.webNavigation.onCreatedNavigationTarget.addListener(() => {});
      const s = \`registered:\${chrome.webNavigation.onCommitted.addListener(() => {})}\`;
      chrome.alarms.onAlarm.addListener(() => {});
    `;
    expect(verifySwListeners(templateInterpolationReal)).toEqual({ ok: true });
  });

  it('rejects dev-only invariant markers in production SW bundles and accepts clean output', () => {
    expect(verifyNoDevInvariants('function ok() { return 1; }')).toEqual({ ok: true });
    expect(
      verifyNoDevInvariants(
        '// assertWorkspaceInvariants\n/* Invariant violation: comment */\nfunction ok() { return 1; }',
      ),
    ).toEqual({ ok: true });
    expect(
      verifyNoDevInvariants('function leak() { return assertWorkspaceInvariants(); }').ok,
    ).toBe(false);
    expect(verifyNoDevInvariants('const msg = "Invariant violation: duplicate node";').ok).toBe(
      false,
    );
    expect(verifyNoDevInvariants('const s = "/* */ Invariant violation: leak";').ok).toBe(false);
  });

  it('rejects missing, empty, poisoned, or oversized UI assets directories and accepts clean bundles', () => {
    const missingDir = join(tmpdir(), `nt-missing-assets-${Date.now()}`);
    expect(verifyAssetsBundle(missingDir).ok).toBe(false);

    const tmpAssets = mkdtempSync(join(tmpdir(), 'nt-assets-test-'));
    try {
      // Directory exists but has zero .js files
      writeFileSync(join(tmpAssets, 'style.css'), 'body {}');
      expect(verifyAssetsBundle(tmpAssets).ok).toBe(false);

      // Poisoned bundle with worker-only marker
      writeFileSync(join(tmpAssets, 'popup.js'), 'console.log("openDB");');
      expect(verifyAssetsBundle(tmpAssets).ok).toBe(false);

      // Clean bundle exceeding byte ceiling
      writeFileSync(join(tmpAssets, 'popup.js'), 'console.log("clean");');
      expect(verifyAssetsBundle(tmpAssets, 5).ok).toBe(false);

      // Clean bundle within byte ceiling
      const okRes = verifyAssetsBundle(tmpAssets, 1024);
      expect(okRes.ok).toBe(true);
      if (okRes.ok) {
        expect(okRes.uiJsBytes).toBeGreaterThan(0);
      }
    } finally {
      rmSync(tmpAssets, { recursive: true, force: true });
    }
  });
});
