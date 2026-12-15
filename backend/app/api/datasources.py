"""Unified router for all external geodata data sources.

To add a new data source:
  1. Create backend/app/core/<name>.py implementing:
       list_countries() -> list[str]
       process_country(country_code: str, **kwargs) -> dict  (GeoJSON FeatureCollection)
  2. Import it and add one entry to SOURCES below — that's it.
"""

import inspect
import json
import logging

from fastapi import APIRouter, HTTPException, Path
from fastapi.responses import Response
from pydantic import BaseModel

from backend.app.core import unhcr

logger = logging.getLogger(__name__)

# ── Registry ──────────────────────────────────────────────────────────────────
# Map URL key → core module.  Each module must expose:
#   list_countries() -> list[str]
#   process_country(country_code: str, **kwargs) -> dict
SOURCES = {
    "unhcr": unhcr,
}
# ─────────────────────────────────────────────────────────────────────────────

router = APIRouter(prefix="/api/datasources")


class FeaturesRequest(BaseModel):
    country_code: str
    admin_level: int = 1  # passed through only when the module accepts it
    polygons_only: bool = True  # passed through only when the module accepts it

    def model_post_init(self, __context: object) -> None:
        if not self.country_code or not self.country_code.strip():
            raise ValueError("country_code must not be empty")


@router.get("/")
async def list_sources():
    """Return the list of available source keys."""
    return {"sources": list(SOURCES)}


@router.get("/{source}/countries")
async def get_countries(source: str = Path(...)):
    module = SOURCES.get(source)
    if not module:
        raise HTTPException(
            status_code=404,
            detail=f"Unknown source {source!r}. Available: {list(SOURCES)}",
        )
    try:
        return {"countries": module.list_countries()}
    except RuntimeError as e:
        logger.warning("list_countries failed for %s: %s", source, e)
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        logger.exception("list_countries error for %s", source)
        raise HTTPException(status_code=502, detail=str(e))


@router.post("/{source}/features")
async def get_features(source: str, req: FeaturesRequest):
    module = SOURCES.get(source)
    if not module:
        raise HTTPException(
            status_code=404,
            detail=f"Unknown source {source!r}. Available: {list(SOURCES)}",
        )
    try:
        sig = inspect.signature(module.process_country)
        kwargs: dict = {}
        if "admin_level" in sig.parameters:
            kwargs["admin_level"] = req.admin_level
        if "polygons_only" in sig.parameters:
            kwargs["polygons_only"] = req.polygons_only
        geojson = module.process_country(req.country_code, **kwargs)
    except (ValueError, RuntimeError) as e:
        status = 503 if any(w in str(e).lower() for w in ("key", "subscription")) else 404
        logger.warning("process_country failed for %s/%s: %s", source, req.country_code, e)
        raise HTTPException(status_code=status, detail=str(e))
    except Exception as e:
        logger.exception("process_country error for %s/%s", source, req.country_code)
        raise HTTPException(status_code=502, detail=str(e))

    n_features = len(geojson.get("features", []))
    body = json.dumps(geojson, separators=(",", ":")).encode()
    logger.info(
        "%s/%s: %d features, %.1f KB",
        source, req.country_code, n_features, len(body) / 1024,
    )
    return Response(content=body, media_type="application/geo+json")
