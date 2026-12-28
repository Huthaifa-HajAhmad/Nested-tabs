export interface PlannedStripMove {
  tabId: number;
  toOffset: number;
}

/**
 * Computes indices of a maximum-cardinality strictly increasing subsequence
 * using O(N log N) patience sorting.
 */
export function computeLisIndices(values: readonly number[]): number[] {
  const n = values.length;
  if (n === 0) return [];

  const tailsIdx: number[] = [];
  const prevIdx = new Array<number>(n).fill(-1);

  for (let i = 0; i < n; i++) {
    const val = values[i]!;
    let lo = 0;
    let hi = tailsIdx.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tailsIdx[mid]!]! < val) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo > 0) {
      prevIdx[i] = tailsIdx[lo - 1]!;
    }
    tailsIdx[lo] = i;
  }

  const lis: number[] = [];
  let cursor = tailsIdx[tailsIdx.length - 1]!;
  while (cursor !== -1) {
    lis.push(cursor);
    cursor = prevIdx[cursor]!;
  }
  lis.reverse();
  return lis;
}

/**
 * Returns a maximum-cardinality set of IDs in `orderedIds` that already appear
 * in strictly increasing relative order according to `desiredIds`.
 */
export function computeLisKeepSet(
  orderedIds: readonly number[],
  desiredIds: readonly number[],
): Set<number> {
  const rank = new Map<number, number>();
  for (let i = 0; i < desiredIds.length; i++) {
    rank.set(desiredIds[i]!, i);
  }
  const presentIds: number[] = [];
  const ranks: number[] = [];
  for (const id of orderedIds) {
    const r = rank.get(id);
    if (r !== undefined) {
      presentIds.push(id);
      ranks.push(r);
    }
  }
  const keepIndices = computeLisIndices(ranks);
  const keepSet = new Set<number>();
  for (const idx of keepIndices) {
    keepSet.add(presentIds[idx]!);
  }
  return keepSet;
}

/**
 * Plans the minimal contiguous single-element splice moves (`M - |LIS|`) required
 * to transform `currentIds` into `desiredIds` (projected to their shared elements).
 */
export function planMinimalContiguousMoves(
  currentIds: readonly number[],
  desiredIds: readonly number[],
): PlannedStripMove[] {
  const desiredSet = new Set(desiredIds);
  const working = currentIds.filter((id) => desiredSet.has(id));
  const workingSet = new Set(working);
  const target = desiredIds.filter((id) => workingSet.has(id));

  if (target.length <= 1) return [];
  const keepSet = computeLisKeepSet(working, target);
  if (keepSet.size === target.length) return [];

  const moves: PlannedStripMove[] = [];
  for (let r = 0; r < target.length; r++) {
    const id = target[r]!;
    if (keepSet.has(id)) continue;
    const curPos = working.indexOf(id);
    if (curPos === -1) continue;

    let toPos: number;
    if (r === 0) {
      toPos = 0;
    } else {
      const anchorPos = working.indexOf(target[r - 1]!);
      toPos = curPos > anchorPos ? anchorPos + 1 : anchorPos;
    }

    if (curPos !== toPos) {
      working.splice(curPos, 1);
      working.splice(toPos, 0, id);
      moves.push({ tabId: id, toOffset: toPos });
    }
  }
  return moves;
}
