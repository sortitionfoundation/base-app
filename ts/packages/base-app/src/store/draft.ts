/**
 * An in-flight edit of a remotely owned value (a slider being dragged).
 *
 * The local value is UI state: `input` commits debounced, `change` commits
 * immediately, and the remote value is only re-adopted while no local edit
 * is pending, so a refetch never yanks the thumb out from under the user.
 */

import { get, readonly, writable, type Readable } from "svelte/store";

export interface DraftOptions<T> {
  /** The authoritative value (from a view). */
  remote: Readable<T>;
  commit: (value: T) => unknown | Promise<unknown>;
  debounceMs?: number;
  equals?: (a: T, b: T) => boolean;
}

export interface Draft<T> {
  value: Readable<T>;
  /** True from the first `input` until its commit settles. */
  pending: Readable<boolean>;
  /** Continuous edits (dragging): committed after the debounce. */
  input(value: T): void;
  /** Final edit (pointer up / blur): committed now. */
  change(value: T): void;
  dispose(): void;
}

export function createDraft<T>(opts: DraftOptions<T>): Draft<T> {
  const equals = opts.equals ?? Object.is;
  const debounceMs = opts.debounceMs ?? 150;
  const value = writable<T>(get(opts.remote));
  const pending = writable(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = 0;
  let editing = false;

  const settled = (): void => {
    if (!editing && inFlight === 0) {
      pending.set(false);
      value.set(get(opts.remote));
    }
  };

  const unsub = opts.remote.subscribe((remote) => {
    if (!editing && inFlight === 0) value.set(remote);
  });

  const commit = async (v: T): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (equals(v, get(opts.remote))) {
      editing = false;
      settled();
      return;
    }
    inFlight++;
    try {
      await opts.commit(v);
    } finally {
      inFlight--;
      if (inFlight === 0 && timer === undefined) editing = false;
      settled();
    }
  };

  return {
    value: readonly(value),
    pending: readonly(pending),
    input(v) {
      editing = true;
      pending.set(true);
      value.set(v);
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => void commit(v), debounceMs);
    },
    change(v) {
      editing = true;
      pending.set(true);
      value.set(v);
      void commit(v);
    },
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      unsub();
    },
  };
}
