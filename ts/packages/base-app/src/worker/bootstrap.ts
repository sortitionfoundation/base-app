/**
 * Worker-side boot: load Pyodide, install the pinned wheels, build the
 * Python handler, then serve requests.
 *
 * Everything environment-specific (loading Pyodide, fetching, the worker
 * scope) is injected, so the sequence is unit-tested without a browser.
 */

import {
  PROTOCOL_VERSION,
  isRpcRequest,
  type BootInfo,
  type BootPhase,
  type RpcErrorPayload,
} from "../rpc/protocol";
import { collectTransfers } from "../rpc/transport";
import { parseEntry, resolveUrl, validateManifest, type Manifest, type WheelEntry } from "./manifest";

/** The slice of the Pyodide API we use. */
export interface PyodideLike {
  loadPackage(names: string[]): Promise<unknown>;
  runPython(code: string, opts?: { globals?: unknown }): unknown;
  runPythonAsync(code: string): Promise<unknown>;
  globals: { get(name: string): unknown; set(name: string, value: unknown): void };
  FS: { writeFile(path: string, data: Uint8Array): void; mkdirTree?(path: string): void };
  pyimport(name: string): { install: { callKwargs(spec: unknown, kw: unknown): Promise<unknown> } } & Record<string, unknown>;
  version: string;
}

export interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  crossOriginIsolated?: boolean;
  /** `"showSaveFilePicker" in scope`. */
  hasFileSystemAccess?: boolean;
}

export interface BootDeps {
  scope: WorkerScope;
  /** URL of `manifest.json`. */
  manifestUrl: string;
  fetchJson(url: string): Promise<unknown>;
  fetchBytes(url: string): Promise<Uint8Array>;
  loadPyodide(indexURL: string): Promise<PyodideLike>;
  /** Hex SHA-256 of `data`, or `null` when unavailable (insecure context). */
  sha256?(data: Uint8Array): Promise<string | null>;
  /** Replace the default `micropip.install(..., deps=False)` (tests, offline shims). */
  installWheels?(py: PyodideLike, files: WheelFile[]): Promise<void>;
}

export interface WheelFile {
  w: WheelEntry;
  bytes: Uint8Array;
}

/** The production installer: micropip from the in-memory FS, no dependency resolution. */
export async function installWithMicropip(py: PyodideLike, files: WheelFile[]): Promise<void> {
  const paths: string[] = [];
  py.FS.mkdirTree?.("/wheels");
  for (const { w, bytes } of files) {
    const path = `/wheels/${w.file}`;
    py.FS.writeFile(path, bytes);
    paths.push(`emfs:${path}`);
  }
  // deps=False: the manifest is the complete, hash-pinned set.
  const micropip = py.pyimport("micropip");
  await micropip.install.callKwargs(paths, { deps: false });
}

type Handler = (request: unknown, post: (m: unknown) => void) => unknown;

export function note(scope: WorkerScope, kind: "boot", data: { phase: BootPhase; fraction: number | null }): void;
export function note(scope: WorkerScope, kind: "ready", data: BootInfo): void;
export function note(scope: WorkerScope, kind: "fatal", data: RpcErrorPayload): void;
export function note(scope: WorkerScope, kind: string, data: unknown): void {
  scope.postMessage({ v: PROTOCOL_VERSION, t: "note", kind, data });
}

function describe(ex: unknown): RpcErrorPayload {
  const e = ex as { name?: string; message?: string; stack?: string };
  return {
    kind: "internal",
    message: "The calculation engine could not start.",
    pytype: e?.name,
    detail: e?.message ?? String(ex),
    traceback: e?.stack,
  };
}

const joinUrl = (base: string, file: string): string =>
  base.endsWith("/") ? base + file : `${base}/${file}`;

/**
 * Boot, then install the request loop on `scope`. Resolves once ready;
 * failures are reported as a `fatal` notice (and rethrown for logging).
 */
export async function bootWorker(deps: BootDeps): Promise<void> {
  const { scope } = deps;
  try {
    const manifest: Manifest = validateManifest(await deps.fetchJson(deps.manifestUrl));

    note(scope, "boot", { phase: "runtime", fraction: 0 });
    const py = await deps.loadPyodide(resolveUrl(manifest.indexURL, deps.manifestUrl));
    if (py.version !== manifest.pyodideVersion) {
      throw new Error(
        `Pyodide ${py.version} was loaded but the manifest pins ${manifest.pyodideVersion}.`,
      );
    }

    note(scope, "boot", { phase: "packages", fraction: 0.25 });
    await py.loadPackage(manifest.corePackages);

    note(scope, "boot", { phase: "app", fraction: 0.75 });
    const wheelsUrl = resolveUrl(manifest.wheelsUrl, deps.manifestUrl);
    const files = await Promise.all(
      manifest.wheels.map(async (w) => {
        const bytes = await deps.fetchBytes(joinUrl(wheelsUrl, w.path ?? w.file));
        const digest = deps.sha256 ? await deps.sha256(bytes) : null;
        if (digest !== null && digest !== w.sha256.toLowerCase()) {
          throw new Error(`Checksum mismatch for ${w.file}; refusing to install it.`);
        }
        return { w, bytes };
      }),
    );
    await (deps.installWheels ?? installWithMicropip)(py, files);

    note(scope, "boot", { phase: "warmup", fraction: 0.9 });
    const entry = parseEntry(manifest.entry);
    const ctx = parseEntry(manifest.context);
    py.globals.set("_sf_boot", {
      entry_module: entry.module,
      entry_attr: entry.attr,
      ctx_module: ctx.module,
      ctx_attr: ctx.attr,
      warmup: manifest.warmup ?? null,
    });
    await py.runPythonAsync(BOOT_PY);
    const handler = py.globals.get("_sf_handler") as Handler;

    const packages: Record<string, string> = {};
    for (const w of manifest.wheels) packages[w.name] = w.version;
    install(scope, handler);
    note(scope, "ready", {
      appVersion: manifest.appVersion,
      pyodideVersion: py.version,
      packages,
      capabilities: {
        sharedArrayBuffer: Boolean(scope.crossOriginIsolated),
        fileSystemAccess: Boolean(scope.hasFileSystemAccess),
      },
    });
  } catch (ex) {
    note(scope, "fatal", describe(ex));
    throw ex;
  }
}

/** Runs inside Pyodide; the one place the handler is built. */
const BOOT_PY = `
import importlib
from pyodide.ffi import to_js  # noqa: F401  (ensures the ffi is loaded)
from base_app.rpc.worker_main import make_handler

_b = _sf_boot.to_py() if hasattr(_sf_boot, "to_py") else _sf_boot
_registry = getattr(importlib.import_module(_b["entry_module"]), _b["entry_attr"])
_ctx = getattr(importlib.import_module(_b["ctx_module"]), _b["ctx_attr"])()
if _b["warmup"]:
    _mod, _, _attr = _b["warmup"].partition(":")
    getattr(importlib.import_module(_mod), _attr)()
_sf_handler = make_handler(_registry, _ctx)
`;

/** Serve requests; one at a time, synchronously (the worker is single-threaded). */
function install(scope: WorkerScope, handler: Handler): void {
  const post = (message: unknown): void => {
    scope.postMessage(message, collectTransfers(message));
  };
  scope.onmessage = (ev) => {
    const msg = ev.data;
    if (!isRpcRequest(msg)) {
      post({
        v: PROTOCOL_VERSION,
        t: "res",
        id: null,
        ok: false,
        error: { kind: "validation", message: "Malformed request." },
      });
      return;
    }
    let response: unknown;
    try {
      response = handler(msg, post);
    } catch (ex) {
      response = {
        v: PROTOCOL_VERSION,
        t: "res",
        id: msg.id,
        ok: false,
        error: {
          kind: "internal",
          message: "An unexpected error occurred.",
          detail: String((ex as Error)?.message ?? ex),
        },
      };
    }
    post(response);
  };
}

export const __test = { BOOT_PY };
