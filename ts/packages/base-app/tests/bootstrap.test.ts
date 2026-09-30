import { describe, expect, it, vi } from "vitest";
import { bootWorker, __test, type PyodideLike, type WorkerScope } from "../src/worker/bootstrap";
import { parseEntry, resolveUrl, validateManifest } from "../src/worker/manifest";

const manifest = {
  appVersion: "1.2.3",
  pyodideVersion: "0.29.0",
  indexURL: "/pyodide/",
  wheelsUrl: "/wheels/",
  corePackages: ["numpy", "pandas", "micropip"],
  wheels: [{ name: "sf-base-app", version: "0.3.0", file: "sf_base_app-0.3.0-py3-none-any.whl", sha256: "ab" }],
  entry: "app.api:registry",
  context: "app.api:make_context",
  warmup: "app.api:warmup",
};

function setup(over: Partial<Parameters<typeof bootWorker>[0]> = {}, pyOver: Partial<PyodideLike> = {}) {
  const posted: any[] = [];
  const scope: WorkerScope = {
    postMessage: (m) => void posted.push(m),
    onmessage: null,
    crossOriginIsolated: false,
    hasFileSystemAccess: true,
  };
  const order: string[] = [];
  const handler = vi.fn((req: any, post: (m: unknown) => void) => {
    post({ v: 1, t: "evt", id: req.id, kind: "log", data: { message: "hi" } });
    return { v: 1, t: "res", id: req.id, ok: true, result: { bytes: new Uint8Array([1]) }, ms: 0 };
  });
  const install = vi.fn(async () => {});
  const py: PyodideLike = {
    version: "0.29.0",
    loadPackage: async (n) => void order.push("core:" + n.join(",")),
    runPython: () => undefined,
    runPythonAsync: async () => void order.push("boot-python"),
    globals: { get: () => handler, set: () => {} },
    FS: { writeFile: (p) => void order.push("write:" + p), mkdirTree: () => {} },
    pyimport: () => ({ install: { callKwargs: install } }) as any,
    ...pyOver,
  };
  const deps = {
    scope,
    manifestUrl: "/manifest.json",
    fetchJson: async () => manifest,
    fetchBytes: async () => new Uint8Array([7]),
    loadPyodide: async () => py,
    sha256: async () => "ab",
    ...over,
  };
  return { scope, posted, order, handler, install, deps };
}

describe("bootWorker", () => {
  it("boots in order, installs with deps=False, then serves requests", async () => {
    const { scope, posted, order, handler, install, deps } = setup();
    await bootWorker(deps);
    expect(posted.filter((m) => m.kind === "boot").map((m) => m.data.phase)).toEqual([
      "runtime",
      "packages",
      "app",
      "warmup",
    ]);
    expect(order).toEqual(["core:numpy,pandas,micropip", "write:/wheels/sf_base_app-0.3.0-py3-none-any.whl", "boot-python"]);
    expect(install).toHaveBeenCalledWith(["emfs:/wheels/sf_base_app-0.3.0-py3-none-any.whl"], { deps: false });
    const ready = posted.at(-1);
    expect(ready).toMatchObject({ kind: "ready", data: { appVersion: "1.2.3", packages: { "sf-base-app": "0.3.0" } } });
    expect(ready.data.capabilities).toEqual({ sharedArrayBuffer: false, fileSystemAccess: true });

    posted.length = 0;
    scope.onmessage!({ data: { v: 1, t: "req", id: "c1", method: "m", params: {} } });
    expect(handler).toHaveBeenCalledOnce();
    expect(posted.map((m) => m.t)).toEqual(["evt", "res"]);
  });

  it("the boot script builds the handler from the manifest entries", () => {
    expect(__test.BOOT_PY).toContain("make_handler(_registry, _ctx)");
    expect(__test.BOOT_PY).toContain("warmup");
  });

  it("transfers byte payloads of responses", async () => {
    const { scope, deps } = setup();
    const calls: Array<[unknown, Transferable[] | undefined]> = [];
    scope.postMessage = (m, t) => void calls.push([m, t]);
    await bootWorker(deps);
    calls.length = 0;
    scope.onmessage!({ data: { v: 1, t: "req", id: "c1", method: "m", params: {} } });
    const res = calls.find(([m]) => (m as any).t === "res")!;
    expect(res[1]).toHaveLength(1);
  });

  it("resolves relative indexURL/wheelsUrl against the manifest and fetches a wheel's path", async () => {
    const fetched: string[] = [];
    const loaded: string[] = [];
    const rel = {
      ...manifest,
      indexURL: "pyodide-0.29.0/",
      wheelsUrl: "wheels/",
      wheels: [{ ...manifest.wheels[0], path: "abc123/sf_base_app-0.3.0-py3-none-any.whl" }],
    };
    const { deps } = setup({
      manifestUrl: "https://example.org/groupselect-app/manifest.json",
      fetchJson: async () => rel,
      fetchBytes: async (u) => (fetched.push(u), new Uint8Array([7])),
      loadPyodide: async (u) => (loaded.push(u), setup().deps.loadPyodide(u)),
    });
    await bootWorker(deps);
    expect(loaded).toEqual(["https://example.org/groupselect-app/pyodide-0.29.0/"]);
    expect(fetched).toEqual([
      "https://example.org/groupselect-app/wheels/abc123/sf_base_app-0.3.0-py3-none-any.whl",
    ]);
  });

  it("refuses a wheel whose checksum does not match", async () => {
    const { posted, deps } = setup({ sha256: async () => "ff" });
    await expect(bootWorker(deps)).rejects.toThrow(/Checksum mismatch/);
    expect(posted.at(-1)).toMatchObject({ kind: "fatal", data: { kind: "internal" } });
  });

  it("skips checksum verification when crypto.subtle is unavailable", async () => {
    const { posted, deps } = setup({ sha256: async () => null });
    await bootWorker(deps);
    expect(posted.at(-1).kind).toBe("ready");
  });

  it("fails if Pyodide is not the pinned version", async () => {
    const { deps } = setup({}, { version: "0.28.0" });
    await expect(bootWorker(deps)).rejects.toThrow(/pins 0.29.0/);
  });

  it("answers a malformed request with a validation error, not a crash", async () => {
    const { scope, posted, deps } = setup();
    await bootWorker(deps);
    posted.length = 0;
    scope.onmessage!({ data: { nonsense: true } });
    expect(posted[0]).toMatchObject({ t: "res", id: null, ok: false, error: { kind: "validation" } });
  });

  it("turns a throwing handler into an internal error response", async () => {
    const { scope, posted, deps } = setup();
    await bootWorker(deps);
    // replace the handler by re-booting with a throwing one
    const s2 = setup({}, { globals: { get: () => () => { throw new Error("kaput"); }, set: () => {} } });
    await bootWorker(s2.deps);
    s2.posted.length = 0;
    s2.scope.onmessage!({ data: { v: 1, t: "req", id: "c9", method: "m", params: {} } });
    expect(s2.posted[0]).toMatchObject({ id: "c9", ok: false, error: { kind: "internal", detail: "kaput" } });
    void scope; void posted;
  });
});

describe("manifest", () => {
  it("parses entries and validates the shape", () => {
    expect(parseEntry("a.b:c")).toEqual({ module: "a.b", attr: "c" });
    expect(() => parseEntry("nocolon")).toThrow();
    expect(validateManifest(manifest)).toBe(manifest);
    expect(() => validateManifest({ ...manifest, wheels: [{ file: "x.zip" }] })).toThrow(/\.whl/);
    expect(() => validateManifest(null)).toThrow();
  });
});

describe("resolveUrl", () => {
  it("leaves absolute and root-relative URLs alone", () => {
    expect(resolveUrl("https://cdn.example/x/", "https://a.b/c/manifest.json")).toBe("https://cdn.example/x/");
    expect(resolveUrl("/pyodide/", "https://a.b/c/manifest.json")).toBe("/pyodide/");
  });
  it("resolves relative URLs against an absolute manifest URL", () => {
    expect(resolveUrl("wheels/", "https://a.b/c/manifest.json")).toBe("https://a.b/c/wheels/");
    expect(resolveUrl("./wheels/", "https://a.b/c/manifest.json")).toBe("https://a.b/c/wheels/");
    expect(resolveUrl("../x/", "https://a.b/c/d/manifest.json")).toBe("https://a.b/c/x/");
  });
  it("joins textually against a relative manifest URL", () => {
    expect(resolveUrl("wheels/", "/app/manifest.json")).toBe("/app/wheels/");
    expect(resolveUrl("wheels/", "manifest.json")).toBe("wheels/");
  });
});
