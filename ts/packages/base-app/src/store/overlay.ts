/**
 * Optimistic overlays: a pure transform of the authoritative view applied
 * while a mutation is in flight (a participant label dropped into another
 * group, a field dragged between lists).
 *
 * The overlay is dropped when the call settles: on success the mutation has
 * already folded the authoritative view into the cache by then; on failure
 * the original view simply shows again (the caller reports the error).
 */

import { derived, get, writable, type Readable } from "svelte/store";

export interface Overlay<T> {
  /** The base value with all active transforms applied. */
  view: Readable<T | null>;
  /** True while at least one optimistic transform is active. */
  active: Readable<boolean>;
  /**
   * Apply `optimistic` immediately, await `action`, then drop the transform.
   * Rethrows `action`'s failure after rolling back.
   */
  run<R>(optimistic: (base: T) => T, action: () => Promise<R>): Promise<R>;
}

export function createOverlay<T>(base: Readable<T | null>): Overlay<T> {
  let nextId = 0;
  const ops = writable<Array<{ id: number; fn: (b: T) => T }>>([]);
  const view: Readable<T | null> = derived([base, ops], ([b, list]): T | null => {
    if (b === null) return null;
    return list.reduce<T>((acc, op) => op.fn(acc), b);
  });
  return {
    view,
    active: derived(ops, (l) => l.length > 0),
    async run(optimistic, action) {
      const id = nextId++;
      ops.update((l) => [...l, { id, fn: optimistic }]);
      try {
        return await action();
      } finally {
        ops.set(get(ops).filter((o) => o.id !== id));
      }
    },
  };
}
