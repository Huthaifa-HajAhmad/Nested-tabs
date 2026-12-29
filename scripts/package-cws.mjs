import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { crc32, isMainModulePath } from './generate-icons.mjs';
import { verifyManifestPackageVersion } from './verify-build.mjs';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const LOCAL_HEADER_SIG = 0x04034b50;
const CENTRAL_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const VERSION_NEEDED = 20;
const VERSION_MADE_BY_UNIX = (3 << 8) | VERSION_NEEDED;
const UTF8_FLAG = 0x0800;
const FIXED_DOS_TIME = 0x0000; // 00:00:00
const FIXED_DOS_DATE = 0x0021; // 1980-01-01
const UNIX_FILE_ATTRS = (0o100644 << 16) >>> 0;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;
const REQUIRED_TOP_LEVEL_FILES = ['manifest.json', 'popup.html', 'options.html', 'background.js'];

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateSafePosixPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    throw new Error(`Invalid archive entry path: ${JSON.stringify(relPath)}`);
  }
  if (relPath.includes('\0')) {
    throw new Error(`Archive entry path must not contain NUL bytes: ${JSON.stringify(relPath)}`);
  }
  if (relPath.includes('\\') || relPath.startsWith('/') || relPath.endsWith('/')) {
    throw new Error(`Archive entry path must be a relative POSIX path: "${relPath}"`);
  }
  const segments = relPath.split('/');
  for (const seg of segments) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      throw new Error(`Archive entry path contains unsafe segment: "${relPath}"`);
    }
  }
}

/**
 * Recursively collects regular files from `distDir` as ASCII-sorted POSIX paths,
 * rejecting symlinks, dot-prefixed segments, sourcemaps, and OS junk files.
 */
export function collectDistEntries(distDir) {
  if (!existsSync(distDir)) {
    throw new Error(`Missing build directory: ${distDir}`);
  }
  const rootStat = lstatSync(distDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Build directory must be a real directory (not symlink): ${distDir}`);
  }

  const entries = [];
  const walk = (absDir, relPrefix) => {
    const names = readdirSync(absDir).sort(compareAscii);
    for (const name of names) {
      const lower = name.toLowerCase();
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      if (name.startsWith('.')) {
        throw new Error(`Disallowed dotfile or hidden directory in dist: "${relPath}"`);
      }
      if (lower.endsWith('.map')) {
        throw new Error(`Disallowed sourcemap in dist: "${relPath}"`);
      }
      if (lower === 'thumbs.db') {
        throw new Error(`Disallowed OS metadata file in dist: "${relPath}"`);
      }

      const fullPath = join(absDir, name);
      const st = lstatSync(fullPath);
      if (st.isSymbolicLink()) {
        throw new Error(`Disallowed symlink in dist: "${relPath}"`);
      }
      if (st.isDirectory()) {
        walk(fullPath, relPath);
      } else if (st.isFile()) {
        validateSafePosixPath(relPath);
        entries.push({ relPath, data: readFileSync(fullPath) });
      } else {
        throw new Error(`Disallowed non-regular file in dist: "${relPath}"`);
      }
    }
  };

  walk(distDir, '');
  if (entries.length === 0) {
    throw new Error(`Build directory is empty: ${distDir}`);
  }
  entries.sort((a, b) => compareAscii(a.relPath, b.relPath));
  return entries;
}

/**
 * Builds a reproducible ZIP archive with fixed DOS timestamps, UTF-8 names,
 * normalized UNIX regular-file modes, and Deflate-9 when smaller than Store.
 */
export function buildDeterministicZip(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('Cannot build ZIP archive from empty entry list');
  }
  if (entries.length >= MAX_UINT16) {
    throw new Error(`Entry count (${entries.length}) exceeds non-ZIP64 limit (${MAX_UINT16 - 1})`);
  }

  const seen = new Set();
  const seenLower = new Set();
  const sorted = [...entries].sort((a, b) => compareAscii(a.relPath, b.relPath));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of sorted) {
    validateSafePosixPath(entry.relPath);
    if (seen.has(entry.relPath)) {
      throw new Error(`Duplicate archive entry path: "${entry.relPath}"`);
    }
    const lowerPath = entry.relPath.toLowerCase();
    if (seenLower.has(lowerPath)) {
      throw new Error(`Case-insensitive duplicate archive entry path: "${entry.relPath}"`);
    }
    seen.add(entry.relPath);
    seenLower.add(lowerPath);

    const nameBuf = Buffer.from(entry.relPath, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    if (nameBuf.length > MAX_UINT16) {
      throw new Error(`Archive entry path exceeds 65535 bytes: "${entry.relPath}"`);
    }
    if (data.length >= MAX_UINT32) {
      throw new Error(`Archive entry exceeds non-ZIP64 size limit: "${entry.relPath}"`);
    }

    const checksum = crc32(data);
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : data;
    if (offset >= MAX_UINT32) {
      throw new Error('Archive offset exceeds non-ZIP64 limit');
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_HEADER_SIG, 0);
    localHeader.writeUInt16LE(VERSION_NEEDED, 4);
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(FIXED_DOS_TIME, 10);
    localHeader.writeUInt16LE(FIXED_DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_HEADER_SIG, 0);
    centralHeader.writeUInt16LE(VERSION_MADE_BY_UNIX, 4);
    centralHeader.writeUInt16LE(VERSION_NEEDED, 6);
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(FIXED_DOS_TIME, 12);
    centralHeader.writeUInt16LE(FIXED_DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(UNIX_FILE_ATTRS, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  if (offset >= MAX_UINT32 || centralDir.length >= MAX_UINT32) {
    throw new Error('Archive exceeds non-ZIP64 size limit');
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/**
 * Strictly parses and verifies every header, checksum, path, and byte of a
 * deterministic ZIP archive against `expectedEntries`.
 */
export function verifyZipArchive(zipBuffer, expectedEntries) {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    return { ok: false, message: 'ZIP archive is truncated or missing EOCD' };
  }
  const eocdOffset = zipBuffer.length - 22;
  if (zipBuffer.readUInt32LE(eocdOffset) !== EOCD_SIG) {
    return { ok: false, message: 'Invalid EOCD signature' };
  }
  const diskNum = zipBuffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = zipBuffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = zipBuffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const commentLen = zipBuffer.readUInt16LE(eocdOffset + 20);

  if (diskNum !== 0 || cdDisk !== 0 || commentLen !== 0) {
    return { ok: false, message: 'Unexpected multi-disk metadata or trailing archive comment' };
  }
  if (diskEntries !== expectedEntries.length || totalEntries !== expectedEntries.length) {
    return {
      ok: false,
      message: `Entry count mismatch: archive has ${totalEntries}, expected ${expectedEntries.length}`,
    };
  }
  if (cdOffset + cdSize !== eocdOffset) {
    return { ok: false, message: 'Central directory bounds do not match EOCD offset' };
  }

  let cdCursor = cdOffset;
  let localCursor = 0;
  for (let i = 0; i < expectedEntries.length; i++) {
    const expected = expectedEntries[i];
    if (cdCursor + 46 > eocdOffset || zipBuffer.readUInt32LE(cdCursor) !== CENTRAL_HEADER_SIG) {
      return { ok: false, message: `Invalid central directory header at entry ${i}` };
    }
    const cdVersionMadeBy = zipBuffer.readUInt16LE(cdCursor + 4);
    const cdVersionNeeded = zipBuffer.readUInt16LE(cdCursor + 6);
    const cdFlags = zipBuffer.readUInt16LE(cdCursor + 8);
    const cdMethod = zipBuffer.readUInt16LE(cdCursor + 10);
    const cdTime = zipBuffer.readUInt16LE(cdCursor + 12);
    const cdDate = zipBuffer.readUInt16LE(cdCursor + 14);
    const cdCrc = zipBuffer.readUInt32LE(cdCursor + 16);
    const cdCompSize = zipBuffer.readUInt32LE(cdCursor + 20);
    const cdUncompSize = zipBuffer.readUInt32LE(cdCursor + 24);
    const cdNameLen = zipBuffer.readUInt16LE(cdCursor + 28);
    const cdExtraLen = zipBuffer.readUInt16LE(cdCursor + 30);
    const cdCommentLen = zipBuffer.readUInt16LE(cdCursor + 32);
    const cdDiskStart = zipBuffer.readUInt16LE(cdCursor + 34);
    const cdInternalAttrs = zipBuffer.readUInt16LE(cdCursor + 36);
    const cdExternalAttrs = zipBuffer.readUInt32LE(cdCursor + 38);
    const cdLocalOffset = zipBuffer.readUInt32LE(cdCursor + 42);

    if (cdExtraLen !== 0 || cdCommentLen !== 0 || cdCursor + 46 + cdNameLen > eocdOffset) {
      return { ok: false, message: `Malformed central directory sizing at entry ${i}` };
    }
    const cdNameBytes = zipBuffer.subarray(cdCursor + 46, cdCursor + 46 + cdNameLen);
    const expectedNameBytes = Buffer.from(expected.relPath, 'utf8');
    const cdName = cdNameBytes.toString('utf8');
    try {
      validateSafePosixPath(cdName);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    if (!cdNameBytes.equals(expectedNameBytes)) {
      return {
        ok: false,
        message: `Entry order/name mismatch at ${i}: got "${cdName}", expected "${expected.relPath}"`,
      };
    }
    if (
      cdVersionMadeBy !== VERSION_MADE_BY_UNIX ||
      cdVersionNeeded !== VERSION_NEEDED ||
      cdDiskStart !== 0 ||
      cdInternalAttrs !== 0 ||
      cdExternalAttrs !== UNIX_FILE_ATTRS ||
      cdFlags !== UTF8_FLAG ||
      cdTime !== FIXED_DOS_TIME ||
      cdDate !== FIXED_DOS_DATE
    ) {
      return { ok: false, message: `Non-deterministic metadata flags/timestamp on "${cdName}"` };
    }
    if (cdLocalOffset !== localCursor) {
      return { ok: false, message: `Non-contiguous local header offset on "${cdName}"` };
    }

    if (localCursor + 30 > cdOffset || zipBuffer.readUInt32LE(localCursor) !== LOCAL_HEADER_SIG) {
      return { ok: false, message: `Invalid local header on "${cdName}"` };
    }
    const lVersionNeeded = zipBuffer.readUInt16LE(localCursor + 4);
    const lFlags = zipBuffer.readUInt16LE(localCursor + 6);
    const lMethod = zipBuffer.readUInt16LE(localCursor + 8);
    const lTime = zipBuffer.readUInt16LE(localCursor + 10);
    const lDate = zipBuffer.readUInt16LE(localCursor + 12);
    const lCrc = zipBuffer.readUInt32LE(localCursor + 14);
    const lCompSize = zipBuffer.readUInt32LE(localCursor + 18);
    const lUncompSize = zipBuffer.readUInt32LE(localCursor + 22);
    const lNameLen = zipBuffer.readUInt16LE(localCursor + 26);
    const lExtraLen = zipBuffer.readUInt16LE(localCursor + 28);

    if (
      lVersionNeeded !== VERSION_NEEDED ||
      lFlags !== cdFlags ||
      lMethod !== cdMethod ||
      lTime !== cdTime ||
      lDate !== cdDate ||
      lCrc !== cdCrc ||
      lCompSize !== cdCompSize ||
      lUncompSize !== cdUncompSize ||
      lNameLen !== cdNameLen ||
      lExtraLen !== 0
    ) {
      return { ok: false, message: `Local/central header mismatch on "${cdName}"` };
    }

    const dataStart = localCursor + 30 + lNameLen;
    const dataEnd = dataStart + lCompSize;
    if (dataEnd > cdOffset) {
      return { ok: false, message: `Truncated payload on "${cdName}"` };
    }
    const lNameBytes = zipBuffer.subarray(localCursor + 30, dataStart);
    if (!lNameBytes.equals(cdNameBytes)) {
      return { ok: false, message: `Local/central name mismatch on "${cdName}"` };
    }

    const expectedData = Buffer.isBuffer(expected.data)
      ? expected.data
      : Buffer.from(expected.data);
    const compressed = zipBuffer.subarray(dataStart, dataEnd);
    let actualData;
    if (lMethod === 0) {
      actualData = compressed;
    } else if (lMethod === 8) {
      try {
        // Node treats maxOutputLength: 0 as unlimited, so use at least 1 byte for empty files.
        const maxOutputLength = expectedData.length === 0 ? 1 : expectedData.length;
        actualData = inflateRawSync(compressed, { maxOutputLength });
      } catch (err) {
        return {
          ok: false,
          message: `Failed to inflate "${cdName}": ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    } else {
      return { ok: false, message: `Unsupported compression method ${lMethod} on "${cdName}"` };
    }
    if (actualData.length !== lUncompSize || crc32(actualData) !== lCrc) {
      return { ok: false, message: `Checksum or length mismatch on "${cdName}"` };
    }
    if (!actualData.equals(expectedData)) {
      return { ok: false, message: `Payload content mismatch on "${cdName}"` };
    }

    localCursor = dataEnd;
    cdCursor += 46 + cdNameLen;
  }

  if (localCursor !== cdOffset || cdCursor !== eocdOffset) {
    return { ok: false, message: 'Trailing or unindexed bytes detected in archive' };
  }
  return { ok: true, entryCount: expectedEntries.length };
}

/**
 * Packages a built extension directory into a reproducible Chrome Web Store ZIP
 * archive and companion `.sha256` checksum file.
 */
export function packageExtension(options = {}) {
  const distDir = options.distDir ?? resolve(rootDir, 'dist');
  const packageJsonPath = options.packageJsonPath ?? resolve(rootDir, 'package.json');
  const outDir = options.outDir ?? resolve(rootDir, 'release');

  const manifestPath = resolve(distDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing required dist/manifest.json at ${manifestPath}`);
  }
  if (!existsSync(packageJsonPath)) {
    throw new Error(`Missing package.json at ${packageJsonPath}`);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`Invalid dist/manifest.json: expected a JSON object at ${manifestPath}`);
  }
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    throw new Error(`Invalid package.json: expected a JSON object at ${packageJsonPath}`);
  }
  const versionRes = verifyManifestPackageVersion(manifest.version, pkg.version);
  if (!versionRes.ok) {
    throw new Error(versionRes.message);
  }

  for (const rel of REQUIRED_TOP_LEVEL_FILES) {
    if (!existsSync(resolve(distDir, rel))) {
      throw new Error(`Missing required extension artifact in dist: "${rel}"`);
    }
  }

  const entries = collectDistEntries(distDir);
  const zipBuffer = buildDeterministicZip(entries);
  const verifyRes = verifyZipArchive(zipBuffer, entries);
  if (!verifyRes.ok) {
    throw new Error(`Generated archive failed verification: ${verifyRes.message}`);
  }

  const version = versionRes.version;
  const zipName = `nested-tabs-v${version}.zip`;
  const zipPath = join(outDir, zipName);
  const sha256Path = join(outDir, `${zipName}.sha256`);
  const sha256 = createHash('sha256').update(zipBuffer).digest('hex');

  mkdirSync(outDir, { recursive: true });
  writeFileSync(zipPath, zipBuffer);
  writeFileSync(sha256Path, `${sha256}  ${zipName}\n`, 'utf8');

  return {
    zipPath,
    sha256Path,
    sha256,
    bytes: zipBuffer.length,
    fileCount: entries.length,
    version,
  };
}

if (isMainModulePath(process.argv[1], import.meta.url)) {
  const res = packageExtension();
  console.log(
    `[package:cws] OK: ${res.zipPath} (${res.fileCount} files, ${res.bytes} B, sha256=${res.sha256})`,
  );
}
