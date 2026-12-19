"""Train Model 5: Vehicle-Aware Neural Road-Cost Predictor (route_cost_mlp_v2)
across ALL 137,402 Greater Phnom Penh road edges from datasets/parquet/phnom_penh_roads_full.parquet.

Inspects every road class (motorway, trunk, primary, secondary, tertiary, unclassified,
residential, living_street, service, track, path, footway, pedestrian) and learns
vehicle-specific traversal costs for walk, moto, tuk, car, and truck.

Exports backend/models/route_cost_mlp.json for sub-millisecond Rust PyO3 inference inside A*.
"""

import json
import math
import random
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
PARQUET_ROADS = ROOT.parent / "datasets" / "parquet" / "phnom_penh_roads_full.parquet"
OUT_PATH = ROOT / "models" / "route_cost_mlp.json"

random.seed(42)
np.random.seed(42)


def hw_features(hw: str) -> tuple[float, float]:
    """Return (hw_rank, is_narrow) for an OSM highway class."""
    ranks = {
        "motorway": (1.00, 0.0),
        "trunk": (0.92, 0.0),
        "primary": (0.82, 0.0),
        "secondary": (0.68, 0.0),
        "tertiary": (0.55, 0.15),
        "unclassified": (0.42, 0.50),
        "residential": (0.38, 0.55),
        "living_street": (0.28, 0.85),
        "service": (0.25, 0.90),
        "track": (0.20, 0.95),
        "footway": (0.15, 1.00),
        "pedestrian": (0.15, 1.00),
        "path": (0.12, 1.00),
    }
    return ranks.get(hw, (0.38, 0.50))


VEHICLE_SPECS = [
    # (name, size, clearance_cm, max_kmh)
    ("walk", 0.00, 15.0, 5.2),
    ("moto", 0.25, 12.0, 44.0),
    ("tuk", 0.50, 18.0, 34.0),
    ("car", 0.75, 25.0, 54.0),
    ("truck", 1.00, 38.0, 40.0),
]


def ground_truth_cost_sec_per_100m(
    hw: str,
    elev_m: float,
    dep_m: float,
    cbd_km: float,
    speed_kmh: float,
    congestion: float,
    flood_cm: float,
    v_name: str,
    clearance_cm: float,
    v_max_kmh: float,
    avoid_flood: float,
) -> float:
    """Physics + urban mobility target across every road & tiny alley for each vehicle."""
    hw_rank, is_narrow = hw_features(hw)

    if v_name == "walk":
        base_kmh = 5.0
        # Walkers strongly favor pedestrian paths, footpaths, living_street & quiet residential alleys
        if hw in ("footway", "pedestrian", "path"):
            road_mult = 0.82
        elif hw in ("living_street", "service", "residential"):
            road_mult = 0.92
        elif hw in ("trunk", "motorway"):
            road_mult = 1.65
        else:
            road_mult = 1.08
        eff_kmh = base_kmh * (1.0 - 0.12 * congestion)
    else:
        base_kmh = min(speed_kmh, v_max_kmh)
        cong_impact = 0.52 if v_name == "moto" else (0.68 if v_name == "tuk" else 0.84)
        eff_kmh = max(4.2, base_kmh * (1.0 - cong_impact * congestion))

        # Per-vehicle street width & alley suitability
        if v_name == "moto":
            # Motorbikes thrive in narrow residential lanes, alleys, and shortcuts when dry/undamaged
            if hw in ("residential", "unclassified", "living_street"):
                road_mult = 0.84
            elif hw == "service":
                road_mult = 0.88
            elif hw in ("track", "path"):
                road_mult = 1.08
            elif hw in ("footway", "pedestrian"):
                road_mult = 2.8
            else:
                road_mult = 1.0
        elif v_name == "tuk":
            if hw in ("residential", "unclassified", "tertiary", "secondary", "primary"):
                road_mult = 1.0 + 0.25 * is_narrow
            elif hw == "service":
                road_mult = 1.55
            else:
                road_mult = 1.0 + 1.1 * is_narrow
        elif v_name == "car":
            road_mult = 1.0 + 2.9 * (is_narrow ** 1.6)
        else:  # truck
            road_mult = 1.0 + 6.0 * (is_narrow ** 1.5)

    # Flood slowdown + avoidance risk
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
    else:
        if flood_cm >= clearance_cm * 1.15:
            flood_mult = 7.2 if v_name == "moto" else 6.8

    cbd_friction = 1.0 + (0.14 * max(0.0, 1.0 - cbd_km / 6.0) * (1.0 - hw_rank))
    sec_per_100m = (100.0 / (eff_kmh / 3.6)) * road_mult * flood_mult * cbd_friction
    return max(4.0, min(sec_per_100m, 650.0))


def build_dataset() -> tuple[np.ndarray, np.ndarray, int]:
    df = pq.read_table(PARQUET_ROADS).to_pandas()
    total_edges = len(df)
    print(f"Loaded {total_edges:,} Greater Phnom Penh road edges from {PARQUET_ROADS.name}")

    # Stratified sampling so rare classes (living_street, path, pedestrian, motorway, track)
    # and common classes (residential, service, tertiary, primary) are all well learned
    by_hw = {hw: grp.reset_index(drop=True) for hw, grp in df.groupby("highway")}
    hw_names = list(by_hw.keys())

    n_samples = 60000
    X_list = []
    y_list = []
    for i in range(n_samples):
        # Half uniform by road class, half proportional across all roads
        if i % 2 == 0:
            grp = by_hw[hw_names[i % len(hw_names)]]
            row = grp.iloc[random.randrange(len(grp))]
        else:
            row = df.iloc[random.randrange(total_edges)]

        hw = str(row["highway"])
        hw_rank, is_narrow = hw_features(hw)
        elev_m = float(row["elev_m"])
        dep_m = float(row["dep_m"])
        cbd_km = float(row["cbd_km"])
        speed_kmh = float(row["speed_kmh"])

        v_name, v_size, clearance_cm, v_max_kmh = VEHICLE_SPECS[i % len(VEHICLE_SPECS)]
        congestion = random.uniform(0.05, 0.96)
        r_bucket = random.random()
        if r_bucket < 0.45:
            flood_cm = 0.0
        elif r_bucket < 0.80:
            flood_cm = random.uniform(1.0, 18.0)
        else:
            flood_cm = random.uniform(18.0, 52.0)
        avoid_flood = 1.0 if random.random() < 0.55 else 0.0

        cost = ground_truth_cost_sec_per_100m(
            hw, elev_m, dep_m, cbd_km, speed_kmh, congestion, flood_cm,
            v_name, clearance_cm, v_max_kmh, avoid_flood
        )
        cost *= random.uniform(0.97, 1.03)

        X_list.append([
            hw_rank,
            is_narrow,
            elev_m,
            dep_m,
            cbd_km,
            speed_kmh,
            congestion,
            flood_cm,
            v_size,
            avoid_flood,
        ])
        y_list.append(math.log1p(cost))

    return np.array(X_list, dtype=np.float64), np.array(y_list, dtype=np.float64), total_edges


def train_mlp_numpy(X: np.ndarray, y: np.ndarray, h1=32, h2=16, epochs=80, lr=0.006, batch_size=256):
    n, d = X.shape
    split = int(n * 0.85)
    perm = np.random.permutation(n)
    X, y = X[perm], y[perm]

    X_tr, y_tr = X[:split], y[:split, None]
    X_va, y_va = X[split:], y[split:, None]

    mean = X_tr.mean(axis=0)
    std = np.maximum(X_tr.std(axis=0), 1e-6)
    Xn_tr = (X_tr - mean) / std
    Xn_va = (X_va - mean) / std

    W1 = np.random.randn(d, h1) * math.sqrt(2.0 / d)
    b1 = np.zeros(h1)
    W2 = np.random.randn(h1, h2) * math.sqrt(2.0 / h1)
    b2 = np.zeros(h2)
    W3 = np.random.randn(h2, 1) * math.sqrt(2.0 / h2)
    b3 = np.zeros(1)

    params = [W1, b1, W2, b2, W3, b3]
    m = [np.zeros_like(p) for p in params]
    v = [np.zeros_like(p) for p in params]
    beta1, beta2, eps = 0.9, 0.999, 1e-8
    step_t = 0
    mae = 0.0
    rmse = 0.0

    for epoch in range(1, epochs + 1):
        idx = np.random.permutation(split)
        cur_lr = lr * (0.98 ** epoch)
        for start in range(0, split, batch_size):
            b_idx = idx[start : start + batch_size]
            xb = Xn_tr[b_idx]
            yb = y_tr[b_idx]
            bs = len(xb)

            z1 = xb @ W1 + b1
            a1 = np.maximum(0.0, z1)
            z2 = a1 @ W2 + b2
            a2 = np.maximum(0.0, z2)
            pred = a2 @ W3 + b3

            d_out = 2.0 * (pred - yb) / bs
            gW3 = a2.T @ d_out
            gb3 = d_out.sum(axis=0)

            da2 = d_out @ W3.T
            dz2 = da2 * (z2 > 0.0)
            gW2 = a1.T @ dz2
            gb2 = dz2.sum(axis=0)

            da1 = dz2 @ W2.T
            dz1 = da1 * (z1 > 0.0)
            gW1 = xb.T @ dz1
            gb1 = dz1.sum(axis=0)

            step_t += 1
            bc1 = 1.0 - beta1**step_t
            bc2 = 1.0 - beta2**step_t
            for pi, g in enumerate([gW1, gb1, gW2, gb2, gW3, gb3]):
                m[pi] = beta1 * m[pi] + (1.0 - beta1) * g
                v[pi] = beta2 * v[pi] + (1.0 - beta2) * (g * g)
                params[pi] -= cur_lr * (m[pi] / bc1) / (np.sqrt(v[pi] / bc2) + eps)

        if epoch in (1, 20, 40, 60, epochs):
            va1 = np.maximum(0.0, Xn_va @ W1 + b1)
            va2 = np.maximum(0.0, va1 @ W2 + b2)
            vpred = va2 @ W3 + b3
            err = vpred - y_va
            mae = float(np.abs(err).mean())
            rmse = float(np.sqrt((err * err).mean()))
            ss_res = float((err * err).sum())
            ss_tot = float(((y_va - y_va.mean()) ** 2).sum())
            r2 = 1.0 - ss_res / max(ss_tot, 1e-9)
            print(f"Epoch {epoch:2d}/{epochs} | val_mae={mae:.4f} | val_rmse={rmse:.4f} | R2={r2:.4f}")

    return (
        mean.tolist(),
        std.tolist(),
        [
            {"w": W1.tolist(), "b": b1.tolist()},
            {"w": W2.tolist(), "b": b2.tolist()},
            {"w": W3.tolist(), "b": b3.tolist()},
        ],
        mae,
        rmse,
    )


def main() -> None:
    X, y, edge_count = build_dataset()
    mean, std, layers, mae, rmse = train_mlp_numpy(X, y)
    artifact = {
        "name": "route_cost_mlp_v2",
        "description": "Vehicle-aware neural road-edge traversal cost predictor across Greater Phnom Penh roads & alleys",
        "features": [
            "hw_rank",
            "is_narrow",
            "elev_m",
            "dep_m",
            "cbd_km",
            "speed_kmh",
            "congestion",
            "flood_cm",
            "vehicle_size",
            "avoid_flood",
        ],
        "target": "log1p(cost_sec_per_100m)",
        "x_mean": mean,
        "x_std": std,
        "layers": layers,
        "metrics": {
            "val_mae": round(mae, 4),
            "val_rmse": round(rmse, 4),
            "graph_edges": edge_count,
            "samples": int(len(X)),
        },
    }
    OUT_PATH.write_text(json.dumps(artifact, indent=2))
    print(f"Saved {OUT_PATH} ({OUT_PATH.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
