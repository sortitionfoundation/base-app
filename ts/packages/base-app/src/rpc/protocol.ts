/**
 * The RPC wire protocol between the main thread and the Pyodide worker.
 *
 * Hand-rolled envelopes over structured clone (never `JSON.stringify` on the
 * hot path). The Python side is `base_app.rpc.dispatch`; the committed
 * `protocol/examples.json` is validated against these types by both sides.
 */

export const PROTOCOL_VERSION = 1 as const;

/** Client-scoped, monotonic: "c173". */
export type RpcId = string;

export interface RpcRequest<P = unknown> {
  v: 1;
  t: "req";
  id: RpcId;
  method: string;
  params: P;
  /** Ask the worker to emit `progress` / `snapshot` events for this call. */
  wantProgress?: boolean;
}

export type RpcErrorKind =
  | "user"
  | "validation"
  | "not_found"
  | "conflict"
  | "cancelled"
  | "internal"
  | "unavailable";

export interface RpcErrorPayload {
  kind: RpcErrorKind;
  /** Safe to display verbatim (for `internal`: a generic sentence). */
  message: string;
  pytype?: string;
  detail?: string;
  /** Shown only behind a "Details" disclosure. */
  traceback?: string;
  /** `validation` => `{ errors: { field, message }[] }`. */
  data?: Record<string, unknown>;
}

export type RpcResponse<R = unknown> =
  | { v: 1; t: "res"; id: RpcId; ok: true; result: R; ms: number }
  | { v: 1; t: "res"; id: RpcId | null; ok: false; error: RpcErrorPayload };

export interface RpcProgress {
  /** "round" | "preparing" | "scoring" | ... */
  phase: string;
  step: number | null;
  /** `null` => total truly unknown. */
  steps: number | null;
  /** groupselect's raw [0, 1] fraction, may be `null`. */
  fraction: number | null;
  detail?: string;
}

/** Sent once, before a long run: project-file bytes to rehydrate on cancel. */
export interface RpcSnapshot {
  bytes: Uint8Array;
}

export interface RpcLog {
  message: string;
}

/** 0..n events, always delivered before the matching `res`. */
export type RpcEvent =
  | { v: 1; t: "evt"; id: RpcId; kind: "progress"; data: RpcProgress }
  | { v: 1; t: "evt"; id: RpcId; kind: "snapshot"; data: RpcSnapshot }
  | { v: 1; t: "evt"; id: RpcId; kind: "log"; data: RpcLog };

export type BootPhase = "runtime" | "packages" | "app" | "warmup";

export interface BootInfo {
  appVersion: string;
  pyodideVersion: string;
  packages: Record<string, string>;
  capabilities: { sharedArrayBuffer: boolean; fileSystemAccess: boolean };
}

/** Unsolicited worker messages (no correlation id). */
export type RpcNotice =
  | {
      v: 1;
      t: "note";
      kind: "boot";
      data: { phase: BootPhase; fraction: number | null };
    }
  | { v: 1; t: "note"; kind: "ready"; data: BootInfo }
  | { v: 1; t: "note"; kind: "fatal"; data: RpcErrorPayload };

export type WorkerMessage = RpcResponse | RpcEvent | RpcNotice;

// ---------------------------------------------------------------------------
// Mutations and views
// ---------------------------------------------------------------------------

/**
 * What every `mutating` method returns. One round trip refreshes the UI:
 * `views` holds the declared views rebuilt inline, `invalidated` the keys
 * the client must refetch itself (windows, never-fetched, or no longer
 * resolvable views).
 */
export interface Mutation<R = unknown, V = Record<string, View>> {
  rev: number;
  dirty: boolean;
  result: R;
  views: V;
  invalidated: string[];
}

/** Every view model is stamped with its key and the rev it was built at. */
export interface View {
  key: string;
  rev: number;
}

export interface ViewRequest {
  key: string;
  params?: Record<string, unknown>;
  /** Result key; defaults to `key`. Needed to fetch one key twice. */
  ref?: string;
}

export type ViewResult<V extends View = View> =
  | { ok: true; view: V }
  | { ok: false; error: Pick<RpcErrorPayload, "kind" | "message" | "data"> };

export interface ViewsFetchResult {
  rev: number;
  views: Record<string, ViewResult>;
}

// ---------------------------------------------------------------------------
// API typing (the concrete `Api` lives in the app, not here)
// ---------------------------------------------------------------------------

export interface ApiEntry {
  params: unknown;
  result: unknown;
}
export type ApiMap = Record<string, ApiEntry>;

// ---------------------------------------------------------------------------
// Runtime guards
// ---------------------------------------------------------------------------

const ERROR_KINDS: ReadonlySet<string> = new Set<RpcErrorKind>([
  "user",
  "validation",
  "not_found",
  "conflict",
  "cancelled",
  "internal",
  "unavailable",
]);

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

export function isRpcErrorPayload(x: unknown): x is RpcErrorPayload {
  return (
    isObject(x) &&
    typeof x.kind === "string" &&
    ERROR_KINDS.has(x.kind) &&
    typeof x.message === "string"
  );
}

export function isRpcRequest(x: unknown): x is RpcRequest {
  return (
    isObject(x) &&
    x.v === PROTOCOL_VERSION &&
    x.t === "req" &&
    typeof x.id === "string" &&
    typeof x.method === "string"
  );
}

export function isRpcResponse(x: unknown): x is RpcResponse {
  if (!isObject(x) || x.v !== PROTOCOL_VERSION || x.t !== "res") return false;
  if (x.ok === true) {
    return typeof x.id === "string" && "result" in x && typeof x.ms === "number";
  }
  return (
    x.ok === false &&
    (typeof x.id === "string" || x.id === null) &&
    isRpcErrorPayload(x.error)
  );
}

export function isRpcEvent(x: unknown): x is RpcEvent {
  return (
    isObject(x) &&
    x.v === PROTOCOL_VERSION &&
    x.t === "evt" &&
    typeof x.id === "string" &&
    (x.kind === "progress" || x.kind === "snapshot" || x.kind === "log") &&
    isObject(x.data)
  );
}

export function isRpcNotice(x: unknown): x is RpcNotice {
  return (
    isObject(x) &&
    x.v === PROTOCOL_VERSION &&
    x.t === "note" &&
    (x.kind === "boot" || x.kind === "ready" || x.kind === "fatal") &&
    isObject(x.data)
  );
}

export function isMutation(x: unknown): x is Mutation {
  return (
    isObject(x) &&
    typeof x.rev === "number" &&
    typeof x.dirty === "boolean" &&
    "result" in x &&
    isObject(x.views) &&
    Array.isArray(x.invalidated)
  );
}
