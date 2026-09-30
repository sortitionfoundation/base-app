import type { RpcErrorKind, RpcErrorPayload } from "./protocol";

export interface FieldError {
  field: string;
  message: string;
}

/** An RPC failure, as a typed JS error. */
export class RpcError extends Error {
  readonly kind: RpcErrorKind;
  readonly pytype?: string;
  readonly detail?: string;
  readonly traceback?: string;
  readonly data?: Record<string, unknown>;

  constructor(payload: RpcErrorPayload) {
    super(payload.message);
    this.name = "RpcError";
    this.kind = payload.kind;
    this.pytype = payload.pytype;
    this.detail = payload.detail;
    this.traceback = payload.traceback;
    this.data = payload.data;
  }

  static from(payload: RpcErrorPayload): RpcError {
    return new RpcError(payload);
  }

  /** Expected conditions render verbatim; everything else gets "Details". */
  get isExpected(): boolean {
    return this.kind !== "internal" && this.kind !== "unavailable";
  }

  /** Whether the UI should offer a traceback disclosure. */
  get hasDetails(): boolean {
    return !this.isExpected && Boolean(this.traceback ?? this.detail);
  }

  /** Field-level problems of a `validation` error (else empty). */
  get fieldErrors(): FieldError[] {
    const errors = this.data?.errors;
    if (this.kind !== "validation" || !Array.isArray(errors)) return [];
    return errors.filter(
      (e): e is FieldError =>
        typeof e === "object" &&
        e !== null &&
        typeof (e as FieldError).field === "string" &&
        typeof (e as FieldError).message === "string",
    );
  }

  toPayload(): RpcErrorPayload {
    return {
      kind: this.kind,
      message: this.message,
      ...(this.pytype !== undefined && { pytype: this.pytype }),
      ...(this.detail !== undefined && { detail: this.detail }),
      ...(this.traceback !== undefined && { traceback: this.traceback }),
      ...(this.data !== undefined && { data: this.data }),
    };
  }
}
