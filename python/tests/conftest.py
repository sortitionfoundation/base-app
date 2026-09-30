"""A toy app built on base_app, used to test the whole stack."""

from dataclasses import dataclass, field
from typing import Any, Self

import pytest
from hypothesis import HealthCheck, settings

from base_app.context import BaseContext
from base_app.errors import NotFoundError, UserError
from base_app.project.base import BaseProject
from base_app.project.keys import dump_int_keys, load_int_keys
from base_app.rpc.builtin import install_builtin
from base_app.rpc.registry import Registry
from base_app.testing.harness import Harness
from base_app.views.registry import ViewRegistry

settings.register_profile(
    "default", deadline=None, suppress_health_check=[HealthCheck.too_slow]
)
settings.load_profile("default")

APP_ID = "Toy"
APP_VERSION = "1.2.3"


class ToyProject(BaseProject):
    """Int-keyed items plus a note; schema 2 (v1 had a list of items)."""

    SCHEMA_VERSION = 2
    FILE_EXTENSION = ".toy"

    def __init__(self, items=None, note=""):
        self.items: dict[int, str] = items or {}
        self.note = note

    def to_dict(self) -> dict[str, Any]:
        return {"items": dump_int_keys(self.items), "note": self.note}

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Self:
        return cls(load_int_keys(data["items"]), data["note"])

    @classmethod
    def migrations(cls):
        def v1_to_v2(data):
            data["items"] = {str(i): v for i, v in enumerate(data["items"])}
            return data

        return {1: v1_to_v2}

    def __eq__(self, other):
        return (
            isinstance(other, ToyProject)
            and self.items == other.items
            and self.note == other.note
        )


@dataclass
class AddParams:
    id: int
    text: str
    rev: int | None = None


@dataclass
class PageParams:
    row0: int = 0
    rows: int = 2


@dataclass
class ShowParams:
    item_id: int


@dataclass
class RunParams:
    steps: int = 3
    times: list[float] = field(default_factory=list)


def build_app():
    registry, views = Registry(), ViewRegistry()
    install_builtin(registry, views)

    @views.view("items.list")
    def items_list(ctx, _p):
        return {"items": [[k, v] for k, v in ctx.project.items.items()]}

    @views.view("items.show", params=ShowParams)
    def items_show(ctx, p: ShowParams):
        try:
            return {"text": ctx.project.items[p.item_id]}
        except KeyError:
            raise NotFoundError(f"No item {p.item_id}") from None

    @views.view("items.page", params=PageParams, inline=False)
    def items_page(ctx, p: PageParams):
        rows = list(ctx.project.items.items())[p.row0 : p.row0 + p.rows]
        return {"rows": rows}

    @registry.method(
        "items.add",
        params=AddParams,
        mutating=True,
        invalidates=("items.list", "items.show", "items.page"),
    )
    def items_add(ctx, p: AddParams):
        if p.id in ctx.project.items:
            raise UserError(f"Item {p.id} exists")
        ctx.project.items[p.id] = p.text
        return {"added": p.id}

    @registry.method("items.boom")
    def items_boom(ctx, _p):
        return 1 // 0

    @registry.method("items.badresult")
    def items_badresult(ctx, _p):
        return {"x": {1, 2}}

    @registry.method("items.run", params=RunParams, progress=True)
    def items_run(ctx, p: RunParams, progress):
        progress.snapshot(ctx.projects.snapshot())
        progress.phase("preparing")
        func = progress.as_groupselect_func("round", steps=p.steps)
        for i in range(p.steps):
            func((i + 1) / p.steps)  # as groupselect 0.4.0 does
        return {"done": True}

    return registry, views


@pytest.fixture
def app():
    registry, views = build_app()
    ctx = BaseContext(ToyProject, APP_ID, APP_VERSION, views)
    return Harness(registry, ctx)


@pytest.fixture
def open_app(app):
    app.call("project.new")
    return app
