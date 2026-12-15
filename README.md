# Open Buildings

Interactive explorer for building footprints from [Overture Maps](https://overturemaps.org/) and [OpenBuildingMap](https://doi.org/10.1038/s41597-025-06132-z). Built for development practitioners who need building data for planning, disaster response, and urbanization analysis.

## Features
- Full-screen WebGL map with satellite basemaps (ESRI, Google)
- Upload GeoJSON with per-feature selection to query building footprints
- **Two data sources**: Overture Maps and OpenBuildingMap (2.7B buildings) with source toggle
- Load area boundaries from **UNHCR** (refugee camps and settlements)
- Building metadata: height, floors, data sources, occupancy (OBM) — export as GeoJSON
- Vector tile rendering for efficient display of 100K+ building polygons
- Sub-second queries via local DuckDB R-tree index; automatic fallback to S3 Parquet
- Auto-detects the latest Overture Maps release on startup
- Satellite imagery capture date display with source attribution if available
- Mobile-friendly responsive layout

## Quick Start

### Backend
```bash
uv sync
uv run uvicorn backend.app.main:app --reload
```

### Frontend
```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173

### Production deploy
```bash
docker compose --profile prod up --build -d app
```

### Build local fast-query index (optional, for a specific bbox)
```bash
uv run python -m backend.scripts.build_index
uv run python -m backend.scripts.build_local_db --bbox 40.2,-0.1,40.5,0.25
docker compose cp data/buildings.db app:/app/data/buildings.db
```

## Tech Stack
- **Backend:** Python 3.11+ / FastAPI / DuckDB (spatial + httpfs)
- **Frontend:** React 19 / TypeScript / Deck.gl 9 / MapLibre GL JS / Tailwind CSS 4 / Vite 7
- **Data:** [Overture Maps](https://overturemaps.org/) + [OpenBuildingMap](https://source.coop/tge-labs/openbuildingmap) (ODbL)
