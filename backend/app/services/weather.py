import asyncio
import json
import time
from datetime import datetime, timedelta, timezone

from app.services.cache import make_cached_payload

ICT = timezone(timedelta(hours=7))
_RAIN_CACHE_TTL_SECONDS = 20.0


def phnom_penh_time() -> tuple[float, int, bool]:
    now = datetime.now(ICT)
    hour = now.hour + now.minute / 60.0 + now.second / 3600.0
    is_weekend = now.weekday() >= 5
    return hour, now.month, is_weekend


def fallback_nowcast(hourly_mean_mm_hr: dict[str, float]) -> dict:
    hour_f, _, _ = phnom_penh_time()
    clim = float(hourly_mean_mm_hr.get(str(int(hour_f) % 24), 0.2))
    return {
        "mm_per_hr": clim,
        "steps_mm_per_hr": [clim, clim, clim, clim, clim],
        "model_next_hour_mm_hr": clim,
        "source": "chirps-2020-2024-opendata-fallback",
        "wind_speed_kmh": 9.0,
        "wind_direction_deg": 210.0,
        "cloud_cover_pct": 45.0,
        "temp_c": 29.0,
        "humidity_pct": 75.0,
        "weather_code": 2,
        "observed_at": datetime.now(ICT).strftime("%Y-%m-%dT%H:%M"),
    }


async def refresh_rain_nowcast(app_state) -> dict:
    cfg = app_state.cfg
    url = (
        f"https://api.open-meteo.com/v1/forecast?latitude={cfg.phnom_penh_lat}&longitude={cfg.phnom_penh_lng}"
        "&current=precipitation,rain,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,temperature_2m,relative_humidity_2m"
        "&minutely_15=precipitation"
        "&hourly=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,cloud_cover,rain"
        "&forecast_days=2&timezone=Asia%2FBangkok"
    )
    prev_cached = app_state.rain_nowcast
    nowcast = None

    try:
        resp = await app_state.http.get(url, timeout=8.0)
        if resp.status_code == 200:
            data = resp.json()
            hour_f, month, _ = phnom_penh_time()
            hour_idx = min(23, int(hour_f))

            current = data.get("current") or {}
            raw_m15 = (data.get("minutely_15") or {}).get("precipitation") or []
            slot_idx = max(0, min(max(0, len(raw_m15) - 4), int(hour_f * 4)))
            om_steps = [round(float(v or 0.0) * 4.0, 2) for v in raw_m15[slot_idx : slot_idx + 4]]
            while len(om_steps) < 4:
                om_steps.append(om_steps[-1] if om_steps else 0.0)

            cur_precip_mm_hr = round(
                max(
                    float(current.get("precipitation") or 0.0),
                    float(current.get("rain") or 0.0),
                ) * 4.0,
                2,
            )
            now_mm_hr = max(cur_precip_mm_hr, om_steps[0])

            hourly = data.get("hourly") or {}

            def get_h(key: str, i: int, default: float) -> float:
                arr = hourly.get(key) or []
                if 0 <= i < len(arr) and arr[i] is not None:
                    return float(arr[i])
                return default

            r0 = max(now_mm_hr, get_h("rain", hour_idx, om_steps[0]))
            r1 = get_h("rain", max(0, hour_idx - 1), 0.0)
            r2 = get_h("rain", max(0, hour_idx - 2), 0.0)
            r3 = get_h("rain", max(0, hour_idx - 3), 0.0)
            r4 = get_h("rain", max(0, hour_idx - 4), 0.0)
            r5 = get_h("rain", max(0, hour_idx - 5), 0.0)

            rh = float(current.get("relative_humidity_2m") or get_h("relative_humidity_2m", hour_idx, 75.0))
            temp = float(current.get("temperature_2m") or get_h("temperature_2m", hour_idx, 29.0))
            wind = float(current.get("wind_speed_10m") or get_h("wind_speed_10m", hour_idx, 10.0))
            wind_dir = float(current.get("wind_direction_10m") or get_h("wind_direction_10m", hour_idx, 210.0))
            cloud_pct = float(current.get("cloud_cover") or get_h("cloud_cover", hour_idx, 45.0))
            weather_code = int(current.get("weather_code") or 0)
            observed_at = str(current.get("time") or datetime.now(ICT).strftime("%Y-%m-%dT%H:%M"))

            mlp_preds = await asyncio.to_thread(
                app_state.engine.predict_rain_mlp,
                r0, r1, r2, r0 + r1 + r2, r0 + r1 + r2 + r3 + r4 + r5, rh, temp, wind, hour_f, month,
            )

            last_obs = getattr(app_state, "last_rain_observed_at", None)
            if observed_at != last_obs:
                err = max(-5.0, min(5.0, now_mm_hr - mlp_preds[0]))
                bias = round(app_state.online_rain_bias * 0.85 + err * 0.15, 3)
                app_state.online_rain_bias = bias
                app_state.last_rain_observed_at = observed_at
            else:
                bias = app_state.online_rain_bias

            adj = lambda v: round(max(0.0, v + bias), 2)
            steps = [
                now_mm_hr,
                round(0.6 * om_steps[1] + 0.4 * adj(mlp_preds[0]), 2),
                round(0.5 * om_steps[2] + 0.5 * adj(mlp_preds[1]), 2),
                round(0.45 * om_steps[3] + 0.55 * adj((mlp_preds[1] + mlp_preds[2]) * 0.5), 2),
                round(0.35 * om_steps[3] + 0.65 * adj(mlp_preds[2]), 2),
            ]
            nowcast = {
                "mm_per_hr": steps[0],
                "steps_mm_per_hr": steps,
                "model_next_hour_mm_hr": adj(mlp_preds[2]),
                "source": "open-meteo-live-15m+rainfall-mlp-15s",
                "wind_speed_kmh": round(wind, 1),
                "wind_direction_deg": round(wind_dir, 1),
                "cloud_cover_pct": round(cloud_pct, 1),
                "temp_c": round(temp, 1),
                "humidity_pct": round(rh, 1),
                "weather_code": weather_code,
                "observed_at": observed_at,
            }
    except Exception:
        nowcast = None

    if nowcast is None:
        nowcast = prev_cached or fallback_nowcast(app_state.stats["hourly_mean_mm_hr"])

    app_state.rain_nowcast = nowcast
    app_state.rain_fetched_at = time.monotonic()
    app_state.rain_version = getattr(app_state, "rain_version", 0) + 1
    serialized = json.dumps(nowcast, separators=(",", ":"))
    app_state.rain_nowcast_entry = make_cached_payload(
        serialized,
        _RAIN_CACHE_TTL_SECONDS,
        version=app_state.rain_version,
    )

    if app_state.redis is not None:
        try:
            await app_state.redis.setex("chrok:rain:nowcast", 60, serialized)
        except Exception:
            pass
    return nowcast


async def get_rain_nowcast(app_state) -> dict:
    if app_state.rain_nowcast is not None and (time.monotonic() - app_state.rain_fetched_at) < _RAIN_CACHE_TTL_SECONDS:
        return app_state.rain_nowcast
    lock = getattr(app_state, "rain_lock", None)
    if lock is None:
        return await refresh_rain_nowcast(app_state)
    # If background weather loop is already refreshing and we have a recent live sample, serve it without blocking.
    if lock.locked() and app_state.rain_nowcast is not None and app_state.rain_fetched_at > 0.0:
        return app_state.rain_nowcast
    async with lock:
        if app_state.rain_nowcast is not None and (time.monotonic() - app_state.rain_fetched_at) < _RAIN_CACHE_TTL_SECONDS:
            return app_state.rain_nowcast
        return await refresh_rain_nowcast(app_state)
