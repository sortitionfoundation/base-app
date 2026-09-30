"""Generic row/column windowing and the ``dataToken`` for paged tables."""

import hashlib
import json
from dataclasses import dataclass
from typing import Any

DEFAULT_MAX_ROWS = 1000
DEFAULT_MAX_COLS = 500


@dataclass(frozen=True)
class Window:
    """A clamped half-open rectangle ``[row0, row1) x [col0, col1)``."""

    row0: int
    row1: int
    col0: int
    col1: int

    @property
    def rows(self) -> int:
        """Number of rows in the window."""
        return self.row1 - self.row0

    @property
    def cols(self) -> int:
        """Number of columns in the window."""
        return self.col1 - self.col0


def clamp_window(
    n_rows: int,
    n_cols: int,
    row0: int = 0,
    rows: int | None = None,
    col0: int = 0,
    cols: int | None = None,
    *,
    max_rows: int = DEFAULT_MAX_ROWS,
    max_cols: int = DEFAULT_MAX_COLS,
) -> Window:
    """Clamp a requested window to the table and to per-call maxima.

    Out-of-range requests are not errors (a client scrolling past a table
    that just shrank is normal); they yield an empty or shortened window.
    ``rows=None`` / ``cols=None`` mean "as many as allowed".
    """
    r0 = min(max(row0, 0), n_rows)
    want_rows = max_rows if rows is None else max(rows, 0)
    r1 = min(n_rows, r0 + min(want_rows, max_rows))
    c0 = min(max(col0, 0), n_cols)
    want_cols = max_cols if cols is None else max(cols, 0)
    c1 = min(n_cols, c0 + min(want_cols, max_cols))
    return Window(r0, r1, c0, c1)


def _canonical(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            str(k): _canonical(v)
            for k, v in sorted(value.items(), key=lambda kv: str(kv[0]))
        }
    if isinstance(value, (list, tuple)):
        return [_canonical(v) for v in value]
    if isinstance(value, (set, frozenset)):
        return sorted(_canonical(v) for v in value)
    if isinstance(value, bytes):
        return {"__bytes__": hashlib.sha1(value).hexdigest()}
    return value


def data_token(*parts: Any) -> str:
    """Return a stable hex token identifying the data behind a table.

    Clients cache windows keyed by this token and discard responses whose
    echoed token no longer matches. Pass everything the content depends on
    (source identity, file config, column naming, ...) and nothing volatile
    (like ``rev``).
    """
    blob = json.dumps(
        _canonical(list(parts)),
        separators=(",", ":"),
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.sha1(blob.encode("utf-8")).hexdigest()
