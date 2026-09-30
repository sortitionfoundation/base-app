import { readonly, writable, type Readable } from "svelte/store";
import { RpcError } from "./errors";
import {
  PROTOCOL_VERSION,
  isRpcEvent,
  isRpcNotice,
  isRpcResponse,
  type ApiMap,
  type BootInfo,
  type BootPhase,
  type RpcErrorPayload,
  type RpcProgress,
  type RpcRequest,
} from "./protocol";
import { collectTransfers, type Transport, type TransportFactory } from "./transport";

export type ClientState = "booting" | "ready" | "busy" | "restarting" | "dead";
export interface BootState {
  phase: BootPhase | null;
  fraction: number | null;
}

export interface CallOpts {
  onProgress?: (p: RpcProgress) => void;
  /** Aborting an in-flight call terminates the worker (see `cancel`). */
  signal?: AbortSignal;
  /** Buffers to transfer instead of copy; `Uint8Array`s in params are found automatically. */
  transfer?: Transferable[];
  /** Default 30 s; long runs pass `Infinity`. */
  timeoutMs?: number;
  /** Ask for progress/snapshot events (long calls only). */
  wantProgress?: boolean;
  /** File name to give the project when a cancel reloads it from the snapshot. */
  rehydrateFileName?: string | null;
}

/** Result of rehydrating after a cancel. */
export interface RehydrateSpec {
  bytes: Uint8Array;
  fileName?: string | null;
  dirty?: boolean;
}

export interface RpcClient<Api extends ApiMap> {
  call<M extends keyof Api & string>(
    method: M,
    params: Api[M]["params"],
    opts?: CallOpts,
  ): Promise<Api[M]["result"]>;
  readonly ready: Promise<BootInfo>;
  readonly state: Readable<ClientState>;
  readonly boot: Readable<BootState>;
  /** Fires after every restart has finished rehydrating (stores refetch). */
  readonly restarts: Readable<number>;
  /** Set when the project could not be reloaded after a restart (else null). */
  readonly rehydrateError: Readable<RpcError | null>;
  /** Terminate and boot a fresh worker, optionally reloading a project. */
  restart(rehydrate?: RehydrateSpec): Promise<BootInfo>;
  /** Number of in-flight calls. */
  readonly inFlight: Readable<number>;
  dispose(): void;
}

export interface ClientOptions {
  createTransport: TransportFactory;
  defaultTimeoutMs?: number;
  /** Method that reloads project bytes after a restart. */
  openMethod?: string;
}

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  onProgress?: (p: RpcProgress) => void;
  timer?: ReturnType<typeof setTimeout>;
  snapshot?: Uint8Array;
  fileName?: string | null;
  /** Aborted before the snapshot arrived: terminate as soon as it does. */
  cancelWanted?: boolean;
  long: boolean;
  cleanup: () => void;
}

/** How long a cancel waits for the pre-run snapshot before terminating anyway. */
export const SNAPSHOT_GRACE_MS = 5_000;

const unavailable = (message: string): RpcError =>
  new RpcError({ kind: "unavailable", message });

export function createRpcClient<Api extends ApiMap>(
  options: ClientOptions,
): RpcClient<Api> {
  const defaultTimeout = options.defaultTimeoutMs ?? 30_000;
  const openMethod = options.openMethod ?? "project.open";

  const state = writable<ClientState>("booting");
  const boot = writable<BootState>({ phase: null, fraction: null });
  const restarts = writable(0);
  const inFlight = writable(0);
  const rehydrateError = writable<RpcError | null>(null);

  let transport: Transport;
  let generation = 0;
  let counter = 0;
  let disposed = false;
  const pending = new Map<string, Pending>();
  let readyDeferred = deferred<BootInfo>();
  // A rejected `ready` nobody awaits must not surface as unhandled.
  readyDeferred.promise.catch(() => {});
  let isReady = false;
  /** Calls made before ready (or while rehydrating); flushed in order. */
  let queued: Array<() => void> = [];
  /** Project to reload before any queued call runs. */
  let pendingRehydrate: RehydrateSpec | null = null;
  let rehydrating: Promise<void> | null = null;

  function flushQueue(): void {
    const q = queued;
    queued = [];
    for (const run of q) run();
  }

  function setBusy(): void {
    if (!isReady) return;
    const longRunning = [...pending.values()].some((p) => p.long);
    state.set(longRunning ? "busy" : "ready");
    inFlight.set(pending.size);
  }

  function failAll(error: RpcError): void {
    const all = [...pending.values()];
    pending.clear();
    for (const p of all) {
      p.cleanup();
      p.reject(error);
    }
    inFlight.set(0);
  }

  function start(): void {
    const myGen = ++generation;
    isReady = false;
    readyDeferred = deferred<BootInfo>();
    readyDeferred.promise.catch(() => {});
    boot.set({ phase: null, fraction: null });
    transport = options.createTransport();
    transport.onMessage((msg) => {
      if (myGen === generation) onMessage(msg);
    });
    transport.onError((message) => {
      if (myGen !== generation) return;
      fatal({ kind: "internal", message: "The calculation engine stopped.", detail: message });
    });
  }

  function fatal(payload: RpcErrorPayload): void {
    isReady = false;
    state.set("dead");
    const err = new RpcError(payload);
    readyDeferred.reject(err);
    failAll(err);
    // Calls still waiting on boot find the client dead and reject.
    const q = queued;
    queued = [];
    for (const run of q) run();
  }

  function onMessage(msg: unknown): void {
    if (isRpcNotice(msg)) {
      if (msg.kind === "boot") {
        boot.set({ phase: msg.data.phase, fraction: msg.data.fraction });
      } else if (msg.kind === "ready") {
        isReady = true;
        boot.set({ phase: null, fraction: 1 });
        state.set("ready");
        readyDeferred.resolve(msg.data);
        const spec = pendingRehydrate;
        pendingRehydrate = null;
        if (spec) {
          // Queued calls must see the reloaded project: hold them back.
          rehydrating = rehydrate(spec).finally(() => {
            rehydrating = null;
            flushQueue();
          });
        } else flushQueue();
      } else {
        fatal(msg.data);
      }
      return;
    }
    if (isRpcEvent(msg)) {
      const p = pending.get(msg.id);
      if (!p) return;
      if (msg.kind === "progress") p.onProgress?.(msg.data);
      else if (msg.kind === "snapshot") {
        p.snapshot = msg.data.bytes;
        if (p.cancelWanted) void cancel(msg.id);
      }
      return;
    }
    if (isRpcResponse(msg)) {
      if (msg.id === null) {
        // Envelope-level failure with no correlation: nothing to settle.
        return;
      }
      const p = pending.get(msg.id);
      if (!p) return; // timed out / cancelled earlier
      pending.delete(msg.id);
      p.cleanup();
      setBusy();
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new RpcError(msg.error));
    }
  }

  function rehydrate(spec: RehydrateSpec): Promise<void> {
    rehydrateError.set(null);
    return call(
      openMethod,
      { bytes: spec.bytes, file_name: spec.fileName ?? null, dirty: spec.dirty ?? false },
      { timeoutMs: 60_000 },
      true,
    ).then(
      () => undefined,
      (ex) => {
        rehydrateError.set(ex instanceof RpcError ? ex : unavailable(String(ex)));
        throw ex;
      },
    );
  }

  function call(
    method: string,
    params: unknown,
    opts: CallOpts = {},
    bypassGate = false,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new RpcError({ kind: "cancelled", message: "Cancelled." }));
        return;
      }
      const run = (): void => {
        if (disposed || state_now() === "dead") {
          reject(unavailable("The calculation engine is not available."));
          return;
        }
        if (opts.signal?.aborted) {
          reject(new RpcError({ kind: "cancelled", message: "Cancelled." }));
          return;
        }
        const id = `c${++counter}`;
        const wantProgress = opts.wantProgress ?? false;
        const timeoutMs = opts.timeoutMs ?? defaultTimeout;
        const entry: Pending = {
          method,
          resolve,
          reject,
          onProgress: opts.onProgress,
          fileName: opts.rehydrateFileName,
          long: wantProgress || timeoutMs === Infinity,
          cleanup: () => {
            if (entry.timer !== undefined) clearTimeout(entry.timer);
            opts.signal?.removeEventListener("abort", onAbort);
          },
        };
        const onAbort = (): void => {
          if (!pending.has(id)) return;
          // A long call announces its pre-run snapshot first thing. Terminating
          // before it arrives would lose the project, so wait for it (but not
          // forever: a call that never sends one is cancelled regardless).
          if (entry.long && !entry.snapshot) {
            entry.cancelWanted = true;
            setTimeout(() => {
              if (pending.has(id)) void cancel(id);
            }, SNAPSHOT_GRACE_MS);
            return;
          }
          void cancel(id);
        };
        opts.signal?.addEventListener("abort", onAbort);
        if (Number.isFinite(timeoutMs)) {
          entry.timer = setTimeout(() => {
            if (!pending.delete(id)) return;
            entry.cleanup();
            setBusy();
            reject(
              unavailable(
                `The operation "${method}" took too long and its result was discarded.`,
              ),
            );
          }, timeoutMs);
        }
        pending.set(id, entry);
        setBusy();
        const req: RpcRequest = {
          v: PROTOCOL_VERSION,
          t: "req",
          id,
          method,
          params: params ?? {},
          ...(wantProgress && { wantProgress: true }),
        };
        transport.post(req, opts.transfer ?? collectTransfers(params));
      };
      if (isReady && (bypassGate || rehydrating === null)) run();
      else if (state_now() === "dead") {
        reject(unavailable("The calculation engine is not available."));
      } else queued.push(run);
    });
  }

  let currentState: ClientState = "booting";
  state.subscribe((s) => (currentState = s));
  const state_now = (): ClientState => currentState;

  /** Cancel by terminating the worker; rehydrate from the call's snapshot. */
  async function cancel(id: string): Promise<void> {
    const p = pending.get(id);
    if (!p) return;
    const snapshot = p.snapshot;
    pending.delete(id);
    p.cleanup();
    p.reject(new RpcError({ kind: "cancelled", message: "Cancelled." }));
    // Everything else in flight dies with the worker; calls made from now
    // on queue until the fresh worker is up.
    isReady = false;
    failAll(unavailable("The operation was interrupted by a cancel."));
    state.set("restarting");
    transport.terminate();
    if (snapshot) {
      await restartInternal({ bytes: snapshot, dirty: true, fileName: p.fileName }).catch(() => {});
    } else {
      await restartInternal().catch(() => {});
    }
  }

  async function restartInternal(spec?: RehydrateSpec): Promise<BootInfo> {
    transport.terminate();
    isReady = false;
    state.set("restarting");
    pendingRehydrate = spec ?? null;
    start();
    const info = await readyDeferred.promise;
    // `rehydrating` was started by the ready notice, before this resumed.
    try {
      await rehydrating;
    } finally {
      restarts.update((n) => n + 1);
    }
    return info;
  }

  start();

  return {
    call: call as RpcClient<Api>["call"],
    get ready() {
      return readyDeferred.promise;
    },
    state: readonly(state),
    boot: readonly(boot),
    restarts: readonly(restarts),
    rehydrateError: readonly(rehydrateError),
    inFlight: readonly(inFlight),
    restart: restartInternal,
    dispose() {
      disposed = true;
      transport.terminate();
      failAll(unavailable("The calculation engine was shut down."));
      state.set("dead");
    },
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
} {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
