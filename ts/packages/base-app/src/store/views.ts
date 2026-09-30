/**
 * Keyed cache of view models, kept fresh by Python.
 *
 * Python owns all state. This store only holds the latest snapshot of every
 * view anything is looking at, batches (re)fetches into one `views.fetch`
 * per microtask, and applies the views a `Mutation` returns inline, so one
 * interaction costs one round trip.
 */

import { get, readonly, writable, type Readable, type Writable } from "svelte/store";
import { RpcError } from "../rpc/errors";
import {
  isMutation,
  type Mutation,
  type View,
  type ViewRequest,
  type ViewsFetchResult,
} from "../rpc/protocol";
import type { CallOpts } from "../rpc/client";

/** All the store needs from the RPC client. */
export interface Caller {
  call(method: string, params: unknown, opts?: CallOpts): Promise<unknown>;
}

export interface ViewState<V extends View = View> {
  status: "idle" | "loading" | "ready" | "error";
  /** The latest accepted snapshot; kept while a refetch is in flight. */
  view: V | null;
  /** A mutation invalidated it; a refetch is pending or running. */
  stale: boolean;
  error: RpcError | null;
}

type Params = Record<string, unknown> | undefined;

interface Entry {
  id: string;
  key: string;
  params: Params;
  store: Writable<ViewState>;
  subs: number;
  inflight: boolean;
  /** Needs (re)fetching the next time it is wanted. */
  dirty: boolean;
  rev: number;
}

export interface ViewStoreOptions {
  /** Fires once per restart: every view is refetched. */
  restarts?: Readable<number>;
  /** Called when a mutation / fetch reports a rev. */
  onRev?: (rev: number) => void;
}

/** Stable JSON: sorted keys, `undefined` dropped. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

export class ViewStore {
  private readonly entries = new Map<string, Entry>();
  /** Params each key was last fetched with: mirrors Python's `active_views`. */
  private readonly lastParams = new Map<string, Params>();
  private readonly revStore = writable(0);
  private scheduled = false;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    private readonly caller: Caller,
    private readonly options: ViewStoreOptions = {},
  ) {
    if (options.restarts) {
      let first = true;
      this.unsubscribers.push(
        options.restarts.subscribe(() => {
          if (first) first = false;
          else this.restarted();
        }),
      );
    }
  }

  /** Latest revision seen. Mutating params that carry a `rev` pass this. */
  get rev(): Readable<number> {
    return readonly(this.revStore);
  }
  currentRev(): number {
    return get(this.revStore);
  }

  dispose(): void {
    for (const u of this.unsubscribers) u();
  }

  /** A readable for one view; subscribing makes it wanted (fetch + refresh). */
  view<V extends View = View>(key: string, params?: Params): Readable<ViewState<V>> {
    const entry = this.entry(key, params);
    return {
      subscribe: (run, invalidate) => {
        entry.subs++;
        if (entry.dirty) this.want(entry);
        const unsub = entry.store.subscribe(run as (v: ViewState) => void, invalidate);
        return () => {
          unsub();
          entry.subs--;
        };
      },
    };
  }

  /** The latest snapshot without subscribing (null if never loaded). */
  peek<V extends View = View>(key: string, params?: Params): V | null {
    const e = this.entries.get(this.idOf(key, params));
    return e ? ((get(e.store).view as V | null) ?? null) : null;
  }

  /** Fetch now and resolve with the snapshot (for imperative code). */
  async load<V extends View = View>(key: string, params?: Params): Promise<V> {
    const entry = this.entry(key, params);
    await this.flush([entry]);
    const state = get(entry.store);
    if (state.status === "error" && state.error) throw state.error;
    return state.view as V;
  }

  /**
   * Call a mutating method and fold the views it returns into the cache.
   * Resolves with the handler's own result.
   */
  async mutate<R = unknown>(method: string, params: unknown, opts?: CallOpts): Promise<R> {
    let raw: unknown;
    try {
      raw = await this.caller.call(method, params, opts);
    } catch (ex) {
      if (ex instanceof RpcError && ex.kind === "conflict") this.invalidateAll();
      throw ex;
    }
    if (!isMutation(raw)) {
      throw new Error(`"${method}" did not return a mutation envelope.`);
    }
    this.apply(raw);
    return raw.result as R;
  }

  /** Fold a mutation's inline views in; mark and refetch the rest. */
  apply(m: Mutation): void {
    this.bumpRev(m.rev);
    for (const [key, view] of Object.entries(m.views)) {
      const params = this.lastParams.get(key);
      const target = this.entries.get(this.idOf(key, params));
      if (target) this.accept(target, view);
      for (const e of this.entries.values()) {
        if (e.key === key && e !== target) this.markStale(e);
      }
    }
    for (const key of m.invalidated) {
      this.lastParams.delete(key);
      for (const e of this.entries.values()) if (e.key === key) this.markStale(e);
    }
  }

  /**
   * A fresh worker starts counting revisions from zero again, so every
   * cached `rev` is meaningless: forget them, or the first views of the new
   * worker would be dropped as "older than what we have".
   */
  private restarted(): void {
    this.revStore.set(0);
    for (const e of this.entries.values()) e.rev = -1;
    this.invalidateAll();
  }

  /** Every cached view is out of date (restart, conflict, project switch). */
  invalidateAll(): void {
    this.lastParams.clear();
    for (const e of this.entries.values()) this.markStale(e);
  }

  // -- internals ---------------------------------------------------------

  private idOf(key: string, params: Params): string {
    return params === undefined || Object.keys(params).length === 0
      ? key
      : `${key}?${canonical(params)}`;
  }

  private entry(key: string, params: Params): Entry {
    const id = this.idOf(key, params);
    let e = this.entries.get(id);
    if (!e) {
      e = {
        id,
        key,
        params,
        store: writable<ViewState>({ status: "idle", view: null, stale: false, error: null }),
        subs: 0,
        inflight: false,
        dirty: true,
        rev: -1,
      };
      this.entries.set(id, e);
    }
    return e;
  }

  private bumpRev(rev: number): void {
    if (rev > this.currentRev()) {
      this.revStore.set(rev);
      this.options.onRev?.(rev);
    }
  }

  private accept(e: Entry, view: View): void {
    if (view.rev < e.rev) return; // a stale response lost the race
    e.rev = view.rev;
    e.dirty = false;
    e.store.set({ status: "ready", view, stale: false, error: null });
  }

  private markStale(e: Entry): void {
    e.dirty = true;
    e.store.update((s) => (s.view ? { ...s, stale: true } : s));
    if (e.subs > 0) this.want(e);
  }

  private pendingEntries = new Set<Entry>();

  private want(e: Entry): void {
    this.pendingEntries.add(e);
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      const batch = [...this.pendingEntries].filter((x) => x.dirty && x.subs > 0);
      this.pendingEntries.clear();
      void this.flush(batch);
    });
  }

  private async flush(batch: Entry[]): Promise<void> {
    const todo = batch.filter((e) => !e.inflight);
    if (todo.length === 0) {
      // Something is already on its way; wait for it.
      await this.settle(batch);
      return;
    }
    const requests: ViewRequest[] = todo.map((e) => ({
      key: e.key,
      ...(e.params !== undefined && { params: e.params }),
      ref: e.id,
    }));
    for (const e of todo) {
      e.inflight = true;
      e.store.update((s) => ({ ...s, status: s.view ? s.status : "loading" }));
      this.lastParams.set(e.key, e.params);
    }
    try {
      const res = (await this.caller.call("views.fetch", { requests })) as ViewsFetchResult;
      this.bumpRev(res.rev);
      for (const e of todo) {
        const r = res.views[e.id];
        if (!r) continue;
        if (r.ok) this.accept(e, r.view);
        else {
          e.dirty = false;
          e.store.update((s) => ({
            ...s,
            status: "error",
            stale: false,
            error: new RpcError({ kind: r.error.kind, message: r.error.message, data: r.error.data }),
          }));
        }
      }
    } catch (ex) {
      const error = ex instanceof RpcError ? ex : new RpcError({ kind: "internal", message: String(ex) });
      for (const e of todo) {
        e.dirty = false; // retried on the next invalidation / subscribe
        e.store.update((s) => ({ ...s, status: "error", stale: false, error }));
      }
    } finally {
      for (const e of todo) e.inflight = false;
    }
    // Invalidated again while we were fetching.
    const again = todo.filter((e) => e.dirty && e.subs > 0);
    for (const e of again) this.want(e);
  }

  private async settle(batch: Entry[]): Promise<void> {
    while (batch.some((e) => e.inflight || (e.dirty && e.subs > 0))) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
}

export function createViewStore(caller: Caller, options?: ViewStoreOptions): ViewStore {
  return new ViewStore(caller, options);
}
