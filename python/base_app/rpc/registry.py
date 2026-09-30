"""Registry of RPC methods.

::

    registry = Registry()

    @registry.method("results.grid", params=GridParams)
    def results_grid(ctx, p: GridParams) -> dict: ...

    @registry.method("allocation.run", params=RunParams, progress=True,
                     mutating=True, invalidates=("results.tree",))
    def allocation_run(ctx, p: RunParams, progress: ProgressSink) -> dict: ...

A handler has one of exactly two arities: ``(ctx, params)`` or, when
``progress=True``, ``(ctx, params, sink)``.
"""

import dataclasses
from collections.abc import Callable
from typing import Any

from base_app.errors import NotFoundError


@dataclasses.dataclass
class NoParams:
    """Params type for methods that take none."""


@dataclasses.dataclass(frozen=True)
class MethodSpec:
    """Everything the dispatcher needs to know about one method."""

    name: str
    handler: Callable[..., Any]
    params_cls: type
    progress: bool = False
    #: Changes project state: bumps ``rev`` and returns a `Mutation`.
    mutating: bool = False
    #: Whether a mutating call marks the project as having unsaved changes
    #: (``False`` for e.g. opening or saving a project).
    dirties: bool = True
    #: View keys (or ``"*"`` for all) that this method invalidates.
    invalidates: tuple[str, ...] = ()

    @property
    def checks_rev(self) -> bool:
        """Whether params carry the ``rev`` the caller last saw."""
        return self.mutating and "rev" in {
            f.name for f in dataclasses.fields(self.params_cls)
        }


class Registry:
    """Name -> `MethodSpec`."""

    def __init__(self) -> None:
        """Create an empty registry."""
        self._methods: dict[str, MethodSpec] = {}

    def method(
        self,
        name: str,
        *,
        params: type = NoParams,
        progress: bool = False,
        mutating: bool = False,
        dirties: bool = True,
        invalidates: tuple[str, ...] = (),
    ) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
        """Register the decorated function under `name`."""
        if invalidates and not mutating:
            raise ValueError(
                f"{name}: only mutating methods may declare invalidates"
            )
        if not dataclasses.is_dataclass(params):
            raise TypeError(f"{name}: params must be a dataclass")

        def decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
            if name in self._methods:
                raise ValueError(f"Method {name!r} is already registered")
            self._methods[name] = MethodSpec(
                name=name,
                handler=fn,
                params_cls=params,
                progress=progress,
                mutating=mutating,
                dirties=dirties,
                invalidates=tuple(invalidates),
            )
            return fn

        return decorator

    def get(self, name: str) -> MethodSpec:
        """Return the spec for `name`, or raise `NotFoundError`."""
        try:
            return self._methods[name]
        except KeyError:
            raise NotFoundError(f"Unknown method {name!r}.") from None

    def __contains__(self, name: str) -> bool:
        """Whether `name` is registered."""
        return name in self._methods

    def names(self) -> list[str]:
        """Return all method names, sorted."""
        return sorted(self._methods)

    def specs(self) -> list[MethodSpec]:
        """Return all specs, sorted by name."""
        return [self._methods[n] for n in self.names()]
