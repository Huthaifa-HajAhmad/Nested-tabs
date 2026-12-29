import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const distDir = resolve(process.cwd(), 'dist');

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
for (const size of [16, 32, 48, 128]) {
  const buf = readFileSync(resolve(distDir, `icons/icon-${size}.png`));
  if (buf.length < 8 || !buf.subarray(0, 8).equals(pngSig)) {
    fail(`Invalid PNG header for dist/icons/icon-${size}.png`);
  }
}

const manifest = JSON.parse(readFileSync(resolve(distDir, 'manifest.json'), 'utf8'));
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
if (!Array.isArray(perms) || perms.length !== allowedPerms.size || new Set(perms).size !== allowedPerms.size) {
  fail(`permissions must match v1.2 allowlist exactly, got ${JSON.stringify(perms)}`);
}
for (const perm of perms) {
  if (!allowedPerms.has(perm)) {
    fail(`Unexpected permission in v1.2 manifest.json: ${perm}`);
  }
}

const swSource = readFileSync(resolve(distDir, 'background.js'), 'utf8');
const stripped = stripJsCommentsPreservingStrings(swSource);
if (/\bimport\s*\(/.test(stripped)) {
  fail('dist/background.js contains a dynamic import() expression');
}
if (/(?:^|[;}\n])\s*import(?:\s+[\w$]|\s*["'{*])/m.test(stripped)) {
  fail('dist/background.js contains an external static import statement (must be self-contained)');
}
for (const forbiddenSwMarker of ['dropTargetForElements', '@atlaskit/pragmatic-drag-and-drop']) {
  if (swSource.includes(forbiddenSwMarker)) {
    fail(`dist/background.js unexpectedly contains UI DnD marker "${forbiddenSwMarker}"`);
  }
}

// Ensure worker-only heavy modules (idb / tldts) are not pulled into UI bundles
const assetsDir = resolve(distDir, 'assets');
if (existsSync(assetsDir)) {
  const uiForbiddenMarkers = [
    'IDBPDatabase',
    'openDB',
    'indexedDB',
    'nested-tabs-db',
    'getPublicSuffix',
    'allowPrivateDomains',
  ];
  for (const file of readdirSync(assetsDir)) {
    if (!file.endsWith('.js')) continue;
    const content = readFileSync(resolve(assetsDir, file), 'utf8');
    for (const marker of uiForbiddenMarkers) {
      if (content.includes(marker)) {
        fail(`UI bundle dist/assets/${file} unexpectedly contains worker-only marker "${marker}"`);
      }
    }
  }
}

console.log(
  '[verify:build] OK: dist/ manifest allowlist, Chrome 137 baseline, PNG icons, UI bundle hygiene, and single-file background.js verified.',
);
