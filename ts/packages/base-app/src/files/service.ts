import { writable, type Readable } from "svelte/store";
import { detectBackend } from "./backends";
import type {
  FileBackend,
  OpenRequest,
  OpenedFile,
  SaveRequest,
  SaveTarget,
  SavedFile,
} from "./types";
import { RecentFiles, type RecentEntry } from "./recent";

/**
 * What the app calls. It never learns which backend is underneath, and the
 * service remembers where each document went, so "Save" can write in place.
 */
export class FileService {
  private readonly recent: RecentFiles;
  private target: SaveTarget | null = null;
  private readonly recentStore = writable<RecentEntry[]>([]);

  constructor(
    readonly backend: FileBackend = detectBackend(),
    recent: RecentFiles = new RecentFiles(),
  ) {
    this.recent = recent;
    this.recentStore.set(recent.list());
  }

  get recentFiles(): Readable<RecentEntry[]> {
    return { subscribe: this.recentStore.subscribe };
  }

  /** Whether "Open recent" can really reopen entries (vs. only list them). */
  get canReopen(): boolean {
    return typeof this.backend.openRef === "function";
  }

  async open(req: OpenRequest, remember = false): Promise<OpenedFile | null> {
    const f = await this.backend.open(req);
    if (f) this.afterOpen(f, remember);
    return f;
  }

  async reopen(ref: string): Promise<OpenedFile | null> {
    if (!this.backend.openRef) return null;
    const f = await this.backend.openRef(ref);
    if (f) this.afterOpen(f, true);
    else this.forget(ref);
    return f;
  }

  async save(req: SaveRequest, remember = false): Promise<SavedFile | null> {
    const saved = await this.backend.save({ ...req, target: req.target ?? this.target });
    if (saved) {
      this.target = saved.target;
      if (remember) this.noteRecent(saved.name, saved.target?.kind === "path" ? saved.target.path : undefined);
    }
    return saved;
  }

  /** Forget the destination (a different document is now current). */
  resetTarget(): void {
    this.target = null;
  }

  clearRecent(): void {
    this.recent.clear();
    this.recentStore.set([]);
  }

  private afterOpen(f: OpenedFile, remember: boolean): void {
    this.target = f.ref ? { kind: "path", path: f.ref } : null;
    if (remember) this.noteRecent(f.name, f.ref);
  }

  private noteRecent(name: string, ref?: string): void {
    this.recent.add({ name, ref });
    this.recentStore.set(this.recent.list());
  }

  private forget(ref: string): void {
    this.recent.remove(ref);
    this.recentStore.set(this.recent.list());
  }
}
