import asyncio
import json
import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Generator
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from backend.app.models.schemas import BuildingQuery
from backend.app.core.queries import query_buildings, query_stats
from backend.app.core.obm import query_obm_buildings, query_obm_stats
from backend.app.core.config import OVERTURE_RELEASE, OBM_RELEASE

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api")

# Single-worker executor: serialises all DuckDB calls so the singleton connection
# is never accessed from two threads simultaneously (prevents SIGILL crashes).
_duckdb_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="duckdb")


def _dispatch_stats(geometry: dict, limit: int, source: str) -> dict:
    if source == "obm":
        return query_obm_stats(geometry, limit)
    stats = query_stats(geometry, limit)
    stats["data_source"] = "overture"
    return stats


def _dispatch_query(geometry: dict, limit: int, source: str) -> dict:
    if source == "obm":
        return query_obm_buildings(geometry, limit)
    return query_buildings(geometry, limit)


@router.post("/buildings/stats")
async def get_building_stats(query: BuildingQuery):
    try:
        stats = await asyncio.get_running_loop().run_in_executor(
            _duckdb_executor, _dispatch_stats, query.geometry, query.limit, query.source
        )
    except Exception as e:
        logger.exception("buildings/stats query failed")
        raise HTTPException(status_code=500, detail=str(e))
    if query.source == "obm":
        stats["obm_release"] = OBM_RELEASE
    else:
        stats["overture_release"] = OVERTURE_RELEASE

    # Cache geometry so tile endpoints can clip buildings to the selected area
    from backend.app.api.tiles import store_geometry
    stats["geom_key"] = store_geometry(query.geometry)
    return stats


def _stream_geojson(geojson: dict) -> Generator[bytes, None, None]:
    """Yield GeoJSON FeatureCollection as chunks to avoid buffering the full response."""
    features = geojson.get("features", [])
    yield b'{"type":"FeatureCollection","features":['
    for i, feature in enumerate(features):
        if i > 0:
            yield b","
        yield json.dumps(feature, separators=(",", ":")).encode()
    yield b"]}"


@router.post("/export")
async def export_buildings(query: BuildingQuery):
    try:
        geojson = await asyncio.get_running_loop().run_in_executor(
            _duckdb_executor, _dispatch_query, query.geometry, query.limit, query.source
        )
    except Exception as e:
        logger.exception("export query failed")
        raise HTTPException(status_code=500, detail=str(e))
    filename = f"{'obm' if query.source == 'obm' else 'overture'}_buildings.geojson"
    return StreamingResponse(
        _stream_geojson(geojson),
        media_type="application/geo+json",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )
