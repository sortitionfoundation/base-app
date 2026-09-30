import numpy as np
import pandas as pd
import pytest

from base_app.data.frame import frame_window
from base_app.views.window import Window, clamp_window, data_token


def test_clamp_basic_and_out_of_range():
    assert clamp_window(10, 4, 2, 3, 1, 2) == Window(2, 5, 1, 3)
    assert clamp_window(10, 4, 8, 5) == Window(8, 10, 0, 4)
    w = clamp_window(10, 4, 50, 5)
    assert (w.rows, w.cols) == (0, 4)
    assert clamp_window(10, 4, -5, 3).row0 == 0
    assert clamp_window(10, 4, 0, -3).rows == 0


def test_clamp_respects_max():
    assert clamp_window(5000, 10, 0, 5000).rows == 1000
    assert clamp_window(5000, 10, 0, None, max_rows=50).rows == 50
    assert clamp_window(5, 900, 0, 5, 0, None).cols == 500


def test_data_token_is_stable_and_sensitive():
    a = data_token("file", {"sep": ",", "first": 1}, {2: "x", 1: "y"})
    assert a == data_token("file", {"first": 1, "sep": ","}, {1: "y", 2: "x"})
    assert a != data_token("file", {"sep": ";", "first": 1}, {1: "y", 2: "x"})
    assert len(a) == 40
    assert data_token({1, 2}) == data_token({2, 1})
    assert data_token(b"x") != data_token(b"y")


def make_df():
    df = pd.DataFrame(
        {0: ["a", "b", "c"], 2: ["d", None, "f"], 5: [np.nan, "h", "i"]},
        dtype="object",
    )
    df.index += 1
    return df


def test_frame_window_is_column_major_strings_with_none():
    out = frame_window(make_df(), 0, 2)
    assert out == {
        "row0": 0,
        "rowLabels": ["1", "2"],
        "cols": [0, 2, 5],
        "cells": [["a", "b"], ["d", None], [None, "h"]],
    }
    assert all(type(c) is int for c in out["cols"])


def test_frame_window_slices_rows_and_cols():
    out = frame_window(make_df(), 1, 5, 1, 1)
    assert out["row0"] == 1 and out["rowLabels"] == ["2", "3"]
    assert out["cols"] == [2] and out["cells"] == [[None, "f"]]


def test_frame_window_past_end_is_empty_not_an_error():
    out = frame_window(make_df(), 10, 5)
    assert out["rowLabels"] == [] and out["cells"] == [[], [], []]


def test_frame_window_result_is_marshal_clean():
    from base_app.rpc.marshal import marshal

    out = frame_window(make_df())
    assert marshal(out).value == out
