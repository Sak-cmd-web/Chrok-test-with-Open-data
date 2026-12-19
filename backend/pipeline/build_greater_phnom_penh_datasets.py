"""Extract ALL Greater Phnom Penh roads (main corridors, residential, town/village streets,
service alleys, tracks, paths, footways) from datasets/osm/cambodia_roads_osm_shp.zip + SRTM 30m DEM.

Outputs:
  1. datasets/parquet/phnom_penh_roads_full.parquet     (ML training dataset, gitignored)
  2. datasets/parquet/phnom_penh_rainfall_hourly.parquet (2015-2026 weather, gitignored)
  3. backend/models/phnom_penh_graph.bin                (compact binary graph, loads <15ms in Rust)
"""

import glob
import json
import math
import struct
import zipfile
from collections import Counter
from pathlib import Path

import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[2]
SHP_ZIP = ROOT / "datasets" / "osm" / "cambodia_roads_osm_shp.zip"
DEM_PATH = ROOT / "datasets" / "dem" / "N11E104.hgt"
WEATHER_DIR = ROOT / "datasets" / "weather"
PARQUET_DIR = ROOT / "datasets" / "parquet"
OUT_BIN = ROOT / "backend" / "models" / "phnom_penh_graph.bin"

# Greater Phnom Penh + outer districts (all 14 Khans + Takhmau + Chbar Ampov + Sen Sok + Prek Pnov + Kamboul)
MIN_LAT, MAX_LAT = 11.445, 11.675
MIN_LNG, MAX_LNG = 104.805, 104.995
CBD_LAT, CBD_LNG = 11.5564, 104.9210
GRID = 3601

# Ordered table so hw_id (u8) matches Rust core HW_TABLE 1-for-1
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


def sample_hgt(buf: bytes, lat: float, lng: float) -> float:
    if not (11.0 <= lat <= 12.0 and 104.0 <= lng <= 105.0):
        return 10.0
    row = round((12.0 - lat) * (GRID - 1))
    col = round((lng - 104.0) * (GRID - 1))
    idx = (row * GRID + col) * 2
    val = struct.unpack(">h", buf[idx : idx + 2])[0]
    return 10.0 if val == -32768 else float(val)


def local_dep(buf: bytes, lat: float, lng: float) -> float:
    c = sample_hgt(buf, lat, lng)
    d = 0.0027
    ring = (
        sample_hgt(buf, lat + d, lng)
        + sample_hgt(buf, lat - d, lng)
        + sample_hgt(buf, lat, lng + d)
        + sample_hgt(buf, lat, lng - d)
    ) * 0.25
    return round(max(0.0, ring - c), 2)


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 12742000.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def build_rainfall_parquet() -> None:
    rows = []
    for path in sorted(glob.glob(str(WEATHER_DIR / "phnom_penh_rainfall_*.json"))):
        data = json.loads(Path(path).read_text())
        hourly = data.get("hourly", {})
        times = hourly.get("time", [])
        rain = hourly.get("rain") or hourly.get("precipitation") or [0.0] * len(times)
        precip = hourly.get("precipitation") or rain
        temp = hourly.get("temperature_2m") or [29.0] * len(times)
        hum = hourly.get("relative_humidity_2m") or [75.0] * len(times)
        for i, t in enumerate(times):
            rows.append((
                t,
                float(rain[i] or 0.0),
                float(precip[i] or 0.0),
                float(temp[i] or 29.0) if i < len(temp) else 29.0,
                float(hum[i] or 75.0) if i < len(hum) else 75.0,
            ))
    df = pd.DataFrame(rows, columns=["timestamp", "rain_mm_hr", "precip_mm_hr", "temp_c", "humidity_pct"])
    out_path = PARQUET_DIR / "phnom_penh_rainfall_hourly.parquet"
    pq.write_table(pa.Table.from_pandas(df, preserve_index=False), out_path, compression="zstd")
    print(f"Wrote {out_path} ({out_path.stat().st_size / 1e6:.2f} MB): {len(df):,} hourly rows")


def build_roads() -> None:
    dem_buf = DEM_PATH.read_bytes()
    nodes: dict[tuple[int, int], int] = {}
    node_coords: list[tuple[float, float, float]] = []
    name_to_id: dict[str, int] = {"": 0}
    name_list: list[str] = [""]

    edges: list[tuple[int, int, int, int, float, float, float, float, float, float, int]] = []
    hw_counts: Counter[str] = Counter()

    def get_node(lat: float, lng: float) -> int:
        key = (round(lat * 100000), round(lng * 100000))
        idx = nodes.get(key)
        if idx is None:
            idx = len(node_coords)
            nodes[key] = idx
            node_coords.append((round(lat, 5), round(lng, 5), sample_hgt(dem_buf, lat, lng)))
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

    with zipfile.ZipFile(SHP_ZIP) as zf:
        with zf.open("roads_lines.shp") as shp, zf.open("roads_lines.dbf") as dbf:
            dbf_hdr = dbf.read(32)
            num_records = struct.unpack("<I", dbf_hdr[4:8])[0]
            hdr_len, rec_len = struct.unpack("<HH", dbf_hdr[8:12])
            fields = []
            offset = 1
            while True:
                b0 = dbf.read(1)
                if not b0 or b0[0] == 0x0D:
                    break
                fd = b0 + dbf.read(31)
                fname = fd[:11].split(b"\x00", 1)[0].decode("ascii", "ignore").lower()
                flen = fd[16]
                fields.append((fname, offset, flen))
                offset += flen
            rem = hdr_len - (32 + len(fields) * 32 + 1)
            if rem > 0:
                dbf.read(rem)

            field_map = {name: (off, ln) for name, off, ln in fields}
            hw_off, hw_len = field_map.get("highway", (0, 0))
            nm_off, nm_len = field_map.get("name", (0, 0))
            ow_off, ow_len = field_map.get("oneway", (0, 0))

            shp.read(100)

            for _ in range(num_records):
                rec_hdr = shp.read(8)
                dbf_rec = dbf.read(rec_len)
                if len(rec_hdr) < 8 or len(dbf_rec) < rec_len:
                    break
                content_words = struct.unpack(">I", rec_hdr[4:8])[0]
                body = shp.read(content_words * 2)
                if len(body) < 44:
                    continue
                shape_type = struct.unpack("<I", body[0:4])[0]
                if shape_type != 3:
                    continue
                xmin, ymin, xmax, ymax = struct.unpack("<4d", body[4:36])
                if xmax < MIN_LNG or xmin > MAX_LNG or ymax < MIN_LAT or ymin > MAX_LAT:
                    continue

                hw = dbf_rec[hw_off : hw_off + hw_len].decode("utf-8", "ignore").strip().lower()
                if hw.endswith("_link"):
                    hw = hw[:-5]
                if hw == "alley":
                    hw = "service"
                elif hw == "cycleway":
                    hw = "path"
                hw_id = HW_TO_ID.get(hw)
                if hw_id is None:
                    continue

                name = dbf_rec[nm_off : nm_off + nm_len].decode("utf-8", "ignore").strip() if nm_len else ""
                name_id = get_name_id(name)
                oneway_raw = dbf_rec[ow_off : ow_off + ow_len].decode("ascii", "ignore").strip().lower() if ow_len else ""
                oneway = 1 if oneway_raw in ("yes", "1", "true") else 0

                num_parts, num_pts = struct.unpack("<2I", body[36:44])
                parts_end = 44 + num_parts * 4
                parts = list(struct.unpack(f"<{num_parts}I", body[44:parts_end]))
                parts.append(num_pts)
                pts_raw = struct.unpack(f"<{num_pts * 2}d", body[parts_end : parts_end + num_pts * 16])

                spd = SPEED_KMH[hw]
                mshare = MOTO_SHARE[hw]

                for pi in range(num_parts):
                    s_i, e_i = parts[pi], parts[pi + 1]
                    if e_i - s_i < 2:
                        continue
                    # Preserve full vertex geometry on narrow alleys/lanes (service, living_street, path, track)
                    step_idx = 2 if (e_i - s_i > 14 and hw in ("residential", "footway")) else 1
                    idxs = list(range(s_i, e_i, step_idx))
                    if idxs[-1] != e_i - 1:
                        idxs.append(e_i - 1)

                    for k in range(len(idxs) - 1):
                        i1, i2 = idxs[k], idxs[k + 1]
                        lng1, lat1 = pts_raw[i1 * 2], pts_raw[i1 * 2 + 1]
                        lng2, lat2 = pts_raw[i2 * 2], pts_raw[i2 * 2 + 1]
                        if not (MIN_LAT <= lat1 <= MAX_LAT and MIN_LNG <= lng1 <= MAX_LNG):
                            continue
                        if not (MIN_LAT <= lat2 <= MAX_LAT and MIN_LNG <= lng2 <= MAX_LNG):
                            continue
                        u = get_node(lat1, lng1)
                        v = get_node(lat2, lng2)
                        if u == v:
                            continue
                        mlat, mlng = (lat1 + lat2) * 0.5, (lng1 + lng2) * 0.5
                        dist_m = haversine_m(lat1, lng1, lat2, lng2)
                        elev = round((node_coords[u][2] + node_coords[v][2]) * 0.5, 1)
                        dep = local_dep(dem_buf, mlat, mlng)
                        cbd_km = round(haversine_m(mlat, mlng, CBD_LAT, CBD_LNG) / 1000.0, 2)
                        edges.append((u, v, oneway, hw_id, round(dist_m, 1), elev, dep, cbd_km, spd, mshare, name_id))
                        hw_counts[hw] += 1

    # Write compact binary graph (CHRK v1)
    OUT_BIN.parent.mkdir(parents=True, exist_ok=True)
    with OUT_BIN.open("wb") as f:
        f.write(struct.pack("<4sIIII", b"CHRK", 1, len(node_coords), len(edges), len(name_list)))
        for lat, lng, elev in node_coords:
            f.write(struct.pack("<fff", lat, lng, elev))
        for u, v, oneway, hw_id, len_m, elev, dep, cbd_km, spd, mshare, name_id in edges:
            f.write(
                struct.pack(
                    "<IIffffBBHHH",
                    u,
                    v,
                    len_m,
                    elev,
                    dep,
                    cbd_km,
                    hw_id,
                    oneway,
                    min(65535, int(round(spd * 10))),
                    min(65535, int(round(mshare * 1000))),
                    name_id,
                )
            )
        for nm in name_list:
            b = nm.encode("utf-8")[:65535]
            f.write(struct.pack("<H", len(b)))
            f.write(b)

    print(
        f"Wrote {OUT_BIN} ({OUT_BIN.stat().st_size / 1e6:.2f} MB): "
        f"{len(node_coords):,} nodes, {len(edges):,} edges, {len(name_list):,} unique street names"
    )
    print("Road classes:", dict(hw_counts.most_common()))

    PARQUET_DIR.mkdir(parents=True, exist_ok=True)
    df = pd.DataFrame(
        {
            "u": [e[0] for e in edges],
            "v": [e[1] for e in edges],
            "lat": [node_coords[e[0]][0] for e in edges],
            "lng": [node_coords[e[0]][1] for e in edges],
            "oneway": [bool(e[2]) for e in edges],
            "highway": [HW_TABLE[e[3]] for e in edges],
            "len_m": [e[4] for e in edges],
            "elev_m": [e[5] for e in edges],
            "dep_m": [e[6] for e in edges],
            "cbd_km": [e[7] for e in edges],
            "speed_kmh": [e[8] for e in edges],
            "moto_share": [e[9] for e in edges],
            "name": [name_list[e[10]] for e in edges],
        }
    )
    pq_path = PARQUET_DIR / "phnom_penh_roads_full.parquet"
    pq.write_table(pa.Table.from_pandas(df, preserve_index=False), pq_path, compression="zstd")
    print(f"Wrote {pq_path} ({pq_path.stat().st_size / 1e6:.2f} MB): {len(df):,} road segments")


def main() -> None:
    PARQUET_DIR.mkdir(parents=True, exist_ok=True)
    build_rainfall_parquet()
    build_roads()


if __name__ == "__main__":
    main()
