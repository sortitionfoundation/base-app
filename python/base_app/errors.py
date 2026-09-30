"""Application errors, and the RPC error kind each one maps to.

`AppError` subclasses are *expected* conditions: their message is safe to
show to the user verbatim. Anything else raised inside a handler is treated
as an internal error and gets a generic message plus a traceback that the UI
only shows behind a "Details" disclosure.
"""

from typing import Any


class AppError(Exception):
    """Base class for errors whose message is safe to display verbatim."""

    #: The RPC error kind (see `RpcErrorKind` in the TypeScript protocol).
    kind: str = "user"

    def __init__(self, message: str, data: dict[str, Any] | None = None):
        """Store the user-facing message and optional structured data."""
        super().__init__(message)
        self.data: dict[str, Any] | None = data


class UserError(AppError):
    """The user asked for something that cannot be done; say why."""

    kind = "user"


class ValidationError(AppError):
    """Request parameters are malformed.

    `data["errors"]` is a list of ``{"field": str, "message": str}``.
    """

    kind = "validation"


class NotFoundError(AppError):
    """A referenced method, view, setup, allocation, ... does not exist."""

    kind = "not_found"


class ConflictError(AppError):
    """The request was made against a stale revision of the state."""

    kind = "conflict"


class CancelledError(AppError):
    """A long-running call was cancelled."""

    kind = "cancelled"
