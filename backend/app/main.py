import asyncio
import json
import logging
import math
import time
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

try:
    from chrok_core import ChrokEngine
    ENGINE_BACKEND = "rust-pyo3"
except ImportError:
    from app.services.py_engine import ChrokEngine
    ENGINE_BACKEND = "python-numpy-fallback"

from app.config import Config
from app.routes import auth, events, flood, health, opendata, places, routes, traffic
from app.services.cache import CachedPayload, TTLCache, make_cached_payload
from app.services.db import init_postgres, init_redis
from app.services.poi_search import PoiSearch
from app.services.weather import fallback_nowcast, phnom_penh_time, refresh_rain_nowcast

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s [%(name)s] %(message)s")
logger = logging.getLogger("chrok.app")


class AppRuntime:
    def __init__(self, cfg: Config, engine: ChrokEngine, pois: PoiSearch, *, demo_password_hash: str | None = None):
        self.cfg = cfg
        self.engine = engine
        self.engine_backend = ENGINE_BACKEND
        self.stats = json.loads(engine.stats())
        self.pois = pois
        self.http = httpx.AsyncClient(
            timeout=8.0,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        )
        self.db = None
        self.redis = None
        self.cache = TTLCache(maxsize=512)
        self.seed_places_entry: CachedPayload = make_cached_payload(engine.get_seed_places(), math.inf)
        self.users: dict[str, dict] = {
            "demo@chrok.app": {
                "full_name": "Demo Rider",
                "username": "demo",
                "email": "demo@chrok.app",
                "phone": "12345678",
                "password": demo_password_hash or auth.hash_password("demo"),
            }
        }
        self.otps: dict[str, dict] = {}
        self.reset_tokens: dict[str, dict] = {}
        self.rain_nowcast = fallback_nowcast(self.stats["hourly_mean_mm_hr"])
        self.rain_fetched_at: float = 0.0
        self.rain_version: int = 0
        self.rain_nowcast_entry: CachedPayload = make_cached_payload(
            json.dumps(self.rain_nowcast, separators=(",", ":")),
            20.0,
            version=0,
        )
        self.last_rain_observed_at: str | None = None
        self.rain_lock = asyncio.Lock()
        self.online_rain_bias: float = 0.0
        self.live_ticks: int = 0
        self.last_tick_ms: float = 0.0
        self.last_tick_unix_s: int = int(time.time())


async def live_prediction_loop(st: AppRuntime) -> None:
    """Recompute flood depth & traffic across ALL Greater Phnom Penh road edges every 2 seconds."""
    while True:
        try:
            hour, _, is_weekend = phnom_penh_time()
            steps = st.rain_nowcast.get("steps_mm_per_hr") or [0.0] * 5
            _, elapsed_ms = await asyncio.to_thread(
                st.engine.tick_predictions,
                [float(x) for x in steps[:5]],
                hour,
                is_weekend,
            )
            st.live_ticks += 1
            st.last_tick_ms = elapsed_ms
            st.last_tick_unix_s = int(time.time())
        except Exception as exc:
            logger.warning("2s live prediction tick error: %s", exc)
        await asyncio.sleep(2.0)


async def live_weather_loop(st: AppRuntime) -> None:
    """Sync live Open-Meteo rainfall + online MLP residual bias calibration every 15 seconds."""
    weather_ticks = 0
    while True:
        try:
            async with st.rain_lock:
                rain = await refresh_rain_nowcast(st)
            weather_ticks += 1
            if (weather_ticks == 1 or weather_ticks % 20 == 0) and st.db is not None:
                try:
                    await st.db.execute(
                        "INSERT INTO rainfall_logs (mm_per_hr, next_hour_mm_hr, bias_mm_hr, source) VALUES ($1, $2, $3, $4)",
                        float(rain["mm_per_hr"]),
                        float(rain["model_next_hour_mm_hr"]),
                        float(st.online_rain_bias),
                        str(rain["source"]),
                    )
                except Exception:
                    pass
        except Exception as exc:
            logger.warning("15s weather sync error: %s", exc)
        await asyncio.sleep(15.0)


@asynccontextmanager
async def lifespan(app: FastAPI):
    cfg = _cfg_boot
    t0 = time.perf_counter()
    engine, pois, demo_hash = await asyncio.gather(
        asyncio.to_thread(ChrokEngine, str(cfg.models_dir)),
        asyncio.to_thread(PoiSearch, cfg.models_dir / "phnom_penh_pois.sqlite"),
        asyncio.to_thread(auth.hash_password, "demo"),
    )
    st = AppRuntime(cfg, engine, pois, demo_password_hash=demo_hash)
    st.db, st.redis = await asyncio.gather(
        init_postgres(cfg.database_url),
        init_redis(cfg.redis_url),
    )
    app.state.chrok = st

    load_ms = (time.perf_counter() - t0) * 1000.0
    logger.info(
        "Chrok FastAPI (%s + OpenData) ready in %.1f ms (%d nodes, %d road edges, %d POIs)",
        ENGINE_BACKEND,
        load_ms,
        st.stats["road_nodes"],
        st.stats["road_edges"],
        pois.total_count,
    )

    pred_task = asyncio.create_task(live_prediction_loop(st))
    weather_task = asyncio.create_task(live_weather_loop(st))
    try:
        yield
    finally:
        pred_task.cancel()
        weather_task.cancel()
        await asyncio.gather(pred_task, weather_task, return_exceptions=True)
        st.pois.close()
        await st.http.aclose()
        if st.redis is not None:
            await st.redis.aclose()
        if st.db is not None:
            await st.db.close()


app = FastAPI(title="Chrok Phnom Penh Flood & Routing API", version="2.0.0", lifespan=lifespan)

_cfg_boot = Config.from_env()
app.add_middleware(GZipMiddleware, minimum_size=500, compresslevel=5)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(_cfg_boot.cors_origins),
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Route-Time-Ms", "ETag"],
)

app.include_router(health.router)
app.include_router(auth.router)
app.include_router(events.router)
app.include_router(flood.router)
app.include_router(opendata.router)
app.include_router(places.router)
app.include_router(routes.router)
app.include_router(traffic.router)
