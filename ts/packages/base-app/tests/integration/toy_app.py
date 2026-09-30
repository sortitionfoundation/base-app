"""A toy app for the in-Pyodide integration test (self-contained)."""

import time
from dataclasses import dataclass
from typing import Any, Self

from base_app.context import BaseContext
from base_app.errors import UserError
from base_app.project.base import BaseProject
from base_app.project.keys import dump_int_keys, load_int_keys
from base_app.rpc.builtin import install_builtin
from base_app.rpc.marshal import Bytes
from base_app.rpc.registry import Registry
from base_app.views.registry import ViewRegistry


class ToyProject(BaseProject):
    SCHEMA_VERSION = 2
    FILE_EXTENSION = ".toy"

    def __init__(self, items=None):
        self.items: dict[int, str] = items or {}

    def to_dict(self) -> dict[str, Any]:
        return {"items": dump_int_keys(self.items)}

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Self:
        return cls(load_int_keys(data["items"]))

    @classmethod
    def migrations(cls):
        return {}


@dataclass
class AddParams:
    id: int
    text: str


@dataclass
class SpinParams:
    seconds: float = 1.0
    every: float = 0.25


@dataclass
class EchoParams:
    data: bytes


registry, views = Registry(), ViewRegistry()
install_builtin(registry, views)


@views.view("items.list")
def items_list(ctx, _p):
    return {"items": [[k, v] for k, v in sorted(ctx.project.items.items())]}


@registry.method("items.add", params=AddParams, mutating=True, invalidates=("items.list",))
def items_add(ctx, p: AddParams):
    if p.id in ctx.project.items:
        raise UserError(f"Item {p.id} exists")
    ctx.project.items[p.id] = p.text
    return {"added": p.id}


@registry.method("echo.bytes", params=EchoParams)
def echo_bytes(ctx, p: EchoParams):
    return {"n": len(p.data), "first": p.data[0] if p.data else None, "bytes": Bytes(p.data[::-1])}


@registry.method("items.boom")
def items_boom(ctx, _p):
    return 1 // 0


@registry.method("busy.spin", params=SpinParams, progress=True)
def busy_spin(ctx, p: SpinParams, progress):
    """Hold the (single) thread in a pure-Python loop, reporting as we go."""
    if ctx.projects.is_open:
        progress.snapshot(ctx.projects.snapshot())
    end = time.perf_counter() + p.seconds
    n = 0
    while time.perf_counter() < end:
        n += 1
        progress.report("spin", step=1, steps=1, fraction=(p.seconds - (end - time.perf_counter())) / p.seconds)
        t = time.perf_counter() + p.every
        while time.perf_counter() < t and time.perf_counter() < end:
            pass
    return {"done": True}


def make_context():
    return BaseContext(ToyProject, "Toy", "1.0.0", views)


def warmup():
    make_context().status()
