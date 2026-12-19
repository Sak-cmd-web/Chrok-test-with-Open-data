import asyncio

from fastapi import APIRouter, Request, Response

from app.services.cache import build_cached_response

router = APIRouter(prefix="/traffic", tags=["traffic"])

_TRAFFIC_CACHE_CONTROL = "public, max-age=2, stale-while-revalidate=4"


@router.get("/segments")
async def segments(request: Request, step: int = 0) -> Response:
    st = request.app.state.chrok
    s = max(0, min(4, step))
    tick = st.live_ticks
    cache_key = ("traffic_segments", s)
    entry = st.cache.get(cache_key, version=tick)
    if entry is None:
        raw_json = await asyncio.to_thread(st.engine.get_traffic_segments, s)
        entry = st.cache.set(cache_key, raw_json, 10.0, version=tick)
    return await build_cached_response(request, entry, _TRAFFIC_CACHE_CONTROL)
