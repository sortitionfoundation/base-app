import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { loadPyodide } from "pyodide";
function isObject(x) {
	return typeof x === "object" && x !== null && !Array.isArray(x);
}
function isRpcRequest(x) {
	return isObject(x) && x.v === 1 && x.t === "req" && typeof x.id === "string" && typeof x.method === "string";
}
// src/rpc/transport.ts
/** Collect `Uint8Array` buffers in `value` (any depth) for transfer. */
function collectTransfers(value) {
	const found = /* @__PURE__ */ new Set();
	const seen = /* @__PURE__ */ new Set();
	const walk = (v) => {
		if (v === null || typeof v !== "object" || seen.has(v)) return;
		seen.add(v);
		if (ArrayBuffer.isView(v)) {
			if (v.buffer instanceof ArrayBuffer) found.add(v.buffer);
			return;
		}
		if (v instanceof ArrayBuffer) {
			found.add(v);
			return;
		}
		for (const child of Array.isArray(v) ? v : Object.values(v)) walk(child);
	};
	walk(value);
	return [...found];
}
// src/worker/manifest.ts
/**
* Resolve `url` against `base` (the manifest URL). Absolute URLs and root-relative
* paths are returned unchanged; a relative `base` is joined textually, since there is
* no origin to resolve it against.
*/
function resolveUrl(url, base) {
	if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("/")) return url;
	if (/^[a-z][a-z0-9+.-]*:/i.test(base)) return new URL(url, base).href;
	return base.slice(0, base.lastIndexOf("/") + 1) + url.replace(/^\.\//, "");
}
function parseEntry(spec) {
	const i = spec.indexOf(":");
	if (i <= 0 || i === spec.length - 1) throw new Error(`Bad entry point ${JSON.stringify(spec)}; expected "module:attr".`);
	return {
		module: spec.slice(0, i),
		attr: spec.slice(i + 1)
	};
}
function validateManifest(x) {
	const m = x;
	const bad = (why) => {
		throw new Error(`Invalid manifest: ${why}`);
	};
	if (typeof m !== "object" || m === null) return bad("not an object");
	for (const k of [
		"appVersion",
		"pyodideVersion",
		"indexURL",
		"wheelsUrl",
		"entry",
		"context"
	]) if (typeof m[k] !== "string") bad(`"${k}" must be a string`);
	if (!Array.isArray(m.corePackages)) bad("\"corePackages\" must be an array");
	if (!Array.isArray(m.wheels)) bad("\"wheels\" must be an array");
	for (const w of m.wheels ?? []) if (!w || typeof w.file !== "string" || !w.file.endsWith(".whl")) bad(`wheel entry ${JSON.stringify(w)} needs a .whl "file"`);
	parseEntry(m.entry);
	parseEntry(m.context);
	if (m.warmup !== void 0) parseEntry(m.warmup);
	return m;
}
// src/worker/bootstrap.ts
/**
* Worker-side boot: load Pyodide, install the pinned wheels, build the
* Python handler, then serve requests.
*
* Everything environment-specific (loading Pyodide, fetching, the worker
* scope) is injected, so the sequence is unit-tested without a browser.
*/
/** The production installer: micropip from the in-memory FS, no dependency resolution. */
async function installWithMicropip(py, files) {
	const paths = [];
	py.FS.mkdirTree?.("/wheels");
	for (const { w, bytes } of files) {
		const path = `/wheels/${w.file}`;
		py.FS.writeFile(path, bytes);
		paths.push(`emfs:${path}`);
	}
	await py.pyimport("micropip").install.callKwargs(paths, { deps: false });
}
function note(scope, kind, data) {
	scope.postMessage({
		v: 1,
		t: "note",
		kind,
		data
	});
}
function describe(ex) {
	const e = ex;
	return {
		kind: "internal",
		message: "The calculation engine could not start.",
		pytype: e?.name,
		detail: e?.message ?? String(ex),
		traceback: e?.stack
	};
}
var joinUrl = (base, file) => base.endsWith("/") ? base + file : `${base}/${file}`;
/**
* Boot, then install the request loop on `scope`. Resolves once ready;
* failures are reported as a `fatal` notice (and rethrown for logging).
*/
async function bootWorker(deps) {
	const { scope } = deps;
	try {
		const manifest = validateManifest(await deps.fetchJson(deps.manifestUrl));
		note(scope, "boot", {
			phase: "runtime",
			fraction: 0
		});
		const py = await deps.loadPyodide(resolveUrl(manifest.indexURL, deps.manifestUrl));
		if (py.version !== manifest.pyodideVersion) throw new Error(`Pyodide ${py.version} was loaded but the manifest pins ${manifest.pyodideVersion}.`);
		note(scope, "boot", {
			phase: "packages",
			fraction: .25
		});
		await py.loadPackage(manifest.corePackages);
		note(scope, "boot", {
			phase: "app",
			fraction: .75
		});
		const wheelsUrl = resolveUrl(manifest.wheelsUrl, deps.manifestUrl);
		const files = await Promise.all(manifest.wheels.map(async (w) => {
			const bytes = await deps.fetchBytes(joinUrl(wheelsUrl, w.path ?? w.file));
			const digest = deps.sha256 ? await deps.sha256(bytes) : null;
			if (digest !== null && digest !== w.sha256.toLowerCase()) throw new Error(`Checksum mismatch for ${w.file}; refusing to install it.`);
			return {
				w,
				bytes
			};
		}));
		await (deps.installWheels ?? installWithMicropip)(py, files);
		note(scope, "boot", {
			phase: "warmup",
			fraction: .9
		});
		const entry = parseEntry(manifest.entry);
		const ctx = parseEntry(manifest.context);
		py.globals.set("_sf_boot", {
			entry_module: entry.module,
			entry_attr: entry.attr,
			ctx_module: ctx.module,
			ctx_attr: ctx.attr,
			warmup: manifest.warmup ?? null
		});
		await py.runPythonAsync(BOOT_PY);
		const handler = py.globals.get("_sf_handler");
		const packages = {};
		for (const w of manifest.wheels) packages[w.name] = w.version;
		install(scope, handler);
		note(scope, "ready", {
			appVersion: manifest.appVersion,
			pyodideVersion: py.version,
			packages,
			capabilities: {
				sharedArrayBuffer: Boolean(scope.crossOriginIsolated),
				fileSystemAccess: Boolean(scope.hasFileSystemAccess)
			}
		});
	} catch (ex) {
		note(scope, "fatal", describe(ex));
		throw ex;
	}
}
/** Runs inside Pyodide; the one place the handler is built. */
var BOOT_PY = `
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
function install(scope, handler) {
	const post = (message) => {
		scope.postMessage(message, collectTransfers(message));
	};
	scope.onmessage = (ev) => {
		const msg = ev.data;
		if (!isRpcRequest(msg)) {
			post({
				v: 1,
				t: "res",
				id: null,
				ok: false,
				error: {
					kind: "validation",
					message: "Malformed request."
				}
			});
			return;
		}
		let response;
		try {
			response = handler(msg, post);
		} catch (ex) {
			response = {
				v: 1,
				t: "res",
				id: msg.id,
				ok: false,
				error: {
					kind: "internal",
					message: "An unexpected error occurred.",
					detail: String(ex?.message ?? ex)
				}
			};
		}
		post(response);
	};
}
// tests/integration/worker-entry.ts
/** Runs `bootWorker` for real, inside a Node worker thread, with real Pyodide. */
var port = parentPort;
var scope = {
	postMessage: (m, t) => port.postMessage(m, t ?? []),
	onmessage: null
};
port.on("message", (data) => scope.onmessage?.({ data }));
bootWorker({
	scope,
	manifestUrl: "manifest",
	fetchJson: async () => workerData.manifest,
	fetchBytes: async (url) => new Uint8Array(readFileSync(workerData.wheels[url.split("/").pop()])),
	loadPyodide: async () => await loadPyodide({
		indexURL: workerData.indexURL,
		stdout: () => {},
		stderr: () => {}
	}),
	installWheels: async (py, files) => {
		const raw = py;
		for (const f of files) raw.unpackArchive(f.bytes, "wheel");
		const site = raw.runPython("import site; site.getsitepackages()[0]");
		raw.FS.writeFile(`${site}/toy_app.py`, readFileSync(workerData.toy, "utf8"));
	}
}).catch(() => {});
export {};
