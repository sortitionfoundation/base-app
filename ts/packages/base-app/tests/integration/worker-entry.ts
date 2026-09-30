/** Runs `bootWorker` for real, inside a Node worker thread, with real Pyodide. */
import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { loadPyodide } from "pyodide";
import { bootWorker, type PyodideLike, type WorkerScope } from "../../src/worker/bootstrap";

const port = parentPort!;
const scope: WorkerScope = {
  postMessage: (m, t) => port.postMessage(m, (t ?? []) as never[]),
  onmessage: null,
};
port.on("message", (data) => scope.onmessage?.({ data }));

void bootWorker({
  scope,
  manifestUrl: "manifest",
  fetchJson: async () => workerData.manifest,
  fetchBytes: async (url) => new Uint8Array(readFileSync(workerData.wheels[url.split("/").pop()!])),
  loadPyodide: async () => (await loadPyodide({ indexURL: workerData.indexURL, stdout: () => {}, stderr: () => {} })) as unknown as PyodideLike,
  // Offline stand-in for micropip (which would download from a CDN): unpack
  // the wheel and drop the toy module next to it.
  installWheels: async (py, files) => {
    const raw = py as unknown as {
      unpackArchive(b: Uint8Array, fmt: string): void;
      FS: { writeFile(p: string, d: string): void };
      runPython(c: string): unknown;
    };
    for (const f of files) raw.unpackArchive(f.bytes, "wheel");
    const site = raw.runPython("import site; site.getsitepackages()[0]") as string;
    raw.FS.writeFile(`${site}/toy_app.py`, readFileSync(workerData.toy, "utf8"));
  },
}).catch(() => {});
