from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Literal

import pytest

from base_app.errors import ValidationError
from base_app.rpc.params import coerce


class Color(Enum):
    RED = 1
    BLUE = 2


@dataclass
class Inner:
    x: int
    y: float = 0.5


@dataclass
class P:
    n: int
    s: str = "d"
    b: bool = False
    opt: int | None = None
    lst: list[int] = field(default_factory=list)
    byid: dict[int, float] = field(default_factory=dict)
    inner: Inner | None = None
    mode: Literal["a", "b"] = "a"
    color: Color = Color.RED
    blob: bytes = b""
    anything: Any = None


def errors_of(raw):
    with pytest.raises(ValidationError) as ei:
        coerce(P, raw)
    return {e["field"]: e["message"] for e in ei.value.data["errors"]}


def test_defaults_and_basic():
    p = coerce(P, {"n": 3})
    assert p == P(n=3)


def test_float_with_integral_value_is_int():
    assert coerce(P, {"n": 3.0}).n == 3
    assert "n" in errors_of({"n": 3.5})


def test_bool_is_not_int_and_int_is_not_bool():
    assert "n" in errors_of({"n": True})
    assert "b" in errors_of({"n": 1, "b": 1})


def test_int_keyed_dict_accepts_decimal_strings():
    assert coerce(P, {"n": 1, "byid": {"3": 1, "-2": 0.5}}).byid == {
        3: 1.0,
        -2: 0.5,
    }
    errs = errors_of({"n": 1, "byid": {"x": 1, "07.5": 2}})
    assert set(errs) == {"byid.x", "byid.07.5"}


def test_all_errors_reported_together_with_paths():
    errs = errors_of(
        {
            "n": "x",
            "lst": [1, "a", 3, "b"],
            "inner": {"y": 1, "zz": 2},
            "mode": "c",
            "extra": 1,
        }
    )
    assert set(errs) == {
        "n",
        "lst[1]",
        "lst[3]",
        "inner.x",
        "inner.zz",
        "mode",
        "extra",
    }
    assert errs["inner.zz"] == "unexpected field"
    assert errs["inner.x"] == "required"


def test_missing_required():
    assert errors_of({}) == {"n": "required"}


def test_optional_and_nested_and_enum_and_bytes():
    p = coerce(
        P,
        {
            "n": 1,
            "opt": None,
            "inner": {"x": 2},
            "color": "BLUE",
            "blob": memoryview(b"ab"),
        },
    )
    assert p.inner == Inner(2)
    assert p.color is Color.BLUE
    assert p.blob == b"ab"
    assert coerce(P, {"n": 1, "color": 1}).color is Color.RED
    assert "color" in errors_of({"n": 1, "color": "GREEN"})


def test_params_none_means_empty():
    @dataclass
    class Q:
        a: int = 1

    assert coerce(Q, None) == Q()


def test_non_object_params():
    with pytest.raises(ValidationError):
        coerce(P, [1])
