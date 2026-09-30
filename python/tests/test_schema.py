import json

from base_app.rpc.schema import describe
from conftest import build_app


def test_describe_is_json_and_stable():
    registry, views = build_app()
    d = describe(registry, views)
    assert json.loads(json.dumps(d)) == d
    assert list(d["methods"]) == sorted(d["methods"])
    add = d["methods"]["items.add"]
    assert add["mutating"] and add["invalidates"] == [
        "items.list",
        "items.show",
        "items.page",
    ]
    assert add["params"] == [
        {"name": "id", "type": "int", "required": True},
        {"name": "text", "type": "str", "required": True},
        {"name": "rev", "type": "int | None", "required": False},
    ]
    assert d["views"]["items.page"]["inline"] is False
    assert d["methods"]["items.run"]["progress"] is True
    assert "views.fetch" in d["methods"] and "app.status" in d["views"]
