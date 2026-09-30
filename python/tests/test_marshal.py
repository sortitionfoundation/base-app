import numpy as np
import pandas as pd
import pytest

from base_app.rpc.marshal import Bytes, marshal


def test_plain_data_passes_through():
    data = {"a": [1, 2.5, "x", None, True], "b": {"c": []}}
    assert marshal(data).value == data


def test_numpy_scalars_are_coerced_to_python():
    out = marshal(
        {"i": np.int64(3), "f": np.float64(0.25), "b": np.bool_(True)}
    ).value
    assert out == {"i": 3, "f": 0.25, "b": True}
    assert {type(v) for v in out.values()} == {int, float, bool}


def test_tuples_become_lists():
    assert marshal({"t": (1, (2, 3))}).value == {"t": [1, [2, 3]]}


def test_bytes_are_collected_for_transfer():
    m = marshal({"a": Bytes(b"xy"), "b": [Bytes(bytearray(b"z"))]})
    assert m.value == {"a": b"xy", "b": [b"z"]}
    assert m.transfers == [b"xy", b"z"]


@pytest.mark.parametrize(
    "bad,where",
    [
        ({"x": {1, 2}}, "$.x"),
        ({"x": [pd.Series([1])]}, "$.x[0]"),
        ({"x": pd.DataFrame()}, "$.x"),
        ({"x": lambda: 1}, "$.x"),
        ({"x": np.array([1])}, "$.x"),
        ({"x": object()}, "$.x"),
    ],
)
def test_unsupported_types_raise_with_path(bad, where):
    with pytest.raises(TypeError, match=where.replace("$", r"\$").replace("[", r"\[").replace("]", r"\]")):
        marshal(bad)


def test_non_string_keys_are_rejected_not_silently_converted():
    with pytest.raises(TypeError, match="Non-string dict key 1"):
        marshal({"terms": {1: "a"}})
