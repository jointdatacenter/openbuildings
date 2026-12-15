import json
import logging
from typing import Any

from shapely.geometry import shape
from backend.app.core.config import OVERTURE_S3_PATH, DEFAULT_FEATURE_LIMIT, INDEX_PATH, LOCAL_DB_PATH
from backend.app.core.duckdb import get_connection, get_local_connection

logger = logging.getLogger(__name__)

# Column list for querying the local DuckDB table.
# Excludes slow sparse VARCHAR columns (class, subtype, primary_name) — these are
# nearly always NULL and each adds ~1s of columnar scan overhead per 50k rows.
# source_dataset is pre-extracted TEXT (fast) vs the old sources STRUCT (slow).
_LOCAL_COLS = """
    id,
    ST_AsGeoJSON(geometry) AS geojson_geom,
    height,
    num_floors,
    source_dataset
"""

# Column list for querying Overture parquet files (nested schema)
_PARQUET_COLS = """
    id,
    ST_AsGeoJSON(geometry) AS geojson_geom,
    height,
    num_floors,
    class,
    subtype,
    names.primary AS primary_name,
    facade_color,
    facade_material,
    roof_material,
    roof_shape,
    roof_color,
    JSON(sources) AS sources
"""


def _get_matching_files(con, bounds: tuple[float, float, float, float]) -> list[str]:
    """Use the local file index to find parquet files whose bbox overlaps the query area."""
    minx, miny, maxx, maxy = bounds
    rows = con.execute(f"""
        SELECT file_name FROM '{INDEX_PATH}'
        WHERE xmax >= $1 AND xmin <= $2
          AND ymax >= $3 AND ymin <= $4
    """, [minx, maxx, miny, maxy]).fetchall()
    return [r[0] for r in rows]


def _build_features(rows, columns) -> list[dict]:
    features = []
    for row in rows:
        record = dict(zip(columns, row))
        geojson_geom = json.loads(record.pop("geojson_geom"))
        properties = {}
        for key, value in record.items():
            if value is None:
                continue
            if key == "source_dataset":
                properties["sources"] = [{"dataset": value}]
            else:
                properties[key] = value
        features.append({"type": "Feature", "geometry": geojson_geom, "properties": properties})
    return features


_EMPTY_STATS: dict[str, Any] = {
    "total_buildings": 0, "height_coverage_pct": 0, "floor_coverage_pct": 0,
    "class_coverage_pct": 0, "avg_height": None, "source_breakdown": {},
    "year_breakdown": {},
}

_local_has_update_time: bool | None = None


def local_db_has_update_time() -> bool:
    """Whether buildings.db has the update_time column (added after the original schema)."""
    global _local_has_update_time
    if _local_has_update_time is None:
        try:
            con = get_local_connection(str(LOCAL_DB_PATH))
            cols = {r[1] for r in con.execute("PRAGMA table_info('buildings')").fetchall()}
            _local_has_update_time = "update_time" in cols
        except Exception:
            logger.warning("Failed to inspect local DB schema; assuming no update_time", exc_info=True)
            _local_has_update_time = False
    return _local_has_update_time

_coverage_bounds: tuple[float, float, float, float] | None = None
_coverage_loaded = False


def _get_coverage_bounds() -> tuple[float, float, float, float] | None:
    """Get cached coverage bounds from the local DB (loaded once)."""
    global _coverage_bounds, _coverage_loaded
    if _coverage_loaded:
        return _coverage_bounds
    try:
        con = get_local_connection(str(LOCAL_DB_PATH))
        row = con.execute("SELECT minx, miny, maxx, maxy FROM coverage LIMIT 1").fetchone()
        _coverage_bounds = tuple(row) if row else None  # type: ignore
    except Exception:
        logger.warning("Failed to load coverage bounds from local DB", exc_info=True)
        _coverage_bounds = None
    _coverage_loaded = True
    return _coverage_bounds


def _is_within_coverage(bounds: tuple[float, float, float, float]) -> bool:
    """Check if the query bbox falls within the local DB's stored coverage."""
    cov = _get_coverage_bounds()
    if cov is None:
        return True  # no coverage record = assume full coverage
    cov_minx, cov_miny, cov_maxx, cov_maxy = cov
    minx, miny, maxx, maxy = bounds
    return minx >= cov_minx and miny >= cov_miny and maxx <= cov_maxx and maxy <= cov_maxy


def overlaps_coverage(minx: float, miny: float, maxx: float, maxy: float) -> bool:
    """Check if a bbox overlaps (intersects) the local DB's stored coverage."""
    cov = _get_coverage_bounds()
    if cov is None:
        return True
    cov_minx, cov_miny, cov_maxx, cov_maxy = cov
    return minx < cov_maxx and maxx > cov_minx and miny < cov_maxy and maxy > cov_miny


def _query_local_db(geom_wkt: str, limit: int) -> dict[str, Any]:
    """Fast path: R-tree indexed query against the local DuckDB file."""
    con = get_local_connection(str(LOCAL_DB_PATH))
    result = con.execute(f"""
        SELECT {_LOCAL_COLS}
        FROM buildings
        WHERE ST_Intersects(geometry, ST_GeomFromText($1))
        LIMIT $2
    """, [geom_wkt, limit])
    rows = result.fetchall()
    columns = [desc[0] for desc in result.description]
    return {"type": "FeatureCollection", "features": _build_features(rows, columns)}


def query_stats(geometry: dict[str, Any], limit: int = DEFAULT_FEATURE_LIMIT) -> dict[str, Any]:
    """Compute building statistics using SQL aggregation (no feature assembly)."""
    geom = shape(geometry)
    geom_wkt = geom.wkt

    if LOCAL_DB_PATH.exists():
        try:
            if _is_within_coverage(geom.bounds):
                con = get_local_connection(str(LOCAL_DB_PATH))
                result = con.execute("""
                    SELECT
                        COUNT(*) AS total,
                        COUNT(height) AS height_count,
                        COUNT(num_floors) AS floor_count,
                        AVG(height) FILTER (WHERE height IS NOT NULL) AS avg_height,
                        source_dataset,
                        COUNT(*) AS src_count
                    FROM (
                        SELECT height, num_floors, source_dataset
                        FROM buildings
                        WHERE ST_Intersects(geometry, ST_GeomFromText($1))
                        LIMIT $2
                    )
                    GROUP BY source_dataset
                """, [geom_wkt, limit])
                rows = result.fetchall()
                if not rows:
                    return {**_EMPTY_STATS}

                total = sum(r[0] for r in rows)
                height_count = sum(r[1] for r in rows)
                floor_count = sum(r[2] for r in rows)
                avg_height = round(sum(h * c for h, c in zip(
                    [r[3] for r in rows if r[3] is not None],
                    [r[1] for r in rows if r[3] is not None]
                )) / height_count, 1) if height_count > 0 else None
                source_breakdown = {r[4]: r[5] for r in rows if r[4]}

                year_breakdown: dict[str, int] = {}
                if local_db_has_update_time():
                    try:
                        year_rows = con.execute("""
                            SELECT EXTRACT(YEAR FROM CAST(update_time AS TIMESTAMP))::INTEGER AS yr,
                                   COUNT(*) AS cnt
                            FROM (
                                SELECT update_time FROM buildings
                                WHERE ST_Intersects(geometry, ST_GeomFromText($1))
                                  AND update_time IS NOT NULL
                                LIMIT $2
                            )
                            GROUP BY yr ORDER BY yr
                        """, [geom_wkt, limit]).fetchall()
                        year_breakdown = {str(int(r[0])): int(r[1]) for r in year_rows if r[0] is not None}
                    except Exception:
                        logger.warning("Year breakdown query failed", exc_info=True)

                return {
                    "total_buildings": total,
                    "truncated": total >= limit,
                    "height_coverage_pct": round(height_count / total * 100) if total else 0,
                    "floor_coverage_pct": round(floor_count / total * 100) if total else 0,
                    "class_coverage_pct": 0,
                    "avg_height": avg_height,
                    "source_breakdown": source_breakdown,
                    "year_breakdown": year_breakdown,
                }
        except Exception:
            logger.warning("Local DB stats query failed, falling back to full query path", exc_info=True)

    # Fallback: use full query path
    geojson = query_buildings(geometry, limit)
    features = geojson["features"]
    total = len(features)
    if total == 0:
        return {**_EMPTY_STATS}
    heights = [f["properties"]["height"] for f in features if f["properties"].get("height")]
    floors = [f["properties"]["num_floors"] for f in features if f["properties"].get("num_floors")]
    source_counts: dict[str, int] = {}
    year_counts: dict[str, int] = {}
    for f in features:
        sources = f["properties"].get("sources")
        if sources:
            if isinstance(sources, str):
                try:
                    sources = json.loads(sources)
                except (json.JSONDecodeError, ValueError):
                    sources = []
            if isinstance(sources, list) and sources:
                dataset = sources[0].get("dataset", "Unknown")
                source_counts[dataset] = source_counts.get(dataset, 0) + 1
                update_time = sources[0].get("update_time")
                if isinstance(update_time, str) and len(update_time) >= 4 and update_time[:4].isdigit():
                    year = update_time[:4]
                    year_counts[year] = year_counts.get(year, 0) + 1
    return {
        "total_buildings": total,
        "truncated": total >= limit,
        "height_coverage_pct": round(len(heights) / total * 100),
        "floor_coverage_pct": round(len(floors) / total * 100),
        "class_coverage_pct": 0,
        "avg_height": round(sum(heights) / len(heights), 1) if heights else None,
        "source_breakdown": source_counts,
        "year_breakdown": dict(sorted(year_counts.items())),
    }


def query_buildings(geometry: dict[str, Any], limit: int = DEFAULT_FEATURE_LIMIT) -> dict[str, Any]:
    geom = shape(geometry)
    bounds = geom.bounds  # (minx, miny, maxx, maxy)
    geom_wkt = geom.wkt

    # Fast path: local DuckDB with R-tree spatial index (built by build_local_db.py)
    if LOCAL_DB_PATH.exists():
        try:
            if _is_within_coverage(bounds):
                return _query_local_db(geom_wkt, limit)
        except Exception:
            logger.warning("Local DB query failed, falling back to S3", exc_info=True)

    # S3 path: scan parquet files via httpfs
    con = get_connection()

    if INDEX_PATH.exists():
        files = _get_matching_files(con, bounds)
        if not files:
            return {"type": "FeatureCollection", "features": []}
        source = f"read_parquet({files})"
    else:
        source = f"read_parquet('{OVERTURE_S3_PATH}')"

    # Overlap filter: include buildings whose bbox overlaps the query bbox.
    # Params: $1=minx, $2=maxx, $3=miny, $4=maxy, $5=wkt, $6=limit
    result = con.execute(f"""
        SELECT {_PARQUET_COLS}
        FROM {source}
        WHERE
            bbox.xmin <= $2 AND bbox.xmax >= $1
            AND bbox.ymin <= $4 AND bbox.ymax >= $3
            AND ST_Intersects(geometry, ST_GeomFromText($5))
        LIMIT $6
    """, [bounds[0], bounds[2], bounds[1], bounds[3], geom_wkt, limit])

    rows = result.fetchall()
    columns = [desc[0] for desc in result.description]
    return {"type": "FeatureCollection", "features": _build_features(rows, columns)}
