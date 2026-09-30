"""Make handler results structured-clone safe.

Handlers may return only ``dict`` (with ``str`` keys), ``list``, ``str``,
``int``, ``float``, ``bool``, ``None`` and `Bytes` (plus numpy scalars, which
are coerced). Anything else -- pandas objects, PyProxies, callables, sets,
non-string keys -- is a bug in the handler, and raises a `TypeError` naming
the offending path. This check runs on *every* dispatch, not just in
development: results are small, and a failure here is far cheaper than a
silent PyProxy leak in the browser.

`marshal()` is pure Python (testable under CPython). `to_js_value()` is the
thin Pyodide-only step that turns the clean result into JS objects.
"""

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class Bytes:
    """Binary payload; ends up as a transferred ``Uint8Array`` in JS."""

    data: bytes

    def __post_init__(self):
        """Normalise memoryview/bytearray to immutable bytes."""
        object.__setattr__(self, "data", bytes(self.data))


@dataclass
class Marshalled:
    """A clean value plus the binary payloads found inside it."""

    value: Any
    transfers: list[bytes]


def marshal(obj: Any) -> Marshalled:
    """Validate/coerce `obj`; collect `Bytes` payloads for transfer."""
    transfers: list[bytes] = []
    value = _walk(obj, "$", transfers)
    return Marshalled(value, transfers)


def _walk(obj: Any, path: str, transfers: list[bytes]) -> Any:
    # Exact types first: `np.float64` subclasses `float` but must be coerced.
    if obj is None or type(obj) in (bool, str, int, float):
        return obj
    if isinstance(obj, (Bytes, bytes, bytearray, memoryview)):
        data = obj.data if isinstance(obj, Bytes) else bytes(obj)
        transfers.append(data)
        return data
    if isinstance(obj, dict):
        out = {}
        for key, item in obj.items():
            if not isinstance(key, str):
                raise TypeError(
                    f"Non-string dict key {key!r} ({type(key).__name__}) "
                    f"at {path}; convert keys explicitly."
                )
            out[key] = _walk(item, f"{path}.{key}", transfers)
        return out
    if isinstance(obj, (list, tuple)):
        return [
            _walk(item, f"{path}[{i}]", transfers)
            for i, item in enumerate(obj)
        ]
    coerced = _coerce_numpy(obj)
    if coerced is not _NOT_NUMPY:
        return coerced
    for plain in (bool, int, float, str):  # e.g. IntEnum, str subclasses
        if isinstance(obj, plain):
            return plain(obj)
    raise TypeError(
        f"Cannot marshal {type(obj).__module__}.{type(obj).__qualname__} "
        f"at {path}; handlers must return plain data."
    )


_NOT_NUMPY = object()


def _coerce_numpy(obj: Any) -> Any:
    """Coerce numpy scalars (not cloneable through every path)."""
    if type(obj).__module__ != "numpy":
        return _NOT_NUMPY
    import numpy as np

    if isinstance(obj, np.bool_):
        return bool(obj)
    if isinstance(obj, np.integer):
        return int(obj)
    if isinstance(obj, np.floating):
        return float(obj)
    if isinstance(obj, np.str_):
        return str(obj)
    return _NOT_NUMPY


def to_js_value(value: Any) -> Any:  # pragma: no cover - needs Pyodide
    """Convert a marshalled value to a JS value (Pyodide only).

    ``bytes`` become ``Uint8Array`` via ``to_js``; dicts become plain
    objects; no PyProxies are created.
    """
    from js import Object  # type: ignore[import-not-found]
    from pyodide.ffi import to_js  # type: ignore[import-not-found]

    return to_js(
        value, dict_converter=Object.fromEntries, create_pyproxies=False
    )
