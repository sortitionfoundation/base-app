/** Windowing maths for `VirtualGrid`; pure so it can be tested without a DOM. */

export interface RowWindow {
  first: number;
  /** Exclusive. */
  end: number;
}

export function rowWindow(
  scrollTop: number,
  viewportH: number,
  rowH: number,
  nRows: number,
  overscan = 4,
): RowWindow {
  if (nRows <= 0 || rowH <= 0) return { first: 0, end: 0 };
  const first = Math.min(nRows, Math.max(0, Math.floor(scrollTop / rowH) - overscan));
  const end = Math.min(nRows, Math.ceil((scrollTop + viewportH) / rowH) + overscan);
  return { first, end: Math.max(first, end) };
}

/** Prefix sums of column widths: `offsets[i]` is the left edge of column i. */
export function columnOffsets(widths: number[]): number[] {
  const out = [0];
  for (const w of widths) out.push(out[out.length - 1]! + w);
  return out;
}

/** Visible columns by binary search over `offsets`. */
export function colWindow(
  scrollLeft: number,
  viewportW: number,
  offsets: number[],
  overscan = 1,
): RowWindow {
  const n = offsets.length - 1;
  if (n <= 0) return { first: 0, end: 0 };
  const find = (x: number): number => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid + 1]! <= x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const first = Math.max(0, find(scrollLeft) - overscan);
  const end = Math.min(n, find(scrollLeft + viewportW) + 1 + overscan);
  return { first, end };
}

/** Row blocks overlapping `[first, end)`, widened by `prefetch` blocks. */
export function blocksFor(first: number, end: number, blockRows: number, nRows: number, prefetch = 1): number[] {
  if (end <= first || nRows <= 0) return [];
  const lastBlock = Math.floor((nRows - 1) / blockRows);
  const b0 = Math.max(0, Math.floor(first / blockRows) - prefetch);
  const b1 = Math.min(lastBlock, Math.floor((end - 1) / blockRows) + prefetch);
  const out: number[] = [];
  for (let b = b0; b <= b1; b++) out.push(b);
  return out;
}

/** Column windowing only engages for wide tables. */
export const COLUMN_WINDOW_THRESHOLD = 60;
