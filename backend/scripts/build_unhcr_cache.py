"""Download all UNHCR country + camp/settlement data into a local JSON cache.

Usage:
    uv run python -m backend.scripts.build_unhcr_cache

Output: data/unhcr_cache.json
"""

import json
import sys
import time
from pathlib import Path

# Use live API functions directly (not cache-aware wrappers)
from backend.app.core.unhcr import _list_countries_live as list_countries
from backend.app.core.unhcr import _process_country_live as process_country

CACHE_PATH = Path("data/unhcr_cache.json")


def build_cache() -> None:
    print("Fetching UNHCR country list...")
    countries = list_countries()
    print(f"  {len(countries)} countries found")

    cache: dict = {"countries": countries, "features": {}}
    failed: list[str] = []

    for i, code in enumerate(countries, 1):
        print(f"  [{i}/{len(countries)}] {code}...", end=" ", flush=True)
        t0 = time.time()
        try:
            fc = process_country(code)
            n = len(fc.get("features", []))
            elapsed = time.time() - t0
            cache["features"][code] = fc
            print(f"{n} features ({elapsed:.1f}s)")
        except Exception as e:
            elapsed = time.time() - t0
            print(f"FAILED ({elapsed:.1f}s): {e}")
            failed.append(code)

    CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(CACHE_PATH, "w") as f:
        json.dump(cache, f, separators=(",", ":"))

    size_mb = CACHE_PATH.stat().st_size / (1024 * 1024)
    total_features = sum(len(v.get("features", [])) for v in cache["features"].values())
    print(f"\nCache written: {CACHE_PATH} ({size_mb:.1f} MB)")
    print(f"  {len(cache['features'])} countries, {total_features} total features")
    if failed:
        print(f"  Failed countries: {', '.join(failed)}")
        sys.exit(1)


if __name__ == "__main__":
    build_cache()
