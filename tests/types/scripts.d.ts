declare module '*/scripts/generate-icons.mjs' {
  export const SIZES: readonly number[];
  export function renderIcon(size: number): Buffer;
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
}
