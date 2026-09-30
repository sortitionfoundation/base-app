"""In-process harness: dispatch envelopes without a browser or Pyodide.

::

    h = Harness(registry, ctx)
    result = h.call("project.new")
    assert h.last_events == []
"""

from typing import Any

from base_app.rpc.dispatch import dispatch
from base_app.rpc.marshal import Bytes


class CallError(Exception):
    """A call returned ``ok: false``; `payload` is its error payload."""

    def __init__(self, payload: dict[str, Any]):
        """Keep the raw payload for assertions."""
        super().__init__(f"{payload['kind']}: {payload['message']}")
        self.payload = payload

    @property
    def kind(self) -> str:
        """The error kind."""
        return self.payload["kind"]


class Harness:
    """Call registered methods exactly as the worker would."""

    def __init__(self, registry: Any, ctx: Any):
        """Bind to a registry and a context."""
        self.registry = registry
        self.ctx = ctx
        self.events: list[dict[str, Any]] = []
        self.last_events: list[dict[str, Any]] = []
        self._next_id = 0

    def request(
        self,
        method: str,
        params: Any = None,
        *,
        want_progress: bool = False,
    ) -> dict[str, Any]:
        """Build a request envelope."""
        self._next_id += 1
        env: dict[str, Any] = {
            "v": 1,
            "t": "req",
            "id": f"c{self._next_id}",
            "method": method,
            "params": params if params is not None else {},
        }
        if want_progress:
            env["wantProgress"] = True
        return env

    def raw(
        self,
        method: str,
        params: Any = None,
        *,
        want_progress: bool = False,
    ) -> dict[str, Any]:
        """Dispatch and return the full response envelope."""
        env = self.request(method, params, want_progress=want_progress)
        self.last_events = []

        def emit(event: dict[str, Any]) -> None:
            self.last_events.append(event)
            self.events.append(event)

        return dispatch(self.registry, self.ctx, env, emit)

    def call(
        self,
        method: str,
        params: Any = None,
        *,
        want_progress: bool = False,
    ) -> Any:
        """Dispatch; return ``result`` or raise `CallError`."""
        res = self.raw(method, params, want_progress=want_progress)
        if not res["ok"]:
            raise CallError(res["error"])
        return res["result"]

    def fetch(self, *requests: dict[str, Any]) -> dict[str, Any]:
        """Call ``views.fetch``; return ``{ref: view}`` (raises on errors)."""
        result = self.call("views.fetch", {"requests": list(requests)})
        out = {}
        for ref, entry in result["views"].items():
            if not entry["ok"]:
                raise CallError(entry["error"])
            out[ref] = entry["view"]
        return out


__all__ = ["CallError", "Harness", "Bytes"]
