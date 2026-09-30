/**
 * Imperative dialogs and toasts. The app does `await dialogs.confirm(...)`;
 * `AppShell` renders whatever is queued.
 */
import { readonly, writable, type Readable } from "svelte/store";
import { RpcError } from "../rpc/errors";

export interface ConfirmButton {
  id: string;
  label: string;
  variant?: "primary" | "danger" | "default";
}

export interface ConfirmRequest {
  kind: "confirm";
  title: string;
  message: string;
  buttons: ConfirmButton[];
  /** Resolved when Escape is pressed / the backdrop is clicked. */
  cancelId: string;
  resolve: (id: string) => void;
}

export interface ErrorRequest {
  kind: "error";
  error: RpcError;
  title: string;
  resolve: () => void;
}

export type DialogRequest = ConfirmRequest | ErrorRequest;

export interface Toast {
  id: number;
  kind: "info" | "error";
  message: string;
}

export type UnsavedChoice = "save" | "discard" | "cancel";

export class Dialogs {
  private readonly queue = writable<DialogRequest[]>([]);
  private readonly toastStore = writable<Toast[]>([]);
  private nextToast = 1;

  /** The dialog on screen now (the queue's head). */
  get current(): Readable<DialogRequest | null> {
    const { subscribe } = this.queue;
    return {
      subscribe: (run, inv) => subscribe((q) => run(q[0] ?? null), inv),
    };
  }

  get toasts(): Readable<Toast[]> {
    return readonly(this.toastStore);
  }

  confirm(opts: Omit<ConfirmRequest, "kind" | "resolve">): Promise<string> {
    return new Promise((resolve) => {
      this.enqueue({ kind: "confirm", ...opts, resolve });
    });
  }

  /** The "unsaved changes" prompt, now with a Save option. */
  confirmUnsaved(what: string, actionLabel = "Discard"): Promise<UnsavedChoice> {
    return this.confirm({
      title: "Unsaved changes",
      message: `${what} has unsaved changes. Do you want to save them first?`,
      buttons: [
        { id: "save", label: "Save", variant: "primary" },
        { id: "discard", label: actionLabel, variant: "danger" },
        { id: "cancel", label: "Cancel" },
      ],
      cancelId: "cancel",
    }) as Promise<UnsavedChoice>;
  }

  /** Show an RPC (or any) error. Expected errors render verbatim. */
  error(ex: unknown, title = "Something went wrong"): Promise<void> {
    const error =
      ex instanceof RpcError
        ? ex
        : new RpcError({
            kind: "internal",
            message: "An unexpected error occurred.",
            detail: ex instanceof Error ? ex.message : String(ex),
            traceback: ex instanceof Error ? ex.stack : undefined,
          });
    return new Promise((resolve) => {
      this.enqueue({ kind: "error", error, title, resolve });
    });
  }

  toast(message: string, kind: Toast["kind"] = "info", ms = 5000): void {
    const id = this.nextToast++;
    this.toastStore.update((t) => [...t, { id, kind, message }]);
    if (ms > 0) setTimeout(() => this.dismissToast(id), ms);
  }

  dismissToast(id: number): void {
    this.toastStore.update((t) => t.filter((x) => x.id !== id));
  }

  /** Called by the host component when the user answers. */
  settle(req: DialogRequest, answer?: string): void {
    this.queue.update((q) => q.filter((r) => r !== req));
    if (req.kind === "confirm") req.resolve(answer ?? req.cancelId);
    else req.resolve();
  }

  private enqueue(req: DialogRequest): void {
    this.queue.update((q) => [...q, req]);
  }
}
