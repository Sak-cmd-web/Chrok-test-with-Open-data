"""Extract ALL Phnom Penh roads (main, residential, town/village streets, service, footways)
from datasets/osm/cambodia_roads_osm_shp.zip + SRTM 30m DEM into backend/models/phnom_penh_graph.json.
"""

import json
import math
import struct
import zipfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SHP_ZIP = ROOT / "datasets" / "osm" / "cambodia_roads_osm_shp.zip"
DEM_PATH = ROOT / "datasets" / "dem" / "N11E104.hgt"
OUT_GRAPH = ROOT / "backend" / "models" / "phnom_penh_graph.json"

# Core Phnom Penh bounding box (covers all districts, main corridors, town & village streets)
MIN_LAT, MAX_LAT = 11.495, 11.615
MIN_LNG, MAX_LNG = 104.865, 104.960
CBD_LAT, CBD_LNG = 11.5564, 104.9210
GRID = 3601

KEEP_HIGHWAYS = {
    "motorway", "trunk", "primary", "secondary", "tertiary",
    "unclassified", "residential", "living_street", "service",
    "footway", "path", "pedestrian", "track",
}

MOTO_SHARE = {
    "motorway": 0.62, "trunk": 0.68, "primary": 0.72, "secondary": 0.75, "tertiary": 0.78,
    "unclassified": 0.80, "residential": 0.82, "living_street": 0.84, "service": 0.80,
    "footway": 0.0, "path": 0.5, "pedestrian": 0.0, "track": 0.75,
}
SPEED_KMH = {
    "motorway": 55.0, "trunk": 45.0, "primary": 38.0, "secondary": 32.0, "tertiary": 26.0,
    "unclassified": 22.0, "residential": 20.0, "living_street": 15.0, "service": 15.0,
    "footway": 5.0, "path": 8.0, "pedestrian": 5.0, "track": 14.0,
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
    return round(max(0.0, ring - c), 1)


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 12742000.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def main() -> None:
    dem_buf = DEM_PATH.read_bytes()
    nodes: dict[str, int] = {}
    node_coords: list[list[float]] = []
    edges: list[dict] = []
    hw_counts: Counter[str] = Counter()

    def get_node(lat: float, lng: float) -> int:
        key = f"{lat:.5f},{lng:.5f}"
        idx = nodes.get(key)
        if idx is None:
            idx = len(node_coords)
            nodes[key] = idx
            node_coords.append([round(lat, 5), round(lng, 5), sample_hgt(dem_buf, lat, lng)])
        return idx

    with zipfile.ZipFile(SHP_ZIP) as zf:
        with zf.open("roads_lines.shp") as shp, zf.open("roads_lines.dbf") as dbf:
            # Parse DBF header
            dbf_hdr = dbf.read(32)
            num_records = struct.unpack("<I", dbf_hdr[4:8])[0]
            hdr_len, rec_len = struct.unpack("<HH", dbf_hdr[8:12])
            fields = []
            offset = 1  # deletion flag byte
            while True:
                b0 = dbf.read(1)
                if not b0 or b0[0] == 0x0D:
                    break
                fd = b0 + dbf.read(31)
                fname = fd[:11].split(b"\x00", 1)[0].decode("ascii", "ignore").lower()
                flen = fd[16]
                fields.append((fname, offset, flen))
                offset += flen
            # Seek to exact start of DBF records
            rem = hdr_len - (32 + len(fields) * 32 + 1)
            if rem > 0:
                dbf.read(rem)

            field_map = {name: (off, ln) for name, off, ln in fields}
            hw_off, hw_len = field_map.get("highway", (0, 0))
            nm_off, nm_len = field_map.get("name", (0, 0))
            ow_off, ow_len = field_map.get("oneway", (0, 0))

            # Skip SHP 100-byte header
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
                if shape_type != 3:  # PolyLine
                    continue
                xmin, ymin, xmax, ymax = struct.unpack("<4d", body[4:36])
                # Fast bounding-box rejection
                if xmax < MIN_LNG or xmin > MAX_LNG or ymax < MIN_LAT or ymin > MAX_LAT:
                    continue

                hw = dbf_rec[hw_off : hw_off + hw_len].decode("utf-8", "ignore").strip().lower()
                if hw.endswith("_link"):
                    hw = hw[:-5]
                if hw not in KEEP_HIGHWAYS:
                    continue

                name = dbf_rec[nm_off : nm_off + nm_len].decode("utf-8", "ignore").strip() if nm_len else ""
                oneway_raw = dbf_rec[ow_off : ow_off + ow_len].decode("ascii", "ignore").strip().lower() if ow_len else ""
                oneway = oneway_raw in ("yes", "1", "true")

                num_parts, num_pts = struct.unpack("<2I", body[36:44])
                parts_end = 44 + num_parts * 4
                parts = list(struct.unpack(f"<{num_parts}I", body[44:parts_end]))
                parts.append(num_pts)

                # Decode polyline points
                pts_raw = struct.unpack(f"<{num_pts * 2}d", body[parts_end : parts_end + num_pts * 16])
                for pi in range(num_parts):
                    s_i, e_i = parts[pi], parts[pi + 1]
                    if e_i - s_i < 2:
                        continue
                    # For very dense small streets, simplify intermediate vertices slightly while keeping endpoints
                    step_idx = 2 if (e_i - s_i > 6 and hw in ("residential", "service", "unclassified", "footway", "path")) else 1
                    idxs = list(range(s_i, e_i, step_idx))
                    if idxs[-1] != e_i - 1:
                        idxs.append(e_i - 1)

                    for k in range(len(idxs) - 1):
                        i1, i2 = idxs[k], idxs[k + 1]
                        lng1, lat1 = pts_raw[i1 * 2], pts_raw[i1 * 2 + 1]
                        lng2, lat2 = pts_raw[i2 * 2], pts_raw[i2 * 2 + 1]
                        if not (MIN_LAT <= lat1 <= MAX_LAT and MIN_LNG <= lng1 <= MAX_LNG):
                            continue
                        u = get_node(lat1, lng1)
                        v = get_node(lat2, lng2)
                        if u == v:
                            continue
                        mlat, mlng = (lat1 + lat2) * 0.5, (lng1 + lng2) * 0.5
                        dist_m = haversine_m(lat1, lng1, lat2, lng2)
                        elev = round((node_coords[u][2] + node_coords[v][2]) * 0.5, 1)
                        cbd_km = round(haversine_m(mlat, mlng, CBD_LAT, CBD_LNG) / 1000.0, 2)
                        edges.append({
                            "u": u,
                            "v": v,
                            "oneway": oneway,
                            "len_m": round(dist_m, 1),
                            "hw": hw,
                            "name": name or hw.replace("_", " ").title(),
                            "elev_m": elev,
                            "dep_m": local_dep(dem_buf, mlat, mlng),
                            "cbd_km": cbd_km,
                            "speed_kmh": SPEED_KMH.get(hw, 20.0),
                            "moto_share": MOTO_SHARE.get(hw, 0.78),
                        })
                        hw_counts[hw] += 1

    out = {"node_count": len(node_coords), "edge_count": len(edges), "nodes": node_coords, "edges": edges}
    OUT_GRAPH.write_text(json.dumps(out, separators=(",", ":")))
    print(f"Wrote {OUT_GRAPH} ({OUT_GRAPH.stat().st_size / 1e6:.2f} MB): {len(node_coords)} nodes, {len(edges)} edges")
    print("Road classes:", dict(hw_counts.most_common()))


if __name__ == "__main__":
    main()
