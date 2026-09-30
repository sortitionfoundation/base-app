"""The one object the JS worker grabs at boot.

::

    handler = make_handler(registry, ctx)      # PyProxy held by the worker
    response = handler(request_js, post_js)    # synchronous

``post_js(message)`` is supplied by the JS side; it is responsible for
collecting ``Uint8Array`` payloads into the transfer list. Progress events are
posted *while the handler runs* -- ``postMessage`` just enqueues on the main
thread's event loop, so blocking Python does not block delivery.
"""

from collections.abc import Callable
from typing import Any

from base_app.rpc.dispatch import dispatch, error_envelope
from base_app.rpc.marshal import marshal
from base_app.rpc.registry import Registry


def _identity(value: Any) -> Any:
    return value


def denull(value: Any, null: Any) -> Any:
    """Replace the JS-``null`` sentinel by ``None``, recursively.

    Pyodide's ``to_py`` maps JS ``undefined`` to ``None`` but ``null`` to
    ``pyodide.ffi.jsnull``, which no `coerce` rule accepts: a TypeScript
    caller sending ``{file_name: null}`` would fail validation.
    """
    if value is null:
        return None
    if isinstance(value, dict):
        return {k: denull(v, null) for k, v in value.items()}
    if isinstance(value, list):
        return [denull(v, null) for v in value]
    return value


def make_handler(
    registry: Registry,
    ctx: Any,
    *,
    to_py: Callable[[Any], Any] | None = None,
    to_js: Callable[[Any], Any] | None = None,
) -> Callable[[Any, Callable[[Any], None]], Any]:
    """Build ``handle(request_js, post_js) -> response_js``.

    `to_py` / `to_js` default to the Pyodide conversions when running in
    Pyodide and to identity under CPython (tests).
    """
    if to_py is None or to_js is None:
        try:
            from base_app.rpc.marshal import to_js_value

            import js  # type: ignore[import-not-found]  # noqa: F401

            from pyodide.ffi import jsnull  # type: ignore[import-not-found]

            to_py = to_py or (lambda v: denull(v.to_py(), jsnull))
            to_js = to_js or to_js_value
        except ImportError:
            to_py = to_py or _identity
            to_js = to_js or _identity

    def handle(request_js: Any, post_js: Callable[[Any], None]) -> Any:
        envelope = to_py(request_js)

        def emit(event: dict[str, Any]) -> None:
            post_js(to_js(marshal(event).value))

        response = dispatch(registry, ctx, envelope, emit)
        try:
            return to_js(marshal(response).value)
        except Exception as ex:  # a handler result that cannot be cloned
            return to_js(
                error_envelope(
                    response.get("id"),
                    "internal",
                    "The result could not be sent to the page.",
                    pytype=type(ex).__name__,
                    detail=str(ex),
                )
            )

    return handle
