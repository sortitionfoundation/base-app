/**
 * "Something long is running". While a run is in flight the worker is
 * blocked, so nothing else can proceed: mutating actions disable, reads
 * serve from the view cache. Past a threshold the user may send it to the
 * background (the overlay collapses to a status-bar chip).
 */
import { readonly, writable, type Readable } from "svelte/store";
import type { RpcProgress } from "../rpc/protocol";

export interface BusyInfo {
  id: number;
  title: string;
  startedAt: number;
  progress: RpcProgress | null;
  /** Present iff the operation can be cancelled. */
  cancel?: () => void;
  background: boolean;
}

export interface BusyHandle {
  readonly signal: AbortSignal;
  progress(p: RpcProgress): void;
  end(): void;
}

export class Busy {
  private readonly store = writable<BusyInfo | null>(null);
  private nextId = 1;

  get current(): Readable<BusyInfo | null> {
    return readonly(this.store);
  }

  start(title: string, opts: { cancellable?: boolean } = {}): BusyHandle {
    const id = this.nextId++;
    const ctl = new AbortController();
    this.store.set({
      id,
      title,
      startedAt: Date.now(),
      progress: null,
      background: false,
      ...(opts.cancellable && { cancel: () => ctl.abort() }),
    });
    const mine = (b: BusyInfo | null): b is BusyInfo => b !== null && b.id === id;
    return {
      signal: ctl.signal,
      progress: (p) => this.store.update((b) => (mine(b) ? { ...b, progress: p } : b)),
      end: () => this.store.update((b) => (mine(b) ? null : b)),
    };
  }

  /** Run `work` under a busy panel; always clears it. */
  async run<T>(
    title: string,
    work: (h: BusyHandle) => Promise<T>,
    opts: { cancellable?: boolean } = {},
  ): Promise<T> {
    const h = this.start(title, opts);
    try {
      return await work(h);
    } finally {
      h.end();
    }
  }

  setBackground(background: boolean): void {
    this.store.update((b) => (b ? { ...b, background } : b));
  }
}
