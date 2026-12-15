import json
import logging
import os
import urllib.request
from functools import lru_cache
from pathlib import Path

logger = logging.getLogger(__name__)

_FALLBACK_RELEASE = "2026-11-18.0"
_STAC_CATALOG_URL = "https://stac.overturemaps.org/catalog.json"


@lru_cache(maxsize=1)
def get_latest_overture_release() -> str:
    """Return the latest Overture release advertised by its STAC catalog."""
    try:
        with urllib.request.urlopen(_STAC_CATALOG_URL, timeout=10) as resp:
            catalog = json.loads(resp.read())
        latest = catalog["latest"]
        if not isinstance(latest, str) or not latest:
            raise ValueError("STAC catalog has no valid latest release")
        logger.info("Overture release auto-detected from STAC: %s", latest)
        return latest
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Overture STAC release detection failed (%s: %s); falling back to %s",
            type(exc).__name__,
            exc,
            _FALLBACK_RELEASE,
        )
        return _FALLBACK_RELEASE


OVERTURE_RELEASE = get_latest_overture_release()
OVERTURE_S3_PATH = (
    f"s3://overturemaps-us-west-2/release/{OVERTURE_RELEASE}"
    "/theme=buildings/type=building/*"
)
OBM_S3_BASE = "https://data.source.coop/tge-labs/openbuildingmap"
OBM_RELEASE = "2025-11"
DEFAULT_FEATURE_LIMIT = 50_000
DATA_DIR = Path(__file__).parent.parent.parent.parent / "data"
INDEX_PATH = DATA_DIR / "file_index.parquet"
LOCAL_DB_PATH = DATA_DIR / "buildings.db"

CDN_BASE_URL = os.environ.get("CDN_BASE_URL", "").rstrip("/")
CAMP_MANIFEST_URL = f"{CDN_BASE_URL}/camps/manifest.json" if CDN_BASE_URL else None
