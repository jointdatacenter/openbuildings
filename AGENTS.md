# AGENTS.md

## Working on Open Buildings

Use `uv sync` to install the Python dependencies and `uv run pytest backend/tests` to run the backend tests. Some integration tests query public datasets online.

Use `npm ci` in `frontend/` to install the pinned dependencies. Run `npm run dev` for the Vite development server and `npm run build` to compile the production frontend.

FastAPI exposes routes under `/api/`. The Vite development server forwards those requests to port 8000. In production FastAPI serves the compiled frontend.

Keep DuckDB connections on their owning executor threads. Building queries and tile generation use separate connections. Both Overture and OpenBuildingMap are supported by the stats and export endpoints.
