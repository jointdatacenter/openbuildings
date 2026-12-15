"""Download a file-level bbox index from Overture's STAC catalog.

Run once at deploy time (or automatically via entrypoint.sh):
    uv run python -m backend.scripts.build_index

Downloads the release's collections.parquet, filters it to building files,
and atomically replaces the local index only after validation.
"""
import os
import time
from pathlib import Path

from backend.app.core.config import INDEX_PATH, OVERTURE_RELEASE
from backend.app.core.duckdb import get_connection

STAC_COLLECTIONS_URL = (
    f"https://stac.overturemaps.org/{OVERTURE_RELEASE}/collections.parquet"
)


def build_index(
    output_path: Path = INDEX_PATH,
    source_url: str = STAC_COLLECTIONS_URL,
) -> int:
    """Build and validate the index, then atomically replace ``output_path``."""
    con = get_connection()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = output_path.with_name(f".{output_path.name}.tmp")

    try:
        con.execute(
            """
            COPY (
                SELECT
                    assets.aws.alternate.s3.href AS file_name,
                    bbox.xmin,
                    bbox.xmax,
                    bbox.ymin,
                    bbox.ymax
                FROM read_parquet($1)
                WHERE assets.aws.alternate.s3.href LIKE '%/theme=buildings/type=building/%'
            ) TO $2 (FORMAT PARQUET)
            """,
            [source_url, str(temporary_path)],
        )

        row_count, invalid_count = con.execute(
            """
            SELECT
                count(*),
                count(*) FILTER (
                    WHERE file_name IS NULL
                       OR xmin IS NULL OR xmax IS NULL
                       OR ymin IS NULL OR ymax IS NULL
                )
            FROM read_parquet($1)
            """,
            [str(temporary_path)],
        ).fetchone()
        if row_count == 0 or invalid_count:
            raise RuntimeError(
                f"Invalid STAC index: rows={row_count}, invalid={invalid_count}"
            )

        os.replace(temporary_path, output_path)
        return row_count
    finally:
        temporary_path.unlink(missing_ok=True)


def main():
    print(f"Downloading Overture STAC index for release {OVERTURE_RELEASE}...")
    print(f"Source: {STAC_COLLECTIONS_URL}")
    t0 = time.time()
    row_count = build_index()
    elapsed = time.time() - t0
    print(f"Done in {elapsed:.1f}s — {row_count} files indexed")
    print(f"Saved to: {INDEX_PATH}")


if __name__ == "__main__":
    main()
