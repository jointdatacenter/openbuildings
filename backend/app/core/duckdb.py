import duckdb

_connection: duckdb.DuckDBPyConnection | None = None
_tile_connection: duckdb.DuckDBPyConnection | None = None
_local_connection: duckdb.DuckDBPyConnection | None = None
_tile_local_connection: duckdb.DuckDBPyConnection | None = None


def get_connection() -> duckdb.DuckDBPyConnection:
    global _connection
    if _connection is None:
        _connection = duckdb.connect()
        _connection.install_extension("spatial")
        _connection.install_extension("httpfs")
        _connection.load_extension("spatial")
        _connection.load_extension("httpfs")
        _connection.execute("SET s3_region = 'us-west-2'")
        _connection.execute("SET memory_limit = '4GB'")
        _connection.execute("SET threads = 4")
        _connection.execute("SET http_timeout = 120")  # seconds; prevent indefinite S3 hangs
        # Cache parquet and HTTP metadata so subsequent queries skip re-fetching
        # S3 file footers and row-group statistics
        _connection.execute("SET enable_http_metadata_cache = true")
        _connection.execute("SET parquet_metadata_cache = true")
    return _connection


def get_tile_connection() -> duckdb.DuckDBPyConnection:
    """Separate connection for tile generation — prevents tile requests from
    being blocked behind slow S3 query operations on the main connection."""
    global _tile_connection
    if _tile_connection is None:
        _tile_connection = duckdb.connect()
        _tile_connection.install_extension("spatial")
        _tile_connection.install_extension("httpfs")
        _tile_connection.load_extension("spatial")
        _tile_connection.load_extension("httpfs")
        _tile_connection.execute("SET s3_region = 'us-west-2'")
        _tile_connection.execute("SET memory_limit = '2GB'")
        _tile_connection.execute("SET threads = 2")
        _tile_connection.execute("SET http_timeout = 120")
        _tile_connection.execute("SET enable_http_metadata_cache = true")
        _tile_connection.execute("SET parquet_metadata_cache = true")
    return _tile_connection


def get_local_connection(db_path: str) -> duckdb.DuckDBPyConnection:
    """Read-only connection to the local DuckDB file (built by build_local_db.py)."""
    global _local_connection
    if _local_connection is None:
        _local_connection = duckdb.connect(db_path, read_only=True)
        _local_connection.install_extension("spatial")
        _local_connection.load_extension("spatial")
        _local_connection.execute("SET threads = 4")
        _local_connection.execute("SET memory_limit = '4GB'")
    return _local_connection


def get_tile_local_connection(db_path: str) -> duckdb.DuckDBPyConnection:
    """Dedicated read-only local connection for tile generation — prevents
    thread-safety issues when tile executor and query executor share a connection."""
    global _tile_local_connection
    if _tile_local_connection is None:
        _tile_local_connection = duckdb.connect(db_path, read_only=True)
        _tile_local_connection.install_extension("spatial")
        _tile_local_connection.load_extension("spatial")
        _tile_local_connection.execute("SET threads = 2")
        _tile_local_connection.execute("SET memory_limit = '2GB'")
    return _tile_local_connection
