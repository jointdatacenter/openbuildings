"""OpenBuildingMap (OBM) query module.

Queries OBM Parquet files on Source Cooperative S3 via DuckDB httpfs.
Files are organized by zoom-6 quadkey: building.{quadkey}.parquet
"""
import json
import logging
import math
import re
from typing import Any

from shapely.geometry import shape

from backend.app.core.config import OBM_S3_BASE, DEFAULT_FEATURE_LIMIT
from backend.app.core.duckdb import get_connection

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Quadkey math (zoom-6)
# ---------------------------------------------------------------------------

_ZOOM = 6
_N = 2 ** _ZOOM  # 64 tiles per axis at zoom 6


def _tile_to_bbox(tx: int, ty: int, zoom: int) -> tuple[float, float, float, float]:
    """Convert tile x,y at given zoom to (minlon, minlat, maxlon, maxlat)."""
    n = 2 ** zoom
    minlon = tx / n * 360.0 - 180.0
    maxlon = (tx + 1) / n * 360.0 - 180.0
    maxlat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * ty / n))))
    minlat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (ty + 1) / n))))
    return minlon, minlat, maxlon, maxlat


def _tile_to_quadkey(tx: int, ty: int, zoom: int) -> str:
    """Convert tile coordinates to a quadkey string."""
    result = []
    for z in range(zoom, 0, -1):
        digit = 0
        mask = 1 << (z - 1)
        if tx & mask:
            digit += 1
        if ty & mask:
            digit += 2
        result.append(str(digit))
    return "".join(result)


def _build_quadkey_index() -> dict[str, tuple[float, float, float, float]]:
    """Build quadkey → bbox mapping for all zoom-6 tiles."""
    index: dict[str, tuple[float, float, float, float]] = {}
    for ty in range(_N):
        for tx in range(_N):
            qk = _tile_to_quadkey(tx, ty, _ZOOM)
            index[qk] = _tile_to_bbox(tx, ty, _ZOOM)
    return index


# Built once at import time — 4096 entries, tiny memory footprint
_QUADKEY_INDEX = _build_quadkey_index()


def _get_matching_quadkeys(minx: float, miny: float, maxx: float, maxy: float) -> list[str]:
    """Find all zoom-6 quadkeys whose bbox overlaps the query bbox."""
    matches = []
    for qk, (qminx, qminy, qmaxx, qmaxy) in _QUADKEY_INDEX.items():
        if qminx < maxx and qmaxx > minx and qminy < maxy and qmaxy > miny:
            matches.append(qk)
    return matches


def _quadkey_to_url(quadkey: str) -> str:
    return f"{OBM_S3_BASE}/building.{quadkey}.parquet"


# ---------------------------------------------------------------------------
# GEM height string parsing
# ---------------------------------------------------------------------------

_GEM_RE = re.compile(
    r"^(?:"
    r"H:(\d+)"          # H:N — exact stories
    r"|HBET:(\d+)-(\d+)"  # HBET:A-B — story range
    r"|HAPP:(\d+)"      # HAPP:N — approximate stories
    r"|HHT:([\d.]+)"    # HHT:X — height in meters
    r")$"
)

_METERS_PER_STORY = 3.0


def parse_gem_height(raw: str | None) -> tuple[float | None, int | None]:
    """Parse a GEM taxonomy height string into (height_m, num_floors).

    Returns (None, None) if the string is None, empty, or unparseable.
    """
    if not raw:
        return None, None
    m = _GEM_RE.match(raw.strip())
    if not m:
        return None, None

    if m.group(1):  # H:N
        floors = int(m.group(1))
        return floors * _METERS_PER_STORY, floors
    if m.group(2):  # HBET:A-B
        lo, hi = int(m.group(2)), int(m.group(3))
        floors = round((lo + hi) / 2)
        return floors * _METERS_PER_STORY, floors
    if m.group(4):  # HAPP:N
        floors = int(m.group(4))
        return floors * _METERS_PER_STORY, floors
    if m.group(5):  # HHT:X
        height_m = float(m.group(5))
        floors = max(1, round(height_m / _METERS_PER_STORY))
        return height_m, floors

    return None, None


# ---------------------------------------------------------------------------
# Query functions
# ---------------------------------------------------------------------------

_OBM_COLS = """
    CAST(id AS VARCHAR) AS id,
    ST_AsGeoJSON(geometry) AS geojson_geom,
    height AS height_raw,
    occupancy,
    source AS source_dataset
"""


def _build_obm_features(rows: list, columns: list[str]) -> list[dict]:
    """Convert OBM query rows into GeoJSON features with parsed height."""
    features = []
    for row in rows:
        record = dict(zip(columns, row))
        geojson_geom = json.loads(record.pop("geojson_geom"))

        height_raw = record.pop("height_raw", None)
        height_m, num_floors = parse_gem_height(height_raw)

        props: dict[str, Any] = {"id": record.get("id")}
        if height_m is not None:
            props["height"] = round(height_m, 1)
        if num_floors is not None:
            props["num_floors"] = num_floors
        if record.get("occupancy"):
            props["occupancy"] = record["occupancy"]
        if record.get("source_dataset"):
            props["sources"] = [{"dataset": record["source_dataset"]}]

        features.append({
            "type": "Feature",
            "geometry": geojson_geom,
            "properties": props,
        })
    return features


def query_obm_buildings(geometry: dict[str, Any], limit: int = DEFAULT_FEATURE_LIMIT) -> dict[str, Any]:
    """Query OBM buildings from S3 Parquet files."""
    geom = shape(geometry)
    bounds = geom.bounds  # (minx, miny, maxx, maxy)
    geom_wkt = geom.wkt

    quadkeys = _get_matching_quadkeys(*bounds)
    if not quadkeys:
        return {"type": "FeatureCollection", "features": []}

    files = [_quadkey_to_url(qk) for qk in quadkeys]
    con = get_connection()
    source = f"read_parquet({files})"

    result = con.execute(f"""
        SELECT {_OBM_COLS}
        FROM {source}
        WHERE
            bbox.xmin <= $2 AND bbox.xmax >= $1
            AND bbox.ymin <= $4 AND bbox.ymax >= $3
            AND ST_Intersects(geometry, ST_GeomFromText($5))
        LIMIT $6
    """, [bounds[0], bounds[2], bounds[1], bounds[3], geom_wkt, limit])

    rows = result.fetchall()
    columns = [desc[0] for desc in result.description]
    return {"type": "FeatureCollection", "features": _build_obm_features(rows, columns)}


def query_obm_stats(geometry: dict[str, Any], limit: int = DEFAULT_FEATURE_LIMIT) -> dict[str, Any]:
    """Compute OBM building statistics via SQL aggregation."""
    geom = shape(geometry)
    bounds = geom.bounds
    geom_wkt = geom.wkt

    quadkeys = _get_matching_quadkeys(*bounds)
    if not quadkeys:
        return {
            "total_buildings": 0, "height_coverage_pct": 0, "floor_coverage_pct": 0,
            "class_coverage_pct": 0, "avg_height": None, "source_breakdown": {},
            "occupancy_breakdown": {}, "year_breakdown": {}, "data_source": "obm",
        }

    files = [_quadkey_to_url(qk) for qk in quadkeys]
    con = get_connection()
    source = f"read_parquet({files})"

    result = con.execute(f"""
        SELECT
            height AS height_raw,
            occupancy,
            source AS source_dataset,
            EXTRACT(YEAR FROM last_update)::INTEGER AS year
        FROM {source}
        WHERE
            bbox.xmin <= $2 AND bbox.xmax >= $1
            AND bbox.ymin <= $4 AND bbox.ymax >= $3
            AND ST_Intersects(geometry, ST_GeomFromText($5))
        LIMIT $6
    """, [bounds[0], bounds[2], bounds[1], bounds[3], geom_wkt, limit])

    rows = result.fetchall()
    if not rows:
        return {
            "total_buildings": 0, "height_coverage_pct": 0, "floor_coverage_pct": 0,
            "class_coverage_pct": 0, "avg_height": None, "source_breakdown": {},
            "occupancy_breakdown": {}, "year_breakdown": {}, "data_source": "obm",
        }

    total = len(rows)
    height_count = 0
    floor_count = 0
    height_sum = 0.0
    source_counts: dict[str, int] = {}
    occupancy_counts: dict[str, int] = {}
    year_counts: dict[str, int] = {}

    for height_raw, occupancy, source_dataset, year in rows:
        h_m, n_fl = parse_gem_height(height_raw)
        if h_m is not None:
            height_count += 1
            height_sum += h_m
        if n_fl is not None:
            floor_count += 1
        if source_dataset:
            source_counts[source_dataset] = source_counts.get(source_dataset, 0) + 1
        if occupancy:
            occupancy_counts[occupancy] = occupancy_counts.get(occupancy, 0) + 1
        if year is not None:
            ykey = str(int(year))
            year_counts[ykey] = year_counts.get(ykey, 0) + 1

    return {
        "total_buildings": total,
        "truncated": total >= limit,
        "height_coverage_pct": round(height_count / total * 100) if total else 0,
        "floor_coverage_pct": round(floor_count / total * 100) if total else 0,
        "class_coverage_pct": 0,
        "avg_height": round(height_sum / height_count, 1) if height_count else None,
        "source_breakdown": source_counts,
        "occupancy_breakdown": occupancy_counts,
        "year_breakdown": dict(sorted(year_counts.items())),
        "data_source": "obm",
    }


# ---------------------------------------------------------------------------
# OBM tile generation
# ---------------------------------------------------------------------------

def generate_obm_tile(z: int, x: int, y: int, geom_wkt: str | None = None) -> bytes:
    """Generate an MVT tile from OBM data, optionally clipped to a polygon."""
    from backend.app.api.tiles import _tile_to_bounds, _mvt_query

    min_lon, min_lat, max_lon, max_lat = _tile_to_bounds(z, x, y)
    quadkeys = _get_matching_quadkeys(min_lon, min_lat, max_lon, max_lat)
    if not quadkeys:
        return b""

    if geom_wkt:
        geom_select = f"ST_Intersection(geometry, ST_GeomFromText('{geom_wkt}'))"
        geom_filter = f"\n              AND ST_Intersects(geometry, ST_GeomFromText('{geom_wkt}'))"
    else:
        geom_select = "geometry"
        geom_filter = ""

    files = [_quadkey_to_url(qk) for qk in quadkeys]
    con = get_connection()
    source = f"read_parquet({files})"

    return _mvt_query(
        con,
        f"""SELECT {geom_select} AS geometry, CAST(id AS VARCHAR) AS id,
                   CASE
                     WHEN regexp_matches(height, '^HHT:([\\d.]+)$')
                       THEN TRY_CAST(regexp_extract(height, '^HHT:([\\d.]+)$', 1) AS DOUBLE)
                     WHEN regexp_matches(height, '^H:(\\d+)$')
                       THEN TRY_CAST(regexp_extract(height, '^H:(\\d+)$', 1) AS DOUBLE) * 3.0
                     WHEN regexp_matches(height, '^HBET:(\\d+)-(\\d+)$')
                       THEN (TRY_CAST(regexp_extract(height, '^HBET:(\\d+)-(\\d+)$', 1) AS DOUBLE)
                             + TRY_CAST(regexp_extract(height, '^HBET:(\\d+)-(\\d+)$', 2) AS DOUBLE)) / 2.0 * 3.0
                     WHEN regexp_matches(height, '^HAPP:(\\d+)$')
                       THEN TRY_CAST(regexp_extract(height, '^HAPP:(\\d+)$', 1) AS DOUBLE) * 3.0
                     ELSE NULL
                   END::DOUBLE AS height,
                   CASE
                     WHEN regexp_matches(height, '^H:(\\d+)$')
                       THEN TRY_CAST(regexp_extract(height, '^H:(\\d+)$', 1) AS INTEGER)
                     WHEN regexp_matches(height, '^HBET:(\\d+)-(\\d+)$')
                       THEN CAST(FLOOR((TRY_CAST(regexp_extract(height, '^HBET:(\\d+)-(\\d+)$', 1) AS DOUBLE)
                                        + TRY_CAST(regexp_extract(height, '^HBET:(\\d+)-(\\d+)$', 2) AS DOUBLE)) / 2.0) AS INTEGER)
                     WHEN regexp_matches(height, '^HAPP:(\\d+)$')
                       THEN TRY_CAST(regexp_extract(height, '^HAPP:(\\d+)$', 1) AS INTEGER)
                     WHEN regexp_matches(height, '^HHT:([\\d.]+)$')
                       THEN GREATEST(1, CAST(ROUND(TRY_CAST(regexp_extract(height, '^HHT:([\\d.]+)$', 1) AS DOUBLE) / 3.0) AS INTEGER))
                     ELSE NULL
                   END::INTEGER AS num_floors,
                   source AS source_dataset,
                   occupancy,
                   CAST(last_update AS VARCHAR) AS update_time
            FROM {source}
            WHERE bbox.xmin <= $2 AND bbox.xmax >= $1
              AND bbox.ymin <= $4 AND bbox.ymax >= $3
              AND ST_Intersects(geometry, ST_MakeEnvelope($1, $3, $2, $4)){geom_filter}
            LIMIT 50000""",
        z, x, y,
        [min_lon, max_lon, min_lat, max_lat],
        extra_cols="occupancy, update_time",
    )
