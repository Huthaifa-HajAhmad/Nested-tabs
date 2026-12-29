import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

export const SIZES = [16, 32, 48, 128];
const OUT_DIR = fileURLToPath(new URL('../public/icons', import.meta.url));

/**
 * Checks whether `argv1` points to `moduleUrl`, canonicalizing symlinks and
 * Windows drive-letter casing so CLI entrypoints never silently no-op.
 */
export function isMainModulePath(
  argv1,
  moduleUrl,
  platform = process.platform,
  realpathFn = realpathSync.native,
) {
  if (!argv1 || !moduleUrl.startsWith('file:')) return false;
  const safeRealpath = (p) => {
    try {
      return realpathFn(p);
    } catch {
      return p;
    }
  };
  const isWin = platform === 'win32';
  const pathImpl = isWin ? win32 : posix;
  let actual = safeRealpath(pathImpl.resolve(argv1));
  let expected = safeRealpath(fileURLToPath(moduleUrl, { windows: isWin }));
  if (isWin) {
    actual = actual.toLowerCase();
    expected = expected.toLowerCase();
  }
  return actual === expected;
}

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundedRectCoverage(x, y, size, radius) {
  const cx = Math.min(Math.max(x, radius), size - radius);
  const cy = Math.min(Math.max(y, radius), size - radius);
  const dx = x - cx;
  const dy = y - cy;
  const dist = Math.hypot(dx, dy);
  return Math.min(1, Math.max(0, radius + 0.5 - dist));
}

function insideRect(x, y, rx, ry, rw, rh) {
  return x >= rx && x <= rx + rw && y >= ry && y <= ry + rh;
}

export function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const radius = size * (14 / 64);
  const bgR = 0xdc;
  const bgG = 0x26;
  const bgB = 0x26;

  // Clean nested-tree bar motif matching assets/icon.svg's #dc2626 badge
  const bars = [
    { x: 0.2, y: 0.24, w: 0.6, h: 0.12 },
    { x: 0.34, y: 0.44, w: 0.46, h: 0.12 },
    { x: 0.48, y: 0.64, w: 0.32, h: 0.12 },
    // vertical connector trunk
    { x: 0.23, y: 0.34, w: 0.06, h: 0.38 },
  ];

  const subSamples = 4;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let bgAcc = 0;
      let fgAcc = 0;
      for (let sy = 0; sy < subSamples; sy++) {
        for (let sx = 0; sx < subSamples; sx++) {
          const x = px + (sx + 0.5) / subSamples;
          const y = py + (sy + 0.5) / subSamples;
          const cov = roundedRectCoverage(x, y, size, radius);
          if (cov <= 0) continue;
          bgAcc += cov;
          const nx = x / size;
          const ny = y / size;
          const isFg = bars.some((b) => insideRect(nx, ny, b.x, b.y, b.w, b.h));
          if (isFg) fgAcc += cov;
        }
      }
      const denom = subSamples * subSamples;
      const alpha = bgAcc / denom;
      const fgRatio = bgAcc > 0 ? fgAcc / bgAcc : 0;
      const outR = Math.round(bgR * (1 - fgRatio) + 255 * fgRatio);
      const outG = Math.round(bgG * (1 - fgRatio) + 255 * fgRatio);
      const outB = Math.round(bgB * (1 - fgRatio) + 255 * fgRatio);
      const idx = (py * size + px) * 4;
      buf[idx] = outR;
      buf[idx + 1] = outG;
      buf[idx + 2] = outB;
      buf[idx + 3] = Math.round(alpha * 255);
    }
  }
  return encodePng(size, size, buf);
}

if (isMainModulePath(process.argv[1], import.meta.url)) {
  const checkOnly = process.argv.includes('--check');
  if (checkOnly) {
    for (const size of SIZES) {
      const outPath = resolve(OUT_DIR, `icon-${size}.png`);
      if (!existsSync(outPath)) {
        console.error(`[generate:icons] Missing icon: ${outPath}`);
        process.exit(1);
      }
      const actual = readFileSync(outPath);
      const expected = renderIcon(size);
      if (!actual.equals(expected)) {
        console.error(
          `[generate:icons] Stale icon: ${outPath} (run "npm run generate:icons" to regenerate)`,
        );
        process.exit(1);
      }
    }
    console.log(`Verified ${SIZES.length} PNG icons in ${OUT_DIR}`);
  } else {
    mkdirSync(OUT_DIR, { recursive: true });
    for (const size of SIZES) {
      const outPath = resolve(OUT_DIR, `icon-${size}.png`);
      writeFileSync(outPath, renderIcon(size));
    }
    console.log(`Generated ${SIZES.length} PNG icons in ${OUT_DIR}`);
  }
}
