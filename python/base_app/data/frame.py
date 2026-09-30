"""DataFrame -> column-major string window.

Participant data is ``dtype=str`` throughout, so there is no numeric fast
path to preserve: cells are sent as short strings (``None`` for missing) in
column-major order, which is how a virtualised grid reads them.
"""

from typing import Any

from base_app.views.window import Window, clamp_window


def frame_window(
    df: Any,
    row0: int = 0,
    rows: int | None = None,
    col0: int = 0,
    cols: int | None = None,
    **limits: int,
) -> dict[str, Any]:
    """Return a window of `df` as plain, structured-clone-safe data.

    ::

        {"row0": int, "rowLabels": [str], "cols": [label],
         "cells": [[str | None]]}        # cells[c][r], COLUMN-major

    Row labels are the DataFrame's index values as strings; column labels
    are passed through (ints stay ints) so the client can key on them.
    """
    import pandas as pd

    win: Window = clamp_window(
        len(df.index), len(df.columns), row0, rows, col0, cols, **limits
    )
    part = df.iloc[win.row0 : win.row1, win.col0 : win.col1]
    cells = []
    for i in range(part.shape[1]):
        column = part.iloc[:, i]
        mask = column.isna()
        cells.append(
            [
                None if missing else str(value)
                for value, missing in zip(column.tolist(), mask.tolist())
            ]
        )
    return {
        "row0": win.row0,
        "rowLabels": [str(label) for label in part.index.tolist()],
        "cols": [_plain(c) for c in part.columns.tolist()],
        "cells": cells,
    }


def _plain(label: Any) -> Any:
    item = getattr(label, "item", None)
    return item() if callable(item) else label
