import asyncio
import math
import logging
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from shapely.geometry import shape

from backend.app.core.config import LOCAL_DB_PATH
from backend.app.core.duckdb import get_tile_connection, get_tile_local_connection
from backend.app.core.queries import _get_matching_files, overlaps_coverage, local_db_has_update_time
from backend.app.core.obm import generate_obm_tile

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api")

# Separate single-worker executor for tile generation — prevents tile requests
# from being blocked behind slow S3 query operations on the main executor.
_tile_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="duckdb-tile")

# ---------------------------------------------------------------------------
# Geometry cache — stores selected polygon WKT so tiles can clip to it
# ---------------------------------------------------------------------------
_geom_cache: dict[str, dict] = {}
_geom_lock = threading.Lock()
_GEOM_TTL = timedelta(minutes=30)


def store_geometry(geojson_geometry: dict) -> str:
    """Cache a GeoJSON geometry as WKT and return a key."""
    key = uuid.uuid4().hex[:12]
    wkt = shape(geojson_geometry).wkt
    with _geom_lock:
        # Evict expired entries
        now = datetime.utcnow()
        expired = [k for k, v in _geom_cache.items() if v["expires"] < now]
        for k in expired:
            del _geom_cache[k]
        _geom_cache[key] = {"wkt": wkt, "expires": now + _GEOM_TTL}
    return key


def get_geometry_wkt(key: str) -> str | None:
    """Retrieve cached WKT geometry by key."""
    with _geom_lock:
        entry = _geom_cache.get(key)
        if entry and entry["expires"] > datetime.utcnow():
            return entry["wkt"]
    return None


# ---------------------------------------------------------------------------
# Tile coordinate helpers
# ---------------------------------------------------------------------------

def _tile_to_bounds(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    """Convert tile coordinates to WGS84 (min_lon, min_lat, max_lon, max_lat)."""
    n = 2 ** z
    min_lon = x / n * 360 - 180
    max_lon = (x + 1) / n * 360 - 180
    min_lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / n))))
    max_lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    return min_lon, min_lat, max_lon, max_lat


_EARTH_MAX = 20037508.342789244


def _tile_to_mercator_bounds(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    """Convert tile coordinates to Web Mercator EPSG:3857 (min_x, min_y, max_x, max_y)."""
    n = 2 ** z
    min_x = x / n * 2 * _EARTH_MAX - _EARTH_MAX
    max_x = (x + 1) / n * 2 * _EARTH_MAX - _EARTH_MAX
    max_y = _EARTH_MAX - y / n * 2 * _EARTH_MAX
    min_y = _EARTH_MAX - (y + 1) / n * 2 * _EARTH_MAX
    return min_x, min_y, max_x, max_y


# ---------------------------------------------------------------------------
# MVT generation
# ---------------------------------------------------------------------------

def _mvt_query(con, source_sql: str, z: int, x: int, y: int, params: list | None = None, extra_cols: str = "") -> bytes:
    """Run an ST_AsMVT query with proper Web Mercator projection."""
    mx_min, my_min, mx_max, my_max = _tile_to_mercator_bounds(z, x, y)
    extra = f", {extra_cols}" if extra_cols else ""
    sql = f"""
        WITH mvt_data AS (
            SELECT
                ST_AsMVTGeom(
                    ST_Transform(geometry, 'EPSG:4326', 'EPSG:3857', true),
                    {{min_x: {mx_min}, min_y: {my_min}, max_x: {mx_max}, max_y: {my_max}}}::BOX_2D,
                    4096, 0, true
                ) AS geom,
                id, height, num_floors, source_dataset{extra}
            FROM ({source_sql})
        )
        SELECT ST_AsMVT(mvt_data, 'buildings', 4096, 'geom')
        FROM mvt_data
    """
    result = con.execute(sql, params) if params else con.execute(sql)
    row = result.fetchone()
    return bytes(row[0]) if row and row[0] else b""


def _generate_tile(z: int, x: int, y: int, geom_wkt: str | None = None) -> bytes:
    """Generate an MVT tile, optionally clipped to a selected polygon."""
    min_lon, min_lat, max_lon, max_lat = _tile_to_bounds(z, x, y)

    if geom_wkt:
        geom_select = f"ST_Intersection(geometry, ST_GeomFromText('{geom_wkt}'))"
        geom_filter = f"\n              AND ST_Intersects(geometry, ST_GeomFromText('{geom_wkt}'))"
    else:
        geom_select = "geometry"
        geom_filter = ""

    # Local DB path (fast)
    if LOCAL_DB_PATH.exists() and overlaps_coverage(min_lon, min_lat, max_lon, max_lat):
        con = get_tile_local_connection(str(LOCAL_DB_PATH))
        update_time_expr = "update_time" if local_db_has_update_time() else "NULL AS update_time"
        return _mvt_query(
            con,
            f"""SELECT {geom_select} AS geometry, id, height, num_floors, source_dataset,
                       subtype, "class", primary_name, {update_time_expr}
                FROM buildings
                WHERE ST_Intersects(geometry, ST_MakeEnvelope({min_lon}, {min_lat}, {max_lon}, {max_lat})){geom_filter}""",
            z, x, y,
            extra_cols='subtype, "class", primary_name, update_time',
        )

    # S3 Parquet path (slower)
    con = get_tile_connection()
    files = _get_matching_files(con, (min_lon, min_lat, max_lon, max_lat))
    if not files:
        return b""
    source = f"read_parquet({files})"

    return _mvt_query(
        con,
        f"""SELECT {geom_select} AS geometry, id, height, num_floors,
                   sources[1].dataset AS source_dataset,
                   sources[1].update_time AS update_time,
                   subtype, "class", names.primary AS primary_name
            FROM {source}
            WHERE bbox.xmin <= $2 AND bbox.xmax >= $1
              AND bbox.ymin <= $4 AND bbox.ymax >= $3
              AND ST_Intersects(geometry, ST_MakeEnvelope($1, $3, $2, $4)){geom_filter}
            LIMIT 50000""",
        z, x, y,
        [min_lon, max_lon, min_lat, max_lat],
        extra_cols='subtype, "class", primary_name, update_time',
    )


@router.get("/tiles/{z}/{x}/{y}.pbf")
async def get_tile(z: int, x: int, y: int, geom: str | None = Query(None)):
    if z < 10 or z > 18:
        return Response(
            content=b"",
            media_type="application/x-protobuf",
            headers={"Cache-Control": "public, max-age=3600"},
        )

    geom_wkt = get_geometry_wkt(geom) if geom else None

    try:
        tile_data = await asyncio.get_running_loop().run_in_executor(
            _tile_executor, _generate_tile, z, x, y, geom_wkt
        )
    except Exception as e:
        logger.exception("Tile generation failed: z=%d x=%d y=%d", z, x, y)
        raise HTTPException(status_code=500, detail=str(e))

    cache = "public, max-age=3600" if not geom else "private, max-age=300"
    return Response(
        content=tile_data,
        media_type="application/x-protobuf",
        headers={"Cache-Control": cache},
    )


@router.get("/tiles/obm/{z}/{x}/{y}.pbf")
async def get_obm_tile(z: int, x: int, y: int, geom: str | None = Query(None)):
    if z < 10 or z > 18:
        return Response(
            content=b"",
            media_type="application/x-protobuf",
            headers={"Cache-Control": "public, max-age=3600"},
        )

    geom_wkt = get_geometry_wkt(geom) if geom else None

    try:
        tile_data = await asyncio.get_running_loop().run_in_executor(
            _tile_executor, generate_obm_tile, z, x, y, geom_wkt
        )
    except Exception as e:
        logger.exception("OBM tile generation failed: z=%d x=%d y=%d", z, x, y)
        raise HTTPException(status_code=500, detail=str(e))

    cache = "public, max-age=3600" if not geom else "private, max-age=300"
    return Response(
        content=tile_data,
        media_type="application/x-protobuf",
        headers={"Cache-Control": cache},
    )
