"""Explicit int <-> str dict-key coercion for the project file.

JSON object keys are strings, so every ``dict[int, X]`` in a project model
needs converting on both sides. Doing it implicitly (as ``jsonpickle(keys=
True)`` did) hides the failure mode: a lookup that never matches, or a value
that silently reverts to its default. These helpers are strict instead --
a bad key raises, naming it -- and all int-keyed dicts in a project should go
through them.
"""

import re
from collections.abc import Callable
from typing import Any, TypeVar

T = TypeVar("T")
U = TypeVar("U")

_INT_KEY = re.compile(r"0|-?[1-9][0-9]*")


def dump_int_keys(
    mapping: dict[int, T],
    dump_value: Callable[[T], Any] | None = None,
) -> dict[str, Any]:
    """Return `mapping` with ``str`` keys, preserving order."""
    out: dict[str, Any] = {}
    for key, value in mapping.items():
        if isinstance(key, bool) or not isinstance(key, int):
            raise TypeError(
                f"Expected an int key, got {key!r} ({type(key).__name__})."
            )
        out[str(key)] = dump_value(value) if dump_value else value
    return out


def load_int_keys(
    mapping: dict[str, Any],
    load_value: Callable[[Any], U] | None = None,
) -> dict[int, U]:
    """Return `mapping` with ``int`` keys, preserving order.

    Raises `ValueError` for any key that is not the canonical decimal form of
    an integer (so ``"07"``, ``" 7"`` and ``"7.0"`` are all rejected, and
    two keys can never collide after conversion).
    """
    if not isinstance(mapping, dict):
        raise ValueError(
            f"Expected an object, got {type(mapping).__name__}."
        )
    out: dict[int, Any] = {}
    for key, value in mapping.items():
        if not isinstance(key, str) or not _INT_KEY.fullmatch(key):
            raise ValueError(f"Expected an integer key, got {key!r}.")
        out[int(key)] = load_value(value) if load_value else value
    return out
