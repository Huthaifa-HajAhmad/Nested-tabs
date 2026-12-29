import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModulePath, renderIcon, SIZES } from './generate-icons.mjs';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const distDir = resolve(rootDir, 'dist');
const publicIconsDir = resolve(rootDir, 'public/icons');
const MAX_SW_BYTES = 600_000;
const MAX_UI_JS_BYTES = 500_000;

const REQUIRED_SW_LISTENER_PATTERNS = [
  {
    name: 'chrome.webNavigation.onCreatedNavigationTarget.addListener(',
    regex: /\bchrome\.webNavigation\.onCreatedNavigationTarget\s*\??\.\s*addListener\s*\(/,
  },
  {
    name: 'chrome.webNavigation.onCommitted.addListener(',
    regex: /\bchrome\.webNavigation\.onCommitted\s*\??\.\s*addListener\s*\(/,
  },
  {
    name: 'chrome.alarms.onAlarm.addListener(',
    regex: /\bchrome\.alarms\.onAlarm\s*\??\.\s*addListener\s*\(/,
  },
];

const UI_FORBIDDEN_MARKERS = [
  'IDBPDatabase',
  'openDB',
  'indexedDB',
  'nested-tabs-db',
  'getPublicSuffix',
  'allowPrivateDomains',
];

function fail(msg) {
  console.error(`[verify:build] FAIL: ${msg}`);
  process.exit(1);
}

/**
 * Character-by-character JS comment stripper that preserves single-quoted,
 * double-quoted, and template literals so comment-like sequences inside
 * strings (e.g. "/*") never swallow real code.
 */
function stripJsCommentsPreservingStrings(code) {
  let out = '';
  let i = 0;
  const len = code.length;

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && code[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const cur = code[i];
        out += cur;
        if (cur === '\\' && i + 1 < len) {
          out += code[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) break;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Strips comments and blanks static string / template literal text while
 * retaining template `${...}` expressions so call-site checks cannot match
 * decoys inside strings or comments.
 */
function stripJsCommentsAndStringContents(code) {
  let out = '';
  let i = 0;
  const len = code.length;
  const templateBraceStack = [];

  const scanTemplateText = () => {
    while (i < len) {
      const cur = code[i];
      if (cur === '\\' && i + 1 < len) {
        i += 2;
        continue;
      }
      if (cur === '`') {
        out += '`';
        i += 1;
        return;
      }
      if (cur === '$' && code[i + 1] === '{') {
        out += '${';
        i += 2;
        templateBraceStack.push(0);
        return;
      }
      i += 1;
    }
  };

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && code[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote + quote;
      i += 1;
      while (i < len) {
        const cur = code[i];
        if (cur === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) break;
      }
      continue;
    }

    if (ch === '`') {
      out += '`';
      i += 1;
      scanTemplateText();
      continue;
    }

    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1] += 1;
      } else if (ch === '}') {
        const depth = templateBraceStack[templateBraceStack.length - 1];
        if (depth === 0) {
          templateBraceStack.pop();
          out += '}';
          i += 1;
          scanTemplateText();
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Verifies required MV3 listeners are wired as `.addListener(` calls in the SW bundle.
 * Note: relies on `vite.sw.config.ts` keeping `minify: false` so `chrome.*` member chains remain intact.
 */
export function verifySwListeners(swSource) {
  const codeOnly = stripJsCommentsAndStringContents(swSource);
  for (const listener of REQUIRED_SW_LISTENER_PATTERNS) {
    if (!listener.regex.test(codeOnly)) {
      return {
        ok: false,
        message: `dist/background.js is missing required MV3 listener wiring "${listener.name}"`,
      };
    }
  }
  return { ok: true };
}

const DEV_INVARIANT_MARKERS = ['assertWorkspaceInvariants', 'Invariant violation:'];

/**
 * Verifies development-only invariant helpers were tree-shaken out of production `dist/background.js`.
 * Strips JS comments while preserving string literals so `'Invariant violation:'` remains visible;
 * matching the `assertWorkspaceInvariants` identifier relies on `vite.sw.config.ts` keeping `minify: false`.
 */
export function verifyNoDevInvariants(swSource) {
  const stripped = stripJsCommentsPreservingStrings(swSource);
  for (const marker of DEV_INVARIANT_MARKERS) {
    if (stripped.includes(marker)) {
      return {
        ok: false,
        message: `dist/background.js unexpectedly contains dev-only invariant marker "${marker}"`,
      };
    }
  }
  return { ok: true };
}

/**
 * Verifies UI JS bundles exist in `assetsDir`, contain zero worker-only markers,
 * and stay within `maxUiJsBytes`.
 */
export function verifyAssetsBundle(assetsDir, maxUiJsBytes = MAX_UI_JS_BYTES) {
  if (!existsSync(assetsDir)) {
    return { ok: false, message: `Missing UI assets directory: ${assetsDir}` };
  }
  let uiJsBytes = 0;
  let jsFileCount = 0;
  for (const file of readdirSync(assetsDir)) {
    if (!file.endsWith('.js')) continue;
    jsFileCount += 1;
    const assetPath = resolve(assetsDir, file);
    uiJsBytes += statSync(assetPath).size;
    const content = readFileSync(assetPath, 'utf8');
    for (const marker of UI_FORBIDDEN_MARKERS) {
      if (content.includes(marker)) {
        return {
          ok: false,
          message: `UI bundle dist/assets/${file} unexpectedly contains worker-only marker "${marker}"`,
        };
      }
    }
  }
  if (jsFileCount === 0 || uiJsBytes === 0) {
    return { ok: false, message: `No UI JS bundles found in ${assetsDir}` };
  }
  if (uiJsBytes > maxUiJsBytes) {
    return {
      ok: false,
      message: `Total UI JS bundles (${uiJsBytes} bytes) exceed budget of ${maxUiJsBytes} bytes`,
    };
  }
  return { ok: true, uiJsBytes };
}

const CHROME_VERSION_RE = /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/;

/**
 * Validates that `manifest.json` and `package.json` share an exact Chrome MV3
 * version string (1-4 dot-separated integers 0..65535, no leading zeros, non-zero total).
 */
export function verifyManifestPackageVersion(manifestVersion, packageVersion) {
  if (typeof manifestVersion !== 'string' || manifestVersion.length === 0) {
    return {
      ok: false,
      message: `manifest.json version must be a non-empty string, got ${JSON.stringify(manifestVersion)}`,
    };
  }
  if (typeof packageVersion !== 'string' || packageVersion.length === 0) {
    return {
      ok: false,
      message: `package.json version must be a non-empty string, got ${JSON.stringify(packageVersion)}`,
    };
  }
  if (manifestVersion !== packageVersion) {
    return {
      ok: false,
      message: `Version mismatch: manifest.json has "${manifestVersion}" while package.json has "${packageVersion}"`,
    };
  }
  if (!CHROME_VERSION_RE.test(manifestVersion)) {
    return {
      ok: false,
      message: `Invalid Chrome MV3 version format: "${manifestVersion}"`,
    };
  }
  const parts = manifestVersion.split('.').map(Number);
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 65535)) {
    return {
      ok: false,
      message: `Chrome MV3 version segment out of range (0..65535): "${manifestVersion}"`,
    };
  }
  if (parts.every((n) => n === 0)) {
    return {
      ok: false,
      message: `Chrome MV3 version must contain at least one non-zero segment: "${manifestVersion}"`,
    };
  }
  return { ok: true, version: manifestVersion };
}

function runVerifyBuild() {
  const requiredFiles = [
    'manifest.json',
    'popup.html',
    'options.html',
    'background.js',
    'icons/icon-16.png',
    'icons/icon-32.png',
    'icons/icon-48.png',
    'icons/icon-128.png',
  ];

  for (const rel of requiredFiles) {
    const full = resolve(distDir, rel);
    if (!existsSync(full)) {
      fail(`Missing required build artifact: dist/${rel}`);
    }
  }

  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const size of SIZES) {
    const expected = renderIcon(size);
    const publicPath = resolve(publicIconsDir, `icon-${size}.png`);
    if (!existsSync(publicPath)) {
      fail(`Missing source icon: public/icons/icon-${size}.png (run "npm run generate:icons")`);
    }
    const publicBuf = readFileSync(publicPath);
    if (!publicBuf.equals(expected)) {
      fail(`Stale source icon: public/icons/icon-${size}.png (run "npm run generate:icons")`);
    }
    const buf = readFileSync(resolve(distDir, `icons/icon-${size}.png`));
    if (buf.length < 8 || !buf.subarray(0, 8).equals(pngSig)) {
      fail(`Invalid PNG header for dist/icons/icon-${size}.png`);
    }
    if (!buf.equals(expected)) {
      fail(`dist/icons/icon-${size}.png does not match deterministic renderIcon(${size}) output`);
    }
  }

  const manifest = JSON.parse(readFileSync(resolve(distDir, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'));
  const versionRes = verifyManifestPackageVersion(manifest.version, pkg.version);
  if (!versionRes.ok) {
    fail(versionRes.message);
  }
  if (manifest.manifest_version !== 3) fail('manifest_version must be 3');
  if (manifest.minimum_chrome_version !== '137') {
    fail(`minimum_chrome_version must be "137", got "${manifest.minimum_chrome_version}"`);
  }
  if (manifest.action?.default_popup !== 'popup.html') {
    fail('action.default_popup must be "popup.html"');
  }
  if (manifest.background?.service_worker !== 'background.js') {
    fail('background.service_worker must be "background.js"');
  }
  if (Array.isArray(manifest.content_scripts) && manifest.content_scripts.length > 0) {
    fail('content_scripts must be empty/absent');
  }
  if (Array.isArray(manifest.host_permissions) && manifest.host_permissions.length > 0) {
    fail('host_permissions must be empty/absent');
  }
  if (Array.isArray(manifest.optional_permissions) && manifest.optional_permissions.length > 0) {
    fail('optional_permissions must be empty/absent in v1.2');
  }
  if (
    Array.isArray(manifest.optional_host_permissions) &&
    manifest.optional_host_permissions.length > 0
  ) {
    fail('optional_host_permissions must be empty/absent in v1.2');
  }
  if (manifest.externally_connectable !== undefined) {
    fail('externally_connectable must be absent in v1.2');
  }

  const allowedPerms = new Set(['tabs', 'tabGroups', 'storage', 'webNavigation', 'alarms']);
  const perms = manifest.permissions ?? [];
  if (
    !Array.isArray(perms) ||
    perms.length !== allowedPerms.size ||
    new Set(perms).size !== allowedPerms.size
  ) {
    fail(`permissions must match v1.2 allowlist exactly, got ${JSON.stringify(perms)}`);
  }
  for (const perm of perms) {
    if (!allowedPerms.has(perm)) {
      fail(`Unexpected permission in v1.2 manifest.json: ${perm}`);
    }
  }

  const swPath = resolve(distDir, 'background.js');
  const swBytes = statSync(swPath).size;
  if (swBytes > MAX_SW_BYTES) {
    fail(`dist/background.js (${swBytes} bytes) exceeds budget of ${MAX_SW_BYTES} bytes`);
  }
  const swSource = readFileSync(swPath, 'utf8');
  const stripped = stripJsCommentsPreservingStrings(swSource);
  if (/\bimport\s*\(/.test(stripped)) {
    fail('dist/background.js contains a dynamic import() expression');
  }
  if (/(?:^|[;}\n])\s*import(?:\s+[\w$]|\s*["'{*])/m.test(stripped)) {
    fail(
      'dist/background.js contains an external static import statement (must be self-contained)',
    );
  }
  const listenerRes = verifySwListeners(swSource);
  if (!listenerRes.ok) {
    fail(listenerRes.message);
  }
  const invariantRes = verifyNoDevInvariants(swSource);
  if (!invariantRes.ok) {
    fail(invariantRes.message);
  }
  for (const forbiddenSwMarker of ['dropTargetForElements', '@atlaskit/pragmatic-drag-and-drop']) {
    if (swSource.includes(forbiddenSwMarker)) {
      fail(`dist/background.js unexpectedly contains UI DnD marker "${forbiddenSwMarker}"`);
    }
  }

  const assetsRes = verifyAssetsBundle(resolve(distDir, 'assets'), MAX_UI_JS_BYTES);
  if (!assetsRes.ok) {
    fail(assetsRes.message);
  }

  console.log(
    `[verify:build] OK: manifest allowlist, Chrome 137 baseline, deterministic PNG icons, required SW listeners, zero dev invariants, UI bundle hygiene, single-file background.js (${swBytes} B / ${MAX_SW_BYTES} B), and UI JS (${assetsRes.uiJsBytes} B / ${MAX_UI_JS_BYTES} B) verified.`,
  );
}

if (isMainModulePath(process.argv[1], import.meta.url)) {
  runVerifyBuild();
}
