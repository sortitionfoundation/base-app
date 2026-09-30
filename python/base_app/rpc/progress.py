"""Progress reporting from inside a blocking handler.

The worker is single-threaded and the handler holds it, so progress is pushed
out synchronously through the ``emit`` callback (which calls
``self.postMessage`` in the worker). Fraction-only updates are throttled to
10 Hz; phase and step *changes* and completion are always delivered.
"""

import math
import time
from collections.abc import Callable
from typing import Any

from base_app.rpc.marshal import Bytes

Emit = Callable[[dict[str, Any]], None]

#: Minimum seconds between two fraction-only progress events.
MIN_INTERVAL = 0.1


class ProgressSink:
    """Emit ``evt`` envelopes for one in-flight request."""

    def __init__(
        self,
        rid: str,
        emit: Emit,
        *,
        enabled: bool = True,
        clock: Callable[[], float] = time.monotonic,
        min_interval: float = MIN_INTERVAL,
    ):
        """Bind to a request id and an envelope emitter."""
        self._rid = rid
        self._emit = emit
        self._enabled = enabled
        self._clock = clock
        self._min_interval = min_interval
        self._last_emit: float | None = None
        self._last_key: tuple | None = None

    def _send(self, kind: str, data: dict[str, Any]) -> None:
        if not self._enabled:
            return
        self._emit(
            {"v": 1, "t": "evt", "id": self._rid, "kind": kind, "data": data}
        )

    def report(
        self,
        phase: str,
        *,
        step: int | None = None,
        steps: int | None = None,
        fraction: float | None = None,
        detail: str | None = None,
        force: bool = False,
    ) -> None:
        """Report progress; throttled unless the phase/step changed."""
        if fraction is not None:
            fraction = min(1.0, max(0.0, float(fraction)))
        key = (phase, step, steps)
        changed = key != self._last_key
        now = self._clock()
        done = fraction is not None and fraction >= 1.0
        due = (
            self._last_emit is None
            or now - self._last_emit >= self._min_interval
        )
        if not (force or changed or done or due):
            return
        self._last_key = key
        self._last_emit = now
        data: dict[str, Any] = {
            "phase": phase,
            "step": step,
            "steps": steps,
            "fraction": fraction,
        }
        if detail is not None:
            data["detail"] = detail
        self._send("progress", data)

    def phase(self, name: str, detail: str | None = None) -> None:
        """Enter a new phase with unknown extent (always delivered)."""
        self.report(name, detail=detail, force=True)

    def log(self, message: str) -> None:
        """Emit a human-readable log line."""
        self._send("log", {"message": message})

    def snapshot(self, data: bytes) -> None:
        """Send a pre-run project snapshot (transferred, never throttled).

        The client keeps it so a cancel (worker terminate) can rehydrate.
        """
        self._send("snapshot", {"bytes": Bytes(data)})

    def as_groupselect_func(
        self, phase: str = "round", steps: int | None = None
    ) -> Callable[[float], None]:
        """Adapt to groupselect's ``progress_func(fraction)`` callback.

        groupselect v0.4.0 calls it once at the *start* of each round with
        ``(round + 1) / n_rounds`` (so 1/3, 2/3, 1.0 for three rounds: the
        last call already says 1.0, before the last round's work), and Legacy
        ~100 times with ``attempt / n_attempts`` (0.0 .. 0.99, never 1.0).
        With `steps` known, the fraction is mapped to the 1-based round that
        has just started so the UI can show "Round 2 of 3"; with
        ``steps=None`` the raw fraction is passed through (Legacy).
        """

        def progress_func(fraction: float) -> None:
            if steps:
                step = min(steps, max(1, math.ceil(fraction * steps - 1e-9)))
                self.report(phase, step=step, steps=steps, fraction=fraction)
            else:
                self.report(phase, fraction=fraction)

        return progress_func
