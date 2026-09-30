"""Base class of an app's project model."""

from abc import ABC, abstractmethod
from collections.abc import Callable
from typing import Any, ClassVar, Self

Migration = Callable[[dict[str, Any]], dict[str, Any]]


class BaseProject(ABC):
    """The serialisable state of one project.

    The wire/file form is an explicit, versioned dict -- never a pickle of
    live objects -- so the schema is visible, reviewable and diffable.
    """

    #: Bumped whenever the dict shape changes in a way old files need a
    #: migration for. Register the step in `migrations()` in the same change.
    SCHEMA_VERSION: ClassVar[int] = 1

    #: Suggested file extension for saved projects (with the dot).
    FILE_EXTENSION: ClassVar[str] = ".project"

    @classmethod
    def new(cls) -> Self:
        """Create a fresh, empty project."""
        return cls()

    @abstractmethod
    def to_dict(self) -> dict[str, Any]:
        """Return the project as plain JSON-able data (``str`` keys only)."""

    @classmethod
    @abstractmethod
    def from_dict(cls, data: dict[str, Any]) -> Self:
        """Rebuild a project from `to_dict()` data at `SCHEMA_VERSION`."""

    @classmethod
    def migrations(cls) -> dict[int, Migration]:
        """Map ``{from_version: migrate}`` upgrading older files' data.

        ``migrate(data) -> data`` receives plain data at ``from_version`` and
        returns the equivalent at ``from_version + 1``; it needs no
        dependency on any current or past class. A step may also *refuse*
        (raise `ProjectMigrationError`) for versions that cannot be upgraded.
        """
        return {}
