import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { createRpcClient } from "../src/rpc/client";
import { RpcError } from "../src/rpc/errors";
import { fakeFactory, tick } from "./helpers";

const make = (autoReady = true, extra = {}) => {
  const f = fakeFactory(autoReady);
  const client = createRpcClient<any>({ createTransport: f.create, ...extra });
  return { f, client };
};

describe("rpc client", () => {
  it("tracks boot progress and resolves ready", async () => {
    const { f, client } = make(false);
    expect(get(client.state)).toBe("booting");
    f.last().boot("packages", 0.25);
    expect(get(client.boot)).toEqual({ phase: "packages", fraction: 0.25 });
    f.last().ready();
    await expect(client.ready).resolves.toMatchObject({ appVersion: "1.0.0" });
    expect(get(client.state)).toBe("ready");
  });

  it("queues calls made before ready and flushes them in order", async () => {
    const { f, client } = make(false);
    const t = f.last();
    t.onRequest = (req, tr) => tr.reply(req.id, req.params.n);
    const a = client.call("echo", { n: 1 });
    const b = client.call("echo", { n: 2 });
    await tick();
    expect(t.sent).toHaveLength(0);
    t.ready();
    await expect(Promise.all([a, b])).resolves.toEqual([1, 2]);
    expect(t.sent.map((s) => s.message.id)).toEqual(["c1", "c2"]);
  });

  it("rejects with typed RpcError", async () => {
    const { f, client } = make();
    await client.ready;
    f.last().onRequest = (req, t) => t.fail(req.id, "user", "Nope.");
    const err = await client.call("x", {}).catch((e) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect(err.kind).toBe("user");
    expect(err.isExpected).toBe(true);
  });

  it("delivers progress and is busy only during long calls", async () => {
    const { f, client } = make();
    await client.ready;
    const t = f.last();
    const seen: unknown[] = [];
    t.onRequest = async (req, tr) => {
      expect(req.wantProgress).toBe(true);
      tr.event(req.id, "progress", { phase: "round", step: 1, steps: 3, fraction: 1 / 3 });
      await tick();
      tr.reply(req.id, "done");
    };
    const p = client.call("run", {}, { wantProgress: true, timeoutMs: Infinity, onProgress: (x) => seen.push(x) });
    await tick();
    expect(get(client.state)).toBe("busy");
    await expect(p).resolves.toBe("done");
    expect(seen).toHaveLength(1);
    expect(get(client.state)).toBe("ready");

    t.onRequest = (req, tr) => tr.reply(req.id, 1);
    const q = client.call("quick", {});
    expect(get(client.state)).toBe("ready");
    await q;
  });

  it("times out without cancelling the worker", async () => {
    vi.useFakeTimers();
    try {
      const { f, client } = make();
      await vi.advanceTimersByTimeAsync(1);
      const p = client.call("slow", {}, { timeoutMs: 50 });
      const assertion = expect(p).rejects.toMatchObject({ kind: "unavailable" });
      await vi.advanceTimersByTimeAsync(60);
      await assertion;
      expect(f.made).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a late response after timeout", async () => {
    const { f, client } = make();
    await client.ready;
    const t = f.last();
    const p = client.call("slow", {}, { timeoutMs: 5 });
    await expect(p).rejects.toBeInstanceOf(RpcError);
    t.reply("c1", "late"); // must not throw
  });

  it("finds Uint8Array params to transfer", async () => {
    const { f, client } = make();
    await client.ready;
    const bytes = new Uint8Array([1, 2, 3]);
    f.last().onRequest = (req, t) => t.reply(req.id, null);
    await client.call("up", { bytes });
    expect(f.last().sent[0]!.transfer).toEqual([bytes.buffer]);
  });

  it("cancel = terminate + boot + rehydrate from the snapshot", async () => {
    const { f, client } = make();
    await client.ready;
    const first = f.last();
    const snap = new Uint8Array([9, 9]);
    first.onRequest = (req, t) => t.event(req.id, "snapshot", { bytes: snap });
    const ac = new AbortController();
    const run = client.call("allocation.run", {}, {
      wantProgress: true,
      timeoutMs: Infinity,
      signal: ac.signal,
      rehydrateFileName: "event.gspr",
    });
    await tick();
    expect(get(client.state)).toBe("busy");
    const rejected = expect(run).rejects.toMatchObject({ kind: "cancelled" });
    ac.abort();
    await rejected;
    expect(first.terminated).toBe(true);
    expect(get(client.state)).toBe("restarting");

    const second = f.last();
    expect(second).not.toBe(first);
    second.onRequest = (req, t) => t.reply(req.id, { rev: 1 });
    second.ready();
    await tick(5);
    const open = second.sent[0]!.message;
    expect(open.method).toBe("project.open");
    expect(open.params).toMatchObject({ bytes: snap, dirty: true, file_name: "event.gspr" });
    expect(get(client.state)).toBe("ready");
    expect(get(client.restarts)).toBe(1);
  });

  it("a cancel before the snapshot arrives waits for it instead of losing the project", async () => {
    const { f, client } = make();
    await client.ready;
    const first = f.last();
    const ac = new AbortController();
    const run = client.call("allocation.run", {}, { wantProgress: true, timeoutMs: Infinity, signal: ac.signal });
    const rejected = expect(run).rejects.toMatchObject({ kind: "cancelled" });
    await tick();
    ac.abort(); // the worker has not announced its snapshot yet
    await tick(5);
    expect(first.terminated).toBe(false);
    expect(f.made.length).toBe(1);
    const snap = new Uint8Array([4, 2]);
    first.event(first.sent[0]!.message.id, "snapshot", { bytes: snap });
    await rejected;
    expect(first.terminated).toBe(true);
    const second = f.last();
    second.onRequest = (req, t) => t.reply(req.id, { rev: 1 });
    second.ready();
    await tick(5);
    expect(second.sent[0]!.message.params).toMatchObject({ bytes: snap, dirty: true });
  });

  it("calls made while restarting wait for the new worker", async () => {
    const { f, client } = make();
    await client.ready;
    f.last().onRequest = (req, t) => t.event(req.id, "snapshot", { bytes: new Uint8Array(1) });
    const ac = new AbortController();
    const run = client.call("run", {}, { wantProgress: true, timeoutMs: Infinity, signal: ac.signal });
    run.catch(() => {});
    await tick();
    ac.abort();
    const later = client.call("later", {});
    await tick(5);
    const second = f.last();
    second.onRequest = (req, t) => t.reply(req.id, req.method);
    second.ready();
    await tick(5);
    await expect(later).resolves.toBe("later");
  });

  it("holds calls made during a restart until the project has been reloaded", async () => {
    const { f, client } = make();
    await client.ready;
    f.last().onRequest = (req, t) => t.event(req.id, "snapshot", { bytes: new Uint8Array([5]) });
    const ac = new AbortController();
    const run = client.call("run", {}, { wantProgress: true, timeoutMs: Infinity, signal: ac.signal });
    run.catch(() => {});
    await tick();
    ac.abort();
    const later = client.call("views.fetch", {});
    later.catch(() => {});
    await tick(5);
    const second = f.last();
    const order: string[] = [];
    second.onRequest = (req, t) => {
      order.push(req.method);
      queueMicrotask(() => t.reply(req.id, {}));
    };
    second.ready();
    await later;
    expect(order).toEqual(["project.open", "views.fetch"]);
  });

  it("reports a failed rehydrate and still releases queued calls", async () => {
    const { f, client } = make();
    await client.ready;
    f.last().onRequest = (req, t) => t.event(req.id, "snapshot", { bytes: new Uint8Array([5]) });
    const ac = new AbortController();
    const run = client.call("run", {}, { wantProgress: true, timeoutMs: Infinity, signal: ac.signal });
    run.catch(() => {});
    await tick();
    ac.abort();
    const later = client.call("ping", {});
    await tick(5);
    const second = f.last();
    second.onRequest = (req, t) =>
      req.method === "project.open" ? t.fail(req.id, "user", "Cannot read the project.") : t.reply(req.id, "pong");
    second.ready();
    await expect(later).resolves.toBe("pong");
    expect(get(client.rehydrateError)).toMatchObject({ message: "Cannot read the project." });
  });

  it("a fatal notice kills the client and rejects pending and future calls", async () => {
    const { f, client } = make();
    await client.ready;
    const t = f.last();
    const p = client.call("hang", {}, { timeoutMs: Infinity });
    t.fromWorker({ v: 1, t: "note", kind: "fatal", data: { kind: "internal", message: "boom" } });
    await expect(p).rejects.toMatchObject({ message: "boom" });
    expect(get(client.state)).toBe("dead");
    await expect(client.call("x", {})).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("a worker script error before ready is fatal", async () => {
    const { f, client } = make(false);
    const queued = client.call("x", {});
    f.last().crash("SyntaxError");
    await expect(queued).rejects.toBeInstanceOf(RpcError);
    await expect(client.ready).rejects.toBeInstanceOf(RpcError);
    expect(get(client.state)).toBe("dead");
  });

  it("restart() boots a fresh worker and bumps restarts", async () => {
    const { f, client } = make();
    await client.ready;
    const p = client.restart();
    f.last().ready();
    await p;
    expect(f.made).toHaveLength(2);
    expect(get(client.restarts)).toBe(1);
  });
});
