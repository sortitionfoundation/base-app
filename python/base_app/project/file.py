"""Project file: a gzip-compressed JSON envelope.

::

    {
        "format": "base-app-project",
        "app_id": "<which app wrote it>",
        "app_version": "<version of that app>",
        "schema_version": <BaseProject.SCHEMA_VERSION when written>,
        "data": { ...BaseProject.to_dict()... }
    }

`decode_project()` checks the envelope (right app, not from the future) and
upgrades ``data`` through the registered migrations *before* anything is
reconstructed, so a bad file fails with a clear message rather than deep
inside ``from_dict``. There is no reader for the old jsonpickle format.
"""

import gzip
import json
import zlib
from typing import Any, TypeVar

from base_app.errors import UserError
from base_app.project.base import BaseProject

FORMAT_MARKER = "base-app-project"

#: Refuse to inflate a file beyond this many bytes (decompression bombs).
DEFAULT_MAX_BYTES = 512 * 1024 * 1024

P = TypeVar("P", bound=BaseProject)


class ProjectFileError(UserError):
    """A project file could not be read; the message is user-facing."""


class IncompatibleProjectFileError(ProjectFileError):
    """Not a project file for this app, or not a project file at all."""


class ProjectMigrationError(ProjectFileError):
    """The file needs a migration that is missing, refused or failed."""


def encode_project(
    project: BaseProject, app_id: str, app_version: str
) -> bytes:
    """Serialise `project` into project-file bytes.

    Deterministic: the same project always gives the same bytes (no gzip
    timestamp), which keeps snapshots and golden tests stable.
    """
    envelope = {
        "format": FORMAT_MARKER,
        "app_id": app_id,
        "app_version": app_version,
        "schema_version": type(project).SCHEMA_VERSION,
        "data": project.to_dict(),
    }
    text = json.dumps(envelope, ensure_ascii=False, separators=(",", ":"))
    return gzip.compress(text.encode("utf-8"), mtime=0)


def decode_project(
    raw: bytes,
    project_cls: type[P],
    app_id: str,
    *,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> P:
    """Reconstruct a `project_cls` from project-file bytes.

    Raises a `ProjectFileError` subclass for anything that is not a readable,
    compatible project file.
    """
    parsed = _parse(_inflate(bytes(raw), max_bytes))

    if not isinstance(parsed, dict) or parsed.get("format") != FORMAT_MARKER:
        raise IncompatibleProjectFileError(
            "This does not look like a project file."
        )
    if parsed.get("app_id") != app_id:
        raise IncompatibleProjectFileError(
            f"This is not a {app_id} project file "
            f"(it belongs to {parsed.get('app_id')!r})."
        )
    schema_version = parsed.get("schema_version")
    if isinstance(schema_version, bool) or not isinstance(
        schema_version, int
    ):
        raise IncompatibleProjectFileError(
            "This project file has no valid schema version."
        )
    data = parsed.get("data")
    if not isinstance(data, dict):
        raise IncompatibleProjectFileError("This project file has no data.")

    data = _migrate(data, schema_version, project_cls)

    try:
        return project_cls.from_dict(data)
    except ProjectFileError:
        raise
    except Exception as ex:
        raise IncompatibleProjectFileError(
            f"Could not read project data ({type(ex).__name__}: {ex})."
        ) from ex


def _inflate(raw: bytes, max_bytes: int) -> bytes:
    decompressor = zlib.decompressobj(wbits=31)  # gzip container
    try:
        out = decompressor.decompress(raw, max_bytes + 1)
        if not decompressor.eof and not decompressor.unconsumed_tail:
            raise zlib.error("truncated gzip data")
    except zlib.error as ex:
        raise IncompatibleProjectFileError(
            f"This does not look like a project file ({ex})."
        ) from ex
    if len(out) > max_bytes:
        raise IncompatibleProjectFileError(
            "This project file is too large to open."
        )
    return out


def _parse(text: bytes) -> Any:
    try:
        return json.loads(text.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as ex:
        raise IncompatibleProjectFileError(
            f"This does not look like a project file ({ex})."
        ) from ex


def _migrate(
    data: dict[str, Any], schema_version: int, project_cls: type[BaseProject]
) -> dict[str, Any]:
    current = project_cls.SCHEMA_VERSION

    if schema_version > current:
        raise ProjectMigrationError(
            f"This project file was created with a newer version of the "
            f"app (schema version {schema_version}) than this one supports "
            f"(schema version {current}). Please use a newer version of "
            f"the app to open it."
        )

    migrations = project_cls.migrations()
    while schema_version < current:
        step = migrations.get(schema_version)
        if step is None:
            raise ProjectMigrationError(
                f"Don't know how to upgrade this project file from schema "
                f"version {schema_version} to {schema_version + 1}."
            )
        try:
            data = step(data)
        except ProjectMigrationError:
            raise
        except Exception as ex:
            raise ProjectMigrationError(
                f"Upgrading this project file from schema version "
                f"{schema_version} to {schema_version + 1} failed: {ex}"
            ) from ex
        schema_version += 1
    return data
