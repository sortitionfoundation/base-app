import json
import os
from pathlib import Path

from protocol_session import build_examples

EXAMPLES = Path(__file__).resolve().parents[2] / "protocol" / "examples.json"


def render():
    return json.dumps(build_examples(), indent=1, ensure_ascii=False) + "\n"


def test_protocol_examples_are_up_to_date():
    if os.environ.get("UPDATE_EXAMPLES"):
        EXAMPLES.write_text(render(), encoding="utf-8")
    assert EXAMPLES.read_text(encoding="utf-8") == render(), (
        "protocol/examples.json is stale; run with UPDATE_EXAMPLES=1"
    )
