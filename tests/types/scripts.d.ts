declare module '*/scripts/generate-icons.mjs' {
  export const SIZES: readonly number[];
  export function renderIcon(size: number): Buffer;
  export function crc32(buf: Buffer | Uint8Array): number;
  export function isMainModulePath(
    argv1: string | undefined,
    moduleUrl: string,
    platform?: NodeJS.Platform,
    realpathFn?: (p: string) => string,
  ): boolean;
}

declare module '*/scripts/verify-build.mjs' {
  export function verifySwListeners(
    swSource: string,
  ): { ok: true } | { ok: false; message: string };
  export function verifyNoDevInvariants(
    swSource: string,
  ): { ok: true } | { ok: false; message: string };
  export function verifyAssetsBundle(
    assetsDir: string,
    maxUiJsBytes?: number,
  ): { ok: true; uiJsBytes: number } | { ok: false; message: string };
  export function verifyManifestPackageVersion(
    manifestVersion: unknown,
    packageVersion: unknown,
  ): { ok: true; version: string } | { ok: false; message: string };
}

declare module '*/scripts/package-cws.mjs' {
  export interface ZipInputEntry {
    relPath: string;
    data: Buffer;
  }
  export function collectDistEntries(distDir: string): ZipInputEntry[];
  export function buildDeterministicZip(entries: readonly ZipInputEntry[]): Buffer;
  export function verifyZipArchive(
    zipBuffer: Buffer,
    expectedEntries: readonly ZipInputEntry[],
  ): { ok: true; entryCount: number } | { ok: false; message: string };
  export function packageExtension(options?: {
    distDir?: string;
    packageJsonPath?: string;
    outDir?: string;
  }): {
    zipPath: string;
    sha256Path: string;
    sha256: string;
    bytes: number;
    fileCount: number;
    version: string;
  };
}

declare module '*/scripts/manifest-policy.mjs' {
  export function findManifestProblems(manifest: Record<string, unknown>): string[];
}
