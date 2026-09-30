/**
 * A windowed, read-only table backed by `BlockCache`. The view model comes
 * from a `*.meta` view (row count, columns, `dataToken`); cells come in
 * 200-row blocks (and 60-column chunks for wide tables) fetched on demand.
 */
import { get, readonly, writable, type Readable } from "svelte/store";
import { BlockCache, BLOCK_ROWS, type Block, type BlockFetcher } from "./blocks";
import { COLUMN_WINDOW_THRESHOLD, blocksFor } from "../ui/virtual";

export const COL_CHUNK = COLUMN_WINDOW_THRESHOLD;

export interface PagedMeta {
  nRows: number;
  columns: Array<{ id: number | string; title: string; width?: number }>;
  dataToken: string;
}

export class PagedSource {
  private readonly cache: BlockCache;
  private readonly versionStore = writable(0);
  private meta: PagedMeta = { nRows: 0, columns: [], dataToken: "" };
  private readonly failures = writable<Error | null>(null);

  constructor(fetchBlock: BlockFetcher, blockRows = BLOCK_ROWS) {
    this.cache = new BlockCache(fetchBlock, undefined, blockRows);
  }

  /** Bumps whenever a block arrives or the meta changes (drives re-render). */
  get version(): Readable<number> {
    return readonly(this.versionStore);
  }
  get error(): Readable<Error | null> {
    return readonly(this.failures);
  }

  get nRows(): number {
    return this.meta.nRows;
  }
  get columns(): PagedMeta["columns"] {
    return this.meta.columns;
  }

  setMeta(meta: PagedMeta): void {
    this.meta = meta;
    this.cache.setToken(meta.dataToken);
    this.versionStore.update((n) => n + 1);
  }

  private get chunked(): boolean {
    return this.meta.columns.length > COLUMN_WINDOW_THRESHOLD;
  }
  private chunkStart(col: number): number {
    return this.chunked ? Math.floor(col / COL_CHUNK) * COL_CHUNK : 0;
  }

  /** `undefined` while its block is not loaded. */
  cell(row: number, col: number): string | null | undefined {
    const block = this.cache.peek(Math.floor(row / this.cache.blockRows), this.chunkStart(col));
    if (!block) return undefined;
    return block.cells[col - this.chunkStart(col)]?.[row - block.row0];
  }

  rowLabel(row: number): string | undefined {
    return this.cache.peek(Math.floor(row / this.cache.blockRows), 0)?.rowLabels[
      row - Math.floor(row / this.cache.blockRows) * this.cache.blockRows
    ];
  }

  /** Request everything needed to show rows `[first,end)` x cols `[c0,c1)`. */
  ensure(first: number, end: number, c0: number, c1: number): void {
    const chunks = new Set<number>();
    for (let c = c0; c < c1; c += 1) chunks.add(this.chunkStart(c));
    if (c1 <= c0) chunks.add(0);
    for (const b of blocksFor(first, end, this.cache.blockRows, this.meta.nRows)) {
      for (const chunk of chunks) {
        if (this.cache.peek(b, chunk)) continue;
        this.cache
          .load(b, chunk, this.chunked ? COL_CHUNK : undefined)
          .then((blk) => {
            if (blk) this.versionStore.update((n) => n + 1);
          })
          .catch((e) => this.failures.set(e instanceof Error ? e : new Error(String(e))));
      }
    }
  }

  /** Test/inspection helper. */
  loaded(): number {
    return this.cache.size;
  }
  current(): number {
    return get(this.versionStore);
  }
}

export type { Block };
