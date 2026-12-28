"""FastAPI application. Binds to 127.0.0.1 only; see `main`."""

from __future__ import annotations

import json
import os
from collections.abc import AsyncIterator, Generator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import anyio.to_thread
from fastapi import FastAPI, File, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException
from starlette.types import Receive, Scope, Send

from queryforge import __version__
from queryforge.api import schemas
from queryforge.api.catalog import UPLOAD_MINUTES, Catalog
from queryforge.api.errors import ApiError
from queryforge.api.model_host import ModelHost
from queryforge.api.saved import SavedRuns
from queryforge.api.sql_service import SqlService
from queryforge.api.stream import Pipeline, result_payload
from queryforge.api.uploads import MAX_CSV_FILES, MAX_SQLITE, create_upload
from queryforge.config import REPO, data_dir
from queryforge.sql.execute import SqlError, SqlTimeout
from queryforge.sql.guard import SqlRejected

PORT = 8101
WARM = "formula_1"  # the database the page opens on
DEV_ORIGINS = ["http://127.0.0.1:8201", "http://localhost:8201"]


def _report(reports: Path, name: str, empty: dict[str, Any]) -> dict[str, Any]:
    path = reports / f"{name}.json"
    if not path.is_file():
        return empty
    loaded: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return loaded


class ClosingStream(StreamingResponse):
    """Closes its generator however the response ends. Starlette only stops reading it when a visitor
    leaves, so whatever the generator holds would stay held."""

    def __init__(self, events: Generator[str], headers: dict[str, str]) -> None:
        super().__init__(events, media_type="text/event-stream", headers=headers)
        self.events = events

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            with anyio.CancelScope(shield=True):
                await anyio.to_thread.run_sync(self.events.close)


def create_app(data: Path | None = None, reports: Path = REPO / "reports", model: ModelHost | None = None) -> FastAPI:
    data = data or data_dir()
    catalog = Catalog(data)
    host = model or ModelHost()
    saved = SavedRuns(data, reports)
    sql = SqlService()
    pipeline = Pipeline(catalog, host, saved, sql)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        if any(info.id == WARM for info in catalog.list()):  # the demo's database: list it now
            saved.examples(WARM, host.config.stage)
        yield
        sql.close()

    app = FastAPI(title="QueryForge", version=__version__, lifespan=lifespan)
    app.state.sql = sql
    dev = os.environ.get("QUERYFORGE_DEV") == "1"
    if dev:
        app.add_middleware(CORSMiddleware, allow_origins=DEV_ORIGINS, allow_methods=["*"], allow_headers=["*"])
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])

    @app.middleware("http")
    async def same_origin(request: Request, call_next: Any) -> Any:
        origin = request.headers.get("origin")
        if request.method in ("POST", "DELETE") and origin:
            if urlsplit(origin).netloc != request.headers.get("host") and not (dev and origin in DEV_ORIGINS):
                return _error(ApiError("bad_request", "Cross-origin requests are not allowed."))
        return await call_next(request)

    def _error(error: ApiError) -> JSONResponse:
        return JSONResponse({"error": error.body()}, status_code=error.status)

    @app.exception_handler(ApiError)
    async def api_error(_: Request, error: ApiError) -> JSONResponse:
        return _error(error)

    @app.exception_handler(RequestValidationError)
    async def invalid(_: Request, error: RequestValidationError) -> JSONResponse:
        first = error.errors()[0]
        where = ".".join(str(p) for p in first["loc"][1:])
        return _error(ApiError("bad_request", f"{where}: {first['msg']}"))

    @app.exception_handler(HTTPException)
    async def http_error(_: Request, error: HTTPException) -> JSONResponse:
        code = "not_found" if error.status_code == 404 else "bad_request"
        body = {"code": code, "message": str(error.detail), "hint": None}
        return JSONResponse({"error": body}, status_code=error.status_code)

    @app.get("/api/health")
    def health() -> schemas.Health:
        return schemas.Health(status="ok", model=host.info(), version=__version__)

    @app.get("/api/databases")
    def databases() -> schemas.Databases:
        return schemas.Databases(databases=catalog.list())

    @app.get("/api/databases/{db_id}/schema")
    def schema(db_id: str) -> schemas.SchemaInfo:
        return catalog.schema_info(db_id)

    @app.get("/api/databases/{db_id}/tables/{table}/rows")
    def rows(db_id: str, table: str, limit: int = 20) -> schemas.TableRows:
        return catalog.rows(db_id, table, max(1, min(limit, 100)))

    @app.get("/api/databases/{db_id}/examples")
    def examples(db_id: str) -> schemas.Examples:
        catalog.get(db_id)
        return schemas.Examples(examples=saved.examples(db_id, host.config.stage))

    @app.get("/api/databases/{db_id}/examples/{example_id}/reference")
    def reference(db_id: str, example_id: str) -> schemas.Reference:
        gold = saved.reference_sql(db_id, example_id)
        if gold is None:
            raise ApiError("not_found", "There is no reference answer for that example.")
        try:
            result = sql.run(catalog.get(db_id).path, gold)
        except (SqlError, SqlTimeout, SqlRejected) as error:
            raise ApiError("sql_error", f"The reference query did not run: {error}") from error
        return schemas.Reference(sql=gold, result=result_payload(result))

    @app.post("/api/uploads", status_code=201)
    def upload(files: list[UploadFile] = File(...)) -> schemas.UploadInfo:
        if len(files) > MAX_CSV_FILES:
            raise ApiError("bad_request", f"At most {MAX_CSV_FILES} files.")
        catalog.expire()
        contents = [(f.filename or "file", f.file.read(MAX_SQLITE + 1)) for f in files]
        item = create_upload(catalog.uploads, contents)
        catalog.add(item)
        info = catalog.schema_info(item.id)
        expires = catalog.info(item).expires_at
        assert expires is not None and UPLOAD_MINUTES
        return schemas.UploadInfo(**info.model_dump(), expires_at=expires, warnings=item.warnings)

    @app.delete("/api/databases/{db_id}", status_code=204)
    def delete(db_id: str) -> Response:
        catalog.delete(db_id)
        return Response(status_code=204)

    def stream(events: Any) -> StreamingResponse:
        headers = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
        return ClosingStream(events, headers)

    @app.post("/api/ask")
    def ask(request: schemas.AskRequest) -> StreamingResponse:
        catalog.get(request.database_id)
        return stream(pipeline.ask(request))

    @app.post("/api/run")
    def run(request: schemas.RunRequest) -> StreamingResponse:
        catalog.get(request.database_id)
        return stream(pipeline.run(request))

    @app.get("/api/replay")
    def replay() -> schemas.Replay:
        items = _report(reports, "replay", {"items": []})["items"]
        keys = schemas.ReplayItem.model_fields
        return schemas.Replay(items=[{k: i[k] for k in keys} for i in items])

    @app.get("/api/replay/{item_id}")
    def replay_item(item_id: str) -> dict[str, Any]:
        for item in _report(reports, "replay", {"items": []})["items"]:
            if item["id"] == item_id:
                return dict(item)
        raise ApiError("not_found", "No such replay.")

    @app.get("/api/training")
    def training() -> schemas.Training:
        return schemas.Training(**_report(reports, "training", {"sft": [], "grpo": [], "run_ids": []}))

    @app.get("/api/results")
    def results() -> schemas.Results:
        empty = {
            "main_table": [], "references": [], "metric_check": {}, "lucky_cases": [], "failures": [],
            "generated_from": [],
        }
        return schemas.Results(**_report(reports, "results", empty))

    web = REPO / "web" / "dist"
    if web.is_dir():
        app.mount("/", StaticFiles(directory=web, html=True), name="web")
    return app


def main() -> None:
    import uvicorn

    uvicorn.run(create_app(), host="127.0.0.1", port=PORT)


if __name__ == "__main__":
    main()
