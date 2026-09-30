from base_app.rpc.worker_main import make_handler


def test_handler_posts_events_and_returns_response(open_app):
    h = open_app
    posted = []
    handle = make_handler(h.registry, h.ctx)
    req = h.request("items.run", {"steps": 2}, want_progress=True)
    res = handle(req, posted.append)
    assert res["ok"] and res["result"] == {"done": True}
    assert [e["kind"] for e in posted][0] == "snapshot"
    assert isinstance(posted[0]["data"]["bytes"], bytes)  # marshalled


def test_unsendable_result_is_reported_not_raised(open_app):
    h = open_app
    handle = make_handler(h.registry, h.ctx)
    res = handle(h.request("items.badresult"), lambda m: None)
    assert res["ok"] is False and res["error"]["kind"] == "internal"


def test_response_marshal_failure_is_caught(open_app, monkeypatch):
    import base_app.rpc.worker_main as wm

    h = open_app
    handle = make_handler(h.registry, h.ctx)
    calls = {"n": 0}
    real = wm.marshal

    def flaky(obj):
        calls["n"] += 1
        if obj.get("t") == "res" and obj.get("ok") is True:
            raise TypeError("boom")
        return real(obj)

    monkeypatch.setattr(wm, "marshal", flaky)
    res = handle(h.request("app.ping"), lambda m: None)
    assert res["error"]["message"] == "The result could not be sent to the page."


def test_denull_replaces_the_js_null_sentinel_everywhere():
    from base_app.rpc.worker_main import denull

    null = object()
    data = {"a": null, "b": [1, null, {"c": null}], "d": "x", "e": (null,)}
    out = denull(data, null)
    assert out == {"a": None, "b": [1, None, {"c": None}], "d": "x", "e": (null,)}
