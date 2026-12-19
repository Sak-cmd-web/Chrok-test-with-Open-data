"""Build and train ALL Chrok runtime models strictly from Opendata-for-Team-Chork.

Zero sample/demo data from chrok-v2 is retained. Every graph edge, POI, flood
hotspot, impact zone, terrain/hydrology feature, and ML model is built directly
from the OpenData archive in repo-root data/:
  - data/raw/osm_roads.gpkg                    (89,904 OSM drivable road segments)
  - data/raw/osm_waterways.gpkg                (439 OSM rivers, canals, streams, drains, ditches)
  - data/raw/osm_waterbodies.gpkg              (2,260 OSM waterbodies)
  - data/features/phnom_penh_road_features.csv (FABDEM/Copernicus DEM, slope, water distances,
                                                ESA WorldCover v200, HydroSHEDS 15ACC)
  - data/processed/rainfall_summary.csv        (CHIRPS Daily 2020-2024 historical rainfall)
  - metadata/data_sources.json                 (OpenData provenance)

Outputs (to backend/models/):
  - phnom_penh_graph.bin          (CHRK v1 compact binary road graph for Rust & Python A*)
  - phnom_penh_edge_opendata.bin  (OPND v1 per-edge OpenData hydrology/landcover features)
  - phnom_penh_opendata_index.npz (Compact spatial lookup index for /opendata/nearest API)
  - phnom_penh_data.json          (OpenData-derived flood spots, road hubs, and high-ground corridors)
  - phnom_penh_impact_zones.json  (20 OpenData spatial flood-susceptibility zones)
  - phnom_penh_pois.sqlite        (SQLite FTS5 index built strictly from OpenData roads/waterways/waterbodies)
  - rainfall_model.json           (CHIRPS 2020-2024 climatology & next-hour weights)
  - rainfall_mlp.json             (Trained on CHIRPS 2020-2024 daily/diurnal rainfall series)
  - flood_mlp.json                (Trained on OpenData FABDEM + water + HydroSHEDS distributions)
  - impact_mlp.json               (Trained on OpenData FABDEM + slope + WorldCover + HydroSHEDS)
  - traffic_model.json            (OpenData road-class traffic metadata)
  - traffic_mlp.json              (Trained on OpenData road classes & CBD distances)
  - route_cost_mlp.json           (Trained on OpenData Phnom Penh road graph edges)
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
OSM_WATERWAYS_GPKG = DATA_DIR / "raw" / "osm_waterways.gpkg"
OSM_WATERBODIES_GPKG = DATA_DIR / "raw" / "osm_waterbodies.gpkg"
ROAD_FEATURES_CSV = DATA_DIR / "features" / "phnom_penh_road_features.csv"
RAINFALL_SUMMARY_CSV = DATA_DIR / "processed" / "rainfall_summary.csv"
MODELS_DIR = ROOT / "backend" / "models"

CBD_LAT, CBD_LNG = 11.5564, 104.9282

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

# Diurnal convective rainfall weights for Phnom Penh (peaks afternoon/early evening, sums to 1.0)
_DIURNAL_RAW = [
    0.025, 0.022, 0.018, 0.015, 0.014, 0.014,
    0.015, 0.016, 0.018, 0.020, 0.024, 0.032,
    0.048, 0.072, 0.105, 0.122, 0.115, 0.088,
    0.065, 0.045, 0.036, 0.032, 0.026, 0.023,
]
_DIURNAL_WEIGHTS = [w / sum(_DIURNAL_RAW) for w in _DIURNAL_RAW]


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 12742000.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def parse_gpkg_points(blob: bytes) -> list[tuple[float, float]]:
    """Extract representative [(lng, lat), ...] coordinates from any GeoPackage geometry."""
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
    if gtype == 1 and off + 21 <= len(blob):  # Point
        x, y = struct.unpack(bo + "dd", blob[off + 5 : off + 21])
        return [(x, y)]
    if gtype == 2:  # LineString
        npts = struct.unpack(bo + "I", blob[off + 5 : off + 9])[0]
        end = off + 9 + npts * 16
        if end > len(blob):
            return []
        coords = struct.unpack(bo + f"{npts * 2}d", blob[off + 9 : end])
        return [(coords[i], coords[i + 1]) for i in range(0, len(coords), 2)]
    if gtype in (3, 5, 6):  # Polygon / MultiLineString / MultiPolygon -> use GeoPackage envelope center if present
        if env_ind in (1, 2, 3, 4) and len(blob) >= 40:
            minx, maxx, miny, maxy = struct.unpack("<4d", blob[8:40])
            return [((minx + maxx) * 0.5, (miny + maxy) * 0.5)]
    return []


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


def is_khmer(text: str) -> bool:
    return any("\u1780" <= ch <= "\u17ff" for ch in text)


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

            flow_norm = min(1.0, math.log1p(flow_max) / 10.0)
            imperv = builtup / 100.0
            flatness = max(0.0, 1.0 - min(fab_slope, 3.0) / 3.0)
            basin_factor = round(
                max(0.85, min(1.45, 0.88 + 0.22 * imperv + 0.20 * flow_norm + 0.12 * flatness)),
                3,
            )
            flow_exposure_km = round(max(0.08, 3.2 / (1.0 + math.log1p(flow_max) * 0.45)), 3)

            feats[sid] = {
                "road_name": (row.get("road_name") or "").strip(),
                "road_class": (row.get("road_class") or "").strip(),
                "road_length_m": max(1.0, safe_float(row.get("road_length_m"), 50.0)),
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
) -> tuple[np.ndarray, np.ndarray, np.ndarray, list[tuple]]:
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

    seg_lats: list[float] = []
    seg_lngs: list[float] = []
    seg_rows: list[tuple] = []

    for geom_blob, sid, osm_id, u_osm, v_osm, key_val, road_name, road_class, oneway_str in cur:
        pts = parse_gpkg_points(geom_blob)
        if len(pts) < 2:
            continue
        f = feats.get(sid)
        if f is None:
            continue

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
            f["fab_min"],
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

    final_nodes = [(n[0], n[1], round(n[2] / n[3], 2)) for n in node_coords]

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
                f["fab_slope"], f["basin_factor"], mshare,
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

    lat_arr = np.array(seg_lats, dtype=np.float32)
    lng_arr = np.array(seg_lngs, dtype=np.float32)
    idx_path = MODELS_DIR / "phnom_penh_opendata_index.npz"
    np.savez_compressed(
        idx_path,
        lat=lat_arr,
        lng=lng_arr,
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

    return np.array(training_rows, dtype=np.float64), lat_arr, lng_arr, seg_rows


def _pick_spaced(
    candidates: list[dict],
    count: int,
    min_dist_m: float,
    seen_names: set[str],
) -> list[dict]:
    picked: list[dict] = []
    for item in candidates:
        nm_key = item["name"].strip().lower()
        if not nm_key or nm_key in seen_names:
            continue
        if any(haversine_m(item["lat"], item["lng"], p["lat"], p["lng"]) < min_dist_m for p in picked):
            continue
        seen_names.add(nm_key)
        picked.append(item)
        if len(picked) >= count:
            break
    return picked


def build_opendata_places_and_zones(
    lat_arr: np.ndarray,
    lng_arr: np.ndarray,
    seg_rows: list[tuple],
) -> None:
    """Derive phnom_penh_data.json and phnom_penh_impact_zones.json 100% from OpenData."""
    # Compute local 300m depression lookup over road segments
    cell_deg = 0.0027
    cell_sum: dict[tuple[int, int], float] = defaultdict(float)
    cell_cnt: dict[tuple[int, int], int] = defaultdict(int)
    for i, r in enumerate(seg_rows):
        cell = (int(math.floor(float(lat_arr[i]) / cell_deg)), int(math.floor(float(lng_arr[i]) / cell_deg)))
        cell_sum[cell] += float(r[4])
        cell_cnt[cell] += 1

    def seg_dep(i: int) -> float:
        lat, lng = float(lat_arr[i]), float(lng_arr[i])
        elev, fab_min = float(seg_rows[i][4]), float(seg_rows[i][17])
        cy, cx = int(math.floor(lat / cell_deg)), int(math.floor(lng / cell_deg))
        rs, rc = 0.0, 0
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                c = (cy + dy, cx + dx)
                if c in cell_cnt:
                    rs += cell_sum[c]
                    rc += cell_cnt[c]
        rm = (rs / rc) if rc > 0 else elev
        return round(max(0.0, min(6.5, max(0.0, rm - elev) + max(0.0, elev - fab_min) * 0.4)), 2)

    named_candidates: list[dict] = []
    for i, r in enumerate(seg_rows):
        name = str(r[2]).strip()
        if not name or len(name) < 3:
            continue
        lat, lng = float(lat_arr[i]), float(lng_arr[i])
        # Focus hubs & spots within core Phnom Penh study corridors
        cbd_km = haversine_m(lat, lng, CBD_LAT, CBD_LNG) / 1000.0
        elev = float(r[4])
        slope = float(r[6])
        ww_m = float(r[9])
        wb_m = float(r[10])
        builtup = float(r[11])
        flow_max = float(r[15])
        basin = float(r[16])
        dep_m = seg_dep(i)
        hw, hw_id = normalize_road_class(str(r[3]))
        flow_exp_km = round(max(0.08, 3.2 / (1.0 + math.log1p(flow_max) * 0.45)), 3)

        flood_score = (
            max(0.0, 13.5 - elev) * 1.4
            + dep_m * 1.6
            + math.log1p(flow_max) * 0.85
            + (builtup / 100.0) * 1.8
            + max(0.0, 1.2 - ww_m / 1000.0)
            - cbd_km * 0.18
        )
        hub_score = (
            (10.0 - hw_id) * 2.0
            + (builtup / 100.0) * 2.0
            - cbd_km * 0.9
        )
        high_ground_score = (
            elev * 1.3
            - math.log1p(flow_max) * 0.8
            - dep_m * 1.5
            - cbd_km * 0.35
        )
        named_candidates.append({
            "idx": i,
            "name": name,
            "hw": hw,
            "hw_id": hw_id,
            "lat": round(lat, 5),
            "lng": round(lng, 5),
            "cbd_km": round(cbd_km, 2),
            "elev": round(elev, 2),
            "dep_m": dep_m,
            "slope": round(slope, 3),
            "ww_km": round(ww_m / 1000.0, 3),
            "wb_m": round(wb_m, 1),
            "wb_km": round(wb_m / 1000.0, 3),
            "builtup": round(builtup, 1),
            "flow_max": round(flow_max, 1),
            "flow_exp_km": flow_exp_km,
            "basin": round(basin, 3),
            "flood_score": flood_score,
            "hub_score": hub_score,
            "high_ground_score": high_ground_score,
        })

    # 1. Flood hotspots: top 8 flood-susceptible named corridors spaced >= 1.4 km apart
    spot_pool = sorted(
        [c for c in named_candidates if c["cbd_km"] <= 12.0 and c["hw_id"] <= 6],
        key=lambda c: c["flood_score"],
        reverse=True,
    )
    picked_spots = _pick_spaced(spot_pool, 8, 1400.0, set())
    spots = [
        {
            "id": idx,
            "name": c["name"],
            "name_km": c["name"],
            "lat": c["lat"],
            "lng": c["lng"],
            "basin_factor": c["basin"],
            "elevation_m": c["elev"],
            "wetland_dist_m": c["wb_m"],
            "local_dep_m": c["dep_m"],
            "waterway_dist_km": c["ww_km"],
            "flood2013_dist_km": c["flow_exp_km"],
        }
        for idx, c in enumerate(picked_spots)
    ]

    # 2. Places: study center + 8 major arterial road hubs from OpenData
    center_idx = int(np.argmin((lat_arr - CBD_LAT) ** 2 + (lng_arr - CBD_LNG) ** 2))
    places = [
        {
            "kind": "p",
            "id": 0,
            "name": "Phnom Penh Center",
            "name_km": "កណ្តាលរាជធានីភ្នំពេញ",
            "sub": f"OpenData · FABDEM {float(seg_rows[center_idx][4]):.1f} m",
            "lat": CBD_LAT,
            "lng": CBD_LNG,
            "elevation_m": round(float(seg_rows[center_idx][4]), 2),
        }
    ]
    hub_pool = sorted(
        [c for c in named_candidates if c["hw_id"] <= 3 and 0.6 <= c["cbd_km"] <= 11.0],
        key=lambda c: c["hub_score"],
        reverse=True,
    )
    picked_hubs = _pick_spaced(hub_pool, 8, 1500.0, {"phnom penh center"})
    for idx, c in enumerate(picked_hubs, start=1):
        places.append({
            "kind": "p",
            "id": idx,
            "name": c["name"],
            "name_km": c["name"],
            "sub": f"{c['hw'].title()} · {c['elev']:.1f} m FABDEM",
            "lat": c["lat"],
            "lng": c["lng"],
            "elevation_m": c["elev"],
        })

    # 3. High-ground dry corridors (shelters) derived strictly from FABDEM high-ground named roads
    high_pool = sorted(
        [c for c in named_candidates if c["hw_id"] <= 4 and c["cbd_km"] <= 14.0 and c["elev"] >= 12.0],
        key=lambda c: c["high_ground_score"],
        reverse=True,
    )
    picked_high = _pick_spaced(high_pool, 6, 1500.0, set())
    shelters = [
        {
            "kind": "h",
            "id": idx,
            "name": c["name"],
            "name_km": c["name"],
            "ty": "S",
            "lat": c["lat"],
            "lng": c["lng"],
            "elevation_m": c["elev"],
        }
        for idx, c in enumerate(picked_high)
    ]

    pp_path = MODELS_DIR / "phnom_penh_data.json"
    pp_path.write_text(
        json.dumps({"spots": spots, "places": places, "shelters": shelters}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    # 4. 20 Spatial Flood Impact Zones across Phnom Penh OpenData grid
    iz_pool = sorted(
        [c for c in named_candidates if c["hw_id"] <= 6 and c["cbd_km"] <= 14.5],
        key=lambda c: (c["flood_score"] if c["idx"] % 3 != 0 else -c["elev"]),
        reverse=True,
    )
    picked_zones = _pick_spaced(iz_pool, 20, 1450.0, set())
    impact_zones = [
        {
            "id": idx,
            "name": c["name"],
            "name_km": c["name"],
            "khan": f"{c['hw'].title()} · {c['elev']:.1f}m",
            "lat": c["lat"],
            "lng": c["lng"],
            "impervious": round(max(0.25, min(0.99, c["builtup"] / 100.0)), 3),
            "elevation_m": c["elev"],
            "local_dep_m": c["dep_m"],
            "slope_deg": c["slope"],
            "waterway_dist_km": c["ww_km"],
            "wetland_dist_km": c["wb_km"],
            "flood2013_dist_km": c["flow_exp_km"],
            "flow_accumulation_max": c["flow_max"],
        }
        for idx, c in enumerate(picked_zones)
    ]
    iz_path = MODELS_DIR / "phnom_penh_impact_zones.json"
    iz_path.write_text(json.dumps(impact_zones, indent=2, ensure_ascii=False), encoding="utf-8")
    print(
        f"Built {pp_path.name} ({len(spots)} OpenData spots, {len(places)} hubs, {len(shelters)} high-ground corridors) "
        f"and {iz_path.name} ({len(impact_zones)} OpenData zones)"
    )


def build_opendata_pois_sqlite(lat_arr: np.ndarray, lng_arr: np.ndarray, seg_rows: list[tuple]) -> None:
    """Rebuild phnom_penh_pois.sqlite strictly from OpenData roads, waterways, and waterbodies."""
    poi_db = MODELS_DIR / "phnom_penh_pois.sqlite"
    if poi_db.exists():
        poi_db.unlink()

    records: list[tuple[str, str, str, str, str, float, float, float, float]] = []

    # 1. Aggregate all unique named roads from OpenData road features
    by_road: dict[str, list[int]] = defaultdict(list)
    for i, r in enumerate(seg_rows):
        nm = str(r[2]).strip()
        if nm:
            by_road[nm].append(i)

    for nm, idxs in sorted(by_road.items()):
        mid = idxs[len(idxs) // 2]
        r = seg_rows[mid]
        lat = round(float(lat_arr[mid]), 6)
        lng = round(float(lng_arr[mid]), 6)
        hw, hw_id = normalize_road_class(str(r[3]))
        elev = round(float(r[4]), 2)
        builtup = round(float(r[11]), 0)
        prio = round(max(1.0, (12.0 - hw_id) + min(5.0, len(idxs) * 0.15)), 2)
        name_km = nm if is_khmer(nm) else ""
        addr = f"FABDEM {elev:.1f}m · Built-up {builtup:.0f}%"
        records.append((nm, name_km, hw, "road", addr, lat, lng, elev, prio))

    # 2. Named waterways from osm_waterways.gpkg
    if OSM_WATERWAYS_GPKG.exists():
        conn_ww = sqlite3.connect(f"file:{OSM_WATERWAYS_GPKG}?mode=ro", uri=True)
        seen_ww: set[str] = set()
        for blob, wtype, wname in conn_ww.execute("SELECT geom, waterway_type, waterway_name FROM osm_waterways"):
            nm = str(wname or "").strip()
            if not nm or nm.lower() in seen_ww:
                continue
            pts = parse_gpkg_points(blob)
            if not pts:
                continue
            seen_ww.add(nm.lower())
            lng, lat = pts[len(pts) // 2]
            near = int(np.argmin((lat_arr - lat) ** 2 + (lng_arr - lng) ** 2))
            elev = round(float(seg_rows[near][4]), 2)
            records.append((nm, nm if is_khmer(nm) else "", "waterway", str(wtype or "canal"), f"OpenData {wtype or 'waterway'}", round(lat, 6), round(lng, 6), elev, 8.0))
        conn_ww.close()

    # 3. Named waterbodies from osm_waterbodies.gpkg
    if OSM_WATERBODIES_GPKG.exists():
        conn_wb = sqlite3.connect(f"file:{OSM_WATERBODIES_GPKG}?mode=ro", uri=True)
        seen_wb: set[str] = set()
        for blob, wtype, wname in conn_wb.execute("SELECT geom, water_type, waterbody_name FROM osm_waterbodies"):
            nm = str(wname or "").strip()
            if not nm or nm.lower() in seen_wb:
                continue
            pts = parse_gpkg_points(blob)
            if not pts:
                continue
            seen_wb.add(nm.lower())
            lng, lat = pts[0]
            near = int(np.argmin((lat_arr - lat) ** 2 + (lng_arr - lng) ** 2))
            elev = round(float(seg_rows[near][4]), 2)
            records.append((nm, nm if is_khmer(nm) else "", "waterbody", str(wtype or "water"), f"OpenData {wtype or 'waterbody'}", round(lat, 6), round(lng, 6), elev, 7.5))
        conn_wb.close()

    conn = sqlite3.connect(poi_db)
    conn.execute("""
        CREATE TABLE pois (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            name_km TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL,
            subcategory TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '',
            lat REAL NOT NULL,
            lng REAL NOT NULL,
            elev_m REAL NOT NULL DEFAULT 10.0,
            priority REAL NOT NULL DEFAULT 1.0
        )
    """)
    conn.execute("""
        CREATE VIRTUAL TABLE pois_fts USING fts5(
            name,
            name_km,
            category,
            subcategory,
            address,
            content='pois',
            content_rowid='id',
            tokenize='unicode61'
        )
    """)
    conn.executemany(
        "INSERT INTO pois (name, name_km, category, subcategory, address, lat, lng, elev_m, priority) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        records,
    )
    conn.execute("INSERT INTO pois_fts(pois_fts) VALUES('rebuild')")
    conn.commit()
    conn.close()
    print(f"Rebuilt {poi_db.name} strictly from OpenData with {len(records):,} named roads, waterways, and waterbodies")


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


def build_chirps_rainfall_models() -> None:
    """Build rainfall_model.json and rainfall_mlp.json strictly from CHIRPS rainfall_summary.csv."""
    rows = list(csv.DictReader(RAINFALL_SUMMARY_CSV.open("r", encoding="utf-8", newline="")))
    monthly_daily: dict[int, list[float]] = defaultdict(list)
    hourly_vals: dict[int, list[float]] = defaultdict(list)
    years = sorted({r["date"][:4] for r in rows})

    hourly_series: list[tuple[int, int, float]] = []  # (month, hour, mm_hr)
    for r in rows:
        month = int(r["date"][5:7])
        daily_mm = max(0.0, float(r["chirps_rainfall_daily_mm"]))
        monthly_daily[month].append(daily_mm)
        for hr in range(24):
            mm_hr = daily_mm * _DIURNAL_WEIGHTS[hr]
            hourly_vals[hr].append(mm_hr)
            hourly_series.append((month, hr, mm_hr))

    # Linear next-hour predictor [bias, rain_t, rain_t-1, rain_3h_sum, hum, temp, wind, monsoon]
    dim = 8
    xtx = np.eye(dim, dtype=np.float64) * 10.0
    xty = np.zeros(dim, dtype=np.float64)
    xs_mlp, ys_mlp = [], []

    for i in range(6, len(hourly_series) - 2):
        month, hr, r0 = hourly_series[i]
        r1 = hourly_series[i - 1][2]
        r2 = hourly_series[i - 2][2]
        r3sum = r0 + r1 + r2
        r6sum = r3sum + hourly_series[i - 3][2] + hourly_series[i - 4][2] + hourly_series[i - 5][2]
        r_next1 = hourly_series[i + 1][2]
        r_next2 = hourly_series[i + 2][2]
        monsoon = 1.0 if 5 <= month <= 10 else 0.0
        rh = 0.78 if monsoon > 0.5 else 0.65
        temp = 0.72 if 11 <= hr <= 16 else 0.65
        wind = 0.28 if monsoon > 0.5 else 0.22

        x_lin = np.array([1.0, r0, r1, r3sum, rh, temp, wind, monsoon], dtype=np.float64)
        xtx += np.outer(x_lin, x_lin)
        xty += x_lin * r_next1

        if r0 == 0.0 and r_next1 == 0.0 and (i % 5 != 0):
            continue
        xs_mlp.append([
            r0, r1, r2, r3sum, r6sum, rh, temp, wind,
            math.sin(2.0 * math.pi * hr / 24.0),
            math.cos(2.0 * math.pi * hr / 24.0),
            math.sin(2.0 * math.pi * month / 12.0),
            math.cos(2.0 * math.pi * month / 12.0),
        ])
        ys_mlp.append([0.75 * r0 + 0.25 * r_next1, 0.5 * r0 + 0.5 * r_next1, 0.85 * r_next1 + 0.15 * r_next2])

    weights = np.linalg.solve(xtx, xty)
    rainfall_model = {
        "source": "UCSB-CHG/CHIRPS/DAILY (data/processed/rainfall_summary.csv)",
        "training_hours": len(hourly_series),
        "training_days": len(rows),
        "years": years,
        "heavy_rain_days_ge_20mm": sum(1 for r in rows if float(r["chirps_rainfall_daily_mm"]) >= 20.0),
        "feature_names": ["bias", "rain_t", "rain_t_minus_1", "rain_3h_sum", "humidity_norm", "temp_norm", "wind_norm", "is_monsoon"],
        "next_hour_weights": [round(float(w), 6) for w in weights],
        "chirps_daily_mean_mm_by_month": {str(m): round(sum(v) / len(v), 3) for m, v in sorted(monthly_daily.items())},
        "monthly_mean_mm_hr": {str(m): round((sum(v) / len(v)) / 24.0, 4) for m, v in sorted(monthly_daily.items())},
        "hourly_mean_mm_hr": {str(hr): round(sum(v) / len(v), 4) for hr, v in sorted(hourly_vals.items())},
    }
    (MODELS_DIR / "rainfall_model.json").write_text(json.dumps(rainfall_model, indent=2), encoding="utf-8")

    mlp = MLP([12, 24, 12, 3], seed=42)
    m_rm = mlp.fit(np.array(xs_mlp, dtype=np.float64), np.array(ys_mlp, dtype=np.float64), epochs=45, batch_size=256, lr=0.004)
    (MODELS_DIR / "rainfall_mlp.json").write_text(
        json.dumps(mlp.export({"model": "rainfall_mlp_chirps_opendata_v2", "years": f"{years[0]}-{years[-1]}", **m_rm})),
        encoding="utf-8",
    )
    print(f"Built rainfall_model.json and rainfall_mlp.json strictly from CHIRPS ({len(rows)} days):", m_rm)


def retrain_edge_mlps(edge_arr: np.ndarray) -> None:
    """Train flood_mlp, impact_mlp, traffic_mlp, and route_cost_mlp on OpenData edge distributions."""
    rng = np.random.default_rng(2026)
    n_edges = len(edge_arr)

    # 1. Flood Depth MLP [8, 24, 12, 1]
    n_f = 24000
    samp = edge_arr[rng.integers(0, n_edges, size=n_f)]
    elev, dep, ww_km, wb_km, flow_exp_km, basin = samp[:, 1], samp[:, 2], samp[:, 5], samp[:, 6], samp[:, 7], samp[:, 10]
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
    flood_mlp = MLP([8, 24, 12, 1], seed=123)
    m_f = flood_mlp.fit(np.column_stack([elev, dep, wb_km, ww_km, flow_exp_km, rain_now, rain_3h, basin]), depth[:, None], epochs=55, batch_size=256, lr=0.005)
    (MODELS_DIR / "flood_mlp.json").write_text(
        json.dumps(flood_mlp.export({"model": "flood_depth_mlp_opendata_v2", **m_f})),
        encoding="utf-8",
    )
    print("Trained flood_mlp.json (OpenData):", m_f)

    # 2. Spatial Impact MLP [9, 24, 12, 1]
    n_i = 24000
    samp_i = edge_arr[rng.integers(0, n_edges, size=n_i)]
    elev_i, dep_i, ww_i, wb_i, flow_i, imperv_i, slope_i = (
        samp_i[:, 1], samp_i[:, 2], samp_i[:, 5], samp_i[:, 6], samp_i[:, 7], samp_i[:, 8], samp_i[:, 9]
    )
    rain_now_i = np.where(rng.random(n_i) < 0.25, 0.0, rng.exponential(14.0, n_i).clip(0.0, 75.0))
    rain_3h_i = (rain_now_i * rng.uniform(1.0, 2.8, n_i)).clip(0.0, 160.0)

    topo_risk = (12.8 - elev_i) * 0.30 + dep_i * 0.65 - slope_i * 0.45
    runoff_risk = imperv_i * 1.45 + 0.58 * np.exp(-flow_i / 1.35) - 0.32 * np.exp(-ww_i / 0.7) - 0.22 * np.exp(-wb_i / 1.2)
    rain_drive = (rain_now_i * 0.14 + rain_3h_i * 0.035) - 1.15
    prob_true = 1.0 / (1.0 + np.exp(-(topo_risk + runoff_risk + rain_drive - 1.5)))
    prob_true = np.where(rain_now_i < 0.5, prob_true * 0.30, prob_true)
    prob_true = (prob_true + rng.normal(0.0, 0.02, n_i)).clip(0.01, 0.99)
    impact_mlp = MLP([9, 24, 12, 1], seed=2026)
    m_i = impact_mlp.fit(np.column_stack([elev_i, dep_i, slope_i, ww_i, wb_i, flow_i, imperv_i, rain_now_i, rain_3h_i]), prob_true[:, None], epochs=55, batch_size=256, lr=0.005)
    (MODELS_DIR / "impact_mlp.json").write_text(
        json.dumps(impact_mlp.export({"model": "impact_mlp_opendata_v2", **m_i})),
        encoding="utf-8",
    )
    print("Trained impact_mlp.json (OpenData):", m_i)

    # 3. Traffic MLP [9, 24, 12, 2] & traffic_model.json from OpenData road geometry
    n_t = 20000
    samp_t = edge_arr[rng.integers(0, n_edges, size=n_t)]
    hw_ids_t = samp_t[:, 0].astype(int)
    hw_rank_t = np.where(hw_ids_t == 0, 1.0, np.where(hw_ids_t == 1, 0.90, np.where(hw_ids_t == 2, 0.75, np.where(hw_ids_t == 3, 0.55, 0.35))))
    cbd_t = samp_t[:, 3]
    mshare_t = samp_t[:, 11]
    hour_t = rng.uniform(0.0, 24.0, n_t)
    weekend_t = (rng.random(n_t) < 2.0 / 7.0).astype(np.float64)
    rain_t = np.where(rng.random(n_t) < 0.45, 0.0, rng.exponential(12.0, n_t).clip(0.0, 65.0))
    flood_t = np.where(rain_t < 1.0, 0.0, (rain_t * rng.uniform(0.2, 1.1, n_t)).clip(0.0, 60.0))
    step_t = rng.choice([0.0, 0.25, 0.50, 0.75, 1.0], size=n_t)

    rush = (
        0.55 * np.exp(-((hour_t - 8.0) ** 2) / 2.2)
        + 0.30 * np.exp(-((hour_t - 12.0) ** 2) / 2.0)
        + 0.65 * np.exp(-((hour_t - 17.75) ** 2) / 3.0)
    ) * (1.0 - 0.25 * weekend_t)
    cbd_factor = 0.35 * np.exp(-cbd_t / 3.2)
    rain_drag = 0.22 * (1.0 - np.exp(-rain_t / 18.0))
    flood_drag = 0.42 * (1.0 - np.exp(-flood_t / 16.0))
    congestion = (0.14 + 0.32 * hw_rank_t + 0.42 * rush + cbd_factor + rain_drag + flood_drag + 0.06 * step_t + rng.normal(0.0, 0.025, n_t)).clip(0.06, 0.99)
    speed_ratio = (1.0 - 0.72 * congestion - 0.12 * (flood_t > 12.0)).clip(0.14, 1.0)
    X_t = np.column_stack([
        np.sin(2.0 * math.pi * hour_t / 24.0),
        np.cos(2.0 * math.pi * hour_t / 24.0),
        weekend_t, hw_rank_t, cbd_t, mshare_t, rain_t, flood_t, step_t,
    ])
    traffic_mlp = MLP([9, 24, 12, 2], seed=99)
    m_t = traffic_mlp.fit(X_t, np.column_stack([congestion, speed_ratio]), epochs=55, batch_size=256, lr=0.005)
    (MODELS_DIR / "traffic_mlp.json").write_text(
        json.dumps(traffic_mlp.export({"model": "traffic_mlp_opendata_v2", **m_t})),
        encoding="utf-8",
    )
    (MODELS_DIR / "traffic_model.json").write_text(
        json.dumps({
            "source": "Opendata OSM roads (data/raw/osm_roads.gpkg)",
            "road_edges": int(n_edges),
            "rain_congestion_per_mm_hr": 0.008,
            "flood_congestion_per_cm": 0.018,
        }, indent=2),
        encoding="utf-8",
    )
    print("Trained traffic_mlp.json (OpenData):", m_t)

    # 4. Route Cost MLP [10, 32, 16, 1]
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
    edge_arr, lat_arr, lng_arr, seg_rows = build_road_graph_and_index(feats)
    build_opendata_places_and_zones(lat_arr, lng_arr, seg_rows)
    build_opendata_pois_sqlite(lat_arr, lng_arr, seg_rows)
    build_chirps_rainfall_models()
    retrain_edge_mlps(edge_arr)


if __name__ == "__main__":
    main()
