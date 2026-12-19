import asyncio
import json
import math

from fastapi import APIRouter, HTTPException, Request, Response

from app.services.cache import build_cached_response, make_cached_payload

router = APIRouter(prefix="/places", tags=["places"])

_PLACES_STATIC_CACHE_CONTROL = "public, max-age=3600"
_PLACES_QUERY_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=120"


@router.get("/all")
async def all_places(request: Request) -> Response:
    st = request.app.state.chrok
    entry = getattr(st, "seed_places_entry", None)
    if entry is None:
        raw_json = await asyncio.to_thread(st.engine.get_seed_places)
        entry = make_cached_payload(raw_json, math.inf)
        st.seed_places_entry = entry
    return await build_cached_response(request, entry, _PLACES_STATIC_CACHE_CONTROL)


@router.get("/search")
async def search_places(
    request: Request,
    q: str = "",
    category: str | None = None,
    limit: int = 30,
) -> Response:
    st = request.app.state.chrok
    lim = max(1, min(int(limit), 100))
    cat = (category or "").strip().lower()
    raw = q.strip()
    cache_key = ("places_search", raw.lower(), cat, lim)
    entry = st.cache.get(cache_key)
    if entry is None:
        items = await asyncio.to_thread(st.pois.search, raw, category=cat or None, limit=lim)
        body = json.dumps(items, ensure_ascii=False, separators=(",", ":"))
        entry = st.cache.set(cache_key, body, 120.0)
    return await build_cached_response(request, entry, _PLACES_QUERY_CACHE_CONTROL)


@router.get("/nearby")
async def nearby_places(
    request: Request,
    lat: float = 11.5564,
    lng: float = 104.9282,
    category: str | None = None,
    limit: int = 25,
) -> Response:
    if not math.isfinite(lat) or not (-90.0 <= lat <= 90.0):
        raise HTTPException(status_code=422, detail="lat must be a finite number between -90.0 and 90.0")
    if not math.isfinite(lng) or not (-180.0 <= lng <= 180.0):
        raise HTTPException(status_code=422, detail="lng must be a finite number between -180.0 and 180.0")
    st = request.app.state.chrok
    lim = max(1, min(int(limit), 100))
    cat = (category or "").strip().lower()
    cache_key = ("places_nearby", lat, lng, cat, lim)
    entry = st.cache.get(cache_key)
    if entry is None:
        items = await asyncio.to_thread(st.pois.nearby, lat, lng, category=cat or None, limit=lim)
        body = json.dumps(items, ensure_ascii=False, separators=(",", ":"))
        entry = st.cache.set(cache_key, body, 120.0)
    return await build_cached_response(request, entry, _PLACES_QUERY_CACHE_CONTROL)
