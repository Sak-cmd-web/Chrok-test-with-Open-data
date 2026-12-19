"""Compute Phnom Penh district elevation ("hill vs. bottom") from SRTM 30m DEM (N11E104.hgt)."""

import json
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEM_PATH = ROOT / "datasets" / "dem" / "N11E104.hgt"
DISTRICTS_PATH = ROOT / "datasets" / "odc" / "phnom_penh_districts_2012.geojson"
OUT_PATH = ROOT / "datasets" / "processed" / "phnom_penh_district_elevation.json"

GRID = 3601  # SRTM 1-arcsecond (11°N..12°N, 104°E..105°E)


def sample_hgt(buf: bytes, lat: float, lng: float) -> int | None:
    if not (11.0 <= lat <= 12.0 and 104.0 <= lng <= 105.0):
        return None
    row = round((12.0 - lat) * (GRID - 1))
    col = round((lng - 104.0) * (GRID - 1))
    idx = (row * GRID + col) * 2
    val = struct.unpack(">h", buf[idx : idx + 2])[0]
    return None if val == -32768 else val


def point_in_ring(lng: float, lat: float, ring: list[list[float]]) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > lat) != (yj > lat)) and (lng < (xj - xi) * (lat - yi) / (yj - yi + 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def point_in_geom(lng: float, lat: float, geom: dict) -> bool:
    polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
    for poly in polys:
        if point_in_ring(lng, lat, poly[0]):
            return True
    return False


def main() -> None:
    buf = DEM_PATH.read_bytes()
    districts = json.loads(DISTRICTS_PATH.read_text())["features"]
    results = []

    for feat in districts:
        props = feat["properties"]
        geom = feat["geometry"]
        polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
        pts = [pt for poly in polys for pt in poly[0]]
        min_lng = min(p[0] for p in pts)
        max_lng = max(p[0] for p in pts)
        min_lat = min(p[1] for p in pts)
        max_lat = max(p[1] for p in pts)

        elevs: list[int] = []
        step = 0.005  # ~550m sample grid per district for fast ingestion
        lat = min_lat
        while lat <= max_lat:
            lng = min_lng
            while lng <= max_lng:
                if point_in_geom(lng, lat, geom):
                    e = sample_hgt(buf, lat, lng)
                    if e is not None:
                        elevs.append(e)
                lng += step
            lat += step

        if elevs:
            low_pct = round(100.0 * sum(1 for e in elevs if e <= 10) / len(elevs), 1)
            results.append(
                {
                    "district": props.get("name"),
                    "samples": len(elevs),
                    "min_m": min(elevs),
                    "mean_m": round(sum(elevs) / len(elevs), 2),
                    "max_m": max(elevs),
                    "low_basin_pct_le_10m": low_pct,
                }
            )

    results.sort(key=lambda r: r["mean_m"])
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(results, indent=2))
    print(f"Wrote {OUT_PATH}:")
    for r in results:
        print(f"  {r['district']:20s} mean={r['mean_m']:5.2f}m  min={r['min_m']:2d}m  max={r['max_m']:2d}m  low(<=10m)={r['low_basin_pct_le_10m']}%")


if __name__ == "__main__":
    main()
