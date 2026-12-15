"""Build manifest.json from pipeline output — scans for stats JSON + PMTiles files."""

import argparse
import json
import logging
import os
from pathlib import Path

from backend.app.core.config import OVERTURE_RELEASE, OBM_RELEASE

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger(__name__)


def build_manifest(input_dir: Path, overture_release: str, obm_release: str) -> dict:
    results_file = input_dir / "camps_results.json"
    if results_file.exists():
        with open(results_file) as f:
            camp_results = json.load(f)
    else:
        camp_results = _scan_directory(input_dir)

    camps = []
    for entry in camp_results:
        if not entry.get("sources"):
            continue
        camps.append({
            "id": entry["id"],
            "name": entry["name"],
            "country": entry["country"],
            "bbox": entry["bbox"],
            "version_hash": entry.get("version_hash", ""),
            "sources": entry["sources"],
        })

    from datetime import date
    manifest = {
        "version": date.today().isoformat(),
        "overture_release": overture_release,
        "obm_release": obm_release,
        "camps": camps,
    }
    return manifest


def _scan_directory(input_dir: Path) -> list[dict]:
    """Fallback: reconstruct camp entries from file naming convention."""
    stats_files = sorted(input_dir.glob("*_stats.json"))
    camp_map: dict[str, dict] = {}

    for sf in stats_files:
        name = sf.stem  # e.g. KEN_Kakuma_overture_stats
        parts = name.rsplit("_", 2)  # [camp_id, source, "stats"]
        if len(parts) < 3:
            continue
        camp_id = parts[0]
        source = parts[1]

        if camp_id not in camp_map:
            camp_map[camp_id] = {
                "id": camp_id,
                "name": camp_id.split("_", 1)[1] if "_" in camp_id else camp_id,
                "country": camp_id.split("_")[0],
                "bbox": [0, 0, 0, 0],
                "sources": {},
            }

        pmtiles_path = input_dir / f"{camp_id}_{source}.pmtiles"
        if pmtiles_path.exists():
            camp_map[camp_id]["sources"][source] = {
                "stats_url": f"camps/{sf.name}",
                "pmtiles_url": f"camps/{pmtiles_path.name}",
            }

    return list(camp_map.values())


def main():
    parser = argparse.ArgumentParser(description="Build camp manifest.json")
    parser.add_argument("--input-dir", type=Path, default=Path("data/pipeline_output"))
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--overture-release", default=os.environ.get("OVERTURE_RELEASE", OVERTURE_RELEASE))
    parser.add_argument("--obm-release", default=os.environ.get("OBM_RELEASE", OBM_RELEASE))
    args = parser.parse_args()

    manifest = build_manifest(args.input_dir, args.overture_release, args.obm_release)

    output_path = args.output or (args.input_dir / "manifest.json")
    with open(output_path, "w") as f:
        json.dump(manifest, f, indent=2)

    logger.info("Manifest written to %s — %d camps", output_path, len(manifest["camps"]))


if __name__ == "__main__":
    main()
