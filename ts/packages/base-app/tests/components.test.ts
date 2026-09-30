import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { writable } from "svelte/store";
import DragList from "../src/ui/DragList.svelte";
import VirtualGrid from "../src/ui/VirtualGrid.svelte";
import ShellHarness from "./ShellHarness.svelte";
import ErrorDialog from "../src/ui/ErrorDialog.svelte";
import ConfirmDialog from "../src/ui/ConfirmDialog.svelte";
import { Busy } from "../src/store/busy";
import { Dialogs } from "../src/store/dialogs";
import { PagedSource } from "../src/store/paged";
import { DragCoordinator, type DropMove } from "../src/ui/dnd";
import { RpcError } from "../src/rpc/errors";
import type { AppStatus } from "../src/store/status";
import type { MenuSpec } from "../src/ui/menu";
import { tick } from "./helpers";


const status = (over: Partial<AppStatus> = {}): AppStatus => ({
  key: "app.status", rev: 1, status: "open", dirty: false, file_name: "a.gspr",
  app_id: "t", app_version: "1", schema_version: 2, ...over,
});

function shell(over: Record<string, unknown> = {}) {
  const onNew = vi.fn();
  const onSave = vi.fn();
  const menus: MenuSpec[] = [
    { id: "project", label: "Project", items: [
      { type: "action", id: "new", label: "New", shortcut: "Ctrl+N", whenClosed: true, onSelect: onNew },
      { type: "action", id: "save", label: "Save", shortcut: "Ctrl+S", onSelect: onSave },
    ] },
  ];
  const busy = new Busy();
  const dialogs = new Dialogs();
  const props = {
    appName: "TestApp",
    menus,
    tabs: [{ id: "one", label: "One" }, { id: "two", label: "Two" }],
    activeTab: "one",
    status: status(),
    clientState: "ready" as const,
    boot: { phase: null, fraction: 1 },
    busy,
    dialogs,
    ...over,
  };
  const r = render(ShellHarness, { props: props as never });
  return { ...r, onNew, onSave, busy, dialogs };
}

describe("AppShell", () => {
  it("shows boot progress and the welcome text while the engine loads", () => {
    shell({ clientState: "booting", status: null, boot: { phase: "packages", fraction: 0.25 } });
    expect(screen.getByText("Loading data libraries…")).toBeTruthy();
    expect(screen.getByText("welcome-text")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
  });

  it("shows a fatal panel when the engine is dead", () => {
    shell({ clientState: "dead", status: null });
    expect(screen.getByRole("alert").textContent).toContain("could not start");
  });

  it("shows the welcome view with no project, and tabs when open", async () => {
    const { unmount } = shell({ status: status({ status: "closed", file_name: null }) });
    expect(screen.getByText("welcome-text")).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
    unmount();
    shell();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByText("content:one")).toBeTruthy();
    await fireEvent.click(screen.getByRole("tab", { name: "Two" }));
    expect(screen.getByText("content:two")).toBeTruthy();
  });

  it("keeps nested submenus open together", async () => {
    const onPick = vi.fn();
    const menus: MenuSpec[] = [
      { id: "data", label: "Data", items: [
        { type: "submenu", id: "ex", label: "Load example", items: [
          { type: "action", id: "d", label: "Default", onSelect: vi.fn() },
          { type: "submenu", id: "syn", label: "Synthetic", items: [
            { type: "action", id: "n20", label: "20 participants", onSelect: onPick },
          ] },
        ] },
      ] },
    ];
    shell({ menus });
    await fireEvent.click(screen.getByRole("menuitem", { name: "Data" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: /Load example/ }));
    await fireEvent.click(screen.getByRole("menuitem", { name: /Synthetic/ }));
    // The outer submenu is still open while the inner one is.
    expect(screen.getByRole("menuitem", { name: "Default" })).toBeTruthy();
    await fireEvent.click(screen.getByRole("menuitem", { name: "20 participants" }));
    expect(onPick).toHaveBeenCalledOnce();
    // Everything closed after the pick.
    expect(screen.queryByRole("menuitem", { name: "Default" })).toBeNull();
  });

  it("sets the document title from the project state", async () => {
    shell({ status: status({ dirty: true }) });
    await waitFor(() => expect(document.title).toBe("a.gspr* — TestApp"));
  });

  it("runs shortcuts, respecting project state", async () => {
    const closed = shell({ status: status({ status: "closed", file_name: null }) });
    await fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    await fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(closed.onNew).toHaveBeenCalledOnce();
    expect(closed.onSave).not.toHaveBeenCalled();
    closed.unmount();
    const open = shell();
    await fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(open.onSave).toHaveBeenCalledOnce();
  });

  it("opens a menu and activates an item by click", async () => {
    const { onSave } = shell();
    await fireEvent.click(screen.getByRole("menuitem", { name: "Project" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: /Save/ }));
    expect(onSave).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("disables actions while busy and shows the overlay with a working Cancel", async () => {
    const { busy, onSave } = shell();
    const h = busy.start("Generating groups", { cancellable: true });
    h.progress({ phase: "round", step: 2, steps: 3, fraction: 2 / 3 });
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Generating groups" })).toBeTruthy());
    await fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText(/Step 2 of 3/)).toBeTruthy());
    const abort = vi.fn();
    h.signal.addEventListener("abort", abort);
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(abort).toHaveBeenCalled();
    h.end();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("answers an imperative confirm, with the Esc default", async () => {
    const { dialogs } = shell();
    const p = dialogs.confirmUnsaved("This project");
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Unsaved changes" })).toBeTruthy());
    await fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await p).toBe("save");
    const p2 = dialogs.confirmUnsaved("This project");
    await waitFor(() => screen.getByRole("dialog"));
    await fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(await p2).toBe("cancel");
  });

  it("shows toasts and dismisses them", async () => {
    const { dialogs } = shell();
    dialogs.toast("Move failed", "error", 0);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Move failed"));
    await fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("dialogs", () => {
  it("expected errors render verbatim with no details", () => {
    const request = { kind: "error" as const, title: "Oops", resolve() {}, error: new RpcError({ kind: "user", message: "File is empty." }) };
    render(ErrorDialog, { props: { request, ondismiss() {} } });
    expect(screen.getByText("File is empty.")).toBeTruthy();
    expect(screen.queryByText("Details")).toBeNull();
  });

  it("internal errors get a Details disclosure; validation errors list fields", () => {
    const internal = new RpcError({ kind: "internal", message: "An unexpected error occurred.", traceback: "Traceback…", pytype: "KeyError" });
    const r = render(ErrorDialog, { props: { request: { kind: "error", title: "x", resolve() {}, error: internal }, ondismiss() {} } });
    expect(screen.getByText("Details")).toBeTruthy();
    expect(screen.getByText(/Traceback…/)).toBeTruthy();
    r.unmount();
    const v = new RpcError({ kind: "validation", message: "Bad input.", data: { errors: [{ field: "group_size", message: "must be >= 2" }] } });
    render(ErrorDialog, { props: { request: { kind: "error", title: "x", resolve() {}, error: v }, ondismiss() {} } });
    expect(screen.getByText("group_size")).toBeTruthy();
  });

  it("confirm renders its buttons", async () => {
    const onanswer = vi.fn();
    render(ConfirmDialog, {
      props: {
        request: { kind: "confirm", title: "T", message: "M", cancelId: "no", resolve() {}, buttons: [{ id: "yes", label: "Yes", variant: "primary" }, { id: "no", label: "No" }] },
        onanswer,
      },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(onanswer).toHaveBeenCalledWith("yes");
  });
});

describe("VirtualGrid", () => {
  it("renders the visible window from a paged source and fills in as blocks arrive", async () => {
    const src = new PagedSource(async (row0, rows, col0) => {
      const n = Math.min(rows, 10_000 - row0);
      return {
        dataToken: "t", row0,
        rowLabels: Array.from({ length: n }, (_, i) => String(row0 + i + 1)),
        cols: [col0, col0 + 1],
        cells: [0, 1].map((c) => Array.from({ length: n }, (_, r) => `r${row0 + r}c${c}`)),
      };
    });
    src.setMeta({ nRows: 10_000, columns: [{ id: 0, title: "Name" }, { id: 1, title: "Age" }], dataToken: "t" });
    render(VirtualGrid, { props: { source: src } });
    expect(screen.getByRole("columnheader", { name: "Name" })).toBeTruthy();
    await waitFor(() => expect(screen.getByText("r0c0")).toBeTruthy());
    expect(screen.getByText("r5c1")).toBeTruthy();
    // far fewer DOM rows than data rows
    expect(document.querySelectorAll("[role=row]").length).toBeLessThan(60);
    expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("10001");
  });

  it("reports a column header right-click", async () => {
    const src = new PagedSource(async () => ({ dataToken: "t", row0: 0, rowLabels: [], cols: [0], cells: [[]] }));
    src.setMeta({ nRows: 0, columns: [{ id: 7, title: "Col" }], dataToken: "t" });
    const spy = vi.fn();
    render(VirtualGrid, { props: { source: src, oncolumncontextmenu: spy } });
    await fireEvent.contextMenu(screen.getByRole("columnheader", { name: "Col" }));
    expect(spy).toHaveBeenCalledWith(0, expect.anything());
  });
});

describe("DragList", () => {
  function rects(list: HTMLElement, left: number) {
    list.getBoundingClientRect = () => ({ left, right: left + 100, top: 0, bottom: 200, width: 100, height: 200, x: left, y: 0, toJSON() {} });
    [...list.querySelectorAll<HTMLElement>(":scope > .item")].forEach((el, i) => {
      el.getBoundingClientRect = () => ({ left, right: left + 100, top: i * 20, bottom: i * 20 + 20, width: 100, height: 20, x: left, y: i * 20, toJSON() {} });
    });
  }

  it("moves an item between two lists by pointer", async () => {
    const dc = new DragCoordinator();
    const moves: DropMove[] = [];
    const a = render(DragList, { props: { id: "a", group: "g", coordinator: dc, items: [{ id: "x", label: "Xray" }, { id: "y", label: "Yankee" }], onmove: (m: DropMove) => moves.push(m) } });
    const b = render(DragList, { props: { id: "b", group: "g", coordinator: dc, items: [{ id: "z", label: "Zulu" }], onmove: (m: DropMove) => moves.push(m) } });
    const listA = a.container.querySelector<HTMLElement>("[data-draglist=a]")!;
    const listB = b.container.querySelector<HTMLElement>("[data-draglist=b]")!;
    rects(listA, 0);
    rects(listB, 200);
    const xray = screen.getByText("Xray");
    await fireEvent.pointerDown(xray, { clientX: 5, clientY: 5, button: 0, pointerId: 1 });
    await fireEvent.pointerMove(xray, { clientX: 6, clientY: 6, pointerId: 1 }); // under the threshold
    expect(dc.dragging).toBeNull();
    await fireEvent.pointerMove(xray, { clientX: 150, clientY: 20, pointerId: 1 });
    expect(dc.dragging).not.toBeNull();
    await fireEvent.pointerMove(xray, { clientX: 210, clientY: 30, pointerId: 1 }); // below Zulu's midpoint
    await fireEvent.pointerUp(xray, { pointerId: 1 });
    expect(moves).toEqual([{ itemId: "x", fromList: "a", toList: "b", toIndex: 1 }]);
  });

  it("a press without movement is not a drag", async () => {
    const dc = new DragCoordinator();
    const onmove = vi.fn();
    render(DragList, { props: { id: "a", group: "g", coordinator: dc, items: [{ id: "x", label: "Xray" }], onmove } });
    const el = screen.getByText("Xray");
    await fireEvent.pointerDown(el, { clientX: 5, clientY: 5, button: 0, pointerId: 1 });
    await fireEvent.pointerUp(el, { pointerId: 1 });
    expect(onmove).not.toHaveBeenCalled();
  });

  it("reorders with Alt+Arrow and respects list bounds", async () => {
    const dc = new DragCoordinator();
    const onmove = vi.fn();
    render(DragList, { props: { id: "a", group: "g", coordinator: dc, items: [{ id: "x", label: "Xray" }, { id: "y", label: "Yankee" }], onmove } });
    await fireEvent.keyDown(screen.getByText("Xray"), { key: "ArrowDown", altKey: true });
    expect(onmove).toHaveBeenCalledWith({ itemId: "x", fromList: "a", toList: "a", toIndex: 1 });
    onmove.mockClear();
    await fireEvent.keyDown(screen.getByText("Xray"), { key: "ArrowUp", altKey: true });
    expect(onmove).not.toHaveBeenCalled();
    await fireEvent.keyDown(screen.getByText("Xray"), { key: "ArrowDown" });
    expect(onmove).not.toHaveBeenCalled();
  });

  it("disabled lists do not start drags", async () => {
    const dc = new DragCoordinator();
    render(DragList, { props: { id: "a", group: "g", coordinator: dc, disabled: true, items: [{ id: "x", label: "Xray" }], onmove() {} } });
    const el = screen.getByText("Xray");
    await fireEvent.pointerDown(el, { clientX: 0, clientY: 0, button: 0, pointerId: 1 });
    await fireEvent.pointerMove(el, { clientX: 50, clientY: 50, pointerId: 1 });
    expect(dc.dragging).toBeNull();
    void tick; void writable;
  });
});
