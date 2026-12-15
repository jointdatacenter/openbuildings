"""Generate frontend/src/data/country_bboxes.json keyed by ISO alpha-3.

Source: graydon/country-bounding-boxes (public domain, derived from Natural Earth).
Alpha-2 -> alpha-3 conversion via pycountry.
"""
import json
import re
import sys
from pathlib import Path

import pycountry
import requests

SRC = "https://gist.githubusercontent.com/graydon/11198540/raw/country-bounding-boxes.py"
OUT = Path(__file__).resolve().parents[1] / "frontend" / "src" / "data" / "country_bboxes.json"

ENTRY_RE = re.compile(
    r"'([A-Z]{2})':\s*\('([^']+)',\s*\(([-\d.]+),\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+)\)\)"
)

def main() -> int:
    text = requests.get(SRC, timeout=30).text
    out: dict[str, list[float]] = {}
    skipped: list[str] = []
    for a2, _name, w, s, e, n in ENTRY_RE.findall(text):
        c = pycountry.countries.get(alpha_2=a2)
        if not c:
            skipped.append(a2)
            continue
        out[c.alpha_3] = [float(w), float(s), float(e), float(n)]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, sort_keys=True, separators=(",", ":")))
    print(f"wrote {OUT} ({len(out)} entries, {OUT.stat().st_size} bytes)")
    if skipped:
        print(f"skipped (no alpha-3 match): {skipped}", file=sys.stderr)
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
