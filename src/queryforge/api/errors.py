"""One error shape for every endpoint and for the event stream."""

from __future__ import annotations

_STATUS = {
    "bad_request": 400,
    "not_found": 404,
    "too_large": 413,
    "unsupported_file": 415,
    "too_many_tables": 422,
    "busy": 429,
    "model_unavailable": 503,
    "sql_rejected": 400,
    "sql_error": 400,
    "timeout": 408,
    "internal": 500,
}


class ApiError(Exception):
    def __init__(self, code: str, message: str, hint: str | None = None) -> None:
        super().__init__(message)
        self.code, self.message, self.hint = code, message, hint
        self.status = _STATUS[code]

    def body(self) -> dict[str, str | None]:
        return {"code": self.code, "message": self.message, "hint": self.hint}
