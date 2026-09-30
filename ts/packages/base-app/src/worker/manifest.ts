/**
 * The build artifact that pins what the worker loads. Hand-maintained /
 * generated at build time: no dependency resolution at runtime (no network,
 * deterministic, no `Requires-Python` surprises).
 */

export interface WheelEntry {
  name: string;
  version: string;
  /** Wheel filename (what micropip installs); must be a valid wheel filename. */
  file: string;
  /**
   * Where to fetch it, relative to `wheelsUrl`; defaults to `file`. A content-hashed
   * directory (`<sha12>/<file>`) makes the URL change whenever the bytes do, so a
   * long-cached copy can never be mistaken for the new build.
   */
  path?: string;
  /** Hex SHA-256 of the file; checked before install when available. */
  sha256: string;
}

export interface Manifest {
  appVersion: string;
  pyodideVersion: string;
  /**
   * Where the self-hosted Pyodide lives (`pyodide.mjs`, wasm, stdlib). Relative URLs
   * resolve against the manifest's own URL, so the bundle works under any base path.
   */
  indexURL: string;
  /** Where the wheels live; resolved like `indexURL`. */
  wheelsUrl: string;
  /** Pyodide-provided packages, e.g. numpy, pandas, openpyxl, micropip. */
  corePackages: string[];
  wheels: WheelEntry[];
  /** `"module:attr"` of the `Registry`. */
  entry: string;
  /** `"module:attr"` of a zero-arg context factory. */
  context: string;
  /** Optional `"module:attr"` of a zero-arg callable run once before `ready`. */
  warmup?: string;
}

/**
 * Resolve `url` against `base` (the manifest URL). Absolute URLs and root-relative
 * paths are returned unchanged; a relative `base` is joined textually, since there is
 * no origin to resolve it against.
 */
export function resolveUrl(url: string, base: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("/")) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(base)) return new URL(url, base).href;
  return base.slice(0, base.lastIndexOf("/") + 1) + url.replace(/^\.\//, "");
}

export function parseEntry(spec: string): { module: string; attr: string } {
  const i = spec.indexOf(":");
  if (i <= 0 || i === spec.length - 1) {
    throw new Error(`Bad entry point ${JSON.stringify(spec)}; expected "module:attr".`);
  }
  return { module: spec.slice(0, i), attr: spec.slice(i + 1) };
}

export function validateManifest(x: unknown): Manifest {
  const m = x as Partial<Manifest> | null;
  const bad = (why: string): never => {
    throw new Error(`Invalid manifest: ${why}`);
  };
  if (typeof m !== "object" || m === null) return bad("not an object");
  for (const k of ["appVersion", "pyodideVersion", "indexURL", "wheelsUrl", "entry", "context"] as const) {
    if (typeof m[k] !== "string") bad(`"${k}" must be a string`);
  }
  if (!Array.isArray(m.corePackages)) bad('"corePackages" must be an array');
  if (!Array.isArray(m.wheels)) bad('"wheels" must be an array');
  for (const w of m.wheels ?? []) {
    if (!w || typeof w.file !== "string" || !w.file.endsWith(".whl")) {
      bad(`wheel entry ${JSON.stringify(w)} needs a .whl "file"`);
    }
  }
  parseEntry(m.entry as string);
  parseEntry(m.context as string);
  if (m.warmup !== undefined) parseEntry(m.warmup);
  return m as Manifest;
}
