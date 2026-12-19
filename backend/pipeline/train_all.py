"""Train Phnom Penh rainfall + flood + traffic models and build compact road graph from datasets/."""

import json
import math
import struct
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEM_PATH = ROOT / "datasets" / "dem" / "N11E104.hgt"
WEATHER_DIR = ROOT / "datasets" / "weather"
OSM_ROADS_PATH = ROOT / "datasets" / "osm" / "phnom_penh_roads_major.json"
WETLANDS_PATH = ROOT / "datasets" / "odc" / "wetland_in_cambodia.geojson"
MODELS_DIR = ROOT / "backend" / "models"

GRID = 3601


def sample_hgt(buf: bytes, lat: float, lng: float) -> float:
    if not (11.0 <= lat <= 12.0 and 104.0 <= lng <= 105.0):
        return 10.0
    row = round((12.0 - lat) * (GRID - 1))
    col = round((lng - 104.0) * (GRID - 1))
    idx = (row * GRID + col) * 2
    val = struct.unpack(">h", buf[idx : idx + 2])[0]
    return 10.0 if val == -32768 else float(val)


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def load_wetland_centroids() -> list[tuple[float, float]]:
    if not WETLANDS_PATH.exists():
        return []
    feats = json.loads(WETLANDS_PATH.read_text()).get("features", [])
    pts: list[tuple[float, float]] = []
    for f in feats:
        geom = f.get("geometry") or {}
        coords = geom.get("coordinates")
        if not coords:
            continue
        ring = coords[0] if geom.get("type") == "Polygon" else coords[0][0] if geom.get("type") == "MultiPolygon" else []
        if not ring:
            continue
        cx = sum(p[0] for p in ring) / len(ring)
        cy = sum(p[1] for p in ring) / len(ring)
        if 11.35 <= cy <= 11.75 and 104.70 <= cx <= 105.15:
            pts.append((cy, cx))
    return pts


def train_rainfall_model() -> dict:
    """Fit a linear next-hour rainfall predictor + monthly/hourly monsoon climatology across 2015-2026."""
    files = sorted(WEATHER_DIR.glob("phnom_penh_rainfall_*.json"))
    monthly_rain: dict[int, list[float]] = defaultdict(list)
    hourly_rain: dict[int, list[float]] = defaultdict(list)

    # Features: [bias, rain_t, rain_t_minus_1, rain_3h_sum, humidity_norm, temp_norm, wind_norm, is_monsoon]
    # Solve normal equations X^T X w = X^T y via Gaussian elimination (8x8)
    dim = 8
    xtx = [[0.0] * dim for _ in range(dim)]
    xty = [0.0] * dim
    total_hours = 0
    heavy_hours = 0

    for fp in files:
        h = json.loads(fp.read_text())["hourly"]
        times = h["time"]
        rain = h["rain"]
        hum = h["relative_humidity_2m"]
        temp = h["temperature_2m"]
        wind = h["wind_speed_10m"]

        for i in range(3, len(times) - 1):
            r0 = float(rain[i] or 0.0)
            r1 = float(rain[i - 1] or 0.0)
            r2 = float(rain[i - 2] or 0.0)
            r_next = float(rain[i + 1] or 0.0)
            rh = float(hum[i] or 70.0) / 100.0
            tp = float(temp[i] or 28.0) / 40.0
            wd = float(wind[i] or 10.0) / 40.0
            month = int(times[i][5:7])
            hour = int(times[i][11:13])
            monsoon = 1.0 if 5 <= month <= 10 else 0.0

            monthly_rain[month].append(r0)
            hourly_rain[hour].append(r0)
            total_hours += 1
            if r0 >= 5.0:
                heavy_hours += 1

            x = [1.0, r0, r1, r0 + r1 + r2, rh, tp, wd, monsoon]
            for a in range(dim):
                xty[a] += x[a] * r_next
                for b in range(dim):
                    xtx[a][b] += x[a] * x[b]

    # Small ridge penalty for numerical stability
    for a in range(dim):
        xtx[a][a] += 10.0

    # Solve 8x8 linear system
    aug = [xtx[i][:] + [xty[i]] for i in range(dim)]
    for i in range(dim):
        piv = max(range(i, dim), key=lambda r: abs(aug[r][i]))
        aug[i], aug[piv] = aug[piv], aug[i]
        div = aug[i][i] or 1e-9
        for j in range(i, dim + 1):
            aug[i][j] /= div
        for r in range(dim):
            if r != i:
                fac = aug[r][i]
                for j in range(i, dim + 1):
                    aug[r][j] -= fac * aug[i][j]
    weights = [round(aug[i][dim], 6) for i in range(dim)]

    return {
        "training_hours": total_hours,
        "years": [fp.stem.split("_")[-1] for fp in files],
        "heavy_rain_hours_ge_5mm": heavy_hours,
        "feature_names": ["bias", "rain_t", "rain_t_minus_1", "rain_3h_sum", "humidity_norm", "temp_norm", "wind_norm", "is_monsoon"],
        "next_hour_weights": weights,
        "monthly_mean_mm_hr": {str(m): round(sum(v) / len(v), 4) for m, v in sorted(monthly_rain.items())},
        "hourly_mean_mm_hr": {str(hr): round(sum(v) / len(v), 4) for hr, v in sorted(hourly_rain.items())},
    }


def build_spots_and_places(dem_buf: bytes, wetlands: list[tuple[float, float]]) -> tuple[list[dict], list[dict], list[dict]]:
    raw_spots = [
        {"id": 0, "name": "Phsar Depo", "name_km": "ផ្សារដេប៉ូ", "lat": 11.5665, "lng": 104.9055, "basin_factor": 1.25},
        {"id": 1, "name": "Olympic Stadium St.", "name_km": "ផ្លូវពហុកីឡដ្ឋាន", "lat": 11.5600, "lng": 104.9120, "basin_factor": 1.12},
        {"id": 2, "name": "St. 63 × Sihanouk", "name_km": "ផ្លូវ ៦៣ × សីហនុ", "lat": 11.5560, "lng": 104.9200, "basin_factor": 0.92},
        {"id": 3, "name": "St. 182 (Depo market)", "name_km": "ផ្លូវ ១៨២", "lat": 11.5680, "lng": 104.9120, "basin_factor": 0.96},
        {"id": 4, "name": "Mao Tse Toung × 155", "name_km": "ម៉ៅសេទុង × ១៥៥", "lat": 11.5490, "lng": 104.9120, "basin_factor": 1.18},
        {"id": 5, "name": "Tuol Tompoung", "name_km": "ទួលទំពូង", "lat": 11.5425, "lng": 104.9150, "basin_factor": 1.22},
    ]
    for s in raw_spots:
        s["elevation_m"] = sample_hgt(dem_buf, s["lat"], s["lng"])
        s["wetland_dist_m"] = round(min((haversine_m(s["lat"], s["lng"], wy, wx) for wy, wx in wetlands), default=3000.0))

    places = [
        {"kind": "p", "id": 0, "name": "Your location (Daun Penh)", "name_km": "ទីតាំងរបស់អ្នក", "sub": "Phnom Penh", "lat": 11.5564, "lng": 104.9282},
        {"kind": "p", "id": 1, "name": "BKK1", "name_km": "បឹងកេងកង ១", "sub": "Chamkar Mon", "lat": 11.5515, "lng": 104.9245},
        {"kind": "p", "id": 2, "name": "Wat Phnom", "name_km": "វត្តភ្នំ", "sub": "Daun Penh", "lat": 11.5762, "lng": 104.9230},
        {"kind": "p", "id": 3, "name": "Aeon Mall 1", "name_km": "អ៊ីអន ម៉ល ១", "sub": "Sothearos Blvd", "lat": 11.5476, "lng": 104.9333},
        {"kind": "p", "id": 4, "name": "Royal Palace", "name_km": "ព្រះបរមរាជវាំង", "sub": "Sisowath Quay", "lat": 11.5637, "lng": 104.9312},
        {"kind": "p", "id": 5, "name": "Independence Monument", "name_km": "វិមានឯករាជ្យ", "sub": "Norodom × Sihanouk", "lat": 11.5563, "lng": 104.9281},
        {"kind": "p", "id": 6, "name": "Russian Market", "name_km": "ផ្សារទួលទំពូង", "sub": "Tuol Tompoung", "lat": 11.5407, "lng": 104.9143},
        {"kind": "p", "id": 7, "name": "Olympic Stadium", "name_km": "ពហុកីឡដ្ឋានអូឡាំពិក", "sub": "7 Makara", "lat": 11.5586, "lng": 104.9125},
        {"kind": "p", "id": 8, "name": "Central Market", "name_km": "ផ្សារធំថ្មី", "sub": "Phsar Thmey", "lat": 11.5695, "lng": 104.9211},
    ]
    shelters = [
        {"kind": "h", "id": 0, "name": "Wat Phnom High Ground", "name_km": "ទីទួលវត្តភ្នំ", "ty": "S", "lat": 11.5764, "lng": 104.9225},
        {"kind": "h", "id": 1, "name": "TotalEnergies Norodom", "name_km": "ស្ថានីយប្រេង នរោត្តម", "ty": "P", "lat": 11.5522, "lng": 104.9268},
        {"kind": "h", "id": 2, "name": "Orussey Market Dry Hub", "name_km": "ផ្សារអូរឫស្សី", "ty": "K", "lat": 11.5642, "lng": 104.9182},
        {"kind": "h", "id": 3, "name": "Calmette Hospital Shelter", "name_km": "មន្ទីរពេទ្យកាល់ម៉ែត", "ty": "S", "lat": 11.5806, "lng": 104.9154},
    ]
    for item in places + shelters:
        item["elevation_m"] = sample_hgt(dem_buf, item["lat"], item["lng"])
    return raw_spots, places, shelters


def build_road_graph(dem_buf: bytes) -> dict:
    """Build compact routable Phnom Penh road graph from OSM ways + SRTM elevations."""
    data = json.loads(OSM_ROADS_PATH.read_text())
    ways = [el for el in data.get("elements", []) if el.get("type") == "way" and el.get("geometry")]

    nodes: dict[str, int] = {}
    node_coords: list[list[float]] = []  # [lat, lng, elevation_m]
    edges: list[dict] = []

    def get_node(lat: float, lng: float) -> int:
        key = f"{lat:.5f},{lng:.5f}"
        if key not in nodes:
            nodes[key] = len(node_coords)
            node_coords.append([round(lat, 5), round(lng, 5), sample_hgt(dem_buf, lat, lng)])
        return nodes[key]

    moto_by_hw = {"motorway": 0.62, "trunk": 0.68, "primary": 0.72, "secondary": 0.75, "tertiary": 0.78}
    speed_by_hw = {"motorway": 55.0, "trunk": 45.0, "primary": 38.0, "secondary": 32.0, "tertiary": 26.0}

    for w in ways:
        tags = w.get("tags", {})
        hw = tags.get("highway", "tertiary")
        if hw.endswith("_link"):
            hw = hw[:-5]
        name = tags.get("name", tags.get("name:en", "Phnom Penh Street"))
        geom = w["geometry"]
        oneway = tags.get("oneway") == "yes"
        for i in range(len(geom) - 1):
            p1, p2 = geom[i], geom[i + 1]
            u = get_node(p1["lat"], p1["lon"])
            v = get_node(p2["lat"], p2["lon"])
            if u == v:
                continue
            dist_m = haversine_m(p1["lat"], p1["lon"], p2["lat"], p2["lon"])
            elev = round((node_coords[u][2] + node_coords[v][2]) * 0.5, 2)
            edges.append({
                "u": u,
                "v": v,
                "oneway": oneway,
                "len_m": round(dist_m, 1),
                "hw": hw,
                "name": name,
                "elev_m": elev,
                "speed_kmh": speed_by_hw.get(hw, 28.0),
                "moto_share": moto_by_hw.get(hw, 0.74),
            })

    return {
        "node_count": len(node_coords),
        "edge_count": len(edges),
        "nodes": node_coords,
        "edges": edges,
    }


def main() -> None:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    dem_buf = DEM_PATH.read_bytes()
    wetlands = load_wetland_centroids()

    rainfall_model = train_rainfall_model()
    (MODELS_DIR / "rainfall_model.json").write_text(json.dumps(rainfall_model, indent=2))
    print(f"Trained rainfall_model.json on {rainfall_model['training_hours']} hours ({len(rainfall_model['years'])} years)")
    print("  weights:", rainfall_model["next_hour_weights"])

    spots, places, shelters = build_spots_and_places(dem_buf, wetlands)
    (MODELS_DIR / "phnom_penh_data.json").write_text(
        json.dumps({"spots": spots, "places": places, "shelters": shelters}, indent=2, ensure_ascii=False)
    )
    print(f"Exported phnom_penh_data.json: {len(spots)} spots, {len(places)} places, {len(shelters)} shelters")

    graph = build_road_graph(dem_buf)
    (MODELS_DIR / "phnom_penh_graph.json").write_text(json.dumps(graph))
    print(f"Built phnom_penh_graph.json: {graph['node_count']} nodes, {graph['edge_count']} edges")

    traffic_model = {
        "rush_hours_utc7": {
            "0": 0.12, "1": 0.08, "2": 0.07, "3": 0.08, "4": 0.14, "5": 0.28,
            "6": 0.52, "7": 0.84, "8": 0.92, "9": 0.74, "10": 0.65, "11": 0.78,
            "12": 0.72, "13": 0.68, "14": 0.66, "15": 0.71, "16": 0.86, "17": 0.96,
            "18": 0.91, "19": 0.75, "20": 0.55, "21": 0.38, "22": 0.26, "23": 0.18,
        },
        "vehicle_split_jica_baseline": {"moto": 0.74, "tuk": 0.11, "car": 0.15},
        "rain_congestion_per_mm_hr": 0.008,
        "flood_congestion_per_cm": 0.018,
    }
    (MODELS_DIR / "traffic_model.json").write_text(json.dumps(traffic_model, indent=2))
    print("Exported traffic_model.json")


if __name__ == "__main__":
    main()
