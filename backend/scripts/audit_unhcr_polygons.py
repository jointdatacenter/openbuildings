"""Audit UNHCR camp/settlement polygon coverage.

Fetches all countries, counts polygons vs buffered points, computes areas.

Usage:
    uv run python -m backend.scripts.audit_unhcr_polygons
"""

import json
import math
import sys
import time
from pathlib import Path

from shapely.geometry import shape

from backend.app.core.unhcr import _list_countries_live as list_countries
from backend.app.core.unhcr import _process_country_live as process_country


def area_km2(geom) -> float:
    """Approximate area in km2 from a WGS84 geometry using cos(lat) correction."""
    centroid = geom.centroid
    lat_rad = math.radians(centroid.y)
    deg_km_lat = 111.32
    deg_km_lon = 111.32 * math.cos(lat_rad)
    # Use the bounds-based area approximation scaled by latitude
    # For small polygons this is reasonable; for large ones it's an estimate
    area_deg2 = geom.area
    return area_deg2 * deg_km_lat * deg_km_lon


def main():
    print("Fetching UNHCR country list...")
    countries = list_countries()
    print(f"  {len(countries)} countries found\n")

    results = []
    failed = []

    for i, code in enumerate(countries, 1):
        print(f"  [{i}/{len(countries)}] {code}...", end=" ", flush=True)
        t0 = time.time()
        try:
            # Get all features (polygons + buffered points)
            all_fc = process_country(code, polygons_only=False)
            all_features = all_fc.get("features", [])

            # Get polygon-only features
            poly_fc = process_country(code, polygons_only=True)
            poly_features = poly_fc.get("features", [])

            polygons = [f for f in all_features if f.get("properties", {}).get("feature_type") == "Polygon"]
            points = [f for f in all_features if f.get("properties", {}).get("feature_type") == "Point"]

            # Compute per-feature areas
            feature_details = []
            total_area = 0.0
            for f in all_features:
                geom = shape(f["geometry"])
                a = area_km2(geom)
                total_area += a
                feature_details.append({
                    "name": f.get("properties", {}).get("name", "unknown"),
                    "site_code": f.get("properties", {}).get("site_code", ""),
                    "feature_type": f.get("properties", {}).get("feature_type", ""),
                    "area_km2": round(a, 4),
                })

            # Compute bbox
            all_coords = []
            for f in all_features:
                geom = shape(f["geometry"])
                b = geom.bounds
                all_coords.append(b)

            bbox = None
            if all_coords:
                bbox = [
                    min(c[0] for c in all_coords),
                    min(c[1] for c in all_coords),
                    max(c[2] for c in all_coords),
                    max(c[3] for c in all_coords),
                ]

            elapsed = time.time() - t0
            entry = {
                "country": code,
                "total": len(all_features),
                "polygons": len(polygons),
                "points": len(points),
                "total_area_km2": round(total_area, 4),
                "bbox": bbox,
                "features": feature_details,
            }
            results.append(entry)
            print(f"{len(all_features)} total ({len(polygons)} poly, {len(points)} pt), "
                  f"{total_area:.2f} km2 ({elapsed:.1f}s)")

        except Exception as e:
            elapsed = time.time() - t0
            print(f"FAILED ({elapsed:.1f}s): {e}")
            failed.append(code)

    # Summary
    total_camps = sum(r["total"] for r in results)
    total_poly = sum(r["polygons"] for r in results)
    total_pt = sum(r["points"] for r in results)
    total_area = sum(r["total_area_km2"] for r in results)

    print("\n" + "=" * 70)
    print("SUMMARY")
    print("=" * 70)
    print(f"Countries queried: {len(results)} (failed: {len(failed)})")
    print(f"Total camps/settlements: {total_camps}")
    print(f"  Official polygons: {total_poly} ({total_poly/max(total_camps,1)*100:.1f}%)")
    print(f"  Point-only (buffered): {total_pt} ({total_pt/max(total_camps,1)*100:.1f}%)")
    print(f"Total area: {total_area:.2f} km2")

    # Top 10 countries by camp count
    by_count = sorted(results, key=lambda r: r["total"], reverse=True)
    print(f"\nTop 10 countries by camp count:")
    for r in by_count[:10]:
        print(f"  {r['country']}: {r['total']} ({r['polygons']} poly, {r['points']} pt)")

    # Top 10 largest camps by area
    all_camp_details = []
    for r in results:
        for f in r["features"]:
            f["country"] = r["country"]
            all_camp_details.append(f)

    by_area = sorted(all_camp_details, key=lambda f: f["area_km2"], reverse=True)
    print(f"\nTop 10 largest camps by area:")
    for f in by_area[:10]:
        print(f"  {f['name']} ({f['country']}, {f['feature_type']}): {f['area_km2']:.4f} km2")

    # Point-only camp area stats
    point_camps = [f for f in all_camp_details if f["feature_type"] == "Point"]
    if point_camps:
        areas = [f["area_km2"] for f in point_camps]
        print(f"\nPoint-only buffered camp areas (0.01 deg buffer):")
        print(f"  Count: {len(areas)}")
        print(f"  All identical area: {areas[0]:.4f} km2 (since buffer is fixed)")
        # 0.01 deg buffer at equator = pi * (0.01*111.32)^2 = ~3.89 km2 circle
        # but area varies by latitude

    # Polygon camp area stats
    poly_camps = [f for f in all_camp_details if f["feature_type"] == "Polygon"]
    if poly_camps:
        areas = sorted([f["area_km2"] for f in poly_camps])
        print(f"\nPolygon camp area distribution:")
        print(f"  Count: {len(areas)}")
        print(f"  Min: {areas[0]:.4f} km2")
        print(f"  Median: {areas[len(areas)//2]:.4f} km2")
        print(f"  Mean: {sum(areas)/len(areas):.4f} km2")
        print(f"  Max: {areas[-1]:.4f} km2")
        p10 = areas[int(len(areas)*0.1)]
        p90 = areas[int(len(areas)*0.9)]
        print(f"  P10: {p10:.4f} km2, P90: {p90:.4f} km2")

    # Save raw data
    output_path = Path("data/unhcr_audit.json")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "w") as f:
        json.dump({"results": results, "failed": failed, "summary": {
            "total_camps": total_camps,
            "total_polygons": total_poly,
            "total_points": total_pt,
            "total_area_km2": total_area,
        }}, f, indent=2)
    print(f"\nRaw data saved to {output_path}")

    if failed:
        print(f"\nFailed countries: {', '.join(failed)}")


if __name__ == "__main__":
    main()
