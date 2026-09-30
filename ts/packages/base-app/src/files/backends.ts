import type {
  FileBackend,
  FileFilter,
  OpenRequest,
  OpenedFile,
  SaveRequest,
  SavedFile,
} from "./types";

const accept = (filters: FileFilter[]): string[] => filters.flatMap((f) => f.extensions);

/** `File` -> bytes. */
export async function readFile(file: File): Promise<OpenedFile> {
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
}

/** Trigger a download of `bytes`. Works everywhere; the user picks the folder. */
export function downloadBytes(name: string, bytes: Uint8Array, mime: string): void {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Plain `<input type=file>` + anchor download: the universal fallback. */
export class BrowserBackend implements FileBackend {
  readonly kind = "browser" as const;

  open(req: OpenRequest): Promise<OpenedFile | null> {
    return new Promise((resolve, reject) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = accept(req.filters).join(",");
      input.style.display = "none";
      let settled = false;
      const done = (v: OpenedFile | null): void => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve(v);
      };
      input.addEventListener("change", () => {
        const f = input.files?.[0];
        if (!f) return done(null);
        readFile(f).then(done, (e) => {
          settled = true;
          input.remove();
          reject(e);
        });
      });
      input.addEventListener("cancel", () => done(null));
      document.body.appendChild(input);
      input.click();
    });
  }

  async save(req: SaveRequest): Promise<SavedFile | null> {
    downloadBytes(req.name, req.bytes, req.mime);
    return { name: req.name, target: null };
  }
}

interface FsaWindow {
  showOpenFilePicker(o: unknown): Promise<FileSystemFileHandle[]>;
  showSaveFilePicker(o: unknown): Promise<FileSystemFileHandle>;
}

const isAbort = (e: unknown): boolean => (e as { name?: string } | null)?.name === "AbortError";

const pickerTypes = (filters: FileFilter[]) =>
  filters.map((f) => ({
    description: f.description,
    accept: { [f.mime ?? "application/octet-stream"]: f.extensions },
  }));

/** File System Access API: remembers the folder per `id`, saves in place. */
export class FsaBackend implements FileBackend {
  readonly kind = "fsa" as const;

  constructor(private readonly win: FsaWindow = window as unknown as FsaWindow) {}

  static supported(): boolean {
    return typeof window !== "undefined" && "showSaveFilePicker" in window && window.self === window.top;
  }

  async open(req: OpenRequest): Promise<OpenedFile | null> {
    try {
      const [handle] = await this.win.showOpenFilePicker({
        id: req.id,
        types: pickerTypes(req.filters),
        excludeAcceptAllOption: false,
      });
      if (!handle) return null;
      return readFile(await handle.getFile());
    } catch (e) {
      if (isAbort(e)) return null;
      throw e;
    }
  }

  async save(req: SaveRequest): Promise<SavedFile | null> {
    try {
      let handle: FileSystemFileHandle;
      if (!req.saveAs && req.target?.kind === "fsa") handle = req.target.handle;
      else {
        handle = await this.win.showSaveFilePicker({
          id: req.id,
          suggestedName: req.name,
          types: req.filters ? pickerTypes(req.filters) : undefined,
        });
      }
      const w = await handle.createWritable();
      await w.write(req.bytes as BufferSource);
      await w.close();
      return { name: handle.name, target: { kind: "fsa", handle } };
    } catch (e) {
      if (isAbort(e)) return null;
      throw e;
    }
  }
}

/** The surface the Electron preload exposes (see `electron/preload.d.ts`). */
export interface SfElectronApi {
  openFile(req: { filters: FileFilter[]; id?: string; path?: string }): Promise<
    { name: string; bytes: Uint8Array; path: string } | null
  >;
  saveFile(req: {
    name: string;
    bytes: Uint8Array;
    filters?: FileFilter[];
    id?: string;
    path?: string;
  }): Promise<{ name: string; path: string } | null>;
}

export class ElectronBackend implements FileBackend {
  readonly kind = "electron" as const;

  constructor(private readonly api: SfElectronApi) {}

  async open(req: OpenRequest): Promise<OpenedFile | null> {
    const r = await this.api.openFile({ filters: req.filters, id: req.id });
    return r && { name: r.name, bytes: r.bytes, ref: r.path };
  }

  async openRef(ref: string): Promise<OpenedFile | null> {
    const r = await this.api.openFile({ filters: [], path: ref });
    return r && { name: r.name, bytes: r.bytes, ref: r.path };
  }

  async save(req: SaveRequest): Promise<SavedFile | null> {
    const path = !req.saveAs && req.target?.kind === "path" ? req.target.path : undefined;
    const r = await this.api.saveFile({
      name: req.name,
      bytes: req.bytes,
      filters: req.filters,
      id: req.id,
      path,
    });
    return r && { name: r.name, target: { kind: "path", path: r.path } };
  }
}

/** Pick the best backend for this environment. */
export function detectBackend(): FileBackend {
  const sf = (globalThis as { sfElectron?: SfElectronApi }).sfElectron;
  if (sf) return new ElectronBackend(sf);
  if (FsaBackend.supported()) return new FsaBackend();
  return new BrowserBackend();
}
