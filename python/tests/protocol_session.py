"""A scripted session against the toy app, used as the wire-format spec.

`protocol/examples.json` (committed) is generated from this; a pytest
regenerates it and diffs, and the TypeScript tests validate the very same
file against the TS types -- so the two sides cannot drift apart silently.
"""

from typing import Any

from base_app.context import BaseContext
from base_app.testing.harness import Harness
from conftest import APP_ID, APP_VERSION, ToyProject, build_app


def _normalise(res: dict[str, Any]) -> dict[str, Any]:
    res = dict(res)
    if "ms" in res:
        res["ms"] = 0
    err = res.get("error")
    if err:
        err = dict(err)
        for volatile in ("traceback", "detail"):
            if volatile in err:
                err[volatile] = f"<{volatile}>"
        res["error"] = err
    return res


def build_examples() -> list[dict[str, Any]]:
    registry, views = build_app()
    h = Harness(registry, BaseContext(ToyProject, APP_ID, APP_VERSION, views))
    out: list[dict[str, Any]] = []

    def step(name, method, params=None, *, progress=False, rev=None):
        if rev is not None:
            params = {**(params or {}), "rev": rev}
        req = h.request(method, params, want_progress=progress)
        h._next_id -= 1  # `raw` builds its own request with the same id
        res = h.raw(method, params, want_progress=progress)
        events = [
            e for e in h.last_events if e["kind"] != "snapshot"
        ]  # snapshot payloads are bytes; covered by unit tests
        entry: dict[str, Any] = {"name": name, "request": req}
        if events:
            entry["events"] = events
        entry["response"] = _normalise(res)
        out.append(entry)

    step("ping", "app.ping")
    step("new project", "project.new")
    step("add item", "items.add", {"id": 1, "text": "one"})
    step(
        "fetch views",
        "views.fetch",
        {
            "requests": [
                {"key": "items.list"},
                {"key": "items.show", "params": {"item_id": 1}},
            ]
        },
    )
    step("add item, views inline", "items.add", {"id": 2, "text": "two"})
    step("user error", "items.add", {"id": 2, "text": "again"})
    step("validation error", "items.add", {"id": "x", "bogus": 1})
    step("unknown method", "nope")
    step("internal error", "items.boom")
    step("stale rev conflicts", "items.add", {"id": 3, "text": "t"}, rev=1)
    step("progress", "items.run", {"steps": 3}, progress=True)
    return out
