"""Camp ingestion pipeline — clips Overture + OBM buildings for UNHCR polygon camps,
computes stats JSON sidecars, and generates PMTiles via tippecanoe."""

import argparse
import hashlib
import json
import logging
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import duckdb
from shapely.geometry import shape

from backend.app.core.config import (
    OVERTURE_RELEASE,
    OVERTURE_S3_PATH,
    OBM_RELEASE,
    OBM_S3_BASE,
)
from backend.app.core.obm import _get_matching_quadkeys, _quadkey_to_url, parse_gem_height

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger(__name__)


def _make_connection() -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.install_extension("spatial")
    con.install_extension("httpfs")
    con.load_extension("spatial")
    con.load_extension("httpfs")
    con.execute("SET s3_region = 'us-west-2'")
    con.execute("SET memory_limit = '4GB'")
    con.execute("SET threads = 4")
    con.execute("SET http_timeout = 120")
    con.execute("SET enable_http_metadata_cache = true")
    con.execute("SET parquet_metadata_cache = true")
    return con


def _camp_id(country: str, name: str) -> str:
    safe = name.replace(" ", "_").replace("/", "-")
    return f"{country}_{safe}"


def _version_hash(wkt: str, overture_release: str, obm_release: str) -> str:
    payload = f"{wkt}|{overture_release}|{obm_release}"
    return hashlib.sha256(payload.encode()).hexdigest()[:12]


def clip_overture(con: duckdb.DuckDBPyConnection, geom_wkt: str, bounds: tuple,
                  output_path: Path, limit: int = 200_000) -> int:
    """Clip Overture buildings to polygon and write parquet."""
    minx, miny, maxx, maxy = bounds
    result = con.execute(f"""
        COPY (
            SELECT geometry, id, height, num_floors,
                   sources[1].dataset AS source_dataset
            FROM read_parquet('{OVERTURE_S3_PATH}')
            WHERE bbox.xmin <= $2 AND bbox.xmax >= $1
              AND bbox.ymin <= $4 AND bbox.ymax >= $3
              AND ST_Intersects(geometry, ST_GeomFromText($5))
            LIMIT $6
        ) TO '{output_path}' (FORMAT PARQUET)
    """, [minx, maxx, miny, maxy, geom_wkt, limit])
    count = con.execute(f"SELECT count(*) FROM '{output_path}'").fetchone()[0]
    return count


def clip_obm(con: duckdb.DuckDBPyConnection, geom_wkt: str, bounds: tuple,
             output_path: Path, limit: int = 200_000) -> int:
    """Clip OBM buildings to polygon and write parquet with normalized heights."""
    minx, miny, maxx, maxy = bounds
    quadkeys = _get_matching_quadkeys(minx, miny, maxx, maxy)
    if not quadkeys:
        return 0

    files = [_quadkey_to_url(qk) for qk in quadkeys]
    source = f"read_parquet({files})"

    con.execute(f"""
        COPY (
            SELECT geometry, CAST(id AS VARCHAR) AS id,
                   height AS height_raw, occupancy,
                   source AS source_dataset
            FROM {source}
            WHERE bbox.xmin <= $2 AND bbox.xmax >= $1
              AND bbox.ymin <= $4 AND bbox.ymax >= $3
              AND ST_Intersects(geometry, ST_GeomFromText($5))
            LIMIT $6
        ) TO '{output_path}' (FORMAT PARQUET)
    """, [minx, maxx, miny, maxy, geom_wkt, limit])
    count = con.execute(f"SELECT count(*) FROM '{output_path}'").fetchone()[0]
    return count


def compute_overture_stats(con: duckdb.DuckDBPyConnection, parquet_path: Path) -> dict[str, Any]:
    rows = con.execute(f"""
        SELECT height, num_floors, source_dataset
        FROM '{parquet_path}'
    """).fetchall()

    total = len(rows)
    if total == 0:
        return {"total_buildings": 0, "avg_height": None, "height_coverage_pct": 0,
                "source_breakdown": {}, "data_source": "overture"}

    height_count = 0
    height_sum = 0.0
    floor_count = 0
    source_counts: dict[str, int] = {}

    for height, num_floors, source_dataset in rows:
        if height is not None:
            height_count += 1
            height_sum += height
        if num_floors is not None:
            floor_count += 1
        if source_dataset:
            source_counts[source_dataset] = source_counts.get(source_dataset, 0) + 1

    return {
        "total_buildings": total,
        "avg_height": round(height_sum / height_count, 1) if height_count else None,
        "height_coverage_pct": round(height_count / total * 100),
        "floor_coverage_pct": round(floor_count / total * 100),
        "source_breakdown": source_counts,
        "data_source": "overture",
    }


def compute_obm_stats(con: duckdb.DuckDBPyConnection, parquet_path: Path) -> dict[str, Any]:
    rows = con.execute(f"""
        SELECT height_raw, occupancy, source_dataset
        FROM '{parquet_path}'
    """).fetchall()

    total = len(rows)
    if total == 0:
        return {"total_buildings": 0, "avg_height": None, "height_coverage_pct": 0,
                "source_breakdown": {}, "occupancy_breakdown": {}, "data_source": "obm"}

    height_count = 0
    height_sum = 0.0
    floor_count = 0
    source_counts: dict[str, int] = {}
    occupancy_counts: dict[str, int] = {}

    for height_raw, occupancy, source_dataset in rows:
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

    return {
        "total_buildings": total,
        "avg_height": round(height_sum / height_count, 1) if height_count else None,
        "height_coverage_pct": round(height_count / total * 100),
        "floor_coverage_pct": round(floor_count / total * 100),
        "source_breakdown": source_counts,
        "occupancy_breakdown": occupancy_counts,
        "data_source": "obm",
    }


def parquet_to_pmtiles(con: duckdb.DuckDBPyConnection, parquet_path: Path,
                       pmtiles_path: Path, source_type: str) -> None:
    """Convert a clipped parquet to GeoJSON then to PMTiles via tippecanoe."""
    if not shutil.which("tippecanoe"):
        raise RuntimeError("tippecanoe not found in PATH")

    with tempfile.NamedTemporaryFile(suffix=".geojson", delete=False, mode="w") as tmp:
        geojson_path = tmp.name

        if source_type == "obm":
            rows = con.execute(f"""
                SELECT ST_AsGeoJSON(geometry) AS geom, id, height_raw, occupancy, source_dataset
                FROM '{parquet_path}'
            """).fetchall()
            features = []
            for geom_json, fid, height_raw, occupancy, source_dataset in rows:
                h_m, n_fl = parse_gem_height(height_raw)
                props: dict[str, Any] = {"id": fid, "source_dataset": source_dataset or ""}
                if h_m is not None:
                    props["height"] = round(h_m, 1)
                if n_fl is not None:
                    props["num_floors"] = n_fl
                if occupancy:
                    props["occupancy"] = occupancy
                features.append({
                    "type": "Feature",
                    "geometry": json.loads(geom_json),
                    "properties": props,
                })
        else:
            rows = con.execute(f"""
                SELECT ST_AsGeoJSON(geometry) AS geom, id, height, num_floors, source_dataset
                FROM '{parquet_path}'
            """).fetchall()
            features = []
            for geom_json, fid, height, num_floors, source_dataset in rows:
                props = {"id": fid, "source_dataset": source_dataset or ""}
                if height is not None:
                    props["height"] = round(height, 1)
                if num_floors is not None:
                    props["num_floors"] = num_floors
                features.append({
                    "type": "Feature",
                    "geometry": json.loads(geom_json),
                    "properties": props,
                })

        fc = {"type": "FeatureCollection", "features": features}
        json.dump(fc, tmp)

    try:
        cmd = [
            "tippecanoe",
            "-o", str(pmtiles_path),
            "-Z", "10", "-z", "18",
            "-l", "buildings",
            "--drop-densest-as-needed",
            "--extend-zooms-if-still-dropping",
            "--force",
            geojson_path,
        ]
        subprocess.run(cmd, check=True, capture_output=True, text=True)
    finally:
        Path(geojson_path).unlink(missing_ok=True)


def ingest_camp(con: duckdb.DuckDBPyConnection, camp: dict, output_dir: Path,
                sources: list[str]) -> dict[str, Any]:
    """Process a single camp: clip, compute stats, generate PMTiles."""
    country = camp["country"]
    name = camp["name"]
    geometry = camp["geometry"]
    cid = _camp_id(country, name)
    geom = shape(geometry)
    bounds = geom.bounds
    geom_wkt = geom.wkt
    bbox = list(geom.bounds)

    result = {"id": cid, "name": name, "country": country, "bbox": bbox, "sources": {}}
    result["version_hash"] = _version_hash(geom_wkt, OVERTURE_RELEASE, OBM_RELEASE)

    for src in sources:
        parquet_path = output_dir / f"{cid}_{src}.parquet"
        stats_path = output_dir / f"{cid}_{src}_stats.json"
        pmtiles_path = output_dir / f"{cid}_{src}.pmtiles"

        try:
            if src == "overture":
                count = clip_overture(con, geom_wkt, bounds, parquet_path)
                if count == 0:
                    logger.warning("No Overture buildings for %s", cid)
                    continue
                stats = compute_overture_stats(con, parquet_path)
            else:
                count = clip_obm(con, geom_wkt, bounds, parquet_path)
                if count == 0:
                    logger.warning("No OBM buildings for %s", cid)
                    continue
                stats = compute_obm_stats(con, parquet_path)

            with open(stats_path, "w") as f:
                json.dump(stats, f, indent=2)

            parquet_to_pmtiles(con, parquet_path, pmtiles_path, src)

            result["sources"][src] = {
                "stats_url": f"camps/{stats_path.name}",
                "pmtiles_url": f"camps/{pmtiles_path.name}",
            }
            logger.info("  %s %s: %d buildings, PMTiles %.1f MB",
                        cid, src, count, pmtiles_path.stat().st_size / 1e6)
        except Exception:
            logger.exception("Failed to process %s/%s", cid, src)

    return result


def main():
    parser = argparse.ArgumentParser(description="Ingest UNHCR polygon camps")
    parser.add_argument("--batch-file", type=Path, help="JSON file with camp batches")
    parser.add_argument("--batch-index", type=str, help="Batch index to process")
    parser.add_argument("--country", type=str, help="Process only this country (ISO3)")
    parser.add_argument("--source", default="both", choices=["overture", "obm", "both"])
    parser.add_argument("--output-dir", type=Path, default=Path("data/pipeline_output"))
    args = parser.parse_args()

    args.output_dir.mkdir(parents=True, exist_ok=True)

    sources = ["overture", "obm"] if args.source == "both" else [args.source]

    if args.batch_file and args.batch_index is not None:
        with open(args.batch_file) as f:
            batches = json.load(f)
        camps = batches.get(str(args.batch_index), [])
        logger.info("Batch %s: %d camps", args.batch_index, len(camps))
    else:
        from backend.app.core.unhcr import list_countries, process_country
        countries = list_countries()
        if args.country:
            countries = [c for c in countries if c == args.country]

        camps = []
        for code in countries:
            try:
                fc = process_country(code, polygons_only=True)
                for f in fc.get("features", []):
                    camps.append({
                        "country": code,
                        "name": f["properties"].get("name", f["properties"].get("site_code", "unknown")),
                        "site_code": f["properties"].get("site_code", ""),
                        "geometry": f["geometry"],
                    })
            except Exception:
                logger.exception("Failed to fetch camps for %s", code)
        logger.info("Found %d polygon camps across %d countries", len(camps), len(countries))

    con = _make_connection()
    results = []

    for i, camp in enumerate(camps):
        logger.info("[%d/%d] Processing %s / %s", i + 1, len(camps), camp["country"], camp["name"])
        result = ingest_camp(con, camp, args.output_dir, sources)
        results.append(result)

    manifest_path = args.output_dir / "camps_results.json"
    with open(manifest_path, "w") as f:
        json.dump(results, f, indent=2)
    logger.info("Done. %d camps processed, results at %s", len(results), manifest_path)


if __name__ == "__main__":
    main()
