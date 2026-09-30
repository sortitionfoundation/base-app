/**
 * The seam between the RPC client and a Worker. The client only sees this
 * interface, so tests drive it with an in-memory fake and the browser uses
 * `WorkerTransport`.
 */

export interface Transport {
  post(message: unknown, transfer?: Transferable[]): void;
  /** Register the (single) handler for worker -> page messages. */
  onMessage(handler: (message: unknown) => void): void;
  /** Register the handler for uncaught worker errors (script failed, OOM). */
  onError(handler: (message: string) => void): void;
  terminate(): void;
}

export type TransportFactory = () => Transport;

/** `Transport` over a real `Worker`. */
export class WorkerTransport implements Transport {
  constructor(private readonly worker: Worker) {}

  post(message: unknown, transfer: Transferable[] = []): void {
    this.worker.postMessage(message, transfer);
  }

  onMessage(handler: (message: unknown) => void): void {
    this.worker.onmessage = (ev: MessageEvent) => handler(ev.data);
  }

  onError(handler: (message: string) => void): void {
    this.worker.onerror = (ev: ErrorEvent) => {
      ev.preventDefault();
      handler(ev.message || "The worker failed to start.");
    };
    this.worker.onmessageerror = () =>
      handler("A message from the worker could not be read.");
  }

  terminate(): void {
    this.worker.terminate();
  }
}

/** Collect `Uint8Array` buffers in `value` (any depth) for transfer. */
export function collectTransfers(value: unknown): Transferable[] {
  const found = new Set<ArrayBuffer>();
  const seen = new Set<unknown>();
  const walk = (v: unknown): void => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (ArrayBuffer.isView(v)) {
      if (v.buffer instanceof ArrayBuffer) found.add(v.buffer);
      return;
    }
    if (v instanceof ArrayBuffer) {
      found.add(v);
      return;
    }
    for (const child of Array.isArray(v) ? v : Object.values(v)) walk(child);
  };
  walk(value);
  return [...found];
}
