# Chrok (ច្រក) × Plov Chrok Open Data

Flood-aware navigation and geospatial road-flood susceptibility platform for **Phnom Penh, Cambodia**, combining:

- **Open Data & Geospatial Feature Pipeline** (from `Opendata-for-Team-Chork`):
  - **688.50 km²** Phnom Penh administrative boundary (`data/boundaries/phnom_penh_boundary.gpkg`)
  - **89,904** OpenStreetMap drivable road segments, **439** waterways, and **2,260** waterbodies (`data/raw/`)
  - **FABDEM v1-2** (bare-earth 30 m) & **Copernicus GLO-30** (30 m DSM) elevation and Horn 3×3 slope rasters in `EPSG:32648` (`data/processed/`)
  - **ESA WorldCover v200** (10 m land cover), **WWF HydroSHEDS 15ACC** (flow accumulation), and **CHIRPS Daily** (2020–2026 historical rainfall)
  - Master road-level feature dataset (`data/features/phnom_penh_road_features.csv` & `.gpkg`)
- **Implementation & Web App** (from `chrok-v2`):
  - **Frontend (`frontend/`):** React 19, TypeScript, Vite, MapLibre GL, EN/KM i18n, Monsoon map styles, waterline vehicle gauge, flood-aware A* route comparison, turn-by-turn navigation, and PWA support
  - **Backend (`backend/`):** Python FastAPI + Rust PyO3 (`chrok_core`) with automatic NumPy/Python fallback (`app/services/py_engine.py`), SQLite FTS5 POI search (`7,538` POIs), live Open-Meteo weather calibration, and `/opendata/*` spatial feature endpoints

## Repository Layout

```text
├── data/               # Raw, processed, boundary, and road-level OpenData geospatial datasets
├── data_pipeline/      # Reproducible Python geospatial ingestion & feature-engineering pipeline
├── metadata/           # OpenData provenance and raster/vector diagnostics (data_sources.json)
├── logs/               # Geospatial validation report and summary maps
├── backend/
│   ├── app/            # FastAPI server, routes (/flood, /routes, /traffic, /places, /opendata, /auth, /events)
│   ├── models/         # OpenData-built binary road graph (CHRK + OPND), spatial index, SQLite POIs, and MLPs
│   ├── pipeline/       # build_from_opendata.py (builds graph + retrains MLPs directly from data/)
│   └── rust_core/      # Rust PyO3 inference & neural A* routing core
└── frontend/           # React + TypeScript + MapLibre GL web app
```

## Rebuild Models from Open Data

```bash
cd backend
uv venv -p 3.12 .venv
uv pip install -p .venv -r requirements.txt
.venv/bin/python pipeline/build_from_opendata.py
```

This generates:
- `backend/models/phnom_penh_graph.bin` (99,053 nodes, 111,740 road edges using bare-earth FABDEM elevation & 300 m local depression)
- `backend/models/phnom_penh_edge_opendata.bin` (per-edge waterway distance, waterbody distance, flow-accumulation exposure, built-up %, slope, and basin factor)
- `backend/models/phnom_penh_opendata_index.npz` (89,904-segment spatial lookup index for `/opendata/nearest`)
- Retrained `flood_mlp.json`, `impact_mlp.json`, `route_cost_mlp.json`, plus OpenData-enriched `phnom_penh_data.json`, `phnom_penh_impact_zones.json`, `rainfall_model.json`, and `phnom_penh_pois.sqlite`

## Run Locally

### 1. Backend API (`http://localhost:8000`)

```bash
cd backend
.venv/bin/uvicorn app.main:app --port 8000
```

> If the Rust toolchain is available, you can also build the native PyO3 extension (`cd backend/rust_core && VIRTUAL_ENV=../.venv ../.venv/bin/maturin develop --release --uv`). Without Rust installed locally, `app/main.py` automatically uses `app/services/py_engine.py`.

Check health and OpenData integration:
- `GET http://localhost:8000/health`
- `GET http://localhost:8000/opendata/summary`
- `GET http://localhost:8000/opendata/nearest?lat=11.5564&lng=104.9282`

### 2. Frontend Web App (`http://localhost:5173`)

```bash
cd frontend
npm install   # or pnpm install
npm run dev   # defaults to http://localhost:8000 in dev mode
```
