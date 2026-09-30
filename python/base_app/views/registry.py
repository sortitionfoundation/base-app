"""View-model registry.

A *view model* is a plain, fully formatted, read-only snapshot of what one UI
surface renders, produced by a pure function ``(ctx, params) -> dict``. The
registry stamps each with its ``key`` and the ``rev`` it was built at, and
answers batched ``views.fetch`` requests. Builders must not mutate state.
"""

import dataclasses
from collections.abc import Callable
from typing import Any

from base_app.errors import AppError, NotFoundError, ValidationError
from base_app.rpc.params import coerce
from base_app.rpc.registry import NoParams

#: Invalidating this key means "everything" (e.g. opening a project).
ALL = "*"

#: Always included by a mutating call, if registered (plan: "every mutation").
STATUS_KEY = "app.status"


@dataclasses.dataclass(frozen=True)
class ViewSpec:
    """One registered view."""

    key: str
    builder: Callable[[Any, Any], dict[str, Any]]
    params_cls: type
    #: Whether a mutating call may build it inline. ``False`` for windows
    #: over big tables: those are simply reported as invalidated.
    inline: bool = True

    @property
    def parameterised(self) -> bool:
        """Whether the view takes parameters."""
        return self.params_cls is not NoParams


class ViewRegistry:
    """Key -> `ViewSpec`, plus building and batching."""

    def __init__(self) -> None:
        """Create an empty registry."""
        self._views: dict[str, ViewSpec] = {}

    def view(
        self, key: str, *, params: type = NoParams, inline: bool = True
    ) -> Callable[[Callable[..., dict]], Callable[..., dict]]:
        """Register the decorated builder under `key`."""

        def decorator(fn: Callable[..., dict]) -> Callable[..., dict]:
            if key in self._views:
                raise ValueError(f"View {key!r} is already registered")
            if not dataclasses.is_dataclass(params):
                raise TypeError(f"{key}: params must be a dataclass")
            self._views[key] = ViewSpec(key, fn, params, inline)
            return fn

        return decorator

    def __contains__(self, key: str) -> bool:
        """Whether `key` is registered."""
        return key in self._views

    def keys(self) -> list[str]:
        """Return all view keys, sorted."""
        return sorted(self._views)

    def specs(self) -> list[ViewSpec]:
        """Return all specs, sorted by key."""
        return [self._views[k] for k in self.keys()]

    def get(self, key: str) -> ViewSpec:
        """Return the spec for `key`, or raise `NotFoundError`."""
        try:
            return self._views[key]
        except KeyError:
            raise NotFoundError(f"Unknown view {key!r}.") from None

    def build(
        self, ctx: Any, key: str, raw_params: Any = None, *, remember=True
    ) -> dict[str, Any]:
        """Build one view, stamped with ``key`` and ``rev``."""
        spec = self.get(key)
        params = coerce(spec.params_cls, raw_params or {})
        payload = spec.builder(ctx, params)
        if not isinstance(payload, dict):
            raise TypeError(f"View {key!r} must return a dict")
        clash = {"key", "rev"} & payload.keys()
        if clash:
            raise TypeError(
                f"View {key!r} must not set reserved field(s) {clash}"
            )
        if remember and spec.parameterised and spec.inline:
            ctx.active_views[key] = raw_params or {}
        return {"key": key, "rev": ctx.rev, **payload}

    def fetch(self, ctx: Any, requests: list[Any]) -> dict[str, Any]:
        """Build a batch; per-view `AppError`s are reported per view.

        Each request has a ``key``, optional ``params`` and optional ``ref``
        (the result key; defaults to ``key``).
        """
        results: dict[str, Any] = {}
        for req in requests:
            ref = req.ref or req.key
            if ref in results:
                raise ValidationError(
                    f"Duplicate view ref {ref!r}.",
                    {
                        "errors": [
                            {"field": "requests", "message": "duplicate ref"}
                        ]
                    },
                )
            try:
                view = self.build(ctx, req.key, req.params)
                results[ref] = {"ok": True, "view": view}
            except AppError as ex:
                error: dict[str, Any] = {"kind": ex.kind, "message": str(ex)}
                if ex.data is not None:
                    error["data"] = ex.data
                results[ref] = {"ok": False, "error": error}
        return {"rev": ctx.rev, "views": results}

    def build_invalidated(
        self, ctx: Any, invalidates: tuple[str, ...]
    ) -> tuple[dict[str, Any], list[str]]:
        """Return ``(views built inline, keys the client must refetch)``.

        A parameterised view is rebuilt with the params it was last fetched
        with; if it was never fetched, or those params no longer resolve (the
        setup it showed was deleted), it is reported as invalidated instead.
        """
        keys: list[str] = []
        wanted = self.keys() if ALL in invalidates else list(invalidates)
        if STATUS_KEY in self._views:
            wanted.append(STATUS_KEY)
        for key in wanted:
            if key in self._views and key not in keys:
                keys.append(key)
            elif key not in self._views and key != ALL:
                raise NotFoundError(f"Unknown view {key!r} in invalidates.")

        views: dict[str, Any] = {}
        invalidated: list[str] = []
        for key in keys:
            spec = self._views[key]
            if not spec.inline:
                invalidated.append(key)
                continue
            if spec.parameterised and key not in ctx.active_views:
                invalidated.append(key)
                continue
            try:
                views[key] = self.build(
                    ctx, key, ctx.active_views.get(key), remember=False
                )
            except AppError:
                ctx.active_views.pop(key, None)
                invalidated.append(key)
        return views, invalidated
