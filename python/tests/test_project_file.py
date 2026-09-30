import gzip
import json

import pytest

from base_app.project.base import BaseProject
from base_app.project.file import (
    DEFAULT_MAX_BYTES,
    FORMAT_MARKER,
    IncompatibleProjectFileError,
    ProjectFileError,
    ProjectMigrationError,
    decode_project,
    encode_project,
)
from conftest import APP_ID, APP_VERSION, ToyProject


def envelope(**over):
    env = {
        "format": FORMAT_MARKER,
        "app_id": APP_ID,
        "app_version": "0",
        "schema_version": 2,
        "data": {"items": {"1": "a"}, "note": "n"},
    }
    env.update(over)
    return env


def raw_of(env):
    return gzip.compress(json.dumps(env).encode())


def test_round_trip_and_gzip_and_envelope_shape():
    p = ToyProject({1: "a", 20: "b"}, "hi")
    raw = encode_project(p, APP_ID, APP_VERSION)
    env = json.loads(gzip.decompress(raw))
    assert env == {
        "format": "base-app-project",
        "app_id": "Toy",
        "app_version": "1.2.3",
        "schema_version": 2,
        "data": {"items": {"1": "a", "20": "b"}, "note": "hi"},
    }
    assert decode_project(raw, ToyProject, APP_ID) == p


def test_encoding_is_deterministic():
    p = ToyProject({1: "a"}, "x")
    assert encode_project(p, APP_ID, APP_VERSION) == encode_project(
        p, APP_ID, APP_VERSION
    )


def test_unicode_survives():
    p = ToyProject({1: "Zoë — 参加者"}, "ñ")
    raw = encode_project(p, APP_ID, APP_VERSION)
    assert decode_project(raw, ToyProject, APP_ID) == p


def test_wrong_app_rejected_before_anything_is_rebuilt():
    with pytest.raises(IncompatibleProjectFileError, match="'Other'"):
        decode_project(raw_of(envelope(app_id="Other", data="junk")), ToyProject, APP_ID)


@pytest.mark.parametrize(
    "raw",
    [
        b"",
        b"not gzip at all",
        gzip.compress(b"not json"),
        gzip.compress(b"\xff\xfe"),
        gzip.compress(b"[1,2]"),
        gzip.compress(b'{"format": "something-else"}'),
        gzip.compress(gzip.compress(b"{}")[:10]),
        gzip.compress(b"{}")[:-6],  # truncated stream
    ],
)
def test_garbage_is_reported_as_a_user_facing_file_error(raw):
    with pytest.raises(ProjectFileError):
        decode_project(raw, ToyProject, APP_ID)


def test_old_uncompressed_jsonpickle_files_are_not_supported():
    legacy = json.dumps({"py/object": "GSProject.GSProject"}).encode()
    with pytest.raises(IncompatibleProjectFileError):
        decode_project(legacy, ToyProject, APP_ID)


@pytest.mark.parametrize("version", [None, "2", True, 2.5])
def test_bad_schema_version_rejected(version):
    with pytest.raises(IncompatibleProjectFileError, match="schema version"):
        decode_project(raw_of(envelope(schema_version=version)), ToyProject, APP_ID)


def test_non_dict_data_rejected():
    with pytest.raises(IncompatibleProjectFileError, match="no data"):
        decode_project(raw_of(envelope(data=[1])), ToyProject, APP_ID)


def test_future_schema_refused_with_advice():
    with pytest.raises(ProjectMigrationError, match="newer version"):
        decode_project(raw_of(envelope(schema_version=3)), ToyProject, APP_ID)


def test_migration_chain_runs_old_data_up_to_current():
    env = envelope(schema_version=1, data={"items": ["x", "y"], "note": "n"})
    p = decode_project(raw_of(env), ToyProject, APP_ID)
    assert p.items == {0: "x", 1: "y"}


def test_missing_migration_step():
    with pytest.raises(ProjectMigrationError, match="from schema version 0"):
        decode_project(raw_of(envelope(schema_version=0)), ToyProject, APP_ID)


def test_failing_migration_is_wrapped():
    env = envelope(schema_version=1, data={"wrong": 1})
    with pytest.raises(ProjectMigrationError, match="failed"):
        decode_project(raw_of(env), ToyProject, APP_ID)


def test_refusing_migration_keeps_its_friendly_message():
    class Refusing(ToyProject):
        SCHEMA_VERSION = 2

        @classmethod
        def migrations(cls):
            def refuse(data):
                raise ProjectMigrationError("Files from v1 cannot be opened.")

            return {1: refuse}

    with pytest.raises(ProjectMigrationError, match="cannot be opened"):
        decode_project(raw_of(envelope(schema_version=1)), Refusing, APP_ID)


def test_from_dict_failures_become_file_errors():
    bad = envelope(data={"items": {"one": "a"}, "note": ""})
    with pytest.raises(IncompatibleProjectFileError, match="integer key"):
        decode_project(raw_of(bad), ToyProject, APP_ID)
    with pytest.raises(IncompatibleProjectFileError, match="KeyError"):
        decode_project(raw_of(envelope(data={})), ToyProject, APP_ID)


def test_decompression_bomb_refused():
    bomb = gzip.compress(b'{"format":"' + b"a" * 200_000 + b'"}')
    with pytest.raises(IncompatibleProjectFileError, match="too large"):
        decode_project(bomb, ToyProject, APP_ID, max_bytes=100_000)
    assert DEFAULT_MAX_BYTES > 100 * 1024 * 1024


def test_abstract_base_cannot_be_instantiated():
    with pytest.raises(TypeError):
        BaseProject()
