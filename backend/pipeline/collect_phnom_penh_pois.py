"""Collect all Phnom Penh POIs (restaurants, cafes, stores, malls, markets, pharmacies,
hospitals, banks, fuel stations, schools, offices, landmarks, and named buildings).

Sources merged and deduplicated (by normalized name + ~40m spatial grid):
  1. Official HOTOSM Cambodia S3 GeoJSON archives (POIs, Health, Education, Financial)
  2. datasets/osm/cambodia_buildings_osm_shp.zip (named building polygons & points)
  3. datasets/odc/schools_flood_prone_2013.geojson (UTM Zone 48N -> WGS84)
  4. backend/models/phnom_penh_data.json (core curated landmarks & shelters)

Outputs:
  1. datasets/parquet/phnom_penh_pois.parquet (ML/analytics dataset, gitignored)
  2. backend/models/phnom_penh_pois.sqlite    (FTS5 SQLite DB, <5ms search)
"""

import json
import math
import re
import sqlite3
import struct
import urllib.request
import zipfile
from collections import Counter
from pathlib import Path

import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[2]
OSM_DIR = ROOT / "datasets" / "osm"
BUILDINGS_ZIP = OSM_DIR / "cambodia_buildings_osm_shp.zip"
SCHOOLS_GEOJSON = ROOT / "datasets" / "odc" / "schools_flood_prone_2013.geojson"
PP_DATA_JSON = ROOT / "backend" / "models" / "phnom_penh_data.json"
DEM_PATH = ROOT / "datasets" / "dem" / "N11E104.hgt"
PARQUET_OUT = ROOT / "datasets" / "parquet" / "phnom_penh_pois.parquet"
SQLITE_OUT = ROOT / "backend" / "models" / "phnom_penh_pois.sqlite"

MIN_LAT, MAX_LAT = 11.445, 11.675
MIN_LNG, MAX_LNG = 104.805, 104.995
GRID = 3601

_KHMER_REGISTER_BEFORE_COENG = re.compile(r"([\u17c9\u17ca])(\u17d2[\u1780-\u17a2])")
_KHMER_DANGLING_COENG = re.compile(r"\u17d2(?![\u1780-\u17a2])")


def clean_khmer_text(s: str) -> str:
    """Normalize whitespace, strip stray ZWSP at boundaries/spaces, and fix Khmer coeng ordering."""
    text = " ".join(str(s or "").split())
    text = re.sub(r"\s*\u200b+\s*(?=\s|$)", " ", text)
    text = re.sub(r"(?:^|\s)\u200b+", lambda m: " " if m.group(0)[0].isspace() else "", text)
    text = re.sub(r"\u200b{2,}", "\u200b", text)
    text = text.strip(" \u200b")
    text = _KHMER_REGISTER_BEFORE_COENG.sub(r"\2\1", text)
    text = _KHMER_DANGLING_COENG.sub("", text)
    return " ".join(text.split())

HOTOSM_ARCHIVES = [
    (
        "hotosm_khm_points_of_interest_osm_geojson.zip",
        "https://production-raw-data-api.s3.amazonaws.com/ISO3/KHM/points_of_interest/hotosm_khm_points_of_interest_osm_geojson.zip",
        1.8,
    ),
    (
        "hotosm_khm_health_facilities_osm_geojson.zip",
        "https://production-raw-data-api.s3.amazonaws.com/ISO3/KHM/health_facilities/hotosm_khm_health_facilities_osm_geojson.zip",
        2.1,
    ),
    (
        "hotosm_khm_education_facilities_osm_geojson.zip",
        "https://production-raw-data-api.s3.amazonaws.com/ISO3/KHM/education_facilities/hotosm_khm_education_facilities_osm_geojson.zip",
        1.7,
    ),
    (
        "hotosm_khm_financial_services_osm_geojson.zip",
        "https://production-raw-data-api.s3.amazonaws.com/ISO3/KHM/financial_services/hotosm_khm_financial_services_osm_geojson.zip",
        1.7,
    ),
]


def sample_hgt(buf: bytes, lat: float, lng: float) -> float:
    if not (11.0 <= lat <= 12.0 and 104.0 <= lng <= 105.0):
        return 10.0
    row = round((12.0 - lat) * (GRID - 1))
    col = round((lng - 104.0) * (GRID - 1))
    idx = (row * GRID + col) * 2
    val = struct.unpack(">h", buf[idx : idx + 2])[0]
    return 10.0 if val == -32768 else round(float(val), 1)


def utm48n_to_wgs84(easting: float, northing: float) -> tuple[float, float]:
    """Convert EPSG:32648 (WGS84 / UTM zone 48N) to (lat, lng)."""
    a = 6378137.0
    f = 1.0 / 298.257223563
    e2 = f * (2.0 - f)
    ep2 = e2 / (1.0 - e2)
    k0 = 0.9996
    x = easting - 500000.0
    y = northing
    m = y / k0
    mu = m / (a * (1.0 - e2 / 4.0 - 3.0 * e2**2 / 64.0 - 5.0 * e2**3 / 256.0))
    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))
    phi1 = (
        mu
        + (3.0 * e1 / 2.0 - 27.0 * e1**3 / 32.0) * math.sin(2.0 * mu)
        + (21.0 * e1**2 / 16.0 - 55.0 * e1**4 / 32.0) * math.sin(4.0 * mu)
        + (151.0 * e1**3 / 96.0) * math.sin(6.0 * mu)
    )
    sin_p, cos_p, tan_p = math.sin(phi1), math.cos(phi1), math.tan(phi1)
    n1 = a / math.sqrt(1.0 - e2 * sin_p**2)
    t1 = tan_p**2
    c1 = ep2 * cos_p**2
    r1 = a * (1.0 - e2) / ((1.0 - e2 * sin_p**2) ** 1.5)
    d = x / (n1 * k0)
    lat = phi1 - (n1 * tan_p / r1) * (
        d**2 / 2.0
        - (5.0 + 3.0 * t1 + 10.0 * c1 - 4.0 * c1**2 - 9.0 * ep2) * d**4 / 24.0
        + (61.0 + 90.0 * t1 + 298.0 * c1 + 45.0 * t1**2 - 252.0 * ep2 - 3.0 * c1**2) * d**6 / 720.0
    )
    lng_rad = (
        d
        - (1.0 + 2.0 * t1 + c1) * d**3 / 6.0
        + (5.0 - 2.0 * c1 + 28.0 * t1 - 3.0 * c1**2 + 8.0 * ep2 + 24.0 * t1**2) * d**5 / 120.0
    ) / cos_p
    lng0 = math.radians(105.0)
    return round(math.degrees(lat), 5), round(math.degrees(lng0 + lng_rad), 5)


def map_osm_category(tags: dict, default_prio: float = 1.6) -> tuple[str, str, float]:
    amenity = str(tags.get("amenity") or "").lower()
    shop = str(tags.get("shop") or "").lower()
    tourism = str(tags.get("tourism") or "").lower()
    office = str(tags.get("office") or "").lower()
    leisure = str(tags.get("leisure") or "").lower()
    building = str(tags.get("building") or "").lower()
    healthcare = str(tags.get("healthcare") or tags.get("health") or "").lower()

    if amenity in ("restaurant", "food_court"):
        return "restaurant", str(tags.get("cuisine") or amenity), max(default_prio, 2.2)
    if amenity in ("cafe", "bakery"):
        return "cafe", str(tags.get("cuisine") or amenity), max(default_prio, 2.2)
    if amenity in ("fast_food", "bar", "pub"):
        return "restaurant", amenity, max(default_prio, 2.0)
    if amenity == "pharmacy" or "pharmacy" in healthcare:
        return "pharmacy", "pharmacy", max(default_prio, 1.9)
    if amenity in ("hospital", "clinic", "doctors") or healthcare:
        return "hospital", amenity or healthcare or "clinic", max(default_prio, 2.3)
    if amenity in ("bank", "atm", "bureau_de_change"):
        return "bank", amenity, max(default_prio, 1.8)
    if amenity == "fuel":
        return "fuel", "petrol", max(default_prio, 2.1)
    if amenity == "marketplace":
        return "market", "market", max(default_prio, 2.5)
    if amenity in ("school", "university", "college", "kindergarten"):
        return "school", amenity, max(default_prio, 1.8)
    if shop in ("mall", "department_store", "supermarket"):
        return ("mall" if shop == "mall" else "store"), shop, max(default_prio, 2.4)
    if shop:
        return "store", shop, max(default_prio, 1.9)
    if tourism in ("hotel", "guest_house", "hostel"):
        return "hotel", tourism, max(default_prio, 1.7)
    if tourism in ("museum", "attraction", "viewpoint"):
        return "landmark", tourism, max(default_prio, 2.6)
    if leisure == "mall":
        return "mall", "mall", max(default_prio, 2.4)
    if leisure:
        return "landmark", leisure, max(default_prio, 1.6)
    if office:
        return "office", office, max(default_prio, 1.5)
    if building:
        return "building", building if building != "yes" else "building", 1.35
    return "landmark", amenity or "place", 1.4


def extract_centroid(geom: dict) -> tuple[float, float] | None:
    if not geom:
        return None
    gtype = geom.get("type")
    coords = geom.get("coordinates")
    if not coords:
        return None
    if gtype == "Point":
        return float(coords[1]), float(coords[0])
    if gtype == "Polygon" and coords[0]:
        ring = coords[0]
        lngs = [pt[0] for pt in ring]
        lats = [pt[1] for pt in ring]
        return (min(lats) + max(lats)) * 0.5, (min(lngs) + max(lngs)) * 0.5
    if gtype == "MultiPolygon" and coords[0] and coords[0][0]:
        ring = coords[0][0]
        lngs = [pt[0] for pt in ring]
        lats = [pt[1] for pt in ring]
        return (min(lats) + max(lats)) * 0.5, (min(lngs) + max(lngs)) * 0.5
    return None


def download_and_extract_hotosm() -> list[dict]:
    OSM_DIR.mkdir(parents=True, exist_ok=True)
    out = []
    for filename, url, base_prio in HOTOSM_ARCHIVES:
        dest = OSM_DIR / filename
        if not dest.exists() or dest.stat().st_size < 1000:
            print(f"Downloading {filename} ...")
            req = urllib.request.Request(url, headers={"User-Agent": "ChrokFloodRouting/2.0"})
            with urllib.request.urlopen(req, timeout=90) as resp:
                dest.write_bytes(resp.read())
            print(f"  Saved {dest.name} ({dest.stat().st_size / 1e6:.2f} MB)")
        else:
            print(f"Using cached {dest.name} ({dest.stat().st_size / 1e6:.2f} MB)")

        added_archive = 0
        with zipfile.ZipFile(dest) as zf:
            for member in zf.namelist():
                if not member.lower().endswith(".geojson"):
                    continue
                gj = json.loads(zf.read(member).decode("utf-8", "replace"))
                for feat in gj.get("features", []):
                    pt = extract_centroid(feat.get("geometry") or {})
                    if not pt:
                        continue
                    lat, lng = pt
                    if not (MIN_LAT <= lat <= MAX_LAT and MIN_LNG <= lng <= MAX_LNG):
                        continue
                    props = feat.get("properties") or {}
                    name_en = str(props.get("name:en") or props.get("name_en") or props.get("int_name") or "").strip()
                    name_raw = str(props.get("name") or "").strip()
                    name_km = str(props.get("name:km") or props.get("name_km") or "").strip()
                    primary_name = name_en or name_raw or name_km
                    if not primary_name:
                        continue
                    if not name_km and name_raw and name_raw != primary_name:
                        name_km = name_raw

                    cat, subcat, prio = map_osm_category(props, base_prio)
                    addr_parts = [
                        props.get("addr:housenumber") or props.get("addr_housenumber"),
                        props.get("addr:street") or props.get("addr_street"),
                        props.get("addr:subdistrict") or props.get("addr:commune") or props.get("addr_subdistrict"),
                        props.get("addr:district") or props.get("addr:city") or props.get("addr_city"),
                    ]
                    address = ", ".join(str(p).strip() for p in addr_parts if p and str(p).strip())
                    if not address:
                        address = str(props.get("addr:full") or props.get("addr_full") or "").strip()
                    out.append({
                        "name": primary_name,
                        "name_km": name_km,
                        "category": cat,
                        "subcategory": subcat,
                        "address": address,
                        "lat": lat,
                        "lng": lng,
                        "priority": prio,
                    })
                    added_archive += 1
        print(f"  Extracted {added_archive:,} Phnom Penh POIs from {filename}")
    return out


def extract_buildings_from_zip() -> list[dict]:
    out = []
    if not BUILDINGS_ZIP.exists():
        return out
    with zipfile.ZipFile(BUILDINGS_ZIP) as zf:
        for prefix in ("buildings_points", "buildings_polygons"):
            shp_name, dbf_name = f"{prefix}.shp", f"{prefix}.dbf"
            if shp_name not in zf.namelist() or dbf_name not in zf.namelist():
                continue
            with zf.open(shp_name) as shp, zf.open(dbf_name) as dbf:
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
                fmap = {n: (o, l) for n, o, l in fields}

                def read_field(rec: bytes, key: str) -> str:
                    if key not in fmap:
                        return ""
                    o, l = fmap[key]
                    return rec[o : o + l].decode("utf-8", "ignore").strip()

                shp.read(100)
                for _ in range(num_records):
                    rec_hdr = shp.read(8)
                    dbf_rec = dbf.read(rec_len)
                    if len(rec_hdr) < 8 or len(dbf_rec) < rec_len:
                        break
                    content_words = struct.unpack(">I", rec_hdr[4:8])[0]
                    body = shp.read(content_words * 2)
                    if len(body) < 20:
                        continue
                    stype = struct.unpack("<I", body[0:4])[0]
                    if stype == 1:
                        lng, lat = struct.unpack("<2d", body[4:20])
                    elif stype in (5, 15, 25):
                        if len(body) < 44:
                            continue
                        xmin, ymin, xmax, ymax = struct.unpack("<4d", body[4:36])
                        lng = (xmin + xmax) * 0.5
                        lat = (ymin + ymax) * 0.5
                    else:
                        continue

                    if not (MIN_LAT <= lat <= MAX_LAT and MIN_LNG <= lng <= MAX_LNG):
                        continue

                    name_en = read_field(dbf_rec, "name_en")
                    name_raw = read_field(dbf_rec, "name")
                    name_km = read_field(dbf_rec, "name_km")
                    name_lat = read_field(dbf_rec, "name_latin")
                    primary_name = name_en or name_raw or name_lat or name_km
                    if not primary_name:
                        continue

                    btype = read_field(dbf_rec, "building") or read_field(dbf_rec, "office") or "building"
                    addr = ", ".join(p for p in [read_field(dbf_rec, "addr_full"), read_field(dbf_rec, "addr_stree"), read_field(dbf_rec, "adm2_name")] if p)
                    out.append({
                        "name": primary_name,
                        "name_km": name_km or (name_raw if name_raw != primary_name else ""),
                        "category": "office" if read_field(dbf_rec, "office") else "building",
                        "subcategory": btype if btype != "yes" else "building",
                        "address": addr,
                        "lat": round(lat, 5),
                        "lng": round(lng, 5),
                        "priority": 1.35,
                    })
    print(f"Extracted {len(out):,} named buildings from {BUILDINGS_ZIP.name}")
    return out


def extract_schools_geojson() -> list[dict]:
    out = []
    if not SCHOOLS_GEOJSON.exists():
        return out
    data = json.loads(SCHOOLS_GEOJSON.read_text())
    for feat in data.get("features", []):
        geom = feat.get("geometry") or {}
        coords = geom.get("coordinates")
        if geom.get("type") != "Point" or not coords or len(coords) < 2:
            continue
        lat, lng = utm48n_to_wgs84(float(coords[0]), float(coords[1]))
        if not (MIN_LAT <= lat <= MAX_LAT and MIN_LNG <= lng <= MAX_LNG):
            continue
        props = feat.get("properties") or {}
        name = (props.get("SCHOOL_NAM") or props.get("SCHNAME") or "").strip()
        if not name:
            continue
        district = (props.get("DISTRICT") or "").strip()
        commune = (props.get("COMMUNE") or "").strip()
        addr = ", ".join(p for p in [commune, district] if p)
        out.append({
            "name": name,
            "name_km": "",
            "category": "school",
            "subcategory": (props.get("SCHOOL_TYP") or "school").strip().lower(),
            "address": addr,
            "lat": lat,
            "lng": lng,
            "priority": 1.5,
        })
    print(f"Extracted {len(out):,} schools inside Phnom Penh bbox from ODC")
    return out


def main() -> None:
    dem_buf = DEM_PATH.read_bytes()
    seen: dict[tuple[str, int, int], dict] = {}

    def add_poi(rec: dict) -> None:
        name = clean_khmer_text(rec.get("name", ""))
        if len(name) < 2:
            return
        lat = float(rec["lat"])
        lng = float(rec["lng"])
        if not (MIN_LAT <= lat <= MAX_LAT and MIN_LNG <= lng <= MAX_LNG):
            return
        key = (name.lower(), round(lat * 2500), round(lng * 2500))
        existing = seen.get(key)
        if existing is None or float(rec.get("priority", 1.0)) > float(existing.get("priority", 1.0)):
            rec["name"] = name
            rec["name_km"] = clean_khmer_text(rec.get("name_km", ""))
            rec["category"] = str(rec.get("category") or "building")
            rec["subcategory"] = str(rec.get("subcategory") or rec["category"])
            rec["address"] = clean_khmer_text(rec.get("address") or "")
            rec["lat"] = round(lat, 5)
            rec["lng"] = round(lng, 5)
            rec["elev_m"] = sample_hgt(dem_buf, lat, lng)
            rec["priority"] = round(float(rec.get("priority", 1.0)), 2)
            seen[key] = rec

    # 1. Core curated landmarks & shelters (highest priority)
    if PP_DATA_JSON.exists():
        pp = json.loads(PP_DATA_JSON.read_text())
        for p in pp.get("places", []):
            if p.get("name", "").lower() == "toul kork":
                continue
            add_poi({
                "name": p["name"],
                "name_km": p.get("name_km", ""),
                "category": "landmark",
                "subcategory": "landmark",
                "address": p.get("sub") or "Phnom Penh",
                "lat": p["p"][0] if "p" in p else p["lat"],
                "lng": p["p"][1] if "p" in p else p["lng"],
                "priority": 5.0,
            })
        for s in pp.get("shelters", []):
            ty = s.get("ty", "M")
            cat = "fuel" if ty == "P" else ("market" if ty == "K" else "mall")
            add_poi({
                "name": s["name"],
                "name_km": s.get("name_km", ""),
                "category": cat,
                "subcategory": cat,
                "address": s.get("sub") or "Phnom Penh",
                "lat": s["p"][0] if "p" in s else s["lat"],
                "lng": s["p"][1] if "p" in s else s["lng"],
                "priority": 4.5,
            })

    # 2. Official HOTOSM Cambodia S3 POI archives
    for poi in download_and_extract_hotosm():
        add_poi(poi)

    # 3. Local OSM buildings shapefile
    for b in extract_buildings_from_zip():
        add_poi(b)

    # 4. ODC Phnom Penh schools
    for sc in extract_schools_geojson():
        add_poi(sc)

    records = sorted(seen.values(), key=lambda r: (-r["priority"], r["name"]))
    for idx, r in enumerate(records, start=1):
        r["id"] = idx

    cat_counts = Counter(r["category"] for r in records)
    print(f"Total merged unique Phnom Penh POIs: {len(records):,}")
    print("Categories:", dict(cat_counts.most_common()))

    # Write Parquet (gitignored)
    PARQUET_OUT.parent.mkdir(parents=True, exist_ok=True)
    df = pd.DataFrame(records, columns=["id", "name", "name_km", "category", "subcategory", "address", "lat", "lng", "elev_m", "priority"])
    pq.write_table(pa.Table.from_pandas(df, preserve_index=False), PARQUET_OUT, compression="zstd")
    print(f"Wrote {PARQUET_OUT} ({PARQUET_OUT.stat().st_size / 1e6:.2f} MB)")

    # Write SQLite FTS5 DB
    if SQLITE_OUT.exists():
        SQLITE_OUT.unlink()
    SQLITE_OUT.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(SQLITE_OUT)
    cur = conn.cursor()
    cur.execute(
        """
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
        """
    )
    cur.execute("CREATE INDEX idx_pois_cat_prio ON pois(category, priority DESC)")
    cur.execute(
        """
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
        """
    )
    cur.executemany(
        "INSERT INTO pois (id, name, name_km, category, subcategory, address, lat, lng, elev_m, priority) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [(r["id"], r["name"], r["name_km"], r["category"], r["subcategory"], r["address"], r["lat"], r["lng"], r["elev_m"], r["priority"]) for r in records],
    )
    cur.execute("INSERT INTO pois_fts(pois_fts) VALUES('rebuild')")
    conn.commit()
    cur.execute("VACUUM")
    cur.execute("ANALYZE")
    conn.close()
    print(f"Wrote {SQLITE_OUT} ({SQLITE_OUT.stat().st_size / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()
