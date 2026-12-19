import asyncio
import math
import time

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

router = APIRouter(prefix="/routes", tags=["routes"])


class RouteRequest(BaseModel):
    origin_lat: float
    origin_lng: float
    dest_lat: float
    dest_lng: float
    vehicle: str = "moto"
    step: int = 0


@router.post("/plan")
async def plan(request: Request, payload: RouteRequest) -> Response:
    for name, val, lo, hi in (
        ("origin_lat", payload.origin_lat, -90.0, 90.0),
        ("origin_lng", payload.origin_lng, -180.0, 180.0),
        ("dest_lat", payload.dest_lat, -90.0, 90.0),
        ("dest_lng", payload.dest_lng, -180.0, 180.0),
    ):
        if not math.isfinite(val) or not (lo <= val <= hi):
            raise HTTPException(status_code=422, detail=f"{name} must be a finite number between {lo} and {hi}")
    st = request.app.state.chrok
    s = max(0, min(4, payload.step))
    t0 = time.perf_counter()
    tick = st.live_ticks
    cache_key = (
        "route_plan",
        payload.origin_lat,
        payload.origin_lng,
        payload.dest_lat,
        payload.dest_lng,
        payload.vehicle,
        s,
    )
    entry = st.cache.get(cache_key, version=tick)
    if entry is None:
        raw_json = await asyncio.to_thread(
            st.engine.plan_routes,
            payload.origin_lat,
            payload.origin_lng,
            payload.dest_lat,
            payload.dest_lng,
            payload.vehicle,
            s,
        )
        entry = st.cache.set(cache_key, raw_json, 5.0, version=tick)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return Response(
        content=entry.body,
        media_type="application/json",
        headers={"X-Route-Time-Ms": f"{elapsed_ms:.2f}"},
    )
