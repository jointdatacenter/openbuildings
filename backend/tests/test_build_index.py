import duckdb
import pytest

from backend.scripts.build_index import build_index


def _write_stac_fixture(path, *, include_building=True):
    type_path = "theme=buildings/type=building" if include_building else "theme=addresses/type=address"
    con = duckdb.connect()
    con.execute(
        """
        COPY (
            SELECT
                {'aws': {'alternate': {'s3': {'href':
                    's3://overturemaps/release/' || $1 || '/part.parquet'
                }}}} AS assets,
                {'xmin': 30.0, 'ymin': -5.0, 'xmax': 50.0, 'ymax': 15.0} AS bbox
        ) TO $2 (FORMAT PARQUET)
        """,
        [type_path, str(path)],
    )


def test_build_index_writes_query_schema_atomically(tmp_path):
    source = tmp_path / "collections.parquet"
    output = tmp_path / "file_index.parquet"
    _write_stac_fixture(source)

    assert build_index(output, str(source)) == 1

    con = duckdb.connect()
    row = con.execute(
        "SELECT file_name, xmin, xmax, ymin, ymax FROM read_parquet($1)",
        [str(output)],
    ).fetchone()
    assert row == (
        "s3://overturemaps/release/theme=buildings/type=building/part.parquet",
        30.0,
        50.0,
        -5.0,
        15.0,
    )
    assert not (tmp_path / ".file_index.parquet.tmp").exists()


def test_build_index_preserves_previous_index_on_invalid_download(tmp_path):
    source = tmp_path / "collections.parquet"
    output = tmp_path / "file_index.parquet"
    output.write_bytes(b"previous-index")
    _write_stac_fixture(source, include_building=False)

    with pytest.raises(RuntimeError, match="rows=0"):
        build_index(output, str(source))

    assert output.read_bytes() == b"previous-index"
    assert not (tmp_path / ".file_index.parquet.tmp").exists()
