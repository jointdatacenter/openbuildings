import asyncio
import logging
from contextlib import asynccontextmanager

logging.basicConfig(level=logging.INFO)
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
from backend.app.api.buildings import router, _duckdb_executor
from backend.app.api.datasources import router as datasources_router
from backend.app.api.tiles import router as tiles_router
from backend.app.core.config import OVERTURE_RELEASE, INDEX_PATH, LOCAL_DB_PATH, CDN_BASE_URL, CAMP_MANIFEST_URL

logger = logging.getLogger(__name__)


def _warmup_local_db():
    """Pre-load the local DuckDB connection + spatial extension to avoid 6s first-query latency."""
    if not LOCAL_DB_PATH.exists():
        return
    try:
        from backend.app.core.duckdb import get_local_connection
        con = get_local_connection(str(LOCAL_DB_PATH))
        # Run a trivial query to confirm the spatial extension is loaded and the index is warm
        con.execute("SELECT 1 FROM buildings LIMIT 1").fetchone()
        logger.info("Local DuckDB warmed up: %s", LOCAL_DB_PATH)
    except Exception:
        logger.exception("Local DuckDB warmup failed (will fall back to S3 on queries)")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Warm up in the DuckDB executor thread so the singleton is created in the right thread
    await asyncio.get_running_loop().run_in_executor(_duckdb_executor, _warmup_local_db)
    yield
    _duckdb_executor.shutdown(wait=False)


app = FastAPI(title="Overture Buildings Explorer", lifespan=lifespan)

app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)
app.include_router(datasources_router)
app.include_router(tiles_router)

@app.get("/api/health")
async def health():
    return {
        "status": "ok",
        "overture_release": OVERTURE_RELEASE,
        "data_ready": INDEX_PATH.exists(),
    }

@app.get("/api/config")
async def config():
    return {
        "cdn_base_url": CDN_BASE_URL,
        "camp_manifest_url": CAMP_MANIFEST_URL,
    }

frontend_dist = Path(__file__).parent.parent.parent / "frontend" / "dist"
if frontend_dist.exists():
    app.mount("/assets", StaticFiles(directory=frontend_dist / "assets"), name="assets")

    @app.get("/{path:path}")
    async def serve_spa(path: str):
        if path.startswith("api/"):
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        file_path = frontend_dist / path
        if file_path.exists() and file_path.is_file():
            return FileResponse(file_path)
        return FileResponse(frontend_dist / "index.html")
