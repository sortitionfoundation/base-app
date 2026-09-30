import { describe, expect, it } from "vitest";
import { get, writable } from "svelte/store";
import { ViewStore, canonical, type Caller } from "../src/store/views";
import { createDraft } from "../src/store/draft";
import { createOverlay } from "../src/store/overlay";
import { BlockCache, type Block } from "../src/store/blocks";
import { windowTitle } from "../src/store/status";
import { RpcError } from "../src/rpc/errors";
import { tick } from "./helpers";

/** A tiny Python stand-in: a counter and a list view with a param. */
function fakeServer() {
  let rev = 0;
  let n = 0;
  const calls: Array<{ method: string; params: any }> = [];
  const build = (key: string, params: any) => {
    if (key === "counter") return { key, rev, n };
    if (key === "item") return { key, rev, id: params.id, n };
    throw new Error("unknown " + key);
  };
  const caller: Caller = {
    async call(method, params: any) {
      calls.push({ method, params });
      if (method === "views.fetch") {
        const views: Record<string, any> = {};
        for (const r of params.requests) {
          views[r.ref ?? r.key] = r.key === "bad"
            ? { ok: false, error: { kind: "not_found", message: "no such view" } }
            : { ok: true, view: build(r.key, r.params) };
        }
        return { rev, views };
      }
      if (method === "inc") {
        n++;
        rev++;
        return { rev, dirty: true, result: { n }, views: { counter: build("counter", {}) }, invalidated: ["item"] };
      }
      if (method === "stale") throw new RpcError({ kind: "conflict", message: "stale" });
      throw new Error("unexpected " + method);
    },
  };
  return { caller, calls, fetches: () => calls.filter((c) => c.method === "views.fetch") };
}

describe("canonical", () => {
  it("is key-order independent", () => {
    expect(canonical({ a: 1, b: { d: 1, c: 2 } })).toBe(canonical({ b: { c: 2, d: 1 }, a: 1 }));
  });
});

describe("ViewStore", () => {
  it("batches simultaneous subscriptions into one fetch", async () => {
    const s = fakeServer();
    const store = new ViewStore(s.caller);
    const u1 = store.view("counter").subscribe(() => {});
    const u2 = store.view("item", { id: 3 }).subscribe(() => {});
    await tick(5);
    expect(s.fetches()).toHaveLength(1);
    expect(s.fetches()[0]!.params.requests).toHaveLength(2);
    expect(store.peek("item", { id: 3 })).toMatchObject({ id: 3 });
    u1();
    u2();
  });

  it("does not refetch a loaded view for a second subscriber", async () => {
    const s = fakeServer();
    const store = new ViewStore(s.caller);
    const u1 = store.view("counter").subscribe(() => {});
    await tick(5);
    const u2 = store.view("counter").subscribe(() => {});
    await tick(5);
    expect(s.fetches()).toHaveLength(1);
    u1();
    u2();
  });

  it("applies inline views and refetches invalidated subscribed ones in one round trip each", async () => {
    const s = fakeServer();
    const store = new ViewStore(s.caller);
    const seen: any[] = [];
    const u1 = store.view("counter").subscribe((v) => seen.push(v.view));
    const u2 = store.view("item", { id: 1 }).subscribe(() => {});
    await tick(5);
    const result = await store.mutate<{ n: number }>("inc", {});
    expect(result).toEqual({ n: 1 });
    expect((store.peek("counter") as any).n).toBe(1); // inline, no fetch needed
    await tick(5);
    // `item` was invalidated -> exactly one more fetch, only for it
    expect(s.fetches()).toHaveLength(2);
    expect(s.fetches()[1]!.params.requests.map((r: any) => r.key)).toEqual(["item"]);
    expect((store.peek("item", { id: 1 }) as any).n).toBe(1);
    expect(get(store.rev)).toBe(1);
    u1();
    u2();
  });

  it("does not refetch invalidated views nobody is looking at", async () => {
    const s = fakeServer();
    const store = new ViewStore(s.caller);
    const u = store.view("item", { id: 1 }).subscribe(() => {});
    await tick(5);
    u();
    await store.mutate("inc", {});
    await tick(5);
    expect(s.fetches()).toHaveLength(1);
    // ...but resubscribing fetches the fresh one
    const u2 = store.view("item", { id: 1 }).subscribe(() => {});
    await tick(5);
    expect(s.fetches()).toHaveLength(2);
    u2();
  });

  it("keeps the old snapshot (marked stale) while refetching", async () => {
    const s = fakeServer();
    const store = new ViewStore(s.caller);
    const states: any[] = [];
    const u = store.view("item", { id: 1 }).subscribe((v) => states.push({ ...v }));
    await tick(5);
    await store.mutate("inc", {});
    expect(states.some((x) => x.stale && x.view !== null)).toBe(true);
    await tick(5);
    expect(states.at(-1).stale).toBe(false);
    u();
  });

  it("drops a response older than what the entry already has", async () => {
    const store = new ViewStore({ call: async () => ({}) });
    const slowFirst = new ViewStore({
      call: async (_m, params: any) => {
        const ref = params.requests[0].ref;
        return { rev: 1, views: { [ref]: { ok: true, view: { key: "k", rev: 1 } } } };
      },
    });
    // apply a newer inline view, then let an older fetch land
    const u = slowFirst.view("k").subscribe(() => {});
    slowFirst.apply({ rev: 5, dirty: false, result: null, views: { k: { key: "k", rev: 5 } }, invalidated: [] });
    await tick(5);
    expect(slowFirst.peek("k")!.rev).toBe(5);
    u();
    void store;
  });

  it("reports per-view errors without failing the batch", async () => {
    const s = fakeServer();
    const store = new ViewStore(s.caller);
    let bad: any;
    const u1 = store.view("bad").subscribe((v) => (bad = v));
    const u2 = store.view("counter").subscribe(() => {});
    await tick(5);
    expect(bad.status).toBe("error");
    expect(bad.error).toBeInstanceOf(RpcError);
    expect(store.peek("counter")).not.toBeNull();
    u1();
    u2();
  });

  it("a conflict invalidates everything and rethrows", async () => {
    const s = fakeServer();
    const store = new ViewStore(s.caller);
    const u = store.view("counter").subscribe(() => {});
    await tick(5);
    await expect(store.mutate("stale", {})).rejects.toMatchObject({ kind: "conflict" });
    await tick(5);
    expect(s.fetches()).toHaveLength(2);
    u();
  });

  it("refetches everything on restart", async () => {
    const s = fakeServer();
    const restarts = writable(0);
    const store = new ViewStore(s.caller, { restarts });
    const u = store.view("counter").subscribe(() => {});
    await tick(5);
    restarts.set(1);
    await tick(5);
    expect(s.fetches()).toHaveLength(2);
    u();
  });

  it("accepts views of a restarted worker whose revisions start over", async () => {
    let rev = 7;
    const caller: Caller = {
      async call(_m, params: any) {
        const views: Record<string, any> = {};
        for (const r of params.requests) views[r.ref ?? r.key] = { ok: true, view: { key: r.key, rev, n: rev } };
        return { rev, views };
      },
    };
    const restarts = writable(0);
    const store = new ViewStore(caller, { restarts });
    let seen: any = null;
    const u = store.view("counter").subscribe((v) => (seen = v.view));
    await tick(5);
    expect(seen.n).toBe(7);
    rev = 1; // a fresh worker, reloaded from the snapshot
    restarts.set(1);
    await tick(5);
    expect(seen.n).toBe(1);
    expect(store.currentRev()).toBe(1);
    u();
  });

  it("load() resolves with the snapshot", async () => {
    const s = fakeServer();
    const store = new ViewStore(s.caller);
    expect(((await store.load("counter")) as any).n).toBe(0);
    await expect(store.load("bad")).rejects.toMatchObject({ kind: "not_found" });
  });

  it("rejects a non-mutation reply", async () => {
    const store = new ViewStore({ call: async () => ({ nope: 1 }) });
    await expect(store.mutate("x", {})).rejects.toThrow(/mutation envelope/);
  });
});

describe("draft", () => {
  it("debounces input, commits change immediately, shields from remote while editing", async () => {
    const remote = writable(10);
    const commits: number[] = [];
    const d = createDraft({
      remote,
      debounceMs: 20,
      commit: async (v: number) => {
        commits.push(v);
        remote.set(v);
      },
    });
    d.input(11);
    d.input(12);
    d.input(13);
    expect(get(d.value)).toBe(13);
    remote.set(99); // a refetch lands mid-drag
    expect(get(d.value)).toBe(13);
    await tick(40);
    expect(commits).toEqual([13]);
    expect(get(d.pending)).toBe(false);
    d.change(14);
    expect(commits).toEqual([13, 14]);
    await tick(5);
    expect(get(d.value)).toBe(14);
    remote.set(1);
    expect(get(d.value)).toBe(1); // adopted: nothing pending
    d.dispose();
  });

  it("does not commit an unchanged value", async () => {
    const remote = writable(5);
    let n = 0;
    const d = createDraft({ remote, commit: () => void n++ });
    d.change(5);
    await tick(5);
    expect(n).toBe(0);
    d.dispose();
  });
});

describe("overlay", () => {
  it("shows the optimistic value during the call, then the authoritative one", async () => {
    const base = writable<{ items: string[] } | null>({ items: ["a", "b"] });
    const o = createOverlay(base);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const p = o.run(
      (b) => ({ items: [...b.items, "c"] }),
      async () => {
        await gate;
        base.set({ items: ["a", "b", "c!"] });
      },
    );
    expect(get(o.view)).toEqual({ items: ["a", "b", "c"] });
    expect(get(o.active)).toBe(true);
    release();
    await p;
    expect(get(o.view)).toEqual({ items: ["a", "b", "c!"] });
    expect(get(o.active)).toBe(false);
  });

  it("rolls back on failure and rethrows", async () => {
    const base = writable<number | null>(1);
    const o = createOverlay(base);
    await expect(
      o.run((n) => n + 1, async () => {
        throw new Error("rejected");
      }),
    ).rejects.toThrow("rejected");
    expect(get(o.view)).toBe(1);
  });

  it("is null while there is no base", () => {
    expect(get(createOverlay(writable<number | null>(null)).view)).toBeNull();
  });
});

describe("BlockCache", () => {
  const block = (token: string, row0: number): Block => ({
    dataToken: token,
    row0,
    rowLabels: [],
    cols: [0],
    cells: [[]],
  });

  it("shares in-flight fetches and caches", async () => {
    let n = 0;
    const c = new BlockCache(async (row0) => {
      n++;
      return block("t", row0);
    });
    c.setToken("t");
    await Promise.all([c.load(0), c.load(0)]);
    await c.load(0);
    expect(n).toBe(1);
    expect(c.peek(0)).not.toBeNull();
  });

  it("evicts least recently used beyond the limit", async () => {
    const c = new BlockCache(async (row0) => block("t", row0), 3);
    c.setToken("t");
    for (const i of [0, 1, 2]) await c.load(i);
    c.peek(0); // touch
    await c.load(3);
    expect(c.size).toBe(3);
    expect(c.peek(1)).toBeNull();
    expect(c.peek(0)).not.toBeNull();
  });

  it("discards responses for a token that has since changed", async () => {
    let release!: (b: Block) => void;
    const c = new BlockCache(() => new Promise<Block>((r) => (release = r)));
    c.setToken("old");
    const p = c.load(0);
    c.setToken("new");
    release(block("old", 0));
    expect(await p).toBeNull();
    expect(c.size).toBe(0);
  });
});

describe("windowTitle", () => {
  it("follows the Qt rules", () => {
    expect(windowTitle("GroupSelect", null)).toBe("GroupSelect");
    expect(windowTitle("GroupSelect", { status: "closed", dirty: false, file_name: null })).toBe("GroupSelect");
    expect(windowTitle("GroupSelect", { status: "open", dirty: false, file_name: null })).toBe("Unsaved Project* — GroupSelect");
    expect(windowTitle("GroupSelect", { status: "open", dirty: true, file_name: "a.gspr" })).toBe("a.gspr* — GroupSelect");
    expect(windowTitle("GroupSelect", { status: "open", dirty: false, file_name: "a.gspr" })).toBe("a.gspr — GroupSelect");
  });
});
