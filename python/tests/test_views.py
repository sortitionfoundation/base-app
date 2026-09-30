from dataclasses import dataclass

import pytest

from base_app.context import BaseContext
from base_app.errors import NotFoundError, ValidationError
from base_app.testing.harness import CallError
from base_app.views.registry import ALL, ViewRegistry
from conftest import APP_ID, APP_VERSION, ToyProject, build_app


def test_views_are_stamped_with_key_and_rev(open_app):
    v = open_app.fetch({"key": "items.list"})["items.list"]
    assert v["key"] == "items.list" and v["rev"] == open_app.ctx.rev


def test_batch_uses_refs_and_reports_per_view_errors(open_app):
    h = open_app
    res = h.call(
        "views.fetch",
        {
            "requests": [
                {"key": "items.list"},
                {"key": "items.show", "params": {"item_id": 1}, "ref": "a"},
                {"key": "items.show", "params": {"item_id": 2}, "ref": "b"},
                {"key": "nope", "ref": "c"},
                {"key": "items.show", "params": {"item_id": "x"}, "ref": "d"},
            ]
        },
    )
    views = res["views"]
    assert views["items.list"]["ok"]
    assert views["a"]["ok"] is False and views["a"]["error"]["kind"] == "not_found"
    assert views["c"]["error"]["kind"] == "not_found"
    assert views["d"]["error"]["kind"] == "validation"
    assert res["rev"] == h.ctx.rev


def test_duplicate_refs_rejected(open_app):
    with pytest.raises(CallError) as ei:
        open_app.call("views.fetch", {"requests": [{"key": "items.list"}, {"key": "items.list"}]})
    assert ei.value.kind == "validation"


def test_fetch_remembers_params_only_for_inline_parameterised_views(open_app):
    h = open_app
    h.call("items.add", {"id": 1, "text": "a"})
    h.fetch(
        {"key": "items.list"},
        {"key": "items.show", "params": {"item_id": 1}},
        {"key": "items.page", "params": {"row0": 0}},
    )
    assert h.ctx.active_views == {"items.show": {"item_id": 1}}


def test_builders_may_not_set_reserved_fields():
    views = ViewRegistry()

    @views.view("bad")
    def bad(ctx, p):
        return {"rev": 1}

    ctx = BaseContext(ToyProject, APP_ID, APP_VERSION, views)
    with pytest.raises(TypeError, match="reserved"):
        views.build(ctx, "bad")


def test_builders_must_return_dicts():
    views = ViewRegistry()
    views.view("lst")(lambda ctx, p: [1])
    with pytest.raises(TypeError, match="must return a dict"):
        views.build(BaseContext(ToyProject, APP_ID, APP_VERSION, views), "lst")


def test_duplicate_registration_and_unknown_invalidates():
    views = ViewRegistry()
    views.view("a")(lambda c, p: {})
    with pytest.raises(ValueError, match="already"):
        views.view("a")(lambda c, p: {})
    ctx = BaseContext(ToyProject, APP_ID, APP_VERSION, views)
    with pytest.raises(NotFoundError):
        views.build_invalidated(ctx, ("missing",))


def test_star_invalidates_everything_registered(open_app):
    views, invalidated = open_app.ctx.views.build_invalidated(open_app.ctx, (ALL,))
    assert set(views) == {"app.status", "items.list"}
    assert set(invalidated) == {"items.show", "items.page"}


def test_open_and_close_invalidate_all_and_forget_params(open_app):
    h = open_app
    h.call("items.add", {"id": 1, "text": "a"})
    h.fetch({"key": "items.show", "params": {"item_id": 1}})
    raw = h.call("project.save")["result"]["bytes"]
    m = h.call("project.open", {"bytes": raw, "file_name": "x.toy"})
    assert m["dirty"] is False
    assert h.ctx.active_views == {}
    assert m["views"]["items.list"]["items"] == [[1, "a"]]
    assert "items.show" in m["invalidated"]
    m = h.call("project.close")
    assert m["views"]["app.status"]["status"] == "closed"


def test_app_status_view_uses_the_context_hook(open_app):
    class Ctx(BaseContext):
        def status(self):
            return {**super().status(), "extra": 7}

    registry, views = build_app()
    from base_app.testing.harness import Harness

    h = Harness(registry, Ctx(ToyProject, APP_ID, APP_VERSION, views))
    h.call("project.new")
    view = h.fetch({"key": "app.status"})["app.status"]
    assert view["extra"] == 7 and view["status"] == "open"
