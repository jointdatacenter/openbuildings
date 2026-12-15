"""Bake UNHCR country list into frontend bundle.

Mirrors GET /api/datasources/unhcr/countries — eliminates the on-mount fetch.
Re-run after `build_unhcr_cache.py` if UNHCR adds/removes countries.
"""
import json
from pathlib import Path

from backend.app.core import unhcr

OUT = Path(__file__).resolve().parents[2] / "frontend" / "src" / "data" / "unhcr_countries.json"

def main() -> int:
    countries = sorted(unhcr.list_countries(), key=lambda c: c["name"])
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(countries, separators=(",", ":")))
    print(f"wrote {OUT} ({len(countries)} countries, {OUT.stat().st_size} bytes)")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
