import heapq
import math
import re
import sqlite3
import threading
from collections import OrderedDict
from pathlib import Path

# Keep FTS5 safe by extracting alphanumeric + Khmer script tokens only (no operators/quotes/dots)
_TOKEN_RE = re.compile(r"[\w\u1780-\u17FF]+", re.UNICODE)
_GRID_CELL_DEG = 0.005
_NEARBY_BOX_DEG = 0.035
_SEARCH_CACHE_MAX = 512


def _fts_query(raw: str) -> str:
    tokens = _TOKEN_RE.findall(raw.strip())
    if not tokens:
        return ""
    return " AND ".join(f'"{t}"*' for t in tokens[:6])


class PoiSearch:
    """Fast read-only SQLite FTS5 + precomputed in-memory spatial/search engine over Phnom Penh POIs."""

    def __init__(self, sqlite_path: Path):
        uri = f"file:{sqlite_path}?mode=ro"
        self.conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self._db_lock = threading.Lock()
        self._cache_lock = threading.Lock()
        self._search_cache: OrderedDict[tuple[str, str, int], tuple[dict, ...]] = OrderedDict()

        rows = self.conn.execute(
            "SELECT id, name, name_km, category, subcategory, address, lat, lng, elev_m, priority "
            "FROM pois ORDER BY priority DESC, id ASC"
        ).fetchall()
        self.total_count: int = len(rows)

        dicts: list[dict] = []
        by_id: dict[int, dict] = {}
        lats: list[float] = []
        lngs: list[float] = []
        cats: list[str] = []
        inv_prio_sq: list[float] = []
        haystacks: list[str] = []
        cat_indices_mut: dict[str, list[int]] = {}
        cat_dicts_mut: dict[str, list[dict]] = {}
        grid_mut: dict[tuple[int, int], list[int]] = {}
        max_prio = 1.0

        for idx, r in enumerate(rows):
            pid = int(r[0])
            name = r[1]
            name_km = r[2]
            category = r[3]
            subcategory = r[4]
            address = r[5]
            lat = float(r[6])
            lng = float(r[7])
            elev_m = float(r[8])
            priority = float(r[9])
            if priority > max_prio:
                max_prio = priority

            item = {
                "id": pid,
                "name": name,
                "name_km": name_km,
                "category": category,
                "subcategory": subcategory,
                "sub": address or subcategory or category.title(),
                "address": address,
                "lat": lat,
                "lng": lng,
                "elevation_m": elev_m,
                "priority": priority,
            }
            dicts.append(item)
            by_id[pid] = item
            lats.append(lat)
            lngs.append(lng)
            cat_l = category.lower()
            cats.append(cat_l)
            inv_p = 1.0 / (1.0 + 0.1 * priority)
            inv_prio_sq.append(inv_p * inv_p)
            haystacks.append(f"{name}\0{name_km}\0{address}\0{subcategory}".lower())

            cat_indices_mut.setdefault(cat_l, []).append(idx)
            cat_dicts_mut.setdefault(cat_l, []).append(item)

            cell = (int(math.floor(lat / _GRID_CELL_DEG)), int(math.floor(lng / _GRID_CELL_DEG)))
            grid_mut.setdefault(cell, []).append(idx)

        self._dicts = tuple(dicts)
        self._by_id = by_id
        self._lats = tuple(lats)
        self._lngs = tuple(lngs)
        self._cats = tuple(cats)
        self._inv_prio_sq = tuple(inv_prio_sq)
        self._haystacks = tuple(haystacks)
        self._cat_indices = {k: tuple(v) for k, v in cat_indices_mut.items()}
        self._cat_dicts = {k: tuple(v) for k, v in cat_dicts_mut.items()}
        self._grid = {k: tuple(v) for k, v in grid_mut.items()}
        self._min_inv_prio_sq = (1.0 / (1.0 + 0.1 * max_prio)) ** 2

    def close(self) -> None:
        try:
            with self._db_lock:
                self.conn.close()
        except Exception:
            pass

    @staticmethod
    def _to_dict(r: sqlite3.Row) -> dict:
        return {
            "id": int(r["id"]),
            "name": r["name"],
            "name_km": r["name_km"],
            "category": r["category"],
            "subcategory": r["subcategory"],
            "sub": r["address"] or r["subcategory"] or r["category"].title(),
            "address": r["address"],
            "lat": float(r["lat"]),
            "lng": float(r["lng"]),
            "elevation_m": float(r["elev_m"]),
            "priority": float(r["priority"]),
        }

    def search(self, q: str, category: str | None = None, limit: int = 30) -> list[dict]:
        lim = max(1, min(int(limit), 100))
        cat = (category or "").strip().lower()
        raw = (q or "").strip()

        if not raw:
            if cat:
                return list(self._cat_dicts.get(cat, ())[:lim])
            return list(self._dicts[:lim])

        cache_key = (raw, cat, lim)
        with self._cache_lock:
            cached = self._search_cache.get(cache_key)
            if cached is not None:
                self._search_cache.move_to_end(cache_key)
                return list(cached)

        fts = _fts_query(raw)
        results: list[dict] = []
        seen_ids: set[int] = set()
        if fts:
            try:
                with self._db_lock:
                    if cat:
                        id_rows = self.conn.execute(
                            """
                            SELECT p.id FROM pois_fts
                            JOIN pois p ON p.id = pois_fts.rowid
                            WHERE pois_fts MATCH ? AND p.category = ?
                            ORDER BY p.priority DESC, bm25(pois_fts)
                            LIMIT ?
                            """,
                            (fts, cat, lim),
                        ).fetchall()
                    else:
                        id_rows = self.conn.execute(
                            """
                            SELECT p.id FROM pois_fts
                            JOIN pois p ON p.id = pois_fts.rowid
                            WHERE pois_fts MATCH ?
                            ORDER BY p.priority DESC, bm25(pois_fts)
                            LIMIT ?
                            """,
                            (fts, lim),
                        ).fetchall()
                for row in id_rows:
                    pid = int(row[0])
                    item = self._by_id.get(pid)
                    if item is not None:
                        results.append(item)
                        seen_ids.add(pid)
            except sqlite3.OperationalError:
                results = []
                seen_ids.clear()

        if len(results) < lim:
            raw_l = raw.lower()
            haystacks = self._haystacks
            dicts = self._dicts
            if cat:
                for idx in self._cat_indices.get(cat, ()):
                    if raw_l in haystacks[idx]:
                        item = dicts[idx]
                        if item["id"] not in seen_ids:
                            results.append(item)
                            seen_ids.add(item["id"])
                            if len(results) >= lim:
                                break
            else:
                for idx, h in enumerate(haystacks):
                    if raw_l in h:
                        item = dicts[idx]
                        if item["id"] not in seen_ids:
                            results.append(item)
                            seen_ids.add(item["id"])
                            if len(results) >= lim:
                                break

        frozen = tuple(results[:lim])
        with self._cache_lock:
            self._search_cache[cache_key] = frozen
            self._search_cache.move_to_end(cache_key)
            while len(self._search_cache) > _SEARCH_CACHE_MAX:
                self._search_cache.popitem(last=False)
        return list(frozen)

    def nearby(self, lat: float, lng: float, category: str | None = None, limit: int = 25) -> list[dict]:
        if not (math.isfinite(lat) and math.isfinite(lng)):
            return []
        lim = max(1, min(int(limit), 100))
        cat = (category or "").strip().lower()
        d = _NEARBY_BOX_DEG
        cos_lat = math.cos(math.radians(lat))
        kx = 111320.0 * cos_lat
        ky = 111132.0
        lat_lo, lat_hi = lat - d, lat + d
        lng_lo, lng_hi = lng - d, lng + d

        lats = self._lats
        lngs = self._lngs
        inv_prio_sq = self._inv_prio_sq
        dicts = self._dicts
        heap: list[tuple[float, int, float]] = []

        if cat:
            indices = self._cat_indices.get(cat, ())
            if not indices:
                return []
            if len(indices) <= 400:
                for idx in indices:
                    pla = lats[idx]
                    if not (lat_lo <= pla <= lat_hi):
                        continue
                    pln = lngs[idx]
                    if not (lng_lo <= pln <= lng_hi):
                        continue
                    dy = (pla - lat) * ky
                    dx = (pln - lng) * kx
                    d2 = dx * dx + dy * dy
                    score_sq = d2 * inv_prio_sq[idx]
                    if len(heap) < lim:
                        heapq.heappush(heap, (-score_sq, idx, d2))
                    elif score_sq < -heap[0][0]:
                        heapq.heapreplace(heap, (-score_sq, idx, d2))
                heap.sort(key=lambda pair: -pair[0])
                return [{**dicts[idx], "distance_m": round(math.sqrt(d2))} for _, idx, d2 in heap]

        gx0 = int(math.floor(lat / _GRID_CELL_DEG))
        gy0 = int(math.floor(lng / _GRID_CELL_DEG))
        r_cells = int(math.ceil(d / _GRID_CELL_DEG)) + 1
        grid = self._grid
        min_inv_prio_sq = self._min_inv_prio_sq
        cells: list[tuple[float, tuple[int, ...]]] = []

        for gx in range(gx0 - r_cells, gx0 + r_cells + 1):
            c_lat_lo = gx * _GRID_CELL_DEG
            c_lat_hi = c_lat_lo + _GRID_CELL_DEG
            if c_lat_hi < lat_lo or c_lat_lo > lat_hi:
                continue
            min_dlat = 0.0 if c_lat_lo <= lat <= c_lat_hi else (c_lat_lo - lat if lat < c_lat_lo else lat - c_lat_hi)
            dy_min = min_dlat * ky
            dy_min_sq = dy_min * dy_min
            for gy in range(gy0 - r_cells, gy0 + r_cells + 1):
                c_lng_lo = gy * _GRID_CELL_DEG
                c_lng_hi = c_lng_lo + _GRID_CELL_DEG
                if c_lng_hi < lng_lo or c_lng_lo > lng_hi:
                    continue
                pts = grid.get((gx, gy))
                if not pts:
                    continue
                min_dlng = 0.0 if c_lng_lo <= lng <= c_lng_hi else (c_lng_lo - lng if lng < c_lng_lo else lng - c_lng_hi)
                dx_min = min_dlng * kx
                cells.append(((dy_min_sq + dx_min * dx_min) * min_inv_prio_sq, pts))

        cells.sort(key=lambda pair: pair[0])
        cats = self._cats
        for min_possible_score_sq, pts in cells:
            if len(heap) >= lim and min_possible_score_sq >= -heap[0][0]:
                break
            for idx in pts:
                if cat and cats[idx] != cat:
                    continue
                pla = lats[idx]
                if not (lat_lo <= pla <= lat_hi):
                    continue
                pln = lngs[idx]
                if not (lng_lo <= pln <= lng_hi):
                    continue
                dy = (pla - lat) * ky
                dx = (pln - lng) * kx
                d2 = dx * dx + dy * dy
                score_sq = d2 * inv_prio_sq[idx]
                if len(heap) < lim:
                    heapq.heappush(heap, (-score_sq, idx, d2))
                elif score_sq < -heap[0][0]:
                    heapq.heapreplace(heap, (-score_sq, idx, d2))

        heap.sort(key=lambda pair: -pair[0])
        return [{**dicts[idx], "distance_m": round(math.sqrt(d2))} for _, idx, d2 in heap]
