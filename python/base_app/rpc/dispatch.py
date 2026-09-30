"""Synchronous envelope-in / envelope-out dispatch.

The worker is single-threaded and every handler is CPU-bound, so dispatch is
a plain function: no asyncio. Errors never escape; they become ``res``
envelopes with ``ok: false``.
"""

import time
import traceback
from collections.abc import Callable
from typing import Any

from base_app.errors import AppError, ConflictError, ValidationError
from base_app.rpc.marshal import marshal
from base_app.rpc.params import coerce
from base_app.rpc.progress import ProgressSink
from base_app.rpc.registry import Registry

PROTOCOL_VERSION = 1

Emit = Callable[[dict[str, Any]], None]


def _noop(_event: dict[str, Any]) -> None:
    return None


def error_envelope(
    rid: Any,
    kind: str,
    message: str,
    *,
    pytype: str | None = None,
    detail: str | None = None,
    traceback: str | None = None,
    data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build a failed ``res`` envelope (optional fields omitted if None)."""
    error: dict[str, Any] = {"kind": kind, "message": message}
    for name, value in (
        ("pytype", pytype),
        ("detail", detail),
        ("traceback", traceback),
        ("data", data),
    ):
        if value is not None:
            error[name] = value
    return {
        "v": PROTOCOL_VERSION,
        "t": "res",
        "id": rid,
        "ok": False,
        "error": error,
    }


def with_mutation_envelope(
    ctx: Any, result: Any, invalidates: tuple[str, ...]
) -> dict[str, Any]:
    """Wrap a mutating handler's result so one round trip refreshes views.

    ``views`` holds the declared views rebuilt inline; ``invalidated`` lists
    keys the client has to refetch itself (windows, never-fetched or no longer
    resolvable views).
    """
    views, invalidated = ctx.views.build_invalidated(ctx, invalidates)
    return {
        "rev": ctx.rev,
        "dirty": ctx.dirty,
        "result": result,
        "views": views,
        "invalidated": invalidated,
    }


def _check_envelope(envelope: Any) -> None:
    problems = []
    if not isinstance(envelope, dict):
        problems.append(("<envelope>", "expected an object"))
    else:
        if envelope.get("v") != PROTOCOL_VERSION:
            problems.append(("v", f"expected {PROTOCOL_VERSION}"))
        if envelope.get("t") != "req":
            problems.append(("t", "expected 'req'"))
        if not isinstance(envelope.get("id"), str):
            problems.append(("id", "expected a string"))
        if not isinstance(envelope.get("method"), str):
            problems.append(("method", "expected a string"))
    if problems:
        raise ValidationError(
            "Malformed request envelope.",
            {"errors": [{"field": f, "message": m} for f, m in problems]},
        )


def dispatch(
    registry: Registry,
    ctx: Any,
    envelope: Any,
    emit: Emit = _noop,
) -> dict[str, Any]:
    """Run one request envelope and return its response envelope."""
    rid = envelope.get("id") if isinstance(envelope, dict) else None
    t0 = time.perf_counter()
    try:
        _check_envelope(envelope)
        spec = registry.get(envelope["method"])
        params = coerce(spec.params_cls, envelope.get("params") or {})

        if spec.checks_rev:
            seen = getattr(params, "rev", None)
            if seen is not None and seen != ctx.rev:
                raise ConflictError(
                    "The data changed since it was last shown. "
                    "Please try again.",
                    {"expected_rev": seen, "current_rev": ctx.rev},
                )

        if spec.progress:
            sink = ProgressSink(
                rid, emit, enabled=bool(envelope.get("wantProgress"))
            )
            result = spec.handler(ctx, params, sink)
        else:
            result = spec.handler(ctx, params)

        if spec.mutating:
            ctx.bump()
            if spec.dirties:
                ctx.mark_dirty()
            result = with_mutation_envelope(ctx, result, spec.invalidates)

        clean = marshal(result).value
        return {
            "v": PROTOCOL_VERSION,
            "t": "res",
            "id": rid,
            "ok": True,
            "result": clean,
            "ms": (time.perf_counter() - t0) * 1000,
        }
    except AppError as ex:
        return error_envelope(
            rid,
            ex.kind,
            str(ex),
            pytype=type(ex).__name__,
            data=ex.data,
        )
    except Exception as ex:
        return error_envelope(
            rid,
            "internal",
            "An unexpected error occurred.",
            pytype=type(ex).__name__,
            detail=str(ex),
            traceback=traceback.format_exc(),
        )
