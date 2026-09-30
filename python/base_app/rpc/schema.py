"""Describe a registry as plain data, for the API drift check.

Apps commit the output (``schema/api.json``); a pytest regenerates and diffs
it, and a vitest asserts the TypeScript ``Api`` keys match.
"""

import dataclasses
import types
import typing
from typing import Any

from base_app.rpc.registry import Registry
from base_app.views.registry import ViewRegistry


def type_name(tp: Any) -> str:
    """Render a parameter type compactly, e.g. ``int | None``."""
    origin = typing.get_origin(tp)
    if tp is type(None) or tp is None:
        return "None"
    if origin is None:
        return getattr(tp, "__name__", str(tp))
    args = ", ".join(type_name(a) for a in typing.get_args(tp))
    if origin in (typing.Union, types.UnionType):
        return " | ".join(type_name(a) for a in typing.get_args(tp))
    if origin is typing.Literal:
        return f"Literal[{args}]"
    return f"{getattr(origin, '__name__', origin)}[{args}]"


def _fields(params_cls: type) -> list[dict[str, Any]]:
    hints = typing.get_type_hints(params_cls)
    return [
        {
            "name": f.name,
            "type": type_name(hints[f.name]),
            "required": f.default is dataclasses.MISSING
            and f.default_factory is dataclasses.MISSING,
        }
        for f in dataclasses.fields(params_cls)
    ]


def describe(registry: Registry, views: ViewRegistry) -> dict[str, Any]:
    """Return ``{"methods": {...}, "views": {...}}``, sorted and stable."""
    return {
        "methods": {
            s.name: {
                "params": _fields(s.params_cls),
                "progress": s.progress,
                "mutating": s.mutating,
                "dirties": s.dirties,
                "invalidates": list(s.invalidates),
            }
            for s in registry.specs()
        },
        "views": {
            s.key: {"params": _fields(s.params_cls), "inline": s.inline}
            for s in views.specs()
        },
    }
