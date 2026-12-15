"""UNHCR geodata — serves from local cache, falls back to live API."""

import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pycountry
import requests
from shapely.geometry import Point, mapping, shape

logger = logging.getLogger(__name__)

CACHE_PATH = Path("data/unhcr_cache.json")
BASE_URL = "https://gis.unhcr.org/arcgis/rest/services/core_v2/"
_session = requests.Session()
_cache: dict | None = None


def _load_cache() -> dict | None:
    global _cache
    if _cache is not None:
        return _cache
    if CACHE_PATH.exists():
        with open(CACHE_PATH) as f:
            _cache = json.load(f)
        logger.info("UNHCR cache loaded: %d countries", len(_cache.get("countries", [])))
        return _cache
    return None


# ── Public API (used by datasources router) ──────────────────────────────────

def _code_to_name(code: str) -> str:
    c = pycountry.countries.get(alpha_3=code.upper())
    return c.name if c else code


def list_countries() -> list[dict]:
    cache = _load_cache()
    codes = cache["countries"] if cache else _list_countries_live()
    return [{"code": c, "name": _code_to_name(c)} for c in codes]


def process_country(
    country_code: str,
    buffer_size_points: float = 0.01,
    buffer_size_poly: float = 0.0,
    polygons_only: bool = True,
) -> dict[str, Any]:
    if not country_code or not country_code.strip():
        raise ValueError("country_code must not be empty")
    cache = _load_cache()
    if cache and country_code in cache.get("features", {}):
        features = cache["features"][country_code].get("features", [])
        if polygons_only:
            features = [f for f in features if f.get("properties", {}).get("feature_type") == "Polygon"]
        return {"type": "FeatureCollection", "features": _dedupe_by_site_code(features)}
    data = _process_country_live(country_code, buffer_size_points, buffer_size_poly, polygons_only)
    return {"type": "FeatureCollection", "features": _dedupe_by_site_code(data.get("features", []))}


# ── Live API (used by build script + fallback) ──────────────────────────────

def _list_countries_live() -> list[str]:
    params = {"f": "geojson", "where": "1=1", "outFields": "*", "returnGeometry": "false"}
    response = _session.get(BASE_URL + "wrl_prp_a_unhcr/FeatureServer/0/query", params=params)
    response.raise_for_status()
    data = response.json()
    codes = sorted({item["properties"]["site_code"][:3] for item in data.get("features", [])})
    return codes


def _query_polygons(country_code: str, buffer_size_poly: float = 0.0) -> dict[str, Any]:
    params = {
        "where": f"site_code LIKE '{country_code}%'",
        "outFields": "site_code,name,update_date,created_date",
        "f": "geojson",
        "returnGeometry": "true",
        "geometryType": "esriGeometryPolygon",
        "outSR": 4326,
    }
    response = _session.get(BASE_URL + "wrl_prp_a_unhcr/FeatureServer/0/query", params=params)
    response.raise_for_status()
    data = response.json()
    for feature in data.get("features", []):
        feature["properties"]["feature_type"] = "Polygon"
        if buffer_size_poly > 0:
            geom = shape(feature["geometry"])
            feature["geometry"] = mapping(geom.buffer(buffer_size_poly))
        _convert_timestamp(feature["properties"], "update_date")
    return data


def _query_points(country_code: str, site_codes: list[str]) -> dict[str, Any]:
    quoted = [f"'{c}'" for c in site_codes]
    where = f"iso3='{country_code}' AND pcode NOT IN ({','.join(quoted)})"
    params = {
        "where": where,
        "outFields": "pcode,gis_name,update_date,created_date",
        "f": "geojson",
        "returnGeometry": "true",
    }
    response = _session.get(
        BASE_URL + "wrl_prp_p_unhcr_PoC/FeatureServer/0/query", params=params
    )
    response.raise_for_status()
    data = response.json()
    for feature in data.get("features", []):
        feature["properties"]["feature_type"] = "Point"
        _convert_timestamp(feature["properties"], "update_date")
    return data


def _gen_polygons(data: dict[str, Any], buffer_size: float = 0.01) -> dict[str, Any]:
    buffered = []
    for feature in data.get("features", []):
        coords = feature["geometry"]["coordinates"]
        buf = Point(coords).buffer(buffer_size, resolution=8)
        buffered.append({"type": "Feature", "geometry": mapping(buf), "properties": feature["properties"]})
    return {"type": "FeatureCollection", "features": buffered}


def _process_country_live(
    country_code: str,
    buffer_size_points: float = 0.01,
    buffer_size_poly: float = 0.0,
    polygons_only: bool = True,
) -> dict[str, Any]:
    logger.info("UNHCR live fetch for %s (no cache)", country_code)
    official_polygons = _query_polygons(country_code, buffer_size_poly)

    if polygons_only:
        return official_polygons

    site_codes = [f["properties"]["site_code"] for f in official_polygons.get("features", [])]
    points_data = _query_points(country_code, site_codes)

    for feature in points_data.get("features", []):
        props = feature["properties"]
        if "pcode" in props:
            props["site_code"] = props.pop("pcode")
        if "gis_name" in props:
            props["name"] = props.pop("gis_name")

    generated = _gen_polygons(points_data, buffer_size_points)

    all_features = official_polygons.get("features", []) + generated.get("features", [])
    return {"type": "FeatureCollection", "features": all_features}


# ── helpers ──────────────────────────────────────────────────────────────────

def _dedupe_by_site_code(features: list) -> list:
    # UNHCR API occasionally returns identical duplicate records (e.g. Myanmar
    # MMRs035144 / MMRs035145). Keep first occurrence per site_code; pass
    # through anything missing site_code untouched.
    seen: set[str] = set()
    out = []
    for f in features:
        sc = f.get("properties", {}).get("site_code")
        if sc:
            if sc in seen:
                continue
            seen.add(sc)
        out.append(f)
    return out


def _convert_timestamp(props: dict, key: str) -> None:
    val = props.get(key)
    if val is not None:
        try:
            props[key] = datetime.fromtimestamp(val / 1000, tz=timezone.utc).strftime("%Y-%m-%d")
        except Exception:
            pass
