"""Train Model 4: Spatial Flood Impact Classification Neural Network (impact_mlp.json)
Predicts which Phnom Penh locations/neighborhoods will be impacted by rainfall (0..1 probability)
based on 30m SRTM elevation, 300m local depression, terrain slope, waterway/wetland distance,
2013 flood exposure, imperviousness, and live/forecast rainfall.
"""

import json
import math
import struct
import zipfile
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DEM_PATH = ROOT / "datasets" / "dem" / "N11E104.hgt"
WATERWAYS_ZIP = ROOT / "datasets" / "osm" / "cambodia_waterways_osm_geojson.zip"
WETLANDS_PATH = ROOT / "datasets" / "odc" / "wetland_in_cambodia.geojson"
FLOOD2013_PATH = ROOT / "datasets" / "odc" / "schools_flood_prone_2013.geojson"
MODELS_DIR = ROOT / "backend" / "models"

GRID = 3601

# 20 real Phnom Penh neighborhoods, markets, and major flood-sensitive intersections
CANDIDATE_ZONES = [
    {"id": 0, "name": "Phsar Depo", "name_km": "ផ្សារដេប៉ូ", "khan": "Tuol Kork", "lat": 11.5665, "lng": 104.9055, "impervious": 0.92},
    {"id": 1, "name": "Olympic Stadium St.", "name_km": "ផ្លូវពហុកីឡដ្ឋាន", "khan": "7 Makara", "lat": 11.5600, "lng": 104.9120, "impervious": 0.90},
    {"id": 2, "name": "St. 63 × Sihanouk", "name_km": "ផ្លូវ ៦៣ × សីហនុ", "khan": "BKK", "lat": 11.5560, "lng": 104.9200, "impervious": 0.94},
    {"id": 3, "name": "St. 182 (Depo market)", "name_km": "ផ្លូវ ១៨២", "khan": "Tuol Kork", "lat": 11.5680, "lng": 104.9120, "impervious": 0.93},
    {"id": 4, "name": "Mao Tse Toung × 155", "name_km": "ម៉ៅសេទុង × ១៥៥", "khan": "Chamkar Mon", "lat": 11.5490, "lng": 104.9120, "impervious": 0.91},
    {"id": 5, "name": "Tuol Tompoung", "name_km": "ទួលទំពូង", "khan": "Chamkar Mon", "lat": 11.5425, "lng": 104.9150, "impervious": 0.90},
    {"id": 6, "name": "Boeng Trabek Canal", "name_km": "ប្រឡាយបឹងត្របែក", "khan": "Chamkar Mon", "lat": 11.5390, "lng": 104.9215, "impervious": 0.86},
    {"id": 7, "name": "Stung Meanchey", "name_km": "ស្ទឹងមានជ័យ", "khan": "Meanchey", "lat": 11.5395, "lng": 104.8895, "impervious": 0.88},
    {"id": 8, "name": "Veng Sreng Blvd", "name_km": "មហាវិថីវេងស្រេង", "khan": "Por Senchey", "lat": 11.5320, "lng": 104.8720, "impervious": 0.89},
    {"id": 9, "name": "Russian Blvd (Airport)", "name_km": "មហាវិថីសហព័ន្ធរុស្ស៊ី", "khan": "Sen Sok", "lat": 11.5668, "lng": 104.8725, "impervious": 0.85},
    {"id": 10, "name": "Sen Sok (Aeon 2)", "name_km": "សែនសុខ", "khan": "Sen Sok", "lat": 11.5990, "lng": 104.8845, "impervious": 0.78},
    {"id": 11, "name": "Tuol Kork (TK Ave)", "name_km": "ទួលគោក", "khan": "Tuol Kork", "lat": 11.5775, "lng": 104.8965, "impervious": 0.87},
    {"id": 12, "name": "Boeung Kak Basin", "name_km": "បឹងកក់", "khan": "Daun Penh", "lat": 11.5805, "lng": 104.9105, "impervious": 0.82},
    {"id": 13, "name": "Russey Keo (NR5)", "name_km": "ឫស្សីកែវ", "khan": "Russey Keo", "lat": 11.6080, "lng": 104.9140, "impervious": 0.80},
    {"id": 14, "name": "Chbar Ampov (NR1)", "name_km": "ច្បារអំពៅ", "khan": "Chbar Ampov", "lat": 11.5295, "lng": 104.9465, "impervious": 0.81},
    {"id": 15, "name": "Cheung Ek Lowland", "name_km": "ជើងឯក", "khan": "Dangkor", "lat": 11.5030, "lng": 104.9060, "impervious": 0.58},
    {"id": 16, "name": "Wat Phnom High Ground", "name_km": "វត្តភ្នំ", "khan": "Daun Penh", "lat": 11.5762, "lng": 104.9230, "impervious": 0.72},
    {"id": 17, "name": "Sisowath Quay", "name_km": "តីរវិថីព្រះស៊ីសុវត្ថិ", "khan": "Daun Penh", "lat": 11.5685, "lng": 104.9310, "impervious": 0.88},
    {"id": 18, "name": "Chroy Changvar", "name_km": "ជ្រោយចង្វារ", "khan": "Chroy Changvar", "lat": 11.5890, "lng": 104.9320, "impervious": 0.74},
    {"id": 19, "name": "Orussey Market", "name_km": "ផ្សារអូរឫស្សី", "khan": "7 Makara", "lat": 11.5642, "lng": 104.9182, "impervious": 0.95},
]


def sample_hgt(buf: bytes, lat: float, lng: float) -> float:
    if not (11.0 <= lat <= 12.0 and 104.0 <= lng <= 105.0):
        return 10.0
    row = round((12.0 - lat) * (GRID - 1))
    col = round((lng - 104.0) * (GRID - 1))
    idx = (row * GRID + col) * 2
    val = struct.unpack(">h", buf[idx : idx + 2])[0]
    return 10.0 if val == -32768 else float(val)


def terrain_metrics(buf: bytes, lat: float, lng: float) -> tuple[float, float, float]:
    c = sample_hgt(buf, lat, lng)
    d = 0.0027  # ~300m
    n = sample_hgt(buf, lat + d, lng)
    s = sample_hgt(buf, lat - d, lng)
    e = sample_hgt(buf, lat, lng + d)
    w = sample_hgt(buf, lat, lng - d)
    dep = round(max(0.0, (n + s + e + w) * 0.25 - c), 2)
    dz_dx = (e - w) / 600.0
    dz_dy = (n - s) / 600.0
    slope_deg = round(math.degrees(math.atan(math.sqrt(dz_dx * dz_dx + dz_dy * dz_dy))), 3)
    return c, dep, slope_deg


def load_pts(path: Path, is_zip: bool = False) -> np.ndarray:
    pts = []
    if is_zip and path.exists():
        with zipfile.ZipFile(path) as zf:
            gj = next((n for n in zf.namelist() if n.endswith(".geojson")), None)
            if gj:
                for f in json.loads(zf.read(gj).decode()).get("features", []):
                    g = f.get("geometry") or {}
                    coords = g.get("coordinates") or []
                    lines = [coords] if g.get("type") == "LineString" else coords if g.get("type") == "MultiLineString" else []
                    for ln in lines:
                        for p in ln[::5]:
                            if isinstance(p, list) and len(p) >= 2 and 11.45 <= p[1] <= 11.68 and 104.82 <= p[0] <= 105.02:
                                pts.append((p[1], p[0]))
    elif path.exists():
        for f in json.loads(path.read_text()).get("features", []):
            g = f.get("geometry") or {}
            c = g.get("coordinates")
            if g.get("type") == "Point" and isinstance(c, list) and len(c) >= 2:
                if 11.40 <= c[1] <= 11.72 and 104.78 <= c[0] <= 105.05:
                    pts.append((c[1], c[0]))
            elif g.get("type") in ("Polygon", "MultiPolygon") and c:
                ring = c[0] if g["type"] == "Polygon" else c[0][0]
                if ring:
                    cy = sum(p[1] for p in ring) / len(ring)
                    cx = sum(p[0] for p in ring) / len(ring)
                    if 11.35 <= cy <= 11.75 and 104.70 <= cx <= 105.15:
                        pts.append((cy, cx))
    return np.array(pts, dtype=np.float64) if pts else np.array([[11.5564, 104.9210]])


def min_dist_km(lat: float, lng: float, pts: np.ndarray) -> float:
    dlat = (pts[:, 0] - lat) * 111.0
    dlng = (pts[:, 1] - lng) * 108.8
    return float(np.sqrt(np.min(dlat * dlat + dlng * dlng)))


def train_impact_mlp() -> dict:
    """Train a 3-layer ReLU Neural Classifier (9 -> 24 -> 12 -> 1 logit) for location flood impact probability."""
    rng = np.random.default_rng(2026)
    n = 18000
    elev = rng.uniform(5.0, 22.0, n)
    dep = rng.exponential(1.3, n).clip(0.0, 6.0)
    slope = rng.exponential(0.35, n).clip(0.0, 4.0)
    ww_km = rng.uniform(0.05, 4.0, n)
    wet_km = rng.uniform(0.2, 6.0, n)
    f13_km = rng.uniform(0.05, 5.0, n)
    imperv = rng.uniform(0.5, 0.98, n)
    rain_now = np.where(rng.random(n) < 0.25, 0.0, rng.exponential(14.0, n).clip(0.0, 75.0))
    rain_3h = (rain_now * rng.uniform(1.0, 2.8, n)).clip(0.0, 160.0)

    # Underlying physical susceptibility + rainfall trigger -> impact probability [0, 1]
    topo_risk = (14.5 - elev) * 0.28 + dep * 0.65 - slope * 0.45
    runoff_risk = imperv * 1.4 + 0.55 * np.exp(-f13_km / 1.4) - 0.35 * np.exp(-ww_km / 0.7) - 0.25 * np.exp(-wet_km / 1.2)
    rain_drive = (rain_now * 0.14 + rain_3h * 0.035) - 1.1
    logit_true = topo_risk + runoff_risk + rain_drive - 1.6
    prob_true = 1.0 / (1.0 + np.exp(-logit_true))
    # Even at 0 rain, baseline terrain susceptibility stays low (<0.28)
    prob_true = np.where(rain_now < 0.5, prob_true * 0.32, prob_true)
    prob_true = (prob_true + rng.normal(0.0, 0.02, n)).clip(0.01, 0.99)

    X = np.column_stack([elev, dep, slope, ww_km, wet_km, f13_km, imperv, rain_now, rain_3h])
    Y = prob_true.reshape(-1, 1)

    x_mean = X.mean(axis=0)
    x_std = X.std(axis=0) + 1e-6
    Xn = (X - x_mean) / x_std
    split = int(n * 0.85)
    Xtr, Ytr, Xva, Yva = Xn[:split], Y[:split], Xn[split:], Y[split:]

    dims = [9, 24, 12, 1]
    ws = [(rng.standard_normal((dims[i], dims[i + 1])) * math.sqrt(2.0 / dims[i])) for i in range(len(dims) - 1)]
    bs = [np.zeros(dims[i + 1]) for i in range(len(dims) - 1)]
    mw = [np.zeros_like(w) for w in ws]
    vw = [np.zeros_like(w) for w in ws]
    mb = [np.zeros_like(b) for b in bs]
    vb = [np.zeros_like(b) for b in bs]
    t = 0

    for _ in range(50):
        perm = rng.permutation(len(Xtr))
        for start in range(0, len(Xtr), 256):
            idx = perm[start : start + 256]
            xb, yb = Xtr[idx], Ytr[idx]
            t += 1
            acts = [xb]
            zs = []
            for li in range(len(ws)):
                z = acts[-1] @ ws[li] + bs[li]
                zs.append(z)
                acts.append(np.maximum(0.0, z) if li < len(ws) - 1 else z)
            grad = (2.0 / len(xb)) * (acts[-1] - yb)
            for li in reversed(range(len(ws))):
                gw = acts[li].T @ grad
                gb = grad.sum(axis=0)
                if li > 0:
                    grad = (grad @ ws[li].T) * (zs[li - 1] > 0.0)
                mw[li] = 0.9 * mw[li] + 0.1 * gw
                vw[li] = 0.999 * vw[li] + 0.001 * (gw * gw)
                mb[li] = 0.9 * mb[li] + 0.1 * gb
                vb[li] = 0.999 * vb[li] + 0.001 * (gb * gb)
                ws[li] -= 0.005 * (mw[li] / (1 - 0.9**t)) / (np.sqrt(vw[li] / (1 - 0.999**t)) + 1e-8)
                bs[li] -= 0.005 * (mb[li] / (1 - 0.9**t)) / (np.sqrt(vb[li] / (1 - 0.999**t)) + 1e-8)

    h = Xva
    for li in range(len(ws)):
        z = h @ ws[li] + bs[li]
        h = np.maximum(0.0, z) if li < len(ws) - 1 else z
    mae = float(np.mean(np.abs(h.clip(0.0, 1.0) - Yva)))
    rmse = float(np.sqrt(np.mean((h.clip(0.0, 1.0) - Yva) ** 2)))
    print(f"Impact MLP: val_mae={mae:.4f}, val_rmse={rmse:.4f}")

    return {
        "model": "impact_mlp_v1",
        "val_mae": round(mae, 4),
        "val_rmse": round(rmse, 4),
        "dims": dims,
        "x_mean": [round(float(v), 6) for v in x_mean],
        "x_std": [round(float(v), 6) for v in x_std],
        "layers": [
            {"w": [[round(float(x), 5) for x in row] for row in w.tolist()], "b": [round(float(x), 5) for x in b.tolist()]}
            for w, b in zip(ws, bs)
        ],
    }


def main() -> None:
    dem_buf = DEM_PATH.read_bytes()
    ww_pts = load_pts(WATERWAYS_ZIP, is_zip=True)
    wet_pts = load_pts(WETLANDS_PATH, is_zip=False)
    f13_pts = load_pts(FLOOD2013_PATH, is_zip=False)

    zones = []
    for z in CANDIDATE_ZONES:
        elev, dep, slope = terrain_metrics(dem_buf, z["lat"], z["lng"])
        zones.append({
            **z,
            "elevation_m": elev,
            "local_dep_m": dep,
            "slope_deg": slope,
            "waterway_dist_km": round(min_dist_km(z["lat"], z["lng"], ww_pts), 3),
            "wetland_dist_km": round(min_dist_km(z["lat"], z["lng"], wet_pts), 3),
            "flood2013_dist_km": round(min_dist_km(z["lat"], z["lng"], f13_pts), 3),
        })

    (MODELS_DIR / "impact_mlp.json").write_text(json.dumps(train_impact_mlp()))
    (MODELS_DIR / "phnom_penh_impact_zones.json").write_text(json.dumps(zones, indent=2, ensure_ascii=False))
    print(f"Exported impact_mlp.json and {len(zones)} Phnom Penh impact zones")


if __name__ == "__main__":
    main()
