"""The object handed to every RPC handler and view builder."""

from typing import Any, Generic, TypeVar

from base_app.project.base import BaseProject
from base_app.project.manager import ProjectManager
from base_app.views.registry import ViewRegistry

P = TypeVar("P", bound=BaseProject)


class BaseContext(Generic[P]):
    """Project manager + view registry + "which views is the UI showing".

    Apps subclass this (``EngineContext``) to hang their own helpers off it.
    """

    def __init__(
        self,
        project_cls: type[P],
        app_id: str,
        app_version: str,
        views: ViewRegistry | None = None,
    ):
        """Create a context with no project open."""
        self.projects: ProjectManager[P] = ProjectManager(
            project_cls, app_id, app_version
        )
        self.views: ViewRegistry = views or ViewRegistry()
        #: Last raw params each parameterised view was fetched with. A
        #: mutating call uses them to return fresh views inline.
        self.active_views: dict[str, Any] = {}

    @property
    def rev(self) -> int:
        """The current revision."""
        return self.projects.rev

    @property
    def dirty(self) -> bool:
        """Whether there are unsaved changes."""
        return self.projects.dirty

    def bump(self) -> int:
        """Advance the revision."""
        return self.projects.bump()

    def mark_dirty(self) -> None:
        """Flag unsaved changes."""
        self.projects.mark_dirty()

    @property
    def project(self) -> P:
        """The open project (`UserError` if none)."""
        return self.projects.project

    def status(self) -> dict[str, Any]:
        """Return the ``app.status`` payload; apps extend it with their own."""
        return self.projects.status()

    def forget_active_views(self) -> None:
        """Drop remembered view params (e.g. after opening a project)."""
        self.active_views.clear()
