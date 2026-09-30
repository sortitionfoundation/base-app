/**
 * Block cache behind a windowed table: row blocks of 200, LRU of 50,
 * keyed `${token}:${col0}:${row0}`; responses for a stale `dataToken` are
 * discarded; concurrent requests for one block share one fetch.
 */

export const BLOCK_ROWS = 200;
export const MAX_BLOCKS = 50;

export interface Block {
  /** Echoed so a late response for an old dataset is recognisable. */
  dataToken: string;
  row0: number;
  rowLabels: string[];
  cols: number[];
  /** Column-major: `cells[c][r]`. */
  cells: Array<Array<string | null>>;
}

export type BlockFetcher = (row0: number, rows: number, col0: number, cols: number | undefined) => Promise<Block>;

export class BlockCache {
  private readonly lru = new Map<string, Block>();
  private readonly inflight = new Map<string, Promise<Block | null>>();
  private token = "";

  constructor(
    private readonly fetchBlock: BlockFetcher,
    private readonly maxBlocks = MAX_BLOCKS,
    readonly blockRows = BLOCK_ROWS,
  ) {}

  /** The current dataset's token; changing it drops everything. */
  setToken(token: string): void {
    if (token === this.token) return;
    this.token = token;
    this.lru.clear();
    this.inflight.clear();
  }

  private key(blockIndex: number, col0: number): string {
    return `${this.token}:${col0}:${blockIndex * this.blockRows}`;
  }

  /** Cached block or `null` (never fetches). */
  peek(blockIndex: number, col0 = 0): Block | null {
    const k = this.key(blockIndex, col0);
    const b = this.lru.get(k);
    if (b) {
      this.lru.delete(k);
      this.lru.set(k, b);
    }
    return b ?? null;
  }

  /** Fetch (or share an in-flight fetch of) a block; `null` if it went stale. */
  load(blockIndex: number, col0 = 0, cols?: number): Promise<Block | null> {
    const hit = this.peek(blockIndex, col0);
    if (hit) return Promise.resolve(hit);
    const k = this.key(blockIndex, col0);
    const running = this.inflight.get(k);
    if (running) return running;
    const tokenAtStart = this.token;
    const p = this.fetchBlock(blockIndex * this.blockRows, this.blockRows, col0, cols)
      .then((b) => {
        this.inflight.delete(k);
        if (b.dataToken !== this.token || tokenAtStart !== this.token) return null;
        this.lru.set(k, b);
        while (this.lru.size > this.maxBlocks) {
          const oldest = this.lru.keys().next().value as string;
          this.lru.delete(oldest);
        }
        return b;
      })
      .catch((ex) => {
        this.inflight.delete(k);
        throw ex;
      });
    this.inflight.set(k, p);
    return p;
  }

  get size(): number {
    return this.lru.size;
  }
}
