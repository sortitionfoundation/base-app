import { describe, expect, it } from "vitest";
import { get } from "svelte/store";
import { ProgressTracker, easedFill, formatElapsed, MAX_EASED } from "../src/ui/progress";
import { Busy } from "../src/store/busy";
import {
  actionForKey,
  displayShortcut,
  flattenActions,
  isEnabled,
  matchShortcut,
  menuHasEnabled,
  type MenuSpec,
} from "../src/ui/menu";
import { blocksFor, colWindow, columnOffsets, rowWindow } from "../src/ui/virtual";
import { DragCoordinator, indexAfterRemoval, insertionIndex, type ListHandle, type Rect } from "../src/ui/dnd";
import { PagedSource } from "../src/store/paged";
import { tick } from "./helpers";

describe("progress", () => {
  it("eases asymptotically and never reaches the boundary", () => {
    expect(easedFill(0, 4000)).toBe(0);
    expect(easedFill(4000, 4000)).toBeCloseTo(0.632, 2);
    expect(easedFill(1e9, 4000)).toBe(MAX_EASED);
    expect(easedFill(2000, 4000)).toBeLessThan(easedFill(3000, 4000));
  });

  it("shows segments, calibrates tau from the previous segment, and snaps on the next event", () => {
    let t = 0;
    const tr = new ProgressTracker({ now: () => t, stepLabel: "Round", stepActivity: "optimising…" });
    expect(tr.view().caption).toBe("Starting…");
    tr.update({ phase: "round", step: 1, steps: 3, fraction: 1 / 3 });
    t = 2000;
    let v = tr.view();
    expect(v).toMatchObject({ segments: 3, completed: 0, caption: "Round 1 of 3 — optimising…" });
    expect(v.fill).toBeCloseTo(easedFill(2000, 4000));
    t = 10_000;
    tr.update({ phase: "round", step: 2, steps: 3, fraction: 2 / 3 });
    v = tr.view();
    expect(v.completed).toBe(1);
    expect(v.fill).toBe(0);
    t = 15_000; // 5 s in; tau is now the previous segment's 10 s
    expect(tr.view().fill).toBeCloseTo(easedFill(5000, 10_000));
    expect(formatElapsed(tr.view().elapsedMs)).toBe("0:15");
  });

  it("uses the raw fraction when steps are unknown (Legacy) and phase captions otherwise", () => {
    const tr = new ProgressTracker({ phaseCaptions: { scoring: "Scoring results…" } });
    tr.update({ phase: "round", step: null, steps: null, fraction: 0.4 });
    expect(tr.view()).toMatchObject({ segments: null, fill: 0.4 });
    tr.update({ phase: "scoring", step: null, steps: null, fraction: null });
    expect(tr.view()).toMatchObject({ fill: null, caption: "Scoring results…" });
    tr.update({ phase: "storing", step: null, steps: null, fraction: null });
    expect(tr.view().caption).toBe("Storing…");
  });
});

describe("Busy", () => {
  it("tracks one operation, progress and cancel", async () => {
    const busy = new Busy();
    let aborted = false;
    const p = busy.run(
      "Generating",
      async (h) => {
        h.signal.addEventListener("abort", () => (aborted = true));
        h.progress({ phase: "round", step: 1, steps: 3, fraction: 0.3 });
        expect(get(busy.current)).toMatchObject({ title: "Generating", progress: { step: 1 } });
        get(busy.current)!.cancel!();
        return 7;
      },
      { cancellable: true },
    );
    expect(await p).toBe(7);
    expect(aborted).toBe(true);
    expect(get(busy.current)).toBeNull();
  });

  it("clears on failure and ignores a stale handle", async () => {
    const busy = new Busy();
    await expect(busy.run("a", async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(get(busy.current)).toBeNull();
    const old = busy.start("one");
    const fresh = busy.start("two");
    old.end();
    expect(get(busy.current)?.title).toBe("two");
    busy.setBackground(true);
    expect(get(busy.current)?.background).toBe(true);
    fresh.end();
  });
});

describe("menus", () => {
  const noop = () => {};
  const menus: MenuSpec[] = [
    { id: "project", label: "Project", items: [
      { type: "action", id: "new", label: "New", shortcut: "Ctrl+N", whenClosed: true, onSelect: noop },
      { type: "action", id: "save", label: "Save", shortcut: "Ctrl+S", onSelect: noop },
      { type: "action", id: "saveas", label: "Save As", shortcut: "Ctrl+Shift+S", onSelect: noop },
      { type: "separator" },
      { type: "submenu", id: "ex", label: "Load example", items: [
        { type: "action", id: "d", label: "Default", onSelect: noop },
      ] },
    ] },
    { id: "help", label: "Help", items: [{ type: "action", id: "about", label: "About", whenClosed: true, onSelect: noop }] },
  ];
  const key = (k: string, mods: Partial<KeyboardEvent> = {}) => new KeyboardEvent("keydown", { key: k, ...mods });

  it("disables project actions while closed, everything while busy", () => {
    const [newA, saveA] = flattenActions(menus);
    expect(isEnabled(newA!, { open: false, busy: false })).toBe(true);
    expect(isEnabled(saveA!, { open: false, busy: false })).toBe(false);
    expect(isEnabled(saveA!, { open: true, busy: false })).toBe(true);
    expect(isEnabled(newA!, { open: true, busy: true })).toBe(false);
    expect(menuHasEnabled(menus[0]!, { open: false, busy: false })).toBe(true);
    expect(menuHasEnabled({ items: [saveA!] }, { open: false, busy: false })).toBe(false);
  });

  it("matches shortcuts with Ctrl or Cmd and exact modifiers", () => {
    expect(matchShortcut(key("s", { ctrlKey: true }), "Ctrl+S")).toBe(true);
    expect(matchShortcut(key("s", { metaKey: true }), "Ctrl+S")).toBe(true);
    expect(matchShortcut(key("S", { ctrlKey: true, shiftKey: true }), "Ctrl+Shift+S")).toBe(true);
    expect(matchShortcut(key("s", { ctrlKey: true, shiftKey: true }), "Ctrl+S")).toBe(false);
    expect(matchShortcut(key("s"), "Ctrl+S")).toBe(false);
  });

  it("only triggers enabled actions", () => {
    expect(actionForKey(menus, key("s", { ctrlKey: true }), { open: false, busy: false })).toBeNull();
    expect(actionForKey(menus, key("s", { ctrlKey: true }), { open: true, busy: false })?.id).toBe("save");
    expect(actionForKey(menus, key("S", { ctrlKey: true, shiftKey: true }), { open: true, busy: false })?.id).toBe("saveas");
    expect(displayShortcut("Ctrl+Shift+S", true)).toBe("⌘⇧S");
    expect(displayShortcut("Ctrl+Shift+S", false)).toBe("Ctrl+Shift+S");
  });
});

describe("virtual windowing", () => {
  it("computes the visible row window with overscan and clamps", () => {
    expect(rowWindow(0, 100, 20, 1000, 2)).toEqual({ first: 0, end: 7 });
    expect(rowWindow(2000, 100, 20, 1000, 2)).toEqual({ first: 98, end: 107 });
    expect(rowWindow(1e9, 100, 20, 1000, 2).end).toBe(1000);
    expect(rowWindow(0, 100, 20, 0)).toEqual({ first: 0, end: 0 });
  });

  it("finds visible columns by offset", () => {
    const off = columnOffsets([100, 100, 100, 100]);
    expect(off).toEqual([0, 100, 200, 300, 400]);
    expect(colWindow(0, 150, off, 0)).toEqual({ first: 0, end: 2 });
    expect(colWindow(250, 100, off, 0)).toEqual({ first: 2, end: 4 });
    expect(colWindow(0, 10_000, off, 1)).toEqual({ first: 0, end: 4 });
  });

  it("blocks needed, with prefetch of one on each side", () => {
    expect(blocksFor(0, 30, 200, 10_000)).toEqual([0, 1]);
    expect(blocksFor(450, 500, 200, 10_000)).toEqual([1, 2, 3]);
    expect(blocksFor(9990, 10_000, 200, 10_000)).toEqual([48, 49]);
    expect(blocksFor(0, 0, 200, 10_000)).toEqual([]);
  });
});

describe("drag and drop", () => {
  const rect = (top: number): Rect => ({ left: 0, right: 100, top, bottom: top + 20 });
  const list = (id: string, n: number, left: number, group = "g", accepts?: ListHandle["accepts"]): ListHandle => {
    const items = Array.from({ length: n }, (_, i) => ({ id: `${id}${i}`, label: `${id}${i}` }));
    const shift = (r: Rect): Rect => ({ ...r, left: r.left + left, right: r.right + left });
    return {
      id,
      group,
      orientation: "vertical",
      containerRect: () => shift({ left: 0, right: 100, top: 0, bottom: 200 }),
      itemRects: () => items.map((_, i) => shift(rect(i * 20))),
      items: () => items,
      accepts,
    };
  };

  it("insertion index is by midpoint", () => {
    const rs = [rect(0), rect(20), rect(40)];
    expect(insertionIndex(rs, 5, 5)).toBe(0);
    expect(insertionIndex(rs, 5, 15)).toBe(1);
    expect(insertionIndex(rs, 5, 29)).toBe(1);
    expect(insertionIndex(rs, 5, 31)).toBe(2);
    expect(insertionIndex(rs, 5, 100)).toBe(3);
    expect(insertionIndex([], 5, 5)).toBe(0);
  });

  it("same-list moves compute the target AFTER removal (the Qt bug)", () => {
    expect(indexAfterRemoval(3, 0, true)).toBe(2);
    expect(indexAfterRemoval(0, 2, true)).toBe(0);
    expect(indexAfterRemoval(3, 0, false)).toBe(3);
  });

  it("moves between lists", () => {
    const dc = new DragCoordinator();
    dc.register(list("a", 3, 0));
    dc.register(list("b", 2, 200));
    expect(dc.start("a", "a0", 5, 5)).toBe(true);
    dc.move(210, 25); // over b, between its items
    expect(dc.dragging).toMatchObject({ overList: "b", slot: 1 });
    expect(dc.end()).toEqual({ itemId: "a0", fromList: "a", toList: "b", toIndex: 1 });
    expect(dc.dragging).toBeNull();
  });

  it("reorders inside a list and treats dropping in place as nothing", () => {
    const dc = new DragCoordinator();
    dc.register(list("a", 4, 0));
    dc.start("a", "a0", 5, 5);
    dc.move(5, 50); // slot 3 (before a3) -> final index 2
    expect(dc.end()).toEqual({ itemId: "a0", fromList: "a", toList: "a", toIndex: 2 });
    dc.start("a", "a1", 5, 25);
    dc.move(5, 24);
    expect(dc.end()).toBeNull();
  });

  it("ignores lists of other groups, rejecting lists, and drops outside", () => {
    const dc = new DragCoordinator();
    dc.register(list("a", 2, 0, "fields"));
    dc.register(list("b", 2, 200, "other"));
    dc.register(list("c", 2, 400, "fields", () => false));
    dc.start("a", "a0", 5, 5);
    dc.move(210, 5);
    expect(dc.dragging!.overList).toBeNull();
    dc.move(410, 5);
    expect(dc.dragging!.overList).toBeNull();
    dc.move(900, 900);
    expect(dc.end()).toBeNull();
  });

  it("cancel clears; unknown items do not start", () => {
    const dc = new DragCoordinator();
    const off = dc.register(list("a", 2, 0));
    expect(dc.start("a", "nope", 0, 0)).toBe(false);
    dc.start("a", "a0", 0, 0);
    dc.cancel();
    expect(dc.dragging).toBeNull();
    off();
    expect(dc.start("a", "a0", 0, 0)).toBe(false);
  });

  it("notifies subscribers", () => {
    const dc = new DragCoordinator();
    dc.register(list("a", 2, 0));
    const seen: Array<string | null> = [];
    dc.subscribe((s) => seen.push(s ? s.itemId : null));
    dc.start("a", "a1", 0, 0);
    dc.end();
    expect(seen).toEqual([null, "a1", null]);
  });
});

describe("PagedSource", () => {
  const make = (nRows: number, nCols: number) => {
    const requests: Array<[number, number, number, number | undefined]> = [];
    const src = new PagedSource(async (row0, rows, col0, cols) => {
      requests.push([row0, rows, col0, cols]);
      const n = Math.min(rows, nRows - row0);
      const width = cols === undefined ? nCols : Math.min(cols, nCols - col0);
      return {
        dataToken: "t",
        row0,
        rowLabels: Array.from({ length: n }, (_, i) => String(row0 + i + 1)),
        cols: Array.from({ length: width }, (_, i) => col0 + i),
        cells: Array.from({ length: width }, (_, c) => Array.from({ length: n }, (_, r) => `${row0 + r}:${col0 + c}`)),
      };
    });
    src.setMeta({
      nRows,
      columns: Array.from({ length: nCols }, (_, i) => ({ id: i, title: `c${i}` })),
      dataToken: "t",
    });
    return { src, requests };
  };

  it("loads visible blocks plus a prefetch block and exposes cells", async () => {
    const { src, requests } = make(10_000, 40);
    expect(src.cell(0, 0)).toBeUndefined();
    src.ensure(0, 30, 0, 10);
    await tick(5);
    expect(requests.map((r) => r[0])).toEqual([0, 200]);
    expect(src.cell(5, 3)).toBe("5:3");
    expect(src.cell(250, 39)).toBe("250:39");
    expect(src.rowLabel(5)).toBe("6");
    src.ensure(0, 30, 0, 10); // already cached
    await tick(5);
    expect(requests).toHaveLength(2);
  });

  it("chunks columns of wide tables", async () => {
    const { src, requests } = make(300, 130);
    src.ensure(0, 10, 0, 5);
    await tick(5);
    expect(requests.every((r) => r[3] === 60)).toBe(true);
    expect(requests.every((r) => r[2] === 0)).toBe(true);
    expect(src.cell(1, 59)).toBe("1:59");
    expect(src.cell(1, 60)).toBeUndefined();
    src.ensure(0, 10, 65, 70);
    await tick(5);
    expect(src.cell(1, 65)).toBe("1:65");
    src.ensure(0, 10, 125, 130);
    await tick(5);
    expect(src.cell(1, 129)).toBe("1:129");
  });

  it("a new dataToken drops the cache", async () => {
    const { src } = make(100, 3);
    src.ensure(0, 10, 0, 3);
    await tick(5);
    expect(src.loaded()).toBeGreaterThan(0);
    src.setMeta({ nRows: 100, columns: src.columns, dataToken: "t2" });
    expect(src.loaded()).toBe(0);
  });
});
