from base_app.rpc.progress import ProgressSink


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


def make(**kw):
    events, clock = [], Clock()
    sink = ProgressSink("c1", events.append, clock=clock, **kw)
    return sink, events, clock


def test_envelope_shape():
    sink, events, _ = make()
    sink.report("round", step=1, steps=3, fraction=0.0)
    assert events == [
        {
            "v": 1,
            "t": "evt",
            "id": "c1",
            "kind": "progress",
            "data": {"phase": "round", "step": 1, "steps": 3, "fraction": 0.0},
        }
    ]


def test_fraction_only_updates_are_throttled_to_10hz():
    sink, events, clock = make()
    for i in range(100):  # 100 updates over one second
        clock.t = i * 0.01
        sink.report("legacy", fraction=i / 100)
    assert 9 <= len(events) <= 11


def test_phase_and_step_changes_and_completion_are_never_dropped():
    sink, events, clock = make()
    sink.report("a", fraction=0.1)
    sink.report("a", fraction=0.2)  # throttled (same instant)
    sink.report("b", fraction=0.3)  # phase change
    sink.report("b", step=2, steps=3, fraction=0.4)  # step change
    sink.report("b", step=2, steps=3, fraction=1.0)  # completion
    assert [e["data"]["phase"] for e in events] == ["a", "b", "b", "b"]
    assert events[-1]["data"]["fraction"] == 1.0


def test_fraction_is_clamped():
    sink, events, _ = make()
    sink.report("p", fraction=1.7)
    assert events[0]["data"]["fraction"] == 1.0


def test_groupselect_three_calls_map_to_round_1_2_3():
    sink, events, _ = make()
    func = sink.as_groupselect_func("round", steps=3)
    for f in (1 / 3, 2 / 3, 1.0):  # what groupselect 0.4.0 reports
        func(f)
    assert [(e["data"]["step"], e["data"]["steps"]) for e in events] == [
        (1, 3),
        (2, 3),
        (3, 3),
    ]


def test_groupselect_legacy_passes_raw_fraction():
    sink, events, clock = make()
    func = sink.as_groupselect_func("attempt")
    for i in range(100):
        clock.t += 0.2
        func(i / 100)
    assert len(events) == 100
    assert events[0]["data"]["fraction"] == 0.0
    assert events[-1]["data"]["fraction"] == 0.99  # never reaches 1.0
    assert events[0]["data"]["steps"] is None


def test_disabled_sink_emits_nothing():
    sink, events, _ = make(enabled=False)
    sink.phase("x")
    sink.log("y")
    sink.snapshot(b"z")
    assert events == []


def test_snapshot_and_log_kinds():
    sink, events, _ = make()
    sink.snapshot(b"abc")
    sink.log("hello")
    assert events[0]["kind"] == "snapshot"
    assert events[0]["data"]["bytes"].data == b"abc"
    assert events[1] == {
        "v": 1,
        "t": "evt",
        "id": "c1",
        "kind": "log",
        "data": {"message": "hello"},
    }
