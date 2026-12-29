// @vitest-environment node
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { crc32, isMainModulePath } from '../../scripts/generate-icons.mjs';
import {
  buildDeterministicZip,
  collectDistEntries,
  packageExtension,
  verifyZipArchive,
} from '../../scripts/package-cws.mjs';
import {
  verifyAssetsBundle,
  verifyManifestPackageVersion,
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

  it('validates Chrome MV3 manifest version and exact package.json parity', () => {
    expect(verifyManifestPackageVersion('1.2.1', '1.2.1')).toEqual({ ok: true, version: '1.2.1' });
    expect(verifyManifestPackageVersion('0.0.1', '0.0.1')).toEqual({ ok: true, version: '0.0.1' });
    expect(verifyManifestPackageVersion('1.2.3.4', '1.2.3.4')).toEqual({
      ok: true,
      version: '1.2.3.4',
    });
    expect(verifyManifestPackageVersion('65535.0', '65535.0')).toEqual({
      ok: true,
      version: '65535.0',
    });

    expect(verifyManifestPackageVersion('1.2.0', '1.2.1').ok).toBe(false);
    expect(verifyManifestPackageVersion(121, '121').ok).toBe(false);
    expect(verifyManifestPackageVersion('1.2.1', undefined).ok).toBe(false);
    expect(verifyManifestPackageVersion('', '').ok).toBe(false);
    expect(verifyManifestPackageVersion('0', '0').ok).toBe(false);
    expect(verifyManifestPackageVersion('0.0.0', '0.0.0').ok).toBe(false);
    expect(verifyManifestPackageVersion('1.2.3.4.5', '1.2.3.4.5').ok).toBe(false);
    expect(verifyManifestPackageVersion('01.2.0', '01.2.0').ok).toBe(false);
    expect(verifyManifestPackageVersion('65536.0.0', '65536.0.0').ok).toBe(false);
    expect(verifyManifestPackageVersion('1.2.1-beta.1', '1.2.1-beta.1').ok).toBe(false);
  });
});

describe('scripts/package-cws.mjs deterministic ZIP packager', () => {
  it('exports crc32 matching the standard IEEE check value', () => {
    expect(crc32(Buffer.from('123456789', 'utf8'))).toBe(0xcbf43926);
  });

  it('produces byte-for-byte identical ASCII-sorted POSIX archives regardless of creation order or mtimes', () => {
    const dirA = mkdtempSync(join(tmpdir(), 'nt-zip-a-'));
    const dirB = mkdtempSync(join(tmpdir(), 'nt-zip-b-'));
    try {
      const compressibleText = 'nested-tabs deterministic bundle '.repeat(40);
      const tinyBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

      mkdirSync(join(dirA, 'assets'), { recursive: true });
      writeFileSync(join(dirA, 'manifest.json'), '{"version":"1.2.1"}');
      writeFileSync(join(dirA, 'assets', 'app.js'), compressibleText);
      writeFileSync(join(dirA, 'assets', 'tiny.bin'), tinyBytes);
      const oldTime = new Date('2024-01-01T00:00:00Z');
      utimesSync(join(dirA, 'manifest.json'), oldTime, oldTime);
      utimesSync(join(dirA, 'assets', 'app.js'), oldTime, oldTime);
      utimesSync(join(dirA, 'assets', 'tiny.bin'), oldTime, oldTime);

      // Opposite creation order and much newer timestamps
      mkdirSync(join(dirB, 'assets'), { recursive: true });
      writeFileSync(join(dirB, 'assets', 'tiny.bin'), tinyBytes);
      writeFileSync(join(dirB, 'assets', 'app.js'), compressibleText);
      writeFileSync(join(dirB, 'manifest.json'), '{"version":"1.2.1"}');
      const newTime = new Date('2026-12-29T12:00:00Z');
      utimesSync(join(dirB, 'manifest.json'), newTime, newTime);
      utimesSync(join(dirB, 'assets', 'app.js'), newTime, newTime);
      utimesSync(join(dirB, 'assets', 'tiny.bin'), newTime, newTime);

      const entriesA = collectDistEntries(dirA);
      const entriesB = collectDistEntries(dirB);
      expect(entriesA.map((e) => e.relPath)).toEqual([
        'assets/app.js',
        'assets/tiny.bin',
        'manifest.json',
      ]);
      expect(entriesA.map((e) => e.relPath)).toEqual(entriesB.map((e) => e.relPath));

      const zipA = buildDeterministicZip(entriesA);
      const zipB = buildDeterministicZip(entriesB);
      expect(zipA.equals(zipB)).toBe(true);

      // Both deflate (method 8) for compressible text and store (method 0) for tiny incompressible data round-trip
      expect(verifyZipArchive(zipA, entriesA)).toEqual({ ok: true, entryCount: 3 });

      // Ensure tampering a byte or corrupting EOCD signature fails verification
      const tampered = Buffer.from(zipA);
      tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
      const tamperedData = Buffer.from(zipA);
      tamperedData[30 + 'assets/app.js'.length] = tamperedData[30 + 'assets/app.js'.length]! ^ 0x01;
      expect(verifyZipArchive(tampered, entriesA).ok).toBe(false);
      expect(verifyZipArchive(tamperedData, entriesA).ok).toBe(false);

      // Corrupt EOCD signature
      const badEocd = Buffer.from(zipA);
      badEocd.writeUInt32LE(0xdeadbeef, badEocd.length - 22);
      expect(verifyZipArchive(badEocd, entriesA).ok).toBe(false);

      // Ensure CRC mismatch in verifyZipArchive fails even if entry bytes are mutated in expectedEntries
      const wrongExpected = entriesA.map((e, idx) =>
        idx === 0 ? { ...e, data: Buffer.from('corrupted') } : e,
      );
      expect(verifyZipArchive(zipA, wrongExpected).ok).toBe(false);

      // Tampering CD/local metadata fields (including UNIX symlink/exec mode) must fail
      const cdOffset = zipA.readUInt32LE(zipA.length - 6);
      const headerMutations: Array<[string, number, 'u16' | 'u32', number]> = [
        ['cdExternalAttrs symlink', cdOffset + 38, 'u32', (0o120777 << 16) >>> 0],
        ['cdExternalAttrs exec', cdOffset + 38, 'u32', (0o100755 << 16) >>> 0],
        ['cdVersionMadeBy', cdOffset + 4, 'u16', 0],
        ['cdVersionNeeded', cdOffset + 6, 'u16', 45],
        ['lVersionNeeded', 4, 'u16', 45],
        ['cdDiskStart', cdOffset + 34, 'u16', 1],
        ['cdInternalAttrs', cdOffset + 36, 'u16', 1],
      ];
      for (const [, pos, width, value] of headerMutations) {
        const mutated = Buffer.from(zipA);
        if (width === 'u16') mutated.writeUInt16LE(value, pos);
        else mutated.writeUInt32LE(value, pos);
        expect(verifyZipArchive(mutated, entriesA).ok).toBe(false);
      }

      // Invalid raw UTF-8 byte in central directory name must fail byte-exact comparison
      const badUtf8Name = Buffer.from(zipA);
      badUtf8Name[cdOffset + 46] = 0xff;
      expect(verifyZipArchive(badUtf8Name, entriesA).ok).toBe(false);

      // Verify store method (0) and deflate method (8) are actually present in local headers
      const firstMethod = zipA.readUInt16LE(8); // assets/app.js (compressible)
      expect(firstMethod).toBe(8);
      const firstCompSize = zipA.readUInt32LE(18);
      const secondHeaderOffset = 30 + 'assets/app.js'.length + firstCompSize;
      const secondMethod = zipA.readUInt16LE(secondHeaderOffset + 8); // assets/tiny.bin (4 bytes)
      expect(secondMethod).toBe(0);
    } finally {
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('rejects unsafe paths, sourcemaps, junk metadata, dotdirs, symlinks, and empty/mismatched dist', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'nt-zip-reject-'));
    try {
      const badCases: Array<[string, string]> = [
        ['bundle.js.map', '{}'],
        ['BUNDLE.JS.MAP', '{}'],
        ['.DS_Store', 'junk'],
        ['Thumbs.db', 'junk'],
        ['.hidden/file.txt', 'hidden'],
      ];
      for (const [rel, content] of badCases) {
        const sub = mkdtempSync(join(tmp, 'case-'));
        const target = join(sub, rel);
        mkdirSync(join(target, '..'), { recursive: true });
        writeFileSync(target, content);
        expect(() => collectDistEntries(sub)).toThrow();
      }

      // Direct path traversal / backslash rejection in buildDeterministicZip
      expect(() =>
        buildDeterministicZip([{ relPath: '../evil.txt', data: Buffer.from('x') }]),
      ).toThrow();
      expect(() =>
        buildDeterministicZip([{ relPath: 'assets\\win.js', data: Buffer.from('x') }]),
      ).toThrow();
      expect(() =>
        buildDeterministicZip([{ relPath: 'assets/bad\0.js', data: Buffer.from('x') }]),
      ).toThrow();
      expect(() =>
        buildDeterministicZip([
          { relPath: 'assets/App.js', data: Buffer.from('a') },
          { relPath: 'assets/app.js', data: Buffer.from('b') },
        ]),
      ).toThrow(/case-insensitive|duplicate/i);
      expect(() =>
        buildDeterministicZip(
          Array.from({ length: 65535 }, () => ({ relPath: 'a.txt', data: Buffer.alloc(0) })),
        ),
      ).toThrow(/non-ZIP64/i);
      expect(() => buildDeterministicZip([])).toThrow();

      // Symlink rejection (skip gracefully if OS denies unprivileged symlink creation)
      const symDir = mkdtempSync(join(tmp, 'sym-'));
      const realFile = join(tmp, 'outside.txt');
      writeFileSync(realFile, 'outside');
      let symlinkCreated = false;
      try {
        symlinkSync(realFile, join(symDir, 'link.txt'));
        symlinkCreated = true;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EACCES') throw err;
      }
      if (symlinkCreated) {
        expect(() => collectDistEntries(symDir)).toThrow(/symlink/i);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('packages valid dist into versioned ZIP + sha256 file and rejects missing manifest or mismatch', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'nt-pkg-e2e-'));
    try {
      const dist = join(tmp, 'dist');
      const outDir = join(tmp, 'release');
      const pkgPath = join(tmp, 'package.json');
      mkdirSync(dist, { recursive: true });
      writeFileSync(pkgPath, JSON.stringify({ version: '1.2.1' }));

      // Missing manifest.json
      expect(() => packageExtension({ distDir: dist, packageJsonPath: pkgPath, outDir })).toThrow(
        /manifest\.json/i,
      );

      // Non-object JSON must throw a contextual error rather than raw TypeError
      writeFileSync(join(dist, 'manifest.json'), 'null');
      expect(() => packageExtension({ distDir: dist, packageJsonPath: pkgPath, outDir })).toThrow(
        /manifest\.json/i,
      );
      writeFileSync(join(dist, 'manifest.json'), JSON.stringify({ version: '1.2.1' }));
      writeFileSync(pkgPath, 'null');
      expect(() => packageExtension({ distDir: dist, packageJsonPath: pkgPath, outDir })).toThrow(
        /package\.json/i,
      );
      writeFileSync(pkgPath, JSON.stringify({ version: '1.2.1' }));

      // Mismatched version
      writeFileSync(join(dist, 'manifest.json'), JSON.stringify({ version: '1.2.0' }));
      writeFileSync(join(dist, 'popup.html'), '<html></html>');
      writeFileSync(join(dist, 'options.html'), '<html></html>');
      writeFileSync(join(dist, 'background.js'), 'console.log("sw");');
      expect(() => packageExtension({ distDir: dist, packageJsonPath: pkgPath, outDir })).toThrow(
        /version/i,
      );

      // Matching valid dist
      writeFileSync(join(dist, 'manifest.json'), JSON.stringify({ version: '1.2.1' }));
      const result = packageExtension({ distDir: dist, packageJsonPath: pkgPath, outDir });
      expect(result.version).toBe('1.2.1');
      expect(result.fileCount).toBe(4);
      expect(result.zipPath).toBe(join(outDir, 'nested-tabs-v1.2.1.zip'));
      expect(result.sha256Path).toBe(join(outDir, 'nested-tabs-v1.2.1.zip.sha256'));

      const zipBuf = readFileSync(result.zipPath);
      const actualHash = createHash('sha256').update(zipBuf).digest('hex');
      expect(result.bytes).toBe(zipBuf.length);
      expect(result.sha256).toBe(actualHash);
      expect(readFileSync(result.sha256Path, 'utf8')).toBe(
        `${actualHash}  nested-tabs-v1.2.1.zip\n`,
      );
      expect(verifyZipArchive(zipBuf, collectDistEntries(dist))).toEqual({
        ok: true,
        entryCount: 4,
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
