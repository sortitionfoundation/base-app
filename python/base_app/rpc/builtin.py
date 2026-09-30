"""Methods and views every app gets: project lifecycle and batching.

::

    registry, views = Registry(), ViewRegistry()
    install_builtin(registry, views)
"""

from dataclasses import dataclass, field
from typing import Any

from base_app.rpc.marshal import Bytes
from base_app.rpc.registry import Registry
from base_app.views.registry import ALL, STATUS_KEY, ViewRegistry


@dataclass
class ViewRequest:
    """One entry of a ``views.fetch`` batch."""

    key: str
    params: dict[str, Any] | None = None
    ref: str | None = None


@dataclass
class FetchParams:
    """Params of ``views.fetch``."""

    requests: list[ViewRequest] = field(default_factory=list)


@dataclass
class OpenParams:
    """Params of ``project.open``."""

    bytes: bytes
    file_name: str | None = None
    #: Re-open as "has unsaved changes" (rehydrating after a cancelled run).
    dirty: bool = False


@dataclass
class SaveParams:
    """Params of ``project.save``."""

    file_name: str | None = None


def install_builtin(registry: Registry, views: ViewRegistry) -> None:
    """Register ``app.ping``, ``views.fetch``, ``project.*``, ``app.status``.

    Opening, creating and closing invalidate every view and do *not* mark
    the project dirty; saving only changes the status.
    """

    @views.view(STATUS_KEY)
    def app_status(ctx, _p) -> dict[str, Any]:
        return ctx.status()

    @registry.method("app.ping")
    def app_ping(ctx, _p) -> dict[str, Any]:
        return {"ok": True, "rev": ctx.rev}

    @registry.method("views.fetch", params=FetchParams)
    def views_fetch(ctx, p: FetchParams) -> dict[str, Any]:
        return ctx.views.fetch(ctx, p.requests)

    @registry.method(
        "project.new", mutating=True, dirties=False, invalidates=(ALL,)
    )
    def project_new(ctx, _p) -> dict[str, Any]:
        ctx.forget_active_views()
        ctx.projects.new()
        return {}

    @registry.method(
        "project.open",
        params=OpenParams,
        mutating=True,
        dirties=False,
        invalidates=(ALL,),
    )
    def project_open(ctx, p: OpenParams) -> dict[str, Any]:
        ctx.projects.open_bytes(p.bytes, p.file_name)
        if p.dirty:
            ctx.mark_dirty()
        ctx.forget_active_views()
        return {
            "file_name": p.file_name,
            "schema_version": ctx.projects.project_cls.SCHEMA_VERSION,
        }

    @registry.method(
        "project.save",
        params=SaveParams,
        mutating=True,
        dirties=False,
        invalidates=(STATUS_KEY,),
    )
    def project_save(ctx, p: SaveParams) -> dict[str, Any]:
        raw, name = ctx.projects.save_bytes(p.file_name)
        return {
            "bytes": Bytes(raw),
            "file_name": name,
            "mime": "application/gzip",
        }

    @registry.method("project.snapshot")
    def project_snapshot(ctx, _p) -> dict[str, Any]:
        return {"bytes": Bytes(ctx.projects.snapshot())}

    @registry.method(
        "project.close", mutating=True, dirties=False, invalidates=(ALL,)
    )
    def project_close(ctx, _p) -> dict[str, Any]:
        ctx.projects.close()
        ctx.forget_active_views()
        return {}
