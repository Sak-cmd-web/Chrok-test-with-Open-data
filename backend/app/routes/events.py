import asyncio
import json
import math
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from app.routes.auth import verify_bearer_token

router = APIRouter(prefix="/events", tags=["events"])

_MAX_PAYLOAD_BYTES = 8192
_MAX_FIELD_LEN = 128


class TrackEventRequest(BaseModel):
    session_id: str
    action: str
    lat: float | None = None
    lng: float | None = None
    payload: dict[str, Any] = Field(default_factory=dict)


def _redact_event(item: dict[str, Any]) -> dict[str, Any]:
    sid = str(item.get("session_id") or "")
    redacted_sid = f"{sid[:4]}***" if len(sid) > 4 else "***"
    lat = item.get("lat")
    lng = item.get("lng")
    return {
        "session_id": redacted_sid,
        "action": str(item.get("action") or ""),
        "lat": round(float(lat), 2) if isinstance(lat, (int, float)) and math.isfinite(lat) else None,
        "lng": round(float(lng), 2) if isinstance(lng, (int, float)) and math.isfinite(lng) else None,
        "payload": item.get("payload") if isinstance(item.get("payload"), dict) else {},
        "ts": str(item.get("ts") or ""),
    }


@router.post("/track")
async def track(request: Request, req: TrackEventRequest) -> dict:
    st = request.app.state.chrok
    action = req.action.strip()[:_MAX_FIELD_LEN]
    session_id = req.session_id.strip()[:_MAX_FIELD_LEN]
    if not action or not session_id:
        raise HTTPException(status_code=422, detail="session_id and action are required")

    if req.lat is not None and (not math.isfinite(req.lat) or not (-90.0 <= req.lat <= 90.0)):
        raise HTTPException(status_code=422, detail="lat must be a finite number between -90 and 90")
    if req.lng is not None and (not math.isfinite(req.lng) or not (-180.0 <= req.lng <= 180.0)):
        raise HTTPException(status_code=422, detail="lng must be a finite number between -180 and 180")

    try:
        payload_str = json.dumps(req.payload, allow_nan=False)
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="payload must be valid JSON with finite numbers")
    if len(payload_str.encode("utf-8")) > _MAX_PAYLOAD_BYTES:
        raise HTTPException(status_code=413, detail="payload exceeds maximum allowed size")

    async def _store_postgres() -> bool:
        if st.db is None:
            return False
        try:
            await st.db.execute(
                "INSERT INTO user_events (session_id, action, lat, lng, payload) VALUES ($1, $2, $3, $4, $5)",
                session_id,
                action,
                req.lat,
                req.lng,
                payload_str,
            )
            return True
        except Exception:
            return False

    async def _store_redis() -> bool:
        if st.redis is None:
            return False
        try:
            entry = json.dumps({
                "session_id": session_id,
                "action": action,
                "lat": req.lat,
                "lng": req.lng,
                "payload": req.payload,
            }, allow_nan=False)
            async with st.redis.pipeline(transaction=False) as pipe:
                pipe.lpush("chrok:events:recent", entry)
                pipe.ltrim("chrok:events:recent", 0, 49)
                await pipe.execute()
            return True
        except Exception:
            return False

    stored_postgres, stored_redis = await asyncio.gather(_store_postgres(), _store_redis())

    return {"ok": True, "stored_postgres": stored_postgres, "stored_redis": stored_redis}


@router.get("/recent")
async def recent(request: Request, response: Response) -> list[dict]:
    if verify_bearer_token(request) is None:
        raise HTTPException(status_code=401, detail="authentication_required")
    response.headers["Cache-Control"] = "no-store"

    st = request.app.state.chrok
    if st.redis is not None:
        try:
            items = await st.redis.lrange("chrok:events:recent", 0, 29)
            if items:
                out = []
                for raw in items:
                    try:
                        out.append(_redact_event(json.loads(raw)))
                    except Exception:
                        pass
                if out:
                    return out
        except Exception:
            pass

    if st.db is not None:
        try:
            rows = await st.db.fetch(
                "SELECT session_id, action, lat, lng, payload, occurred_at::text AS ts "
                "FROM user_events ORDER BY id DESC LIMIT 30"
            )
            out = []
            for r in rows:
                try:
                    p = json.loads(r["payload"] or "{}")
                except Exception:
                    p = {}
                out.append(_redact_event({
                    "session_id": r["session_id"] or "",
                    "action": r["action"] or "",
                    "lat": r["lat"],
                    "lng": r["lng"],
                    "payload": p,
                    "ts": r["ts"] or "",
                }))
            return out
        except Exception:
            pass

    return []
