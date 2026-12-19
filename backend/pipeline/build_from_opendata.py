"""Build and train Chrok v2 runtime models directly from Opendata-for-Team-Chork.

Inputs (from repo-root data/):
  - data/raw/osm_roads.gpkg                  (89,904 OSM drivable road segments + LineString geometry)
  - data/features/phnom_penh_road_features.csv (FABDEM/Copernicus DEM, slope, OSM water distances,
                                                ESA WorldCover v200, HydroSHEDS 15ACC flow accumulation)
  - data/processed/rainfall_summary.csv      (CHIRPS Daily 2020-2026 rainfall summaries)
  - metadata/data_sources.json               (OpenData provenance & diagnostics)

Outputs (to backend/models/):
  - phnom_penh_graph.bin          (CHRK v1 compact binary road graph for Rust & Python A*)
  - phnom_penh_edge_opendata.bin  (OPND v1 per-edge OpenData hydrology/landcover features)
  - phnom_penh_opendata_index.npz (Compact spatial lookup index for /opendata/nearest API)
  - phnom_penh_data.json          (Flood spots, places, shelters enriched with FABDEM & OpenData)
  - phnom_penh_impact_zones.json  (20 Phnom Penh zones enriched with FABDEM & OpenData)
  - phnom_penh_pois.sqlite        (POI elevations updated from bare-earth FABDEM)
  - flood_mlp.json                (Retrained on OpenData FABDEM + water + HydroSHEDS distributions)
  - impact_mlp.json               (Retrained on OpenData FABDEM + slope + WorldCover + HydroSHEDS)
  - route_cost_mlp.json           (Retrained on OpenData Phnom Penh road graph edges)
  - rainfall_model.json           (Enriched with CHIRPS 2020-2026 monthly climatology)
"""

from __future__ import annotations

import csv
import json
import math
import sqlite3
import struct
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data"
OSM_ROADS_GPKG = DATA_DIR / "raw" / "osm_roads.gpkg"
ROAD_FEATURES_CSV = DATA_DIR / "features" / "phnom_penh_road_features.csv"
RAINFALL_SUMMARY_CSV = DATA_DIR / "processed" / "rainfall_summary.csv"
METADATA_JSON = ROOT / "metadata" / "data_sources.json"
MODELS_DIR = ROOT / "backend" / "models"

CBD_LAT, CBD_LNG = 11.5564, 104.9210

# Must match Rust core HW_TABLE 1-for-1
HW_TABLE = [
    "motorway",      # 0
    "trunk",         # 1
    "primary",       # 2
    "secondary",     # 3
    "tertiary",      # 4
    "unclassified",  # 5
    "residential",   # 6
    "living_street", # 7
    "service",       # 8
    "track",         # 9
    "path",          # 10
    "footway",       # 11
    "pedestrian",    # 12
]
HW_TO_ID = {hw: idx for idx, hw in enumerate(HW_TABLE)}

MOTO_SHARE = {
    "motorway": 0.62, "trunk": 0.68, "primary": 0.72, "secondary": 0.75, "tertiary": 0.78,
    "unclassified": 0.80, "residential": 0.83, "living_street": 0.86, "service": 0.82,
    "track": 0.76, "path": 0.52, "footway": 0.0, "pedestrian": 0.0,
}
SPEED_KMH = {
    "motorway": 58.0, "trunk": 46.0, "primary": 38.0, "secondary": 32.0, "tertiary": 26.0,
    "unclassified": 22.0, "residential": 20.0, "living_street": 15.0, "service": 15.0,
    "track": 14.0, "path": 8.0, "footway": 5.0, "pedestrian": 5.0,
}


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 12742000.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def parse_gpkg_linestring(blob: bytes) -> list[tuple[float, float]]:
    """Decode GeoPackage GP binary header + WKB LineString into [(lng, lat), ...]."""
    if not blob or len(blob) < 16 or blob[:2] != b"GP":
        return []
    flags = blob[3]
    env_ind = (flags >> 1) & 0x07
    env_sizes = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}
    off = 8 + env_sizes.get(env_ind, 0)
    if off + 9 > len(blob):
        return []
    bo = "<" if blob[off] == 1 else ">"
    gtype = struct.unpack(bo + "I", blob[off + 1 : off + 5])[0] & 0xFF
    if gtype != 2:
        return []
    npts = struct.unpack(bo + "I", blob[off + 5 : off + 9])[0]
    end = off + 9 + npts * 16
    if end > len(blob):
        return []
    coords = struct.unpack(bo + f"{npts * 2}d", blob[off + 9 : end])
    return [(coords[i], coords[i + 1]) for i in range(0, len(coords), 2)]


def normalize_road_class(raw: str | None) -> tuple[str, int]:
    if not raw:
        return "residential", HW_TO_ID["residential"]
    best_hw = "residential"
    best_id = HW_TO_ID["residential"]
    found = False
    for part in raw.lower().split(";"):
        hw = part.strip()
        if hw.endswith("_link"):
            hw = hw[:-5]
        if hw == "alley":
            hw = "service"
        elif hw == "cycleway":
            hw = "path"
        if hw in HW_TO_ID:
            idx = HW_TO_ID[hw]
            if not found or idx < best_id:
                best_hw = hw
                best_id = idx
                found = True
    return best_hw, best_id


def safe_float(val: str | None, default: float) -> float:
    if val is None or val == "":
        return default
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except ValueError:
        return default


def load_opendata_features() -> dict[str, dict]:
    """Load 89,904 road-level OpenData features keyed by road_segment_id."""
    feats: dict[str, dict] = {}
    with ROAD_FEATURES_CSV.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            sid = row["road_segment_id"]
            fab_mean = safe_float(row.get("fabdem_elevation_mean_m"), 10.5)
            fab_min = safe_float(row.get("fabdem_elevation_min_m"), fab_mean)
            fab_max = safe_float(row.get("fabdem_elevation_max_m"), fab_mean)
            fab_slope = safe_float(row.get("fabdem_slope_mean_deg"), 0.35)
            cop_mean = safe_float(row.get("copernicus_elevation_mean_m"), fab_mean)
            cop_slope = safe_float(row.get("copernicus_slope_mean_deg"), fab_slope)
            dist_river = max(0.0, safe_float(row.get("distance_to_river_m"), 2500.0))
            dist_canal = max(0.0, safe_float(row.get("distance_to_canal_m"), 1500.0))
            dist_ww = max(0.0, safe_float(row.get("distance_to_any_waterway_m"), 1200.0))
            dist_wb = max(0.0, safe_float(row.get("distance_to_waterbody_m"), 1500.0))
            builtup = max(0.0, min(100.0, safe_float(row.get("builtup_percentage"), 65.0)))
            water_pct = max(0.0, min(100.0, safe_float(row.get("water_percentage"), 0.0)))
            veg_pct = max(0.0, min(100.0, safe_float(row.get("vegetation_percentage"), 25.0)))
            flow_mean = max(1.0, safe_float(row.get("flow_accumulation_mean"), 2.0))
            flow_max = max(1.0, safe_float(row.get("flow_accumulation_max"), 3.0))

            # Derive basin/runoff susceptibility factor from OpenData slope, built-up %, & flow accumulation
            flow_norm = min(1.0, math.log1p(flow_max) / 10.0)
            imperv = builtup / 100.0
            flatness = max(0.0, 1.0 - min(fab_slope, 3.0) / 3.0)
            basin_factor = round(
                max(0.85, min(1.45, 0.88 + 0.22 * imperv + 0.20 * flow_norm + 0.12 * flatness)),
                3,
            )
            # Proxy distance to high-accumulation flood corridor (km)
            flow_exposure_km = round(max(0.08, 3.2 / (1.0 + math.log1p(flow_max) * 0.45)), 3)

            feats[sid] = {
                "road_name": (row.get("road_name") or "").strip(),
                "road_class": (row.get("road_class") or "").strip(),
                "fab_elev": fab_mean,
                "fab_min": fab_min,
                "fab_max": fab_max,
                "fab_slope": fab_slope,
                "cop_elev": cop_mean,
                "cop_slope": cop_slope,
                "dist_river_m": dist_river,
                "dist_canal_m": dist_canal,
                "dist_ww_m": dist_ww,
                "dist_wb_m": dist_wb,
                "builtup_pct": builtup,
                "water_pct": water_pct,
                "veg_pct": veg_pct,
                "flow_mean": flow_mean,
                "flow_max": flow_max,
                "basin_factor": basin_factor,
                "flow_exposure_km": flow_exposure_km,
            }
    print(f"Loaded {len(feats):,} road feature rows from {ROAD_FEATURES_CSV.name}")
    return feats


def build_road_graph_and_index(
    feats: dict[str, dict],
) -> tuple[np.ndarray, list[float], list[float], list[tuple]]:
    """Build phnom_penh_graph.bin, phnom_penh_edge_opendata.bin, and phnom_penh_opendata_index.npz."""
    nodes: dict[tuple[int, int], int] = {}
    node_coords: list[list[float]] = []  # [lat, lng, elev_sum, elev_cnt]
    name_to_id: dict[str, int] = {"": 0}
    name_list: list[str] = [""]

    def get_node(lat: float, lng: float, elev: float) -> int:
        key = (round(lat * 100000), round(lng * 100000))
        idx = nodes.get(key)
        if idx is None:
            idx = len(node_coords)
            nodes[key] = idx
            node_coords.append([round(lat, 5), round(lng, 5), elev, 1])
        else:
            node_coords[idx][2] += elev
            node_coords[idx][3] += 1
        return idx

    def get_name_id(name: str) -> int:
        clean = name.strip()
        if not clean:
            return 0
        nid = name_to_id.get(clean)
        if nid is None:
            if len(name_list) >= 65534:
                return 0
            nid = len(name_list)
            name_to_id[clean] = nid
            name_list.append(clean)
        return nid

    conn = sqlite3.connect(f"file:{OSM_ROADS_GPKG}?mode=ro", uri=True)
    cur = conn.execute(
        "SELECT geom, road_segment_id, osm_id, u, v, key, road_name, road_class, oneway FROM osm_roads"
    )

    seen_undirected: set[tuple[int, int, int]] = set()
    raw_edges: list[tuple[int, int, int, int, float, float, float, float, float, int, dict]] = []
    hw_counts: Counter[str] = Counter()

    # Also build compact segment-level spatial index for /opendata/nearest
    seg_lats: list[float] = []
    seg_lngs: list[float] = []
    seg_rows: list[tuple] = []

    for geom_blob, sid, osm_id, u_osm, v_osm, key_val, road_name, road_class, oneway_str in cur:
        pts = parse_gpkg_linestring(geom_blob)
        if len(pts) < 2:
            continue
        f = feats.get(sid)
        if f is None:
            continue

        # Record segment midpoint for /opendata/nearest
        mid_lng, mid_lat = pts[len(pts) // 2]
        seg_lats.append(mid_lat)
        seg_lngs.append(mid_lng)
        seg_rows.append((
            sid,
            str(osm_id or ""),
            (road_name or f["road_name"] or ""),
            (road_class or f["road_class"] or "residential"),
            f["fab_elev"],
            f["cop_elev"],
            f["fab_slope"],
            f["dist_river_m"],
            f["dist_canal_m"],
            f["dist_ww_m"],
            f["dist_wb_m"],
            f["builtup_pct"],
            f["water_pct"],
            f["veg_pct"],
            f["flow_mean"],
            f["flow_max"],
            f["basin_factor"],
        ))

        is_oneway = str(oneway_str).strip().lower() in ("true", "yes", "1")
        if not is_oneway:
            pair_key = (min(int(u_osm), int(v_osm)), max(int(u_osm), int(v_osm)), int(key_val or 0))
            if pair_key in seen_undirected:
                continue
            seen_undirected.add(pair_key)

        hw, hw_id = normalize_road_class(road_class)
        name_id = get_name_id(road_name or f["road_name"] or "")
        spd = SPEED_KMH[hw]
        mshare = MOTO_SHARE[hw]
        elev = f["fab_elev"]

        for i in range(len(pts) - 1):
            lng1, lat1 = pts[i]
            lng2, lat2 = pts[i + 1]
            u_idx = get_node(lat1, lng1, elev)
            v_idx = get_node(lat2, lng2, elev)
            if u_idx == v_idx:
                continue
            mlat, mlng = (lat1 + lat2) * 0.5, (lng1 + lng2) * 0.5
            dist_m = max(1.0, haversine_m(lat1, lng1, lat2, lng2))
            cbd_km = round(haversine_m(mlat, mlng, CBD_LAT, CBD_LNG) / 1000.0, 2)
            raw_edges.append((
                u_idx, v_idx, 1 if is_oneway else 0, hw_id,
                round(dist_m, 1), round(elev, 2), cbd_km, spd, mshare, name_id, f,
            ))
            hw_counts[hw] += 1

    conn.close()

    # Finalize node FABDEM elevations
    final_nodes = [(n[0], n[1], round(n[2] / n[3], 2)) for n in node_coords]

    # Compute local 300m FABDEM terrain depression per edge using spatial grid (~300m cells = 0.0027 deg)
    cell_deg = 0.0027
    cell_sum: dict[tuple[int, int], float] = defaultdict(float)
    cell_cnt: dict[tuple[int, int], int] = defaultdict(int)
    for lat, lng, elev in final_nodes:
        cell = (int(math.floor(lat / cell_deg)), int(math.floor(lng / cell_deg)))
        cell_sum[cell] += elev
        cell_cnt[cell] += 1

    def local_depression_m(lat: float, lng: float, elev: float, fab_min: float) -> float:
        cy = int(math.floor(lat / cell_deg))
        cx = int(math.floor(lng / cell_deg))
        ring_sum = 0.0
        ring_cnt = 0
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                c = (cy + dy, cx + dx)
                if c in cell_cnt:
                    ring_sum += cell_sum[c]
                    ring_cnt += cell_cnt[c]
        ring_mean = (ring_sum / ring_cnt) if ring_cnt > 0 else elev
        micro_dep = max(0.0, elev - fab_min) * 0.4
        return round(max(0.0, min(6.5, max(0.0, ring_mean - elev) + micro_dep)), 2)

    # Write CHRK v1 phnom_penh_graph.bin and OPND v1 phnom_penh_edge_opendata.bin
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    graph_bin = MODELS_DIR / "phnom_penh_graph.bin"
    opendata_bin = MODELS_DIR / "phnom_penh_edge_opendata.bin"

    training_rows = []
    with graph_bin.open("wb") as gf, opendata_bin.open("wb") as of:
        gf.write(struct.pack("<4sIIII", b"CHRK", 1, len(final_nodes), len(raw_edges), len(name_list)))
        of.write(struct.pack("<4sII", b"OPND", 1, len(raw_edges)))

        for lat, lng, elev in final_nodes:
            gf.write(struct.pack("<fff", lat, lng, elev))

        for u_idx, v_idx, oneway, hw_id, len_m, elev, cbd_km, spd, mshare, name_id, f in raw_edges:
            mlat = (final_nodes[u_idx][0] + final_nodes[v_idx][0]) * 0.5
            mlng = (final_nodes[u_idx][1] + final_nodes[v_idx][1]) * 0.5
            dep_m = local_depression_m(mlat, mlng, elev, f["fab_min"])
            gf.write(struct.pack(
                "<IIffffBBHHH",
                u_idx, v_idx, len_m, elev, dep_m, cbd_km, hw_id, oneway,
                min(65535, int(round(spd * 10))),
                min(65535, int(round(mshare * 1000))),
                name_id,
            ))
            of.write(struct.pack(
                "<ffffff",
                round(f["dist_ww_m"] / 1000.0, 4),
                round(f["dist_wb_m"], 1),
                round(f["flow_exposure_km"], 3),
                round(f["builtup_pct"], 2),
                round(f["fab_slope"], 3),
                f["basin_factor"],
            ))
            training_rows.append((
                hw_id, elev, dep_m, cbd_km, spd,
                f["dist_ww_m"] / 1000.0, f["dist_wb_m"] / 1000.0,
                f["flow_exposure_km"], f["builtup_pct"] / 100.0,
                f["fab_slope"], f["basin_factor"],
            ))

        for nm in name_list:
            b = nm.encode("utf-8")[:65535]
            gf.write(struct.pack("<H", len(b)))
            gf.write(b)

    print(
        f"Wrote {graph_bin.name} ({graph_bin.stat().st_size / 1e6:.2f} MB) and "
        f"{opendata_bin.name} ({opendata_bin.stat().st_size / 1e6:.2f} MB): "
        f"{len(final_nodes):,} nodes, {len(raw_edges):,} edges, {len(name_list):,} names"
    )
    print("Road classes:", dict(hw_counts.most_common()))

    # Save compact spatial index for /opendata/nearest
    idx_path = MODELS_DIR / "phnom_penh_opendata_index.npz"
    np.savez_compressed(
        idx_path,
        lat=np.array(seg_lats, dtype=np.float32),
        lng=np.array(seg_lngs, dtype=np.float32),
        fab_elev=np.array([r[4] for r in seg_rows], dtype=np.float32),
        cop_elev=np.array([r[5] for r in seg_rows], dtype=np.float32),
        fab_slope=np.array([r[6] for r in seg_rows], dtype=np.float32),
        dist_river_m=np.array([r[7] for r in seg_rows], dtype=np.float32),
        dist_canal_m=np.array([r[8] for r in seg_rows], dtype=np.float32),
        dist_ww_m=np.array([r[9] for r in seg_rows], dtype=np.float32),
        dist_wb_m=np.array([r[10] for r in seg_rows], dtype=np.float32),
        builtup_pct=np.array([r[11] for r in seg_rows], dtype=np.float32),
        water_pct=np.array([r[12] for r in seg_rows], dtype=np.float32),
        veg_pct=np.array([r[13] for r in seg_rows], dtype=np.float32),
        flow_mean=np.array([r[14] for r in seg_rows], dtype=np.float32),
        flow_max=np.array([r[15] for r in seg_rows], dtype=np.float32),
        basin_factor=np.array([r[16] for r in seg_rows], dtype=np.float32),
        meta=np.array(
            [f"{r[0]}\t{r[1]}\t{r[2]}\t{r[3]}" for r in seg_rows],
            dtype=object,
        ),
    )
    print(f"Wrote {idx_path.name} ({idx_path.stat().st_size / 1e6:.2f} MB) for {len(seg_rows):,} segments")

    edge_arr = np.array(training_rows, dtype=np.float64)
    return edge_arr, seg_lats, seg_lngs, seg_rows


def nearest_seg(lat: float, lng: float, lat_arr: np.ndarray, lng_arr: np.ndarray) -> int:
    d2 = (lat_arr - lat) ** 2 + (lng_arr - lng) ** 2
    return int(np.argmin(d2))


def enrich_metadata_and_pois(
    lat_arr: np.ndarray,
    lng_arr: np.ndarray,
    seg_rows: list[tuple],
) -> None:
    """Update phnom_penh_data.json, phnom_penh_impact_zones.json, rainfall_model.json, and POIs with OpenData."""
    # 1. Enrich spots, places, shelters
    pp_path = MODELS_DIR / "phnom_penh_data.json"
    pp = json.loads(pp_path.read_text(encoding="utf-8"))
    for s in pp.get("spots", []):
        idx = nearest_seg(s["lat"], s["lng"], lat_arr, lng_arr)
        r = seg_rows[idx]
        s["elevation_m"] = round(float(r[4]), 2)
        s["wetland_dist_m"] = round(float(r[10]), 1)
        s["waterway_dist_km"] = round(float(r[9]) / 1000.0, 3)
        s["flood2013_dist_km"] = round(max(0.08, 3.2 / (1.0 + math.log1p(float(r[15])) * 0.45)), 3)
        s["basin_factor"] = round(float(r[16]), 3)
    for item in pp.get("places", []) + pp.get("shelters", []):
        idx = nearest_seg(item["lat"], item["lng"], lat_arr, lng_arr)
        item["elevation_m"] = round(float(seg_rows[idx][4]), 2)
    pp_path.write_text(json.dumps(pp, indent=2, ensure_ascii=False), encoding="utf-8")

    # 2. Enrich 20 Phnom Penh impact zones
    iz_path = MODELS_DIR / "phnom_penh_impact_zones.json"
    zones = json.loads(iz_path.read_text(encoding="utf-8"))
    for z in zones:
        idx = nearest_seg(z["lat"], z["lng"], lat_arr, lng_arr)
        r = seg_rows[idx]
        z["elevation_m"] = round(float(r[4]), 2)
        z["slope_deg"] = round(float(r[6]), 3)
        z["waterway_dist_km"] = round(float(r[9]) / 1000.0, 3)
        z["wetland_dist_km"] = round(float(r[10]) / 1000.0, 3)
        z["flood2013_dist_km"] = round(max(0.08, 3.2 / (1.0 + math.log1p(float(r[15])) * 0.45)), 3)
        z["impervious"] = round(max(0.35, min(0.99, float(r[11]) / 100.0)), 3)
        z["flow_accumulation_max"] = round(float(r[15]), 1)
    iz_path.write_text(json.dumps(zones, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Enriched {pp_path.name} and {iz_path.name} with FABDEM & OpenData")

    # 3. Enrich POIs SQLite elevations from nearest OpenData FABDEM road segment
    poi_db = MODELS_DIR / "phnom_penh_pois.sqlite"
    if poi_db.exists():
        conn = sqlite3.connect(poi_db)
        rows = conn.execute("SELECT id, lat, lng FROM pois").fetchall()
        updates = []
        # Vectorized chunked nearest lookup
        poi_lats = np.array([r[1] for r in rows], dtype=np.float32)
        poi_lngs = np.array([r[2] for r in rows], dtype=np.float32)
        for start in range(0, len(rows), 500):
            end = min(len(rows), start + 500)
            d2 = (lat_arr[None, :] - poi_lats[start:end, None]) ** 2 + (
                lng_arr[None, :] - poi_lngs[start:end, None]
            ) ** 2
            idxs = np.argmin(d2, axis=1)
            for k, seg_idx in enumerate(idxs):
                updates.append((round(float(seg_rows[int(seg_idx)][4]), 2), int(rows[start + k][0])))
        conn.executemany("UPDATE pois SET elev_m = ? WHERE id = ?", updates)
        conn.commit()
        conn.close()
        print(f"Updated {len(updates):,} POI elevations in {poi_db.name} from FABDEM")

    # 4. Enrich rainfall_model.json with CHIRPS 2020-2026 monthly climatology
    if RAINFALL_SUMMARY_CSV.exists():
        monthly_chirps: dict[int, list[float]] = defaultdict(list)
        with RAINFALL_SUMMARY_CSV.open("r", encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                m = int(row["date"][5:7])
                monthly_chirps[m].append(float(row["chirps_rainfall_daily_mm"]))
        rm_path = MODELS_DIR / "rainfall_model.json"
        rm = json.loads(rm_path.read_text(encoding="utf-8"))
        rm["chirps_daily_mean_mm_by_month"] = {
            str(m): round(sum(v) / len(v), 3) for m, v in sorted(monthly_chirps.items())
        }
        rm["chirps_years"] = "2020-2026"
        rm_path.write_text(json.dumps(rm, indent=2), encoding="utf-8")
        print(f"Enriched {rm_path.name} with CHIRPS 2020-2026 daily climatology")


class MLP:
    """3-layer ReLU Neural Network trained with Adam and exported for Rust & Python inference."""

    def __init__(self, dims: list[int], seed: int = 42):
        rng = np.random.default_rng(seed)
        self.dims = dims
        self.weights = [
            (rng.standard_normal((dims[i], dims[i + 1])) * math.sqrt(2.0 / dims[i])).astype(np.float64)
            for i in range(len(dims) - 1)
        ]
        self.biases = [np.zeros(dims[i + 1], dtype=np.float64) for i in range(len(dims) - 1)]

    def fit(self, X: np.ndarray, Y: np.ndarray, epochs: int = 55, batch_size: int = 256, lr: float = 0.005) -> dict:
        self.x_mean = X.mean(axis=0)
        self.x_std = np.maximum(X.std(axis=0), 1e-6)
        Xn = (X - self.x_mean) / self.x_std
        rng = np.random.default_rng(7)
        perm0 = rng.permutation(len(Xn))
        Xn, Y = Xn[perm0], Y[perm0]

        split = int(len(Xn) * 0.85)
        Xtr, Ytr, Xva, Yva = Xn[:split], Y[:split], Xn[split:], Y[split:]
        mw = [np.zeros_like(w) for w in self.weights]
        vw = [np.zeros_like(w) for w in self.weights]
        mb = [np.zeros_like(b) for b in self.biases]
        vb = [np.zeros_like(b) for b in self.biases]
        t = 0

        for epoch in range(1, epochs + 1):
            cur_lr = lr * (0.98 ** epoch)
            perm = rng.permutation(len(Xtr))
            for start in range(0, len(Xtr), batch_size):
                idx = perm[start : start + batch_size]
                xb, yb = Xtr[idx], Ytr[idx]
                t += 1
                acts = [xb]
                zs = []
                for li in range(len(self.weights)):
                    z = acts[-1] @ self.weights[li] + self.biases[li]
                    zs.append(z)
                    acts.append(np.maximum(0.0, z) if li < len(self.weights) - 1 else z)
                grad = (2.0 / len(xb)) * (acts[-1] - yb)
                for li in reversed(range(len(self.weights))):
                    gw = acts[li].T @ grad
                    gb = grad.sum(axis=0)
                    if li > 0:
                        grad = (grad @ self.weights[li].T) * (zs[li - 1] > 0.0)
                    mw[li] = 0.9 * mw[li] + 0.1 * gw
                    vw[li] = 0.999 * vw[li] + 0.001 * (gw * gw)
                    mb[li] = 0.9 * mb[li] + 0.1 * gb
                    vb[li] = 0.999 * vb[li] + 0.001 * (gb * gb)
                    self.weights[li] -= cur_lr * (mw[li] / (1.0 - 0.9**t)) / (np.sqrt(vw[li] / (1.0 - 0.999**t)) + 1e-8)
                    self.biases[li] -= cur_lr * (mb[li] / (1.0 - 0.9**t)) / (np.sqrt(vb[li] / (1.0 - 0.999**t)) + 1e-8)

        h = Xva
        for li in range(len(self.weights)):
            z = h @ self.weights[li] + self.biases[li]
            h = np.maximum(0.0, z) if li < len(self.weights) - 1 else z
        mae = float(np.mean(np.abs(h - Yva)))
        rmse = float(np.sqrt(np.mean((h - Yva) ** 2)))
        return {"val_mae": round(mae, 4), "val_rmse": round(rmse, 4), "train_samples": split, "val_samples": len(Xva)}

    def export(self, meta: dict) -> dict:
        return {
            **meta,
            "dims": self.dims,
            "x_mean": [round(float(v), 6) for v in self.x_mean],
            "x_std": [round(float(v), 6) for v in self.x_std],
            "layers": [
                {
                    "w": [[round(float(x), 5) for x in row] for row in w.tolist()],
                    "b": [round(float(x), 5) for x in b.tolist()],
                }
                for w, b in zip(self.weights, self.biases)
            ],
        }


def retrain_mlps(edge_arr: np.ndarray) -> None:
    """Train flood_mlp, impact_mlp, and route_cost_mlp on real OpenData Phnom Penh road distributions."""
    rng = np.random.default_rng(2026)
    n_edges = len(edge_arr)

    # 1. Flood Depth MLP [8, 24, 12, 1]
    n_f = 24000
    idx_f = rng.integers(0, n_edges, size=n_f)
    samp = edge_arr[idx_f]
    elev = samp[:, 1]
    dep = samp[:, 2]
    ww_km = samp[:, 5]
    wb_km = samp[:, 6]
    flow_exp_km = samp[:, 7]
    basin = samp[:, 10]
    rain_now = np.where(rng.random(n_f) < 0.18, 0.0, rng.exponential(14.0, n_f).clip(0.0, 75.0))
    rain_3h = (rain_now * rng.uniform(1.1, 2.8, n_f)).clip(0.0, 160.0)

    excess_rain = np.maximum(0.0, rain_now - 7.5) + 0.22 * np.maximum(0.0, rain_3h - 18.0)
    lowland = np.maximum(0.0, 12.8 - elev) * 1.55 + dep * 3.1
    drain_relief = np.where(ww_km < 0.5, 0.80, 1.0) * np.where(wb_km < 1.0, 0.88, 1.0)
    flow_risk = 1.0 + 0.38 * np.exp(-flow_exp_km / 1.2)
    depth = np.where(
        rain_now < 0.8,
        0.0,
        (excess_rain * 0.70 + lowland * (1.0 - np.exp(-rain_now / 18.0))) * basin * drain_relief * flow_risk,
    )
    depth = (depth + rng.normal(0.0, 0.55, n_f)).clip(0.0, 85.0)
    X_f = np.column_stack([elev, dep, wb_km, ww_km, flow_exp_km, rain_now, rain_3h, basin])
    flood_mlp = MLP([8, 24, 12, 1], seed=123)
    m_f = flood_mlp.fit(X_f, depth[:, None], epochs=55, batch_size=256, lr=0.005)
    (MODELS_DIR / "flood_mlp.json").write_text(
        json.dumps(flood_mlp.export({"model": "flood_depth_mlp_opendata_v2", **m_f})),
        encoding="utf-8",
    )
    print("Trained flood_mlp.json (OpenData):", m_f)

    # 2. Spatial Impact MLP [9, 24, 12, 1]
    n_i = 24000
    idx_i = rng.integers(0, n_edges, size=n_i)
    samp_i = edge_arr[idx_i]
    elev_i = samp_i[:, 1]
    dep_i = samp_i[:, 2]
    ww_i = samp_i[:, 5]
    wb_i = samp_i[:, 6]
    flow_i = samp_i[:, 7]
    imperv_i = samp_i[:, 8]
    slope_i = samp_i[:, 9]
    rain_now_i = np.where(rng.random(n_i) < 0.25, 0.0, rng.exponential(14.0, n_i).clip(0.0, 75.0))
    rain_3h_i = (rain_now_i * rng.uniform(1.0, 2.8, n_i)).clip(0.0, 160.0)

    topo_risk = (12.8 - elev_i) * 0.30 + dep_i * 0.65 - slope_i * 0.45
    runoff_risk = imperv_i * 1.45 + 0.58 * np.exp(-flow_i / 1.35) - 0.32 * np.exp(-ww_i / 0.7) - 0.22 * np.exp(-wb_i / 1.2)
    rain_drive = (rain_now_i * 0.14 + rain_3h_i * 0.035) - 1.15
    prob_true = 1.0 / (1.0 + np.exp(-(topo_risk + runoff_risk + rain_drive - 1.5)))
    prob_true = np.where(rain_now_i < 0.5, prob_true * 0.30, prob_true)
    prob_true = (prob_true + rng.normal(0.0, 0.02, n_i)).clip(0.01, 0.99)

    X_i = np.column_stack([elev_i, dep_i, slope_i, ww_i, wb_i, flow_i, imperv_i, rain_now_i, rain_3h_i])
    impact_mlp = MLP([9, 24, 12, 1], seed=2026)
    m_i = impact_mlp.fit(X_i, prob_true[:, None], epochs=55, batch_size=256, lr=0.005)
    (MODELS_DIR / "impact_mlp.json").write_text(
        json.dumps(impact_mlp.export({"model": "impact_mlp_opendata_v2", **m_i})),
        encoding="utf-8",
    )
    print("Trained impact_mlp.json (OpenData):", m_i)

    # 3. Route Cost MLP [10, 32, 16, 1]
    hw_feat_table = {
        0: (1.00, 0.0), 1: (0.92, 0.0), 2: (0.82, 0.0), 3: (0.68, 0.0),
        4: (0.55, 0.15), 5: (0.42, 0.50), 6: (0.38, 0.55), 7: (0.28, 0.85),
        8: (0.25, 0.90), 9: (0.20, 0.95), 10: (0.12, 1.00), 11: (0.15, 1.00), 12: (0.15, 1.00),
    }
    vehicle_specs = [
        ("walk", 0.00, 15.0, 5.2),
        ("moto", 0.25, 12.0, 44.0),
        ("tuk", 0.50, 18.0, 34.0),
        ("car", 0.75, 25.0, 54.0),
        ("truck", 1.00, 38.0, 40.0),
    ]
    by_hw: dict[int, np.ndarray] = {}
    for h_id in range(len(HW_TABLE)):
        mask = edge_arr[:, 0] == h_id
        if np.any(mask):
            by_hw[h_id] = np.flatnonzero(mask)
    avail_hws = list(by_hw.keys())

    n_r = 60000
    X_r = np.zeros((n_r, 10), dtype=np.float64)
    y_r = np.zeros((n_r, 1), dtype=np.float64)
    for k in range(n_r):
        if k % 2 == 0:
            h_pool = by_hw[avail_hws[k % len(avail_hws)]]
            e_idx = int(h_pool[rng.integers(0, len(h_pool))])
        else:
            e_idx = int(rng.integers(0, n_edges))
        row = edge_arr[e_idx]
        h_id = int(row[0])
        hw_name = HW_TABLE[h_id]
        hw_rank, is_narrow = hw_feat_table[h_id]
        elev_m, dep_m, cbd_km, speed_kmh = float(row[1]), float(row[2]), float(row[3]), float(row[4])

        v_name, v_size, clearance_cm, v_max_kmh = vehicle_specs[k % len(vehicle_specs)]
        cong = float(rng.uniform(0.05, 0.96))
        rb = rng.random()
        flood_cm = 0.0 if rb < 0.45 else float(rng.uniform(1.0, 18.0) if rb < 0.80 else rng.uniform(18.0, 52.0))
        avoid_flood = 1.0 if rng.random() < 0.55 else 0.0

        if v_name == "walk":
            road_mult = 0.82 if hw_name in ("footway", "pedestrian", "path") else (0.92 if hw_name in ("living_street", "service", "residential") else (1.65 if hw_name in ("trunk", "motorway") else 1.08))
            eff_kmh = 5.0 * (1.0 - 0.12 * cong)
        else:
            base_kmh = min(speed_kmh, v_max_kmh)
            cong_impact = 0.52 if v_name == "moto" else (0.68 if v_name == "tuk" else 0.84)
            eff_kmh = max(4.2, base_kmh * (1.0 - cong_impact * cong))
            if v_name == "moto":
                road_mult = 0.84 if hw_name in ("residential", "unclassified", "living_street") else (0.88 if hw_name == "service" else 1.0)
            elif v_name == "tuk":
                road_mult = 1.0 + 0.25 * is_narrow
            elif v_name == "car":
                road_mult = 1.0 + 2.9 * (is_narrow ** 1.6)
            else:
                road_mult = 1.0 + 6.0 * (is_narrow ** 1.5)

        flood_ratio = flood_cm / max(clearance_cm, 1.0)
        if flood_cm > 0.5:
            eff_kmh = max(2.5, eff_kmh * (1.0 - min(0.76, 0.52 * flood_ratio)))
        flood_mult = 1.0
        if avoid_flood > 0.5:
            if flood_cm >= clearance_cm:
                flood_mult = (18.0 + 7.0 * (flood_ratio - 1.0)) if v_name == "moto" else (15.0 + 6.5 * (flood_ratio - 1.0))
            elif flood_cm > 0.5:
                flood_mult = 1.0 + 3.4 * (flood_ratio ** 1.5)
            if flood_cm > 2.0 and dep_m > 1.2:
                flood_mult *= 1.0 + 0.09 * min(dep_m, 6.0)
        elif flood_cm >= clearance_cm * 1.15:
            flood_mult = 7.2 if v_name == "moto" else 6.8

        cbd_friction = 1.0 + (0.14 * max(0.0, 1.0 - cbd_km / 6.0) * (1.0 - hw_rank))
        sec_per_100m = max(4.0, min(650.0, (100.0 / (eff_kmh / 3.6)) * road_mult * flood_mult * cbd_friction))
        sec_per_100m *= float(rng.uniform(0.97, 1.03))

        X_r[k] = [hw_rank, is_narrow, elev_m, dep_m, cbd_km, speed_kmh, cong, flood_cm, v_size, avoid_flood]
        y_r[k, 0] = math.log1p(sec_per_100m)

    route_mlp = MLP([10, 32, 16, 1], seed=42)
    m_r = route_mlp.fit(X_r, y_r, epochs=65, batch_size=256, lr=0.006)
    (MODELS_DIR / "route_cost_mlp.json").write_text(
        json.dumps(route_mlp.export({
            "name": "route_cost_mlp_opendata_v2",
            "description": "Vehicle-aware road traversal cost trained on Opendata Phnom Penh road network + FABDEM",
            "features": ["hw_rank", "is_narrow", "elev_m", "dep_m", "cbd_km", "speed_kmh", "congestion", "flood_cm", "vehicle_size", "avoid_flood"],
            "target": "log1p(sec_per_100m)",
            "metrics": m_r,
        })),
        encoding="utf-8",
    )
    print("Trained route_cost_mlp.json (OpenData):", m_r)


def main() -> None:
    feats = load_opendata_features()
    edge_arr, seg_lats, seg_lngs, seg_rows = build_road_graph_and_index(feats)
    lat_arr = np.array(seg_lats, dtype=np.float32)
    lng_arr = np.array(seg_lngs, dtype=np.float32)
    enrich_metadata_and_pois(lat_arr, lng_arr, seg_rows)
    retrain_mlps(edge_arr)


if __name__ == "__main__":
    main()
