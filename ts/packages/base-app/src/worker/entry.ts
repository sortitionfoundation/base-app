/**
 * Worker entry point: `new Worker(new URL("@sf/base-app/worker", ...), { type: "module" })`.
 * Finds the manifest URL in, in order: the worker's
 * `name` (`new Worker(url, { name: "manifest:<url>" })`), a `?manifest=<url>` query on its own
 * URL, or `/manifest.json`. Pass it explicitly unless the app is served from the domain root.
 * (The `name` route exists because a dev server may reject extra query parameters on a worker
 * URL.) Relative URLs resolve against the worker's own URL.
 */
import { bootWorker, type PyodideLike, type WorkerScope } from "./bootstrap";

/** Prefix of a worker `name` that carries the manifest URL. */
const MANIFEST_NAME_PREFIX = "manifest:";

declare const self: WorkerScope & { location: { href: string }; name?: string } & typeof globalThis;

const params = new URL(self.location.href).searchParams;
const fromName = self.name?.startsWith(MANIFEST_NAME_PREFIX) ? self.name.slice(MANIFEST_NAME_PREFIX.length) : null;
const manifestUrl = new URL(fromName ?? params.get("manifest") ?? "/manifest.json", self.location.href).href;

void bootWorker({
  scope: Object.assign(self as unknown as WorkerScope, {
    hasFileSystemAccess: "showSaveFilePicker" in self,
  }),
  manifestUrl,
  // Revalidate: the manifest is the one file whose URL cannot change per build.
  fetchJson: async (url) => {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`Could not fetch ${url} (${res.status}).`);
    return res.json();
  },
  fetchBytes: async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not fetch ${url} (${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  },
  loadPyodide: async (indexURL) => {
    const base = indexURL.endsWith("/") ? indexURL : `${indexURL}/`;
    const mod = await import(/* @vite-ignore */ `${base}pyodide.mjs`);
    return (await mod.loadPyodide({ indexURL: base })) as PyodideLike;
  },
  sha256: async (data) => {
    if (!globalThis.crypto?.subtle) return null;
    const digest = await crypto.subtle.digest("SHA-256", data as BufferSource);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  },
}).catch(() => {
  /* already reported as a `fatal` notice */
});
