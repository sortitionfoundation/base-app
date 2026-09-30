import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { RecentFiles } from "../src/files/recent";
import { FileService } from "../src/files/service";
import { ElectronBackend, FsaBackend } from "../src/files/backends";
import { installUnloadGuard } from "../src/files/unload";
import type { FileBackend } from "../src/files/types";

class MemStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.get(k) ?? null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, v); }
}

describe("RecentFiles", () => {
  it("is MRU, de-duplicated and capped", () => {
    let t = 0;
    const r = new RecentFiles("k", new MemStorage(), () => ++t);
    for (let i = 0; i < 12; i++) r.add({ name: `f${i}.gspr` });
    r.add({ name: "f5.gspr" });
    const names = r.list().map((e) => e.name);
    expect(names).toHaveLength(10);
    expect(names[0]).toBe("f5.gspr");
    expect(names.filter((n) => n === "f5.gspr")).toHaveLength(1);
  });

  it("survives corrupt or unavailable storage", () => {
    const s = new MemStorage();
    s.setItem("k", "{not json");
    expect(new RecentFiles("k", s).list()).toEqual([]);
    expect(() => new RecentFiles("k", null).add({ name: "a" })).not.toThrow();
    const throwing = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } } as unknown as Storage;
    expect(new RecentFiles("k", throwing).list()).toEqual([]);
  });
});

describe("FileService", () => {
  const backend = (): FileBackend & { saves: any[] } => {
    const saves: any[] = [];
    return {
      kind: "electron",
      saves,
      open: async () => ({ name: "p.gspr", bytes: new Uint8Array(1), ref: "/x/p.gspr" }),
      openRef: async (ref) => (ref === "/gone" ? null : { name: "p.gspr", bytes: new Uint8Array(1), ref }),
      save: async (req) => {
        saves.push(req);
        return { name: req.name, target: { kind: "path", path: "/x/" + req.name } };
      },
    };
  };

  it("saves in place after an open, and prompts again on saveAs", async () => {
    const b = backend();
    const svc = new FileService(b, new RecentFiles("k", new MemStorage()));
    await svc.open({ filters: [] }, true);
    await svc.save({ name: "p.gspr", bytes: new Uint8Array(), mime: "x" });
    expect(b.saves[0].target).toEqual({ kind: "path", path: "/x/p.gspr" });
    svc.resetTarget();
    await svc.save({ name: "q.gspr", bytes: new Uint8Array(), mime: "x" });
    expect(b.saves[1].target).toBeNull();
  });

  it("tracks recents and drops one that can no longer be opened", async () => {
    const svc = new FileService(backend(), new RecentFiles("k", new MemStorage()));
    await svc.open({ filters: [] }, true);
    expect(get(svc.recentFiles).map((e) => e.ref)).toEqual(["/x/p.gspr"]);
    expect(svc.canReopen).toBe(true);
    await svc.reopen("/gone");
    expect(get(svc.recentFiles)).toHaveLength(1);
  });
});

describe("backends", () => {
  it("FSA: cancelling the picker is null, not an error", async () => {
    const abort = Object.assign(new Error("x"), { name: "AbortError" });
    const b = new FsaBackend({
      showOpenFilePicker: async () => { throw abort; },
      showSaveFilePicker: async () => { throw abort; },
    });
    expect(await b.open({ filters: [] })).toBeNull();
    expect(await b.save({ name: "a", bytes: new Uint8Array(), mime: "x" })).toBeNull();
  });

  it("FSA: saves through a retained handle without prompting", async () => {
    const writes: unknown[] = [];
    const handle = {
      name: "p.gspr",
      createWritable: async () => ({ write: async (d: unknown) => writes.push(d), close: async () => {} }),
    } as unknown as FileSystemFileHandle;
    const picker = vi.fn(async () => handle);
    const b = new FsaBackend({ showOpenFilePicker: async () => [], showSaveFilePicker: picker });
    const first = await b.save({ name: "p.gspr", bytes: new Uint8Array([1]), mime: "x" });
    await b.save({ name: "p.gspr", bytes: new Uint8Array([2]), mime: "x", target: first!.target });
    expect(picker).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(2);
    await b.save({ name: "p.gspr", bytes: new Uint8Array([3]), mime: "x", target: first!.target, saveAs: true });
    expect(picker).toHaveBeenCalledTimes(2);
  });

  it("Electron: maps paths to refs and targets", async () => {
    const api = {
      openFile: vi.fn(async (_r: unknown) => ({ name: "a", bytes: new Uint8Array(), path: "/p/a" })),
      saveFile: vi.fn(async (_r: any) => ({ name: "a", path: "/p/a" })),
    };
    const b = new ElectronBackend(api);
    expect((await b.open({ filters: [] }))!.ref).toBe("/p/a");
    await b.save({ name: "a", bytes: new Uint8Array(), mime: "x", target: { kind: "path", path: "/p/a" } });
    expect(api.saveFile.mock.calls[0]![0].path).toBe("/p/a");
    await b.save({ name: "a", bytes: new Uint8Array(), mime: "x", target: { kind: "path", path: "/p/a" }, saveAs: true });
    expect(api.saveFile.mock.calls[1]![0].path).toBeUndefined();
  });
});

describe("unload guard", () => {
  it("blocks unload only while dirty", () => {
    let dirty = false;
    const target = new EventTarget() as unknown as Window;
    const dispose = installUnloadGuard(() => dirty, target);
    const fire = () => {
      const ev = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
      target.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(fire()).toBe(false);
    dirty = true;
    expect(fire()).toBe(true);
    dispose();
    expect(fire()).toBe(false);
  });
});
