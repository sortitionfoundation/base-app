/**
 * Pointer-event drag and drop between lists. HTML5 DnD is awkward for
 * "drop at index" semantics (no pointer capture, ghost images, flaky on
 * touch), so this is hand-rolled: a coordinator that knows every
 * registered list, tracks one drag at a time and reports the drop position.
 * The DOM component (`DragList.svelte`) only wires events into it.
 */

export interface DragItem {
  id: string;
  label: string;
}

export interface DropMove {
  itemId: string;
  fromList: string;
  toList: string;
  /** Index in the target list *after* the item has been removed from its source. */
  toIndex: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Index in `[0, rects.length]` at which a pointer at (`x`,`y`) would insert. */
export function insertionIndex(
  rects: Rect[],
  x: number,
  y: number,
  orientation: "vertical" | "horizontal" = "vertical",
): number {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]!;
    const mid = orientation === "vertical" ? (r.top + r.bottom) / 2 : (r.left + r.right) / 2;
    const p = orientation === "vertical" ? y : x;
    if (p < mid) return i;
  }
  return rects.length;
}

export const inRect = (r: Rect, x: number, y: number): boolean =>
  x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

/**
 * Convert "insert before original index `slot`" into the final index after
 * removing the dragged item from the same list (the Qt app deleted first and
 * inserted at the stale index, shifting the target; compute it after removal).
 */
export function indexAfterRemoval(slot: number, fromIndex: number, sameList: boolean): number {
  return sameList && slot > fromIndex ? slot - 1 : slot;
}

export interface ListHandle {
  id: string;
  /** Lists only accept drags from the same group (e.g. "fields"). */
  group: string;
  orientation: "vertical" | "horizontal";
  containerRect(): Rect | null;
  itemRects(): Rect[];
  items(): DragItem[];
  /** Whether this list accepts drops (a read-only list can still be a source). */
  accepts?(item: DragItem, fromList: string): boolean;
}

export interface DragState {
  itemId: string;
  fromList: string;
  fromIndex: number;
  /** Pointer position. */
  x: number;
  y: number;
  overList: string | null;
  /** Insertion slot among the *original* items of `overList`. */
  slot: number | null;
}

export type DragListener = (state: DragState | null) => void;

/** Pixels the pointer must travel before a press becomes a drag. */
export const DRAG_THRESHOLD = 4;

export class DragCoordinator {
  private readonly lists = new Map<string, ListHandle>();
  private state: DragState | null = null;
  private readonly listeners = new Set<DragListener>();

  register(list: ListHandle): () => void {
    this.lists.set(list.id, list);
    return () => this.lists.delete(list.id);
  }

  subscribe(fn: DragListener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  get dragging(): DragState | null {
    return this.state;
  }

  start(fromList: string, itemId: string, x: number, y: number): boolean {
    const list = this.lists.get(fromList);
    const idx = list?.items().findIndex((i) => i.id === itemId) ?? -1;
    if (!list || idx < 0) return false;
    this.state = { itemId, fromList, fromIndex: idx, x, y, overList: null, slot: null };
    this.hit(x, y);
    this.emit();
    return true;
  }

  move(x: number, y: number): void {
    if (!this.state) return;
    this.hit(x, y);
    this.emit();
  }

  /** Finish; returns the move to apply, or null if dropped nowhere valid. */
  end(): DropMove | null {
    const s = this.state;
    this.state = null;
    this.emit();
    if (!s || s.overList === null || s.slot === null) return null;
    const toIndex = indexAfterRemoval(s.slot, s.fromIndex, s.overList === s.fromList);
    if (s.overList === s.fromList && toIndex === s.fromIndex) return null; // no-op drop
    return { itemId: s.itemId, fromList: s.fromList, toList: s.overList, toIndex };
  }

  cancel(): void {
    this.state = null;
    this.emit();
  }

  private hit(x: number, y: number): void {
    const s = this.state!;
    s.x = x;
    s.y = y;
    s.overList = null;
    s.slot = null;
    const source = this.lists.get(s.fromList)!;
    const item = source.items()[s.fromIndex]!;
    for (const list of this.lists.values()) {
      if (list.group !== source.group) continue;
      const box = list.containerRect();
      if (!box || !inRect(box, x, y)) continue;
      if (list.accepts && !list.accepts(item, s.fromList)) continue;
      s.overList = list.id;
      s.slot = insertionIndex(list.itemRects(), x, y, list.orientation);
      return;
    }
  }

  private emit(): void {
    const snapshot = this.state && { ...this.state };
    for (const l of this.listeners) l(snapshot);
  }
}
