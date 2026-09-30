import json

import pytest
from hypothesis import given, strategies as st

from base_app.project.keys import dump_int_keys, load_int_keys

int_dicts = st.dictionaries(
    st.integers(min_value=-(2**53), max_value=2**53),
    st.one_of(st.text(), st.floats(allow_nan=False), st.lists(st.integers())),
)


@given(int_dicts)
def test_round_trip_through_real_json(d):
    wire = json.loads(json.dumps(dump_int_keys(d)))
    assert load_int_keys(wire) == d
    assert list(load_int_keys(wire)) == list(d)  # order preserved


@given(int_dicts)
def test_dumped_keys_are_all_strings(d):
    assert all(type(k) is str for k in dump_int_keys(d))


def test_value_transforms():
    assert dump_int_keys({1: (1, 2)}, list) == {"1": [1, 2]}
    assert load_int_keys({"1": [1, 2]}, tuple) == {1: (1, 2)}


@pytest.mark.parametrize("bad", ["07", " 7", "7.0", "", "a", "1e3", "+1", "-0"])
def test_load_rejects_non_canonical_keys(bad):
    with pytest.raises(ValueError, match="integer key"):
        load_int_keys({bad: 1})


def test_load_rejects_non_str_keys_and_non_dicts():
    with pytest.raises(ValueError):
        load_int_keys({1: "already an int"})
    with pytest.raises(ValueError):
        load_int_keys([("1", 2)])


@pytest.mark.parametrize("bad", ["1", 1.0, None, True, (1,)])
def test_dump_rejects_non_int_keys(bad):
    with pytest.raises(TypeError):
        dump_int_keys({bad: 1})
