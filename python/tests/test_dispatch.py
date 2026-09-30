import pytest

from base_app.rpc.dispatch import dispatch
from base_app.rpc.marshal import Bytes
from base_app.testing.harness import CallError


def test_unknown_method_is_not_found(app):
    res = app.raw("nope")
    assert res["ok"] is False
    assert res["error"]["kind"] == "not_found"
    assert "traceback" not in res["error"]


def test_envelope_validation(app):
    for bad in (None, [], {"v": 2, "t": "req", "id": "x", "method": "m"},
                {"v": 1, "t": "req", "id": 5, "method": "m"},
                {"v": 1, "t": "res", "id": "a", "method": "m"}):
        res = dispatch(app.registry, app.ctx, bad)
        assert res["ok"] is False and res["error"]["kind"] == "validation"
    assert dispatch(app.registry, app.ctx, {"id": "q"})["id"] == "q"


def test_param_validation_reports_fields(open_app):
    res = open_app.raw("items.add", {"id": "x", "text": 1, "bogus": 2})
    err = res["error"]
    assert err["kind"] == "validation"
    assert {e["field"] for e in err["data"]["errors"]} == {"id", "text", "bogus"}


def test_app_error_message_shown_verbatim_without_traceback(open_app):
    open_app.call("items.add", {"id": 1, "text": "a"})
    res = open_app.raw("items.add", {"id": 1, "text": "b"})
    assert res["error"]["kind"] == "user"
    assert res["error"]["message"] == "Item 1 exists"
    assert res["error"]["pytype"] == "UserError"
    assert "traceback" not in res["error"]


def test_internal_error_hides_detail_behind_traceback(app):
    res = app.raw("items.boom")
    err = res["error"]
    assert err["kind"] == "internal"
    assert err["message"] == "An unexpected error occurred."
    assert err["pytype"] == "ZeroDivisionError"
    assert "by zero" in err["detail"]
    assert "ZeroDivisionError" in err["traceback"]


def test_unmarshallable_result_is_an_internal_error_not_a_crash(app):
    res = app.raw("items.badresult")
    assert res["error"]["kind"] == "internal"
    assert res["error"]["pytype"] == "TypeError"


def test_success_envelope_has_timing(app):
    res = app.raw("app.ping")
    assert res["ok"] and res["v"] == 1 and res["t"] == "res"
    assert res["ms"] >= 0


def test_mutation_bumps_rev_marks_dirty_and_returns_views_inline(open_app):
    h = open_app
    before = h.ctx.rev
    h.fetch({"key": "items.list"})
    assert h.ctx.dirty is False
    m = h.call("items.add", {"id": 7, "text": "seven"})
    assert m["rev"] == before + 1 == h.ctx.rev
    assert m["dirty"] is True
    assert m["result"] == {"added": 7}
    assert m["views"]["items.list"]["items"] == [[7, "seven"]]
    assert m["views"]["items.list"]["rev"] == m["rev"]
    assert "app.status" in m["views"]  # invalidated by every mutation
    assert m["views"]["app.status"]["dirty"] is True


def test_parameterised_views_rebuilt_with_last_fetched_params(open_app):
    h = open_app
    h.call("items.add", {"id": 1, "text": "one"})
    h.fetch({"key": "items.show", "params": {"item_id": 1}})
    m = h.call("items.add", {"id": 2, "text": "two"})
    assert m["views"]["items.show"]["text"] == "one"
    # never-fetched params / non-inline views are reported as invalidated
    assert m["invalidated"] == ["items.page"]


def test_unfetched_parameterised_view_is_invalidated(open_app):
    m = open_app.call("items.add", {"id": 1, "text": "x"})
    assert set(m["invalidated"]) == {"items.show", "items.page"}


def test_view_whose_params_no_longer_resolve_becomes_invalidated(open_app):
    h = open_app
    h.call("items.add", {"id": 1, "text": "one"})
    h.ctx.active_views["items.show"] = {"item_id": 99}
    m = h.call("items.add", {"id": 2, "text": "two"})
    assert "items.show" in m["invalidated"]
    assert "items.show" not in h.ctx.active_views


def test_stale_rev_conflicts_and_changes_nothing(open_app):
    h = open_app
    rev = h.ctx.rev
    h.call("items.add", {"id": 1, "text": "a"})
    with pytest.raises(CallError) as ei:
        h.call("items.add", {"id": 2, "text": "b", "rev": rev})
    assert ei.value.kind == "conflict"
    assert ei.value.payload["data"] == {
        "expected_rev": rev,
        "current_rev": h.ctx.rev,
    }
    assert h.ctx.project.items == {1: "a"}
    h.call("items.add", {"id": 2, "text": "b", "rev": h.ctx.rev})
    assert h.ctx.project.items == {1: "a", 2: "b"}


def test_failed_mutating_call_does_not_bump_rev(open_app):
    h = open_app
    h.call("items.add", {"id": 1, "text": "a"})
    rev = h.ctx.rev
    assert h.raw("items.add", {"id": 1, "text": "dup"})["ok"] is False
    assert h.ctx.rev == rev


def test_progress_events_only_when_requested(open_app):
    h = open_app
    h.call("items.run")
    assert h.last_events == []
    req_id = h.request("items.run")["id"]  # ids are sequential
    h._next_id -= 1
    h.call("items.run", want_progress=True)
    kinds = [e["kind"] for e in h.last_events]
    assert kinds[0] == "snapshot"
    assert isinstance(h.last_events[0]["data"]["bytes"], Bytes)
    phases = [e["data"] for e in h.last_events if e["kind"] == "progress"]
    assert phases[0]["phase"] == "preparing"
    assert [(d["step"], d["steps"]) for d in phases[1:]] == [(1, 3), (2, 3), (3, 3)]
    assert {e["id"] for e in h.last_events} == {req_id}


def test_progress_handler_errors_still_become_envelopes(app):
    # No project open -> ctx.projects.snapshot() raises UserError inside.
    res = app.raw("items.run", want_progress=True)
    assert res["error"]["kind"] == "user"
