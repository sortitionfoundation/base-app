export interface RecentEntry {
  name: string;
  /** Present when the backend can reopen it (Electron). */
  ref?: string;
  at: number;
}

const MAX = 10;

function safeStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Most-recently-used project files, persisted per app in localStorage. */
export class RecentFiles {
  constructor(
    private readonly storageKey = "sf.recent-files",
    private readonly storage: Storage | null = safeStorage(),
    private readonly now: () => number = Date.now,
  ) {}

  list(): RecentEntry[] {
    try {
      const raw = this.storage?.getItem(this.storageKey);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (e): e is RecentEntry => typeof e?.name === "string" && typeof e?.at === "number",
      );
    } catch {
      return [];
    }
  }

  add(entry: { name: string; ref?: string }): void {
    const key = (e: { name: string; ref?: string }): string => e.ref ?? e.name;
    const rest = this.list().filter((e) => key(e) !== key(entry));
    this.write([{ ...entry, at: this.now() }, ...rest].slice(0, MAX));
  }

  remove(ref: string): void {
    this.write(this.list().filter((e) => (e.ref ?? e.name) !== ref));
  }

  clear(): void {
    this.write([]);
  }

  private write(entries: RecentEntry[]): void {
    try {
      this.storage?.setItem(this.storageKey, JSON.stringify(entries));
    } catch {
      /* private mode / quota: recents are a convenience */
    }
  }
}
