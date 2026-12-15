"""Clip Overture buildings for a camp bbox and save as parquet.

Usage:
    uv run python -m backend.scripts.clip_camp_parquet
    uv run python -m backend.scripts.clip_camp_parquet --bbox 36.28,32.27,36.35,32.33 --name zaatari
"""
import argparse
import time

import duckdb

from backend.app.core.config import INDEX_PATH, OVERTURE_S3_PATH, DATA_DIR

ZAATARI_BBOX = (36.28, 32.27, 36.35, 32.33)


def main():
    parser = argparse.ArgumentParser(description="Clip Overture buildings for a camp")
    parser.add_argument("--bbox", type=str, default="36.28,32.27,36.35,32.33",
                        help="Bounding box as 'minx,miny,maxx,maxy'")
    parser.add_argument("--name", type=str, default="zaatari",
                        help="Camp name (used in output filename)")
    args = parser.parse_args()

    minx, miny, maxx, maxy = [float(x) for x in args.bbox.split(",")]
    out_path = DATA_DIR / f"test_{args.name}_overture.parquet"
    DATA_DIR.mkdir(parents=True, exist_ok=True)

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

    if INDEX_PATH.exists():
        files = [r[0] for r in con.execute(f"""
            SELECT file_name FROM '{INDEX_PATH}'
            WHERE xmax >= {minx} AND xmin <= {maxx}
              AND ymax >= {miny} AND ymin <= {maxy}
        """).fetchall()]
        if not files:
            print("No matching parquet files found.")
            return
        source = f"read_parquet({files})"
        print(f"Matched {len(files)} S3 parquet file(s)")
    else:
        source = f"read_parquet('{OVERTURE_S3_PATH}')"
        print("No file index found, scanning full S3 path")

    print(f"Querying buildings in bbox [{minx},{miny},{maxx},{maxy}]...")
    t0 = time.time()

    con.execute(f"""
        COPY (
            SELECT
                id,
                geometry,
                height,
                num_floors,
                class,
                subtype,
                names.primary AS primary_name,
                sources[1].dataset AS source_dataset
            FROM {source}
            WHERE
                bbox.xmin <= {maxx} AND bbox.xmax >= {minx}
                AND bbox.ymin <= {maxy} AND bbox.ymax >= {miny}
                AND ST_Intersects(geometry, ST_MakeEnvelope({minx}, {miny}, {maxx}, {maxy}))
        ) TO '{out_path}' (FORMAT PARQUET)
    """)

    elapsed = time.time() - t0
    count = con.execute(f"SELECT count(*) FROM '{out_path}'").fetchone()[0]
    size_kb = out_path.stat().st_size / 1024

    print(f"Saved {count:,} buildings to {out_path}")
    print(f"File size: {size_kb:.0f} KB")
    print(f"Time: {elapsed:.1f}s")

    con.close()


if __name__ == "__main__":
    main()
