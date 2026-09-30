"""Coerce a plain request ``params`` dict into a dataclass.

Only what the wire can carry is supported: ``int``, ``float``, ``str``,
``bool``, ``bytes``, ``None``, ``Any``, ``Literal``, ``Enum``, optional and
union types, ``list[X]``, ``dict[K, V]`` and nested dataclasses. Unknown keys
and missing required keys are errors, and *all* problems are reported
together as one `ValidationError` so a client can fix them in one go.

JSON/structured-clone object keys are always strings, so ``dict[int, V]``
accepts decimal strings for its keys and converts them explicitly (the same
int-key trap as in the project file, see `base_app.project.keys`).
"""

import dataclasses
import re
import types
import typing
from enum import Enum
from typing import Any, TypeVar, Union

from base_app.errors import ValidationError

T = TypeVar("T")

_INT_RE = re.compile(r"-?\d+")
_MISSING = object()


def coerce(cls: type[T], raw: Any) -> T:
    """Build a `cls` dataclass instance from the plain dict `raw`."""
    errors: list[dict[str, str]] = []
    value = _conv(cls, raw, "", errors)
    if errors:
        raise ValidationError("Invalid parameters.", {"errors": errors})
    return value


def _err(errors: list, path: str, message: str) -> Any:
    errors.append({"field": path or "<params>", "message": message})
    return _MISSING


def _join(path: str, key: Any) -> str:
    return f"{path}.{key}" if path else str(key)


def _conv(tp: Any, value: Any, path: str, errors: list) -> Any:
    origin = typing.get_origin(tp)

    if tp is Any:
        return value
    if tp is None or tp is type(None):
        if value is None:
            return None
        return _err(errors, path, "expected null")
    if origin is typing.Literal:
        if value in typing.get_args(tp):
            return value
        options = ", ".join(repr(a) for a in typing.get_args(tp))
        return _err(errors, path, f"expected one of {options}")
    if origin in (Union, types.UnionType):
        return _conv_union(tp, value, path, errors)
    if dataclasses.is_dataclass(tp):
        return _conv_dataclass(tp, value, path, errors)
    if isinstance(tp, type) and issubclass(tp, Enum):
        return _conv_enum(tp, value, path, errors)
    if tp is bool:
        if isinstance(value, bool):
            return value
        return _err(errors, path, "expected a boolean")
    if tp is int:
        if isinstance(value, bool):
            return _err(errors, path, "expected an integer")
        if isinstance(value, int):
            return value
        if isinstance(value, float) and value.is_integer():
            return int(value)
        return _err(errors, path, "expected an integer")
    if tp is float:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return float(value)
        return _err(errors, path, "expected a number")
    if tp is str:
        if isinstance(value, str):
            return value
        return _err(errors, path, "expected a string")
    if tp is bytes:
        if isinstance(value, (bytes, bytearray, memoryview)):
            return bytes(value)
        return _err(errors, path, "expected bytes")
    if tp is list or origin is list:
        return _conv_list(tp, value, path, errors)
    if tp is dict or origin is dict:
        return _conv_dict(tp, value, path, errors)
    raise TypeError(
        f"Unsupported parameter type {tp!r} at {path or '<params>'}"
    )


def _conv_union(tp: Any, value: Any, path: str, errors: list) -> Any:
    options = typing.get_args(tp)
    # `None` first so that an explicit null never fails a non-null branch.
    if value is None and type(None) in options:
        return None
    non_null = [o for o in options if o is not type(None)]
    if len(non_null) == 1:  # Optional[X]: keep X's detailed error paths
        return _conv(non_null[0], value, path, errors)
    messages = []
    for option in non_null:
        trial: list = []
        result = _conv(option, value, path, trial)
        if not trial:
            return result
        messages.append(trial[0]["message"])
    return _err(errors, path, " / ".join(messages) or "invalid value")


def _conv_enum(tp: type[Enum], value: Any, path: str, errors: list) -> Any:
    if isinstance(value, tp):
        return value
    for member in tp:
        if value == member.name or value == member.value:
            return member
    names = ", ".join(m.name for m in tp)
    return _err(errors, path, f"expected one of {names}")


def _conv_list(tp: Any, value: Any, path: str, errors: list) -> Any:
    if not isinstance(value, (list, tuple)):
        return _err(errors, path, "expected a list")
    args = typing.get_args(tp)
    item_tp = args[0] if args else Any
    out = []
    bad = False
    for i, item in enumerate(value):
        converted = _conv(item_tp, item, f"{path}[{i}]", errors)
        bad = bad or converted is _MISSING
        out.append(converted)
    return _MISSING if bad else out


def _conv_dict(tp: Any, value: Any, path: str, errors: list) -> Any:
    if not isinstance(value, dict):
        return _err(errors, path, "expected an object")
    args = typing.get_args(tp)
    key_tp, val_tp = args if len(args) == 2 else (Any, Any)
    out = {}
    bad = False
    for key, item in value.items():
        item_path = _join(path, key)
        if key_tp is int:
            if isinstance(key, bool) or not (
                isinstance(key, int)
                or (isinstance(key, str) and _INT_RE.fullmatch(key))
            ):
                _err(errors, item_path, "key must be an integer")
                bad = True
                continue
            key = int(key)
        elif key_tp is str and not isinstance(key, str):
            _err(errors, item_path, "key must be a string")
            bad = True
            continue
        converted = _conv(val_tp, item, item_path, errors)
        bad = bad or converted is _MISSING
        out[key] = converted
    return _MISSING if bad else out


def _conv_dataclass(cls: type, value: Any, path: str, errors: list) -> Any:
    if isinstance(value, cls):
        return value
    if value is None:
        value = {}
    if not isinstance(value, dict):
        return _err(errors, path, "expected an object")
    hints = typing.get_type_hints(cls)
    fields = {f.name: f for f in dataclasses.fields(cls) if f.init}
    kwargs = {}
    bad = False
    for key in value:
        if key not in fields:
            _err(errors, _join(path, key), "unexpected field")
            bad = True
    for name, field in fields.items():
        field_path = _join(path, name)
        if name in value:
            converted = _conv(hints[name], value[name], field_path, errors)
            bad = bad or converted is _MISSING
            kwargs[name] = converted
        elif (
            field.default is dataclasses.MISSING
            and field.default_factory is dataclasses.MISSING
        ):
            _err(errors, field_path, "required")
            bad = True
    return _MISSING if bad else cls(**kwargs)
