"""Build a local DuckDB database with an R-tree spatial index for fast queries.

Downloads buildings from Overture S3 for a given bounding box, loads them into
a persistent DuckDB file, and creates an R-tree index on the geometry column.
After this runs, all queries use the local DB and are typically sub-second.

Usage:
    # East Africa (Kenya, Ethiopia, Somalia, Uganda, Tanzania)
    uv run python -m backend.scripts.build_local_db --bbox 28,-12,52,16

    # Specific city (Nairobi)
    uv run python -m backend.scripts.build_local_db --bbox 36.5,-1.5,37.1,-1.0

    # No --bbox = entire world (very large, not recommended)
    uv run python -m backend.scripts.build_local_db

The resulting buildings.db file is ~1-3 GB for a sub-continental region.
Subsequent queries use an R-tree index and return in <500ms.
"""
import argparse
import time
import duckdb
from pathlib import Path

from backend.app.core.config import INDEX_PATH, LOCAL_DB_PATH, OVERTURE_S3_PATH, OVERTURE_RELEASE
from backend.app.core.duckdb import get_connection


def main():
    parser = argparse.ArgumentParser(description="Build local DuckDB with R-tree spatial index")
    parser.add_argument(
        "--bbox",
        type=str,
        default=None,
        help="Bounding box as 'minx,miny,maxx,maxy' (e.g. '28,-12,52,16' for East Africa)",
    )
    parser.add_argument(
        "--rebuild",
        action="store_true",
        help="Rebuild even if buildings.db already exists",
    )
    args = parser.parse_args()

    if LOCAL_DB_PATH.exists() and not args.rebuild:
        print(f"buildings.db already exists at {LOCAL_DB_PATH}")
        print("Use --rebuild to overwrite.")
        return

    bbox = None
    if args.bbox:
        parts = [float(x) for x in args.bbox.split(",")]
        if len(parts) != 4:
            raise ValueError("--bbox must be 'minx,miny,maxx,maxy'")
        bbox = tuple(parts)  # (minx, miny, maxx, maxy)
        print(f"Building local DB for bbox: lon [{bbox[0]}, {bbox[2]}], lat [{bbox[1]}, {bbox[3]}]")
    else:
        print("No --bbox specified: loading entire global dataset (this will be very large!)")

    # Use the S3 connection to determine source files
    s3_con = get_connection()

    if INDEX_PATH.exists() and bbox:
        minx, miny, maxx, maxy = bbox
        files = [
            r[0] for r in s3_con.execute(f"""
                SELECT file_name FROM '{INDEX_PATH}'
                WHERE xmax >= $1 AND xmin <= $2 AND ymax >= $3 AND ymin <= $4
            """, [minx, maxx, miny, maxy]).fetchall()
        ]
        if not files:
            print("No matching parquet files found for the given bbox.")
            return
        source = f"read_parquet({files})"
        print(f"Matched {len(files)} S3 parquet file(s) for the region.")
    else:
        source = f"read_parquet('{OVERTURE_S3_PATH}')"

    # Build bbox WHERE clause
    if bbox:
        minx, miny, maxx, maxy = bbox
        bbox_filter = f"""
            bbox.xmin <= {maxx} AND bbox.xmax >= {minx}
            AND bbox.ymin <= {maxy} AND bbox.ymax >= {miny}
            AND
        """
    else:
        bbox_filter = ""

    LOCAL_DB_PATH.parent.mkdir(parents=True, exist_ok=True)

    # Remove old DB if rebuilding
    if LOCAL_DB_PATH.exists():
        LOCAL_DB_PATH.unlink()
        wal = LOCAL_DB_PATH.with_suffix(".db.wal")
        if wal.exists():
            wal.unlink()

    print(f"Creating {LOCAL_DB_PATH} ...")
    local_con = duckdb.connect(str(LOCAL_DB_PATH))
    local_con.install_extension("spatial")
    local_con.load_extension("spatial")
    local_con.execute("SET memory_limit = '4GB'")
    local_con.execute("SET threads = 4")

    # Load spatial extension in the S3 connection too (it's already loaded)
    print("Loading buildings from S3 (this may take several minutes)...")
    t0 = time.time()

    # We need to run this query via the S3 connection (has httpfs loaded),
    # then pipe results into the local DB
    local_con.execute(f"""
        INSTALL httpfs; LOAD httpfs;
        SET s3_region = 'us-west-2';
        SET enable_http_metadata_cache = true;
        SET parquet_metadata_cache = true;
        CREATE TABLE buildings AS
        SELECT
            id,
            geometry,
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
            sources[1].dataset AS source_dataset,
            sources[1].update_time AS update_time
        FROM {source}
        WHERE
            {bbox_filter}
            geometry IS NOT NULL
    """)

    count = local_con.execute("SELECT count(*) FROM buildings").fetchone()[0]
    elapsed = time.time() - t0
    print(f"Loaded {count:,} buildings in {elapsed:.0f}s")

    # Store coverage metadata for query routing
    if bbox:
        local_con.execute(f"""
            CREATE TABLE coverage AS
            SELECT {minx} AS minx, {miny} AS miny, {maxx} AS maxx, {maxy} AS maxy,
                   '{OVERTURE_RELEASE}' AS overture_release
        """)
    else:
        local_con.execute(f"""
            CREATE TABLE coverage AS
            SELECT -180.0 AS minx, -90.0 AS miny, 180.0 AS maxx, 90.0 AS maxy,
                   '{OVERTURE_RELEASE}' AS overture_release
        """)

    print("Building R-tree spatial index...")
    t1 = time.time()
    local_con.execute("CREATE INDEX buildings_rtree ON buildings USING RTREE (geometry)")
    print(f"R-tree index built in {time.time() - t1:.0f}s")

    db_size_mb = LOCAL_DB_PATH.stat().st_size / 1024 / 1024
    print(f"\nDone! buildings.db = {db_size_mb:.0f} MB")
    print(f"Total time: {time.time() - t0:.0f}s")
    print(f"\nAll future queries will use the local R-tree indexed DB.")
    print(f"To rebuild: uv run python -m backend.scripts.build_local_db --rebuild --bbox ...")

    local_con.close()


if __name__ == "__main__":
    main()
