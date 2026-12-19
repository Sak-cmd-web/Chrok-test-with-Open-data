"""Pure-Python + NumPy fallback implementation of ChrokEngine.

Used automatically when the compiled Rust PyO3 `chrok_core` extension is not
installed in the current Python environment (for example during local macOS dev
without a Rust toolchain, while Docker/Railway builds compile `rust_core`).
"""

from __future__ import annotations

import heapq
import json
import math
import struct
import threading
import time
from collections import Counter, deque
from pathlib import Path

import numpy as np

HW_TABLE = (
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
)

_HW_TRAFFIC_RANK = np.array(
    [1.0, 0.90, 0.75, 0.55] + [0.35] * 9,
    dtype=np.float64,
)

_HW_FEATURES = [
    (1.00, 0.0),  # 0 motorway
    (0.92, 0.0),  # 1 trunk
    (0.82, 0.0),  # 2 primary
    (0.68, 0.0),  # 3 secondary
    (0.55, 0.15), # 4 tertiary
    (0.42, 0.50), # 5 unclassified
    (0.38, 0.55), # 6 residential
    (0.28, 0.85), # 7 living_street
    (0.25, 0.90), # 8 service
    (0.20, 0.95), # 9 track
    (0.12, 1.00), # 10 path
    (0.15, 1.00), # 11 footway
    (0.15, 1.00), # 12 pedestrian
]


class _NumpyMLP:
    def __init__(self, data: dict):
        self.x_mean = np.array(data["x_mean"], dtype=np.float64)
        self.x_std = np.maximum(np.array(data["x_std"], dtype=np.float64), 1e-9)
        self.layers = [
            (np.array(layer["w"], dtype=np.float64), np.array(layer["b"], dtype=np.float64))
            for layer in data["layers"]
        ]

    def predict_batch(self, x: np.ndarray) -> np.ndarray:
        h = (x - self.x_mean) / self.x_std
        last = len(self.layers) - 1
        for idx, (w, b) in enumerate(self.layers):
            h = h @ w + b
            if idx < last:
                np.maximum(h, 0.0, out=h)
        return h

    def predict_one(self, vec: list[float]) -> np.ndarray:
        return self.predict_batch(np.array([vec], dtype=np.float64))[0]


def _vehicle_clearance_cm(vehicle: str) -> int:
    return {"walk": 15, "moto": 12, "tuk": 18, "car": 25, "truck": 38}.get(vehicle, 12)


def _max_vehicle_speed_mps(vehicle: str) -> float:
    return {"walk": 5.5 / 3.6, "truck": 42.0 / 3.6, "car": 56.0 / 3.6}.get(vehicle, 48.0 / 3.6)


def _vehicle_size(vehicle: str) -> float:
    return {"walk": 0.0, "moto": 0.25, "tuk": 0.50, "car": 0.75, "truck": 1.0}.get(vehicle, 0.25)


def _vehicle_can_traverse(vehicle: str, hw_id: int) -> bool:
    if vehicle == "walk":
        return True
    if vehicle == "moto":
        return hw_id <= 10
    if vehicle == "tuk":
        return hw_id <= 9
    if vehicle == "car":
        return hw_id <= 8
    if vehicle == "truck":
        return hw_id <= 6 or hw_id == 8
    return hw_id <= 9


def _traffic_color(cong: float) -> tuple[str, str]:
    if cong >= 0.78:
        return "severe", "#DC2626"
    if cong >= 0.62:
        return "heavy", "#F97316"
    if cong >= 0.44:
        return "moderate", "#F59E0B"
    return "smooth", "#22C55E"


def _bearing_deg(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    dy = (lat2 - lat1) * 111_132.0
    dx = (lng2 - lng1) * 108_880.0
    return math.degrees(math.atan2(dx, dy))


def _turn_penalty_sec(prev_b: float, next_b: float, vehicle: str) -> float:
    delta = (next_b - prev_b + 180.0) % 360.0 - 180.0
    abs_d = abs(delta)
    if abs_d < 25.0:
        return 0.0
    if abs_d >= 150.0:
        return {"walk": 0.5, "moto": 20.0, "tuk": 40.0}.get(vehicle, 85.0)
    if delta < 0.0:
        return {"walk": 0.4, "moto": 3.5, "tuk": 7.5, "car": 11.5}.get(vehicle, 16.0)
    return {"walk": 0.2, "moto": 1.5, "tuk": 3.5, "car": 5.0}.get(vehicle, 7.5)


class ChrokEngine:
    """Drop-in Python + NumPy implementation of the Rust ChrokEngine."""

    def __init__(self, models_dir: str):
        d = Path(models_dir)
        self._load_graph(d / "phnom_penh_graph.bin")
        self._load_edge_opendata(d / "phnom_penh_edge_opendata.bin")
        self.rainfall_model = json.loads((d / "rainfall_model.json").read_text(encoding="utf-8"))
        self.rainfall_mlp = _NumpyMLP(json.loads((d / "rainfall_mlp.json").read_text(encoding="utf-8")))
        self.flood_mlp = _NumpyMLP(json.loads((d / "flood_mlp.json").read_text(encoding="utf-8")))
        self.traffic_mlp = _NumpyMLP(json.loads((d / "traffic_mlp.json").read_text(encoding="utf-8")))
        self.impact_mlp = _NumpyMLP(json.loads((d / "impact_mlp.json").read_text(encoding="utf-8")))
        self.route_cost_mlp = _NumpyMLP(json.loads((d / "route_cost_mlp.json").read_text(encoding="utf-8")))
        self.impact_zones = json.loads((d / "phnom_penh_impact_zones.json").read_text(encoding="utf-8"))
        self.pp_data = json.loads((d / "phnom_penh_data.json").read_text(encoding="utf-8"))

        self._lock = threading.RLock()
        self.flood_cm = np.zeros((5, self.edge_count), dtype=np.int16)
        self.congestion = np.full((5, self.edge_count), 0.35, dtype=np.float32)
        self.speed_ratio = np.full((5, self.edge_count), 0.75, dtype=np.float32)
        self.tick_predictions([0.0] * 5, 12.0, False)

    def _load_graph(self, path: Path) -> None:
        buf = path.read_bytes()
        magic, ver, n_nodes, n_edges, n_names = struct.unpack_from("<4sIIII", buf, 0)
        if magic != b"CHRK" or ver != 1:
            raise RuntimeError(f"Invalid CHRK binary graph: {path}")
        off = 20

        node_arr = np.frombuffer(buf, dtype="<f4", count=n_nodes * 3, offset=off).reshape(n_nodes, 3)
        self.node_lat = node_arr[:, 0].astype(np.float64)
        self.node_lng = node_arr[:, 1].astype(np.float64)
        self.node_elev = node_arr[:, 2].astype(np.float64)
        off += n_nodes * 12

        edge_dtype = np.dtype([
            ("u", "<u4"), ("v", "<u4"), ("len_m", "<f4"), ("elev_m", "<f4"),
            ("dep_m", "<f4"), ("cbd_km", "<f4"), ("hw_id", "u1"), ("oneway", "u1"),
            ("speed_x10", "<u2"), ("moto_x1000", "<u2"), ("name_id", "<u2"),
        ])
        e_arr = np.frombuffer(buf, dtype=edge_dtype, count=n_edges, offset=off)
        off += n_edges * 32

        self.node_count = n_nodes
        self.edge_count = n_edges
        self.edge_u = e_arr["u"].astype(np.int32)
        self.edge_v = e_arr["v"].astype(np.int32)
        self.edge_len_m = e_arr["len_m"].astype(np.float64)
        self.edge_elev_m = e_arr["elev_m"].astype(np.float64)
        self.edge_dep_m = e_arr["dep_m"].astype(np.float64)
        self.edge_cbd_km = e_arr["cbd_km"].astype(np.float64)
        self.edge_hw_id = e_arr["hw_id"].astype(np.int32)
        self.edge_oneway = e_arr["oneway"] != 0
        self.edge_speed_kmh = e_arr["speed_x10"].astype(np.float64) / 10.0
        self.edge_moto_share = e_arr["moto_x1000"].astype(np.float64) / 1000.0
        self.edge_name_id = e_arr["name_id"].astype(np.int32)

        hw_r = np.array([_HW_FEATURES[min(h, 12)][0] for h in range(16)], dtype=np.float64)
        hw_n = np.array([_HW_FEATURES[min(h, 12)][1] for h in range(16)], dtype=np.float64)
        self.edge_hw_rank = hw_r[np.clip(self.edge_hw_id, 0, 15)]
        self.edge_is_narrow = hw_n[np.clip(self.edge_hw_id, 0, 15)]
        self.edge_traffic_rank = _HW_TRAFFIC_RANK[np.clip(self.edge_hw_id, 0, 12)]

        names: list[str] = []
        for _ in range(n_names):
            blen = struct.unpack_from("<H", buf, off)[0]
            off += 2
            names.append(buf[off : off + blen].decode("utf-8", "replace"))
            off += blen
        self.names = names

        adj: list[list[tuple[int, int, bool]]] = [[] for _ in range(n_nodes)]
        rev_adj: list[list[tuple[int, int, bool]]] = [[] for _ in range(n_nodes)]
        u_list = self.edge_u.tolist()
        v_list = self.edge_v.tolist()
        ow_list = self.edge_oneway.tolist()
        for idx in range(n_edges):
            u = u_list[idx]
            v = v_list[idx]
            ow = ow_list[idx]
            adj[u].append((v, idx, False))
            rev_adj[v].append((u, idx, False))
            adj[v].append((u, idx, ow))
            rev_adj[u].append((v, idx, ow))
        self.adj = adj
        self.rev_adj = rev_adj

        hw_list = self.edge_hw_id.tolist()
        self.comp_walk = self._compute_component(True, lambda h: True, hw_list)
        self.comp_moto = self._compute_component(False, lambda h: h <= 10, hw_list)
        self.comp_tuk = self._compute_component(False, lambda h: h <= 9, hw_list)
        self.comp_car = self._compute_component(False, lambda h: h <= 8, hw_list)
        self.comp_truck = self._compute_component(False, lambda h: h <= 6 or h == 8, hw_list)

        self._traffic_indices = [
            idx for idx in range(n_edges)
            if (hw_list[idx] == 1 or hw_list[idx] == 2 or (hw_list[idx] == 3 and idx % 3 == 0))
            and self.edge_len_m[idx] >= 35.0
        ][:650]

    def _load_edge_opendata(self, path: Path) -> None:
        if path.exists():
            buf = path.read_bytes()
            if len(buf) >= 12 + self.edge_count * 24 and buf[:4] == b"OPND":
                ver, ec = struct.unpack_from("<II", buf, 4)
                if ver == 1 and ec == self.edge_count:
                    arr = np.frombuffer(buf, dtype="<f4", count=self.edge_count * 6, offset=12).reshape(self.edge_count, 6)
                    self.od_waterway_km = arr[:, 0].astype(np.float64)
                    self.od_waterbody_m = arr[:, 1].astype(np.float64)
                    self.od_flow_exp_km = arr[:, 2].astype(np.float64)
                    self.od_builtup_pct = arr[:, 3].astype(np.float64)
                    self.od_slope_deg = arr[:, 4].astype(np.float64)
                    self.od_basin_factor = arr[:, 5].astype(np.float64)
                    return
        self.od_waterway_km = np.full(self.edge_count, 1.2, dtype=np.float64)
        self.od_waterbody_m = np.full(self.edge_count, 1500.0, dtype=np.float64)
        self.od_flow_exp_km = np.full(self.edge_count, 1.8, dtype=np.float64)
        self.od_builtup_pct = np.full(self.edge_count, 65.0, dtype=np.float64)
        self.od_slope_deg = np.full(self.edge_count, 0.35, dtype=np.float64)
        self.od_basin_factor = np.full(self.edge_count, 1.0, dtype=np.float64)

    def _compute_component(self, ignore_oneway: bool, allow_hw, hw_list: list[int]) -> list[bool]:
        n = self.node_count
        seed = 0
        best_d2 = float("inf")
        lat_l = self.node_lat.tolist()
        lng_l = self.node_lng.tolist()
        for i in range(n):
            nb = self.adj[i]
            if len(nb) < 2:
                continue
            if not any(hw_list[ei] <= 6 and allow_hw(hw_list[ei]) for _, ei, _ in nb):
                continue
            d2 = (lat_l[i] - 11.5564) ** 2 + (lng_l[i] - 104.9282) ** 2
            if d2 < best_d2:
                best_d2 = d2
                seed = i

        fwd = [False] * n
        q = deque([seed])
        fwd[seed] = True
        while q:
            u = q.popleft()
            for v, ei, is_rev in self.adj[u]:
                if fwd[v] or not allow_hw(hw_list[ei]):
                    continue
                if not ignore_oneway and is_rev and self.edge_oneway[ei]:
                    continue
                fwd[v] = True
                q.append(v)

        if ignore_oneway:
            return fwd

        bwd = [False] * n
        q = deque([seed])
        bwd[seed] = True
        while q:
            u = q.popleft()
            for v, ei, is_rev in self.rev_adj[u]:
                if bwd[v] or not allow_hw(hw_list[ei]):
                    continue
                if is_rev and self.edge_oneway[ei]:
                    continue
                bwd[v] = True
                q.append(v)
        return [fwd[i] and bwd[i] for i in range(n)]

    def tick_predictions(self, steps_rain_mm: list[float], hour: float, is_weekend: bool) -> tuple[int, float]:
        t0 = time.perf_counter()
        n = self.edge_count
        new_flood = np.zeros((5, n), dtype=np.int16)
        new_cong = np.zeros((5, n), dtype=np.float32)
        new_spd = np.zeros((5, n), dtype=np.float32)

        wb_km = self.od_waterbody_m / 1000.0
        weekend_val = 1.0 if is_weekend else 0.0
        step_hours = (0.0, 0.25, 0.50, 0.75, 1.00)

        X_f = np.empty((n, 8), dtype=np.float64)
        X_f[:, 0] = self.edge_elev_m
        X_f[:, 1] = self.edge_dep_m
        X_f[:, 2] = wb_km
        X_f[:, 3] = self.od_waterway_km
        X_f[:, 4] = self.od_flow_exp_km
        X_f[:, 7] = self.od_basin_factor

        X_t = np.empty((n, 9), dtype=np.float64)
        X_t[:, 2] = weekend_val
        X_t[:, 3] = self.edge_traffic_rank
        X_t[:, 4] = self.edge_cbd_km
        X_t[:, 5] = self.edge_moto_share

        for s in range(5):
            rain_mm = float(steps_rain_mm[s] if s < len(steps_rain_mm) else (steps_rain_mm[0] if steps_rain_mm else 0.0))
            rain_3h = rain_mm * (1.2 + 0.35 * s)
            if rain_mm < 0.4 and rain_3h < 2.0:
                d_cm = np.zeros(n, dtype=np.int16)
            else:
                X_f[:, 5] = rain_mm
                X_f[:, 6] = rain_3h
                raw_d = self.flood_mlp.predict_batch(X_f)[:, 0]
                d_cm = np.clip(np.rint(raw_d), 0.0, 90.0).astype(np.int16)

            hr = (hour + step_hours[s]) % 24.0
            X_t[:, 0] = math.sin(2.0 * math.pi * hr / 24.0)
            X_t[:, 1] = math.cos(2.0 * math.pi * hr / 24.0)
            X_t[:, 6] = rain_mm
            X_t[:, 7] = d_cm.astype(np.float64)
            X_t[:, 8] = min(1.0, s / 4.0)
            t_out = self.traffic_mlp.predict_batch(X_t)
            cong = np.rint(np.clip(t_out[:, 0], 0.06, 0.99) * 100.0) / 100.0
            spd = np.rint(np.clip(t_out[:, 1], 0.14, 1.0) * 100.0) / 100.0

            new_flood[s] = d_cm
            new_cong[s] = cong.astype(np.float32)
            new_spd[s] = spd.astype(np.float32)

        with self._lock:
            self.flood_cm = new_flood
            self.congestion = new_cong
            self.speed_ratio = new_spd

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return n, elapsed_ms

    def _nearest_accessible_node(self, lat: float, lng: float, vehicle: str) -> int:
        comp = {
            "walk": self.comp_walk,
            "moto": self.comp_moto,
            "tuk": self.comp_tuk,
            "car": self.comp_car,
            "truck": self.comp_truck,
        }.get(vehicle, self.comp_tuk)
        comp_arr = np.array(comp, dtype=bool)
        deg_ok = np.array([len(a) >= 2 for a in self.adj], dtype=bool)
        mask = comp_arr & deg_ok
        if not np.any(mask):
            return 0
        cand_idx = np.flatnonzero(mask)
        d2 = (self.node_lat[cand_idx] - lat) ** 2 + (self.node_lng[cand_idx] - lng) ** 2
        order = np.argsort(d2)
        for k in order[:40]:
            ni = int(cand_idx[int(k)])
            for _, eidx, is_rev in self.adj[ni]:
                if is_rev and self.edge_oneway[eidx] and vehicle != "walk":
                    continue
                if _vehicle_can_traverse(vehicle, int(self.edge_hw_id[eidx])):
                    return ni
        return int(cand_idx[int(order[0])])

    def _compute_edge_weights(
        self,
        flood_s: np.ndarray,
        cong_s: np.ndarray,
        vehicle: str,
        avoid_flood: bool,
    ) -> list[float]:
        n = self.edge_count
        X = np.empty((n, 10), dtype=np.float64)
        X[:, 0] = self.edge_hw_rank
        X[:, 1] = self.edge_is_narrow
        X[:, 2] = self.edge_elev_m
        X[:, 3] = self.edge_dep_m
        X[:, 4] = self.edge_cbd_km
        X[:, 5] = self.edge_speed_kmh
        X[:, 6] = cong_s
        X[:, 7] = flood_s
        X[:, 8] = _vehicle_size(vehicle)
        X[:, 9] = 1.0 if avoid_flood else 0.0
        pred_log = self.route_cost_mlp.predict_batch(X)[:, 0]
        sec_per_100m = np.clip(np.expm1(pred_log), 4.0, 650.0)
        weights = (self.edge_len_m / 100.0) * sec_per_100m
        if avoid_flood:
            clearance = _vehicle_clearance_cm(vehicle)
            weights = np.where(flood_s >= clearance, weights * 4.5, weights)
        return weights.tolist()

    def _run_astar(
        self,
        start: int,
        goal: int,
        vehicle: str,
        weights: list[float],
        flood_s: list[int],
        cong_s: list[float],
        spd_s: list[float],
        kind_label: str,
        penalized_edges: set[int] | None,
        penalty_mult: float,
    ) -> tuple[dict, list[int]] | None:
        n = self.node_count
        g_best = [math.inf] * n
        prev: list[tuple[int, int] | None] = [None] * n
        lat_l = self.node_lat.tolist()
        lng_l = self.node_lng.tolist()
        glat, glng = lat_l[goal], lng_l[goal]
        max_spd = _max_vehicle_speed_mps(vehicle)
        is_walk = vehicle == "walk"
        clearance = _vehicle_clearance_cm(vehicle)
        ow_l = self.edge_oneway.tolist()
        hw_l = self.edge_hw_id.tolist()
        len_l = self.edge_len_m.tolist()
        espd_l = self.edge_speed_kmh.tolist()

        def approx_dist(a_lat: float, a_lng: float) -> float:
            dy = (glat - a_lat) * 111_132.0
            dx = (glng - a_lng) * 108_880.0
            return math.hypot(dx, dy) / max_spd

        g_best[start] = 0.0
        heap: list[tuple[float, float, int]] = [(approx_dist(lat_l[start], lng_l[start]), 0.0, start)]

        while heap:
            _, g_score, node = heapq.heappop(heap)
            if node == goal:
                break
            if g_score > g_best[node]:
                continue
            cur_lat, cur_lng = lat_l[node], lng_l[node]
            p_info = prev[node]
            if p_info is not None:
                p_node, p_eidx = p_info
                prev_b = _bearing_deg(lat_l[p_node], lng_l[p_node], cur_lat, cur_lng)
                prev_hw = hw_l[p_eidx]
            else:
                prev_b = 0.0
                prev_hw = -1

            for nxt, eidx, is_rev in self.adj[node]:
                if not is_walk and is_rev and ow_l[eidx]:
                    continue
                ehw = hw_l[eidx]
                if not _vehicle_can_traverse(vehicle, ehw):
                    continue
                w = weights[eidx]
                if prev_hw >= 0:
                    nb = _bearing_deg(cur_lat, cur_lng, lat_l[nxt], lng_l[nxt])
                    w += _turn_penalty_sec(prev_b, nb, vehicle)
                    if (vehicle in ("car", "truck")) and prev_hw <= 3 and ehw in (6, 7, 8):
                        w += 10.0
                if penalized_edges and eidx in penalized_edges:
                    w *= penalty_mult
                ng = g_score + w
                if ng < g_best[nxt]:
                    g_best[nxt] = ng
                    prev[nxt] = (node, eidx)
                    heapq.heappush(heap, (ng + approx_dist(lat_l[nxt], lng_l[nxt]), ng, nxt))

        if not math.isfinite(g_best[goal]):
            return None

        path_nodes = [goal]
        used_edges: list[int] = []
        seg_cong: list[float] = []
        total_m = 0.0
        total_sec = 0.0
        max_water = 0
        flooded_segs = 0
        cur = goal
        while prev[cur] is not None:
            p_node, eidx = prev[cur]  # type: ignore[misc]
            fcm = int(flood_s[eidx])
            cg = float(cong_s[eidx])
            sr = float(spd_s[eidx])
            base_kmh = 5.0 if is_walk else espd_l[eidx]
            eff_mps = max(4.5, base_kmh * sr) / 3.6
            total_m += len_l[eidx]
            total_sec += len_l[eidx] / eff_mps
            if fcm > max_water:
                max_water = fcm
            if fcm >= clearance:
                flooded_segs += 1
            used_edges.append(eidx)
            seg_cong.append(round(cg, 2))
            path_nodes.append(p_node)
            cur = p_node

        path_nodes.reverse()
        used_edges.reverse()
        seg_cong.reverse()
        avg_cong = round(sum(seg_cong) / len(seg_cong), 2) if seg_cong else 0.0
        coords = [[lng_l[idx], lat_l[idx]] for idx in path_nodes]
        return (
            {
                "kind": kind_label,
                "eta_min": max(1, int(math.ceil(total_sec / 60.0))),
                "distance_km": round(total_m / 1000.0, 2),
                "max_water_cm": max_water,
                "flooded_segments": flooded_segs,
                "avg_congestion": avg_cong,
                "coordinates": coords,
                "segment_congestion": seg_cong,
            },
            used_edges,
        )

    def plan_routes(
        self,
        origin_lat: float,
        origin_lng: float,
        dest_lat: float,
        dest_lng: float,
        vehicle: str,
        step: int,
    ) -> str:
        s = max(0, min(4, int(step)))
        with self._lock:
            flood_arr = self.flood_cm[s].copy()
            cong_arr = self.congestion[s].copy()
            spd_arr = self.speed_ratio[s].copy()

        start = self._nearest_accessible_node(origin_lat, origin_lng, vehicle)
        goal = self._nearest_accessible_node(dest_lat, dest_lng, vehicle)
        flood_l = flood_arr.tolist()
        cong_l = cong_arr.tolist()
        spd_l = spd_arr.tolist()

        w_avoid = self._compute_edge_weights(flood_arr, cong_arr, vehicle, True)
        w_fast = self._compute_edge_weights(flood_arr, cong_arr, vehicle, False)

        out: list[dict] = []
        penalty_set: set[int] = set()
        edge_sets: list[set[int]] = []
        base_dist_km = 0.0

        res1 = self._run_astar(start, goal, vehicle, w_avoid, flood_l, cong_l, spd_l, "dry", None, 1.0)
        if res1 is not None:
            dry, used1 = res1
            base_dist_km = max(0.15, dry["distance_km"])
            edge_sets.append(set(used1))
            if len(used1) > 6:
                penalty_set.update(used1[2:-2])
            out.append(dry)

        res2 = self._run_astar(
            start, goal, vehicle, w_fast, flood_l, cong_l, spd_l, "fast",
            penalty_set or None, 1.52,
        )
        if res2 is not None:
            fast, used2 = res2
            max_ov = max((len(set(used2) & es) / max(1, len(used2)) for es in edge_sets), default=0.0)
            if max_ov < 0.72 and fast["distance_km"] <= base_dist_km * 1.48 + 0.4:
                edge_sets.append(set(used2))
                if len(used2) > 6:
                    penalty_set.update(used2[2:-2])
                out.append(fast)

        if len(out) >= 2:
            res3 = self._run_astar(
                start, goal, vehicle, w_avoid, flood_l, cong_l, spd_l, "alt",
                penalty_set or None, 1.72,
            )
            if res3 is not None:
                alt, used3 = res3
                max_ov = max((len(set(used3) & es) / max(1, len(used3)) for es in edge_sets), default=0.0)
                if max_ov < 0.72 and alt["distance_km"] <= base_dist_km * 1.55 + 0.5:
                    out.append(alt)

        return json.dumps(out, separators=(",", ":"))

    def predict_rain_mlp(
        self,
        r0: float, r1: float, r2: float, r3sum: float, r6sum: float,
        rh: float, temp: float, wind: float, hour: float, month: int,
    ) -> list[float]:
        features = [
            r0, r1, r2, r3sum, r6sum,
            rh / 100.0, temp / 40.0, wind / 40.0,
            math.sin(2.0 * math.pi * hour / 24.0),
            math.cos(2.0 * math.pi * hour / 24.0),
            math.sin(2.0 * math.pi * month / 12.0),
            math.cos(2.0 * math.pi * month / 12.0),
        ]
        out = self.rainfall_mlp.predict_one(features)
        return [round(max(0.0, float(out[i])), 2) for i in range(3)]

    def _predict_spot_depth(self, elev: float, dep: float, wet_m: float, ww_km: float, f13_km: float, rain: float, rain_3h: float, basin: float) -> int:
        if rain < 0.4 and rain_3h < 2.0:
            return 0
        val = float(self.flood_mlp.predict_one([elev, dep, wet_m / 1000.0, ww_km, f13_km, rain, rain_3h, basin])[0])
        return int(max(0, min(90, round(val))))

    def predict_spots(self, steps_rain_mm: list[float]) -> str:
        out = []
        for s in self.pp_data.get("spots", []):
            depths = []
            for idx in range(5):
                r = float(steps_rain_mm[idx] if idx < len(steps_rain_mm) else 0.0)
                depths.append(self._predict_spot_depth(
                    float(s["elevation_m"]),
                    float(s.get("local_dep_m", 0.0)),
                    float(s["wetland_dist_m"]),
                    float(s.get("waterway_dist_km", 1.5)),
                    float(s.get("flood2013_dist_km", 1.5)),
                    r,
                    r * (1.2 + 0.35 * idx),
                    float(s["basin_factor"]),
                ))
            out.append({
                "id": s["id"],
                "name": s["name"],
                "name_km": s["name_km"],
                "lat": s["lat"],
                "lng": s["lng"],
                "depths_cm": depths,
                "elevation_m": s["elevation_m"],
                "wetland_dist_m": s["wetland_dist_m"],
            })
        return json.dumps(out, ensure_ascii=False, separators=(",", ":"))

    def predict_impact(self, rain_now: float, rain_3h: float) -> str:
        if not math.isfinite(rain_now) or not math.isfinite(rain_3h):
            raise ValueError("rain_now and rain_3h must be finite numbers")
        zones = []
        for z in self.impact_zones:
            raw = float(self.impact_mlp.predict_one([
                float(z["elevation_m"]),
                float(z["local_dep_m"]),
                float(z["slope_deg"]),
                float(z["waterway_dist_km"]),
                float(z["wetland_dist_km"]),
                float(z["flood2013_dist_km"]),
                float(z["impervious"]),
                rain_now,
                rain_3h,
            ])[0])
            safe = max(0.01, min(0.99, raw)) if math.isfinite(raw) else 0.01
            prob = round(safe, 2)
            severity = "Critical" if prob >= 0.75 else ("High" if prob >= 0.50 else ("Moderate" if prob >= 0.25 else "Low"))
            depth = self._predict_spot_depth(
                float(z["elevation_m"]),
                float(z["local_dep_m"]),
                float(z["wetland_dist_km"]) * 1000.0,
                float(z["waterway_dist_km"]),
                float(z["flood2013_dist_km"]),
                rain_now,
                rain_3h,
                1.0 + float(z["local_dep_m"]) * 0.08,
            )
            zones.append({
                "id": z["id"],
                "name": z["name"],
                "name_km": z["name_km"],
                "khan": z["khan"],
                "lat": z["lat"],
                "lng": z["lng"],
                "elevation_m": z["elevation_m"],
                "local_dep_m": z["local_dep_m"],
                "impact_prob": prob,
                "impact_pct": int(round(prob * 100.0)),
                "severity": severity,
                "predicted_depth_cm": depth,
            })
        zones.sort(key=lambda item: item["impact_prob"], reverse=True)
        return json.dumps(zones, ensure_ascii=False, separators=(",", ":"))

    def get_traffic_segments(self, step: int) -> str:
        s = max(0, min(4, int(step)))
        with self._lock:
            flood_s = self.flood_cm[s].copy()
            cong_s = self.congestion[s].copy()
            spd_s = self.speed_ratio[s].copy()

        out = []
        for idx in self._traffic_indices:
            u = int(self.edge_u[idx])
            v = int(self.edge_v[idx])
            hw_id = int(self.edge_hw_id[idx])
            hw = HW_TABLE[hw_id] if hw_id < len(HW_TABLE) else "residential"
            cong = round(float(cong_s[idx]), 2)
            sr = float(spd_s[idx])
            level, color = _traffic_color(cong)
            est_spd = round(max(5.5, float(self.edge_speed_kmh[idx]) * sr), 1)
            mshare = float(self.edge_moto_share[idx])
            tuk_share = 0.11
            car_share = round(max(0.05, 1.0 - mshare - tuk_share), 2)
            nid = int(self.edge_name_id[idx])
            name = self.names[nid] if (0 <= nid < len(self.names) and self.names[nid]) else hw.replace("_", " ")
            out.append({
                "name": name,
                "highway": hw,
                "start": [round(float(self.node_lng[u]), 6), round(float(self.node_lat[u]), 6)],
                "end": [round(float(self.node_lng[v]), 6), round(float(self.node_lat[v]), 6)],
                "elevation_m": round(float(self.edge_elev_m[idx]), 2),
                "flood_cm": int(flood_s[idx]),
                "congestion": cong,
                "level": level,
                "color": color,
                "est_speed_kmh": est_spd,
                "moto_share": round(mshare, 3),
                "tuk_share": tuk_share,
                "car_share": car_share,
            })
        return json.dumps(out, ensure_ascii=False, separators=(",", ":"))

    def get_seed_places(self) -> str:
        items = list(self.pp_data.get("places", [])) + list(self.pp_data.get("shelters", []))
        return json.dumps(items, ensure_ascii=False, separators=(",", ":"))

    def stats(self) -> str:
        counts = Counter(
            HW_TABLE[int(h)] if int(h) < len(HW_TABLE) else "other"
            for h in self.edge_hw_id.tolist()
        )
        return json.dumps({
            "road_nodes": self.node_count,
            "road_edges": self.edge_count,
            "training_hours": int(self.rainfall_model.get("training_hours", 0)),
            "impact_zones": len(self.impact_zones),
            "comp_walk_nodes": sum(1 for b in self.comp_walk if b),
            "comp_moto_nodes": sum(1 for b in self.comp_moto if b),
            "comp_car_nodes": sum(1 for b in self.comp_car if b),
            "road_classes": dict(counts),
            "hourly_mean_mm_hr": self.rainfall_model.get("hourly_mean_mm_hr", {}),
        }, separators=(",", ":"))
