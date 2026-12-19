import asyncio
import json
import math
from pathlib import Path

import numpy as np
from fastapi import APIRouter, HTTPException, Request, Response

from app.services.cache import build_cached_response

router = APIRouter(prefix="/opendata", tags=["opendata"])

_OPENDATA_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=300"


class OpenDataIndex:
    """In-memory NumPy spatial index over all 89,904 Phnom Penh OpenData road segments."""

    def __init__(self, npz_path: Path):
        data = np.load(npz_path, allow_pickle=True)
        self.lat = data["lat"]
        self.lng = data["lng"]
        self.fab_elev = data["fab_elev"]
        self.cop_elev = data["cop_elev"]
        self.fab_slope = data["fab_slope"]
        self.dist_river_m = data["dist_river_m"]
        self.dist_canal_m = data["dist_canal_m"]
        self.dist_ww_m = data["dist_ww_m"]
        self.dist_wb_m = data["dist_wb_m"]
        self.builtup_pct = data["builtup_pct"]
        self.water_pct = data["water_pct"]
        self.veg_pct = data["veg_pct"]
        self.flow_mean = data["flow_mean"]
        self.flow_max = data["flow_max"]
        self.basin_factor = data["basin_factor"]
        self.meta = data["meta"]
        self.count = int(len(self.lat))

    def nearest(self, lat: float, lng: float) -> dict:
        d2 = (self.lat - lat) ** 2 + (self.lng - lng) ** 2
        idx = int(np.argmin(d2))
        parts = str(self.meta[idx]).split("\t")
        sid = parts[0] if len(parts) > 0 else ""
        osm_id = parts[1] if len(parts) > 1 else ""
        road_name = parts[2] if len(parts) > 2 else ""
        road_class = parts[3] if len(parts) > 3 else "residential"
        dist_m = round(
            math.hypot((float(self.lat[idx]) - lat) * 111_132.0, (float(self.lng[idx]) - lng) * 108_880.0),
            1,
        )
        return {
            "road_segment_id": sid,
            "osm_id": osm_id,
            "road_name": road_name,
            "road_class": road_class,
            "lat": round(float(self.lat[idx]), 6),
            "lng": round(float(self.lng[idx]), 6),
            "distance_from_query_m": dist_m,
            "fabdem_elevation_m": round(float(self.fab_elev[idx]), 2),
            "copernicus_elevation_m": round(float(self.cop_elev[idx]), 2),
            "fabdem_slope_deg": round(float(self.fab_slope[idx]), 3),
            "distance_to_river_m": round(float(self.dist_river_m[idx]), 1),
            "distance_to_canal_m": round(float(self.dist_canal_m[idx]), 1),
            "distance_to_any_waterway_m": round(float(self.dist_ww_m[idx]), 1),
            "distance_to_waterbody_m": round(float(self.dist_wb_m[idx]), 1),
            "builtup_percentage": round(float(self.builtup_pct[idx]), 2),
            "water_percentage": round(float(self.water_pct[idx]), 2),
            "vegetation_percentage": round(float(self.veg_pct[idx]), 2),
            "flow_accumulation_mean": round(float(self.flow_mean[idx]), 1),
            "flow_accumulation_max": round(float(self.flow_max[idx]), 1),
            "basin_factor": round(float(self.basin_factor[idx]), 3),
        }


def _get_index(st) -> OpenDataIndex | None:
    idx = getattr(st, "opendata_index", None)
    if idx is None:
        npz = st.cfg.models_dir / "phnom_penh_opendata_index.npz"
        if npz.exists():
            idx = OpenDataIndex(npz)
            st.opendata_index = idx
    return idx


@router.get("/summary")
async def summary(request: Request) -> Response:
    st = request.app.state.chrok
    cache_key = ("opendata_summary",)
    entry = st.cache.get(cache_key)
    if entry is None:
        repo_meta = Path(__file__).resolve().parents[3] / "metadata" / "data_sources.json"
        if repo_meta.exists():
            meta = json.loads(repo_meta.read_text(encoding="utf-8"))
        else:
            meta = {
                "project": "Plov Chrok — Phnom Penh Road-Flood Susceptibility Data Pipeline",
                "metric_crs": "EPSG:32648",
                "sources": {},
            }
        od_index = _get_index(st)
        payload = {
            "project": meta.get("project"),
            "metric_crs": meta.get("metric_crs"),
            "indexed_road_segments": od_index.count if od_index else 0,
            "graph_nodes": st.stats.get("road_nodes", 0),
            "graph_edges": st.stats.get("road_edges", 0),
            "sources": list((meta.get("sources") or {}).keys()),
            "boundary_area_km2": (meta.get("sources", {}).get("boundary") or {}).get("area_km2", 688.498),
            "dem_datasets": ["FABDEM v1-2 (30m bare-earth)", "Copernicus DEM GLO-30 (30m DSM)"],
            "landcover_dataset": "ESA WorldCover v200 (10m)",
            "hydrology_dataset": "WWF HydroSHEDS 15ACC + OSM Waterways/Waterbodies",
            "rainfall_dataset": "CHIRPS Daily (2020-2026) + Open-Meteo Hourly (2015-2026)",
        }
        entry = st.cache.set(cache_key, json.dumps(payload, separators=(",", ":")), 300.0)
    return await build_cached_response(request, entry, _OPENDATA_CACHE_CONTROL)


@router.get("/nearest")
async def nearest(request: Request, lat: float = 11.5564, lng: float = 104.9282) -> Response:
    if not math.isfinite(lat) or not (-90.0 <= lat <= 90.0):
        raise HTTPException(status_code=422, detail="lat must be a finite number between -90.0 and 90.0")
    if not math.isfinite(lng) or not (-180.0 <= lng <= 180.0):
        raise HTTPException(status_code=422, detail="lng must be a finite number between -180.0 and 180.0")

    st = request.app.state.chrok
    od_index = _get_index(st)
    if od_index is None:
        raise HTTPException(status_code=503, detail="opendata_index_unavailable")

    cache_key = ("opendata_nearest", round(lat, 5), round(lng, 5))
    entry = st.cache.get(cache_key)
    if entry is None:
        res = await asyncio.to_thread(od_index.nearest, lat, lng)
        entry = st.cache.set(cache_key, json.dumps(res, ensure_ascii=False, separators=(",", ":")), 120.0)
    return await build_cached_response(request, entry, _OPENDATA_CACHE_CONTROL)
