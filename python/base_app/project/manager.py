"""Project lifecycle: new / open / save / close, dirty flag, revision."""

from enum import Enum
from typing import Any, Generic, TypeVar

from base_app.errors import UserError
from base_app.project.base import BaseProject
from base_app.project.file import decode_project, encode_project

P = TypeVar("P", bound=BaseProject)


class AppStatus(str, Enum):
    """Whether a project is open. Plain state; no UI coupling."""

    CLOSED = "closed"
    OPEN = "open"


class ProjectManager(Generic[P]):
    """Owns the current project and the bookkeeping around it.

    `rev` increases on every state change and is never reset (not even by
    open/close), so a stale client overlay can never match a new revision by
    coincidence. `dirty` replaces ``set_unsaved()``.
    """

    def __init__(self, project_cls: type[P], app_id: str, app_version: str):
        """Create a manager with no project open."""
        self.project_cls = project_cls
        self.app_id = app_id
        self.app_version = app_version
        self._project: P | None = None
        self._dirty = False
        self._rev = 0
        self._file_name: str | None = None

    # -- state ------------------------------------------------------------

    @property
    def is_open(self) -> bool:
        """Whether a project is open."""
        return self._project is not None

    @property
    def project(self) -> P:
        """The open project; `UserError` if there is none."""
        if self._project is None:
            raise UserError("No project is open.")
        return self._project

    @property
    def dirty(self) -> bool:
        """Whether there are unsaved changes."""
        return self._dirty

    @property
    def rev(self) -> int:
        """The current revision."""
        return self._rev

    @property
    def file_name(self) -> str | None:
        """The name the project was opened from / last saved as."""
        return self._file_name

    def bump(self) -> int:
        """Advance the revision (called once per mutating RPC)."""
        self._rev += 1
        return self._rev

    def mark_dirty(self) -> None:
        """Flag unsaved changes (no-op without a project)."""
        if self._project is not None:
            self._dirty = True

    def mark_clean(self) -> None:
        """Clear the unsaved-changes flag."""
        self._dirty = False

    def status(self) -> dict[str, Any]:
        """Return the plain-data status view."""
        return {
            "status": (
                AppStatus.OPEN if self.is_open else AppStatus.CLOSED
            ).value,
            "dirty": self._dirty,
            "file_name": self._file_name,
            "app_id": self.app_id,
            "app_version": self.app_version,
            "schema_version": self.project_cls.SCHEMA_VERSION,
        }

    # -- lifecycle --------------------------------------------------------

    def new(self) -> P:
        """Replace the current project with a fresh one."""
        self._project = self.project_cls.new()
        self._dirty = False
        self._file_name = None
        return self._project

    def open_bytes(self, raw: bytes, file_name: str | None = None) -> P:
        """Replace the current project with one read from file bytes.

        The current project is untouched if reading fails.
        """
        project = decode_project(raw, self.project_cls, self.app_id)
        self._project = project
        self._dirty = False
        self._file_name = file_name
        return project

    def snapshot(self) -> bytes:
        """Serialise the open project without touching any flags.

        Used before long runs so a cancel can rehydrate a fresh worker.
        """
        return encode_project(self.project, self.app_id, self.app_version)

    def save_bytes(self, file_name: str | None = None) -> tuple[bytes, str]:
        """Serialise the project, mark it clean, return ``(bytes, name)``.

        `file_name` is the name the user chose; without one, the last name
        (or ``Untitled`` + the class's extension) is suggested.
        """
        raw = self.snapshot()
        ext = self.project_cls.FILE_EXTENSION
        name = file_name or self._file_name or f"Untitled{ext}"
        if not name.lower().endswith(ext.lower()):
            name += ext
        self._file_name = name
        self._dirty = False
        return raw, name

    def close(self) -> None:
        """Close the current project, discarding unsaved changes."""
        self._project = None
        self._dirty = False
        self._file_name = None
