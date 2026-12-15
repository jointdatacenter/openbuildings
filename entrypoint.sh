#!/bin/sh
set -e

INDEX=/app/data/file_index.parquet
VERSION_FILE=/app/data/.overture_release
UNHCR_CACHE=/app/data/unhcr_cache.json

# Read current release from config
CURRENT_RELEASE=$(python3 -c "from backend.app.core.config import OVERTURE_RELEASE; print(OVERTURE_RELEASE)")

if [ ! -f "$INDEX" ] || [ ! -f "$VERSION_FILE" ] || [ "$(cat $VERSION_FILE)" != "$CURRENT_RELEASE" ]; then
    echo "Downloading Overture file index for release $CURRENT_RELEASE (~30s)..."
    # Remove stale local DB so queries fall back to S3 with correct release data
    if [ -f /app/data/buildings.db ]; then
        echo "Removing stale buildings.db (built for $(cat $VERSION_FILE 2>/dev/null || echo unknown))..."
        rm -f /app/data/buildings.db
    fi
    uv run python -m backend.scripts.build_index
    echo "$CURRENT_RELEASE" > "$VERSION_FILE"
    echo "Index ready."
else
    echo "Index already built for release $CURRENT_RELEASE, skipping."
fi

# Build UNHCR cache if missing
if [ ! -f "$UNHCR_CACHE" ]; then
    echo "Building UNHCR camp/settlement cache..."
    uv run python -m backend.scripts.build_unhcr_cache
    echo "UNHCR cache ready."
else
    echo "UNHCR cache exists, skipping."
fi

exec uv run uvicorn backend.app.main:app --host 0.0.0.0
