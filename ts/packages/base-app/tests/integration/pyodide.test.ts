// @vitest-environment node
/**
 * The first time the stack runs for real: the Phase 0.1 spike (events from
 * inside blocking Python), `to_py`/`to_js` of bytes, error classification,
 * and cancel-by-terminate with rehydration, against Pyodide in a Node worker
 * thread (the same single-threaded, blocking-FFI model as a browser worker).
 *
 * pandas/numpy are not loaded (no network: only the pure-Python base_app and
 * a toy app run here); the engine under Pyodide is a Phase 10 smoke test.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { get } from "svelte/store";
import { createRpcClient, type RpcClient } from "../../src/rpc/client";
import type { Transport } from "../../src/rpc/transport";
import { ViewStore } from "../../src/store/views";
import type { ApiMap } from "../../src/rpc/protocol";

const here = dirname(fileURLToPath(import.meta.url));
const pyDir = resolve(here, "../../../../../python");
const outDir = join(here, ".build");
const require_ = (await import("node:module")).createRequire(import.meta.url);
const indexURL = dirname(require_.resolve("pyodide/package.json")) + "/";
const pyodideVersion = JSON.parse(readFileSync(join(indexURL, "package.json"), "utf8")).version as string;

class NodeWorkerTransport implements Transport {
  constructor(private readonly w: Worker) {}
  post(m: unknown, t: Transferable[] = []) {
    this.w.postMessage(m, t as never[]);
  }
  onMessage(h: (m: unknown) => void) {
    this.w.on("message", h);
  }
  onError(h: (m: string) => void) {
    this.w.on("error", (e) => h(String(e)));
  }
  terminate() {
    void this.w.terminate();
  }
}

let wheelFile = "";
let workerData: Record<string, unknown>;
const workers: Worker[] = [];

beforeAll(async () => {
  const built = spawnSync("uv", ["build", "--wheel", "--out-dir", join(outDir, "wheels")], { cwd: pyDir });
  if (built.status !== 0) throw new Error(`uv build failed: ${built.stderr}`);
  wheelFile = readdirSync(join(outDir, "wheels")).find((f) => f.endsWith(".whl"))!;
  const wheelPath = join(outDir, "wheels", wheelFile);
  const sha256 = createHash("sha256").update(readFileSync(wheelPath)).digest("hex");
  await build({
    configFile: false,
    logLevel: "silent",
    build: {
      ssr: join(here, "worker-entry.ts"),
      outDir,
      emptyOutDir: false,
      minify: false,
      rollupOptions: { output: { format: "es", entryFileNames: "worker.mjs" } },
    },
  });
  workerData = {
    indexURL,
    toy: join(here, "toy_app.py"),
    wheels: { [wheelFile]: wheelPath },
    manifest: {
      appVersion: "1.0.0",
      pyodideVersion,
      indexURL,
      wheelsUrl: "/wheels/",
      corePackages: [],
      wheels: [{ name: "sf-base-app", version: "0", file: wheelFile, sha256 }],
      entry: "toy_app:registry",
      context: "toy_app:make_context",
      warmup: "toy_app:warmup",
    },
  };
}, 120_000);

afterAll(() => {
  for (const w of workers) void w.terminate();
});

const factory = () => {
  const w = new Worker(join(outDir, "worker.mjs"), { workerData });
  workers.push(w);
  return new NodeWorkerTransport(w);
};

interface Api extends ApiMap {
  [k: string]: { params: any; result: any };
}
let client: RpcClient<Api>;

describe("Pyodide in a worker thread", () => {
  it("boots through the manifest, with all four phases, and reports ready", async () => {
    const phases: Array<string | null> = [];
    client = createRpcClient<Api>({ createTransport: factory });
    client.boot.subscribe((b) => phases.push(b.phase));
    const info = await client.ready;
    expect(info.pyodideVersion).toBe(pyodideVersion);
    expect(phases).toEqual(expect.arrayContaining(["runtime", "packages", "app", "warmup"]));
    expect(get(client.state)).toBe("ready");
  }, 120_000);

  it("round-trips a simple call and typed errors", async () => {
    expect(await client.call("app.ping", {})).toMatchObject({ ok: true });
    await client.call("project.new", {});
    const m = await client.call("items.add", { id: 1, text: "one" });
    expect(m).toMatchObject({ dirty: true, result: { added: 1 }, views: { "items.list": { items: [[1, "one"]] } } });
    await expect(client.call("items.add", { id: 1, text: "again" })).rejects.toMatchObject({ kind: "user", message: "Item 1 exists" });
    await expect(client.call("items.add", { id: "x" })).rejects.toMatchObject({ kind: "validation" });
    const boom = await client.call("items.boom", {}).catch((e) => e);
    expect(boom).toMatchObject({ kind: "internal", pytype: "ZeroDivisionError" });
    expect(boom.traceback).toContain("ZeroDivisionError");
    await expect(client.call("nope", {})).rejects.toMatchObject({ kind: "not_found" });
  });

  it("converts bytes both ways (Uint8Array -> bytes -> Uint8Array)", async () => {
    const out = await client.call("echo.bytes", { data: new Uint8Array([1, 2, 3, 4]) });
    expect(out.n).toBe(4);
    expect(out.first).toBe(1);
    expect(out.bytes).toBeInstanceOf(Uint8Array);
    expect([...out.bytes]).toEqual([4, 3, 2, 1]);
  });

  it("SPIKE 0.1: progress events reach the main thread WHILE Python holds the worker", async () => {
    const arrivals: number[] = [];
    const t0 = Date.now();
    const result = await client.call(
      "busy.spin",
      { seconds: 2, every: 0.25 },
      { wantProgress: true, timeoutMs: Infinity, onProgress: () => arrivals.push(Date.now() - t0) },
    );
    const total = Date.now() - t0;
    expect(result).toEqual({ done: true });
    // Python spun for ~2 s; events must have been delivered during that time,
    // not all at the end together with the response.
    expect(arrivals.length).toBeGreaterThanOrEqual(5);
    const early = arrivals.filter((t) => t < total - 800);
    expect(early.length).toBeGreaterThanOrEqual(3);
  }, 30_000);

  it("a full ViewStore against the real engine: inline views, one round trip", async () => {
    const store = new ViewStore(client);
    const seen: any[] = [];
    const un = store.view("items.list").subscribe((v) => seen.push(v.view));
    await store.load("items.list");
    await store.mutate("items.add", { id: 2, text: "two" });
    expect((store.peek("items.list") as any).items).toEqual([[1, "one"], [2, "two"]]);
    un();
  });

  it("cancel = terminate + boot + rehydrate: the project survives, dirty flag intact", async () => {
    const before = await client.call("views.fetch", { requests: [{ key: "app.status" }] });
    expect(before.views["app.status"].view.dirty).toBe(true);
    const ac = new AbortController();
    const started = Date.now();
    const run = client.call(
      "busy.spin",
      { seconds: 60 },
      { wantProgress: true, timeoutMs: Infinity, signal: ac.signal },
    );
    const rejected = expect(run).rejects.toMatchObject({ kind: "cancelled" });
    await new Promise((r) => setTimeout(r, 1500)); // let the snapshot event arrive
    ac.abort();
    await rejected;
    expect(get(client.state)).toBe("restarting");
    // a call made now waits for the new worker, then sees the rehydrated project
    const after = await client.call("views.fetch", {
      requests: [{ key: "items.list" }, { key: "app.status" }],
    });
    expect(Date.now() - started).toBeLessThan(40_000);
    expect(after.views["items.list"].view.items).toEqual([[1, "one"], [2, "two"]]);
    expect(after.views["app.status"].view).toMatchObject({ status: "open", dirty: true });
    expect(get(client.restarts)).toBe(1);
  }, 120_000);

  it("boot failure surfaces as a fatal notice", async () => {
    const bad = createRpcClient<Api>({
      createTransport: () => {
        const w = new Worker(join(outDir, "worker.mjs"), {
          workerData: { ...workerData, manifest: { ...(workerData.manifest as object), entry: "toy_app:missing" } },
        });
        workers.push(w);
        return new NodeWorkerTransport(w);
      },
    });
    await expect(bad.ready).rejects.toMatchObject({ kind: "internal" });
    expect(get(bad.state)).toBe("dead");
    await expect(bad.call("app.ping", {})).rejects.toMatchObject({ kind: "unavailable" });
  }, 120_000);
});

void existsSync;
