from fastapi import APIRouter, Request

from app.services.weather import phnom_penh_time

router = APIRouter(tags=["health"])


@router.get("/health")
async def health(request: Request) -> dict:
    st = request.app.state.chrok
    hour, month, is_weekend = phnom_penh_time()
    stats = st.stats
    return {
        "status": "ok",
        "engine": f"python-fastapi-{getattr(st, 'engine_backend', 'rust-pyo3')}-mlp",
        "opendata_integrated": True,
        "router": "neural-astar-turn-penalties-alt-routes",
        "models": [
            "rainfall_mlp_chirps_opendata_v2",
            "flood_depth_mlp_opendata_v2",
            "traffic_mlp_opendata_v2",
            "impact_mlp_opendata_v2",
            "route_cost_mlp_opendata_v2",
        ],
        "auto_refresh_sec": 15,
        "weather_refresh_sec": 15,
        "live_prediction_interval_sec": 2,
        "live_ticks": st.live_ticks,
        "last_tick_ms": st.last_tick_ms,
        "last_tick_unix_s": st.last_tick_unix_s,
        "online_rain_bias_mm_hr": st.online_rain_bias,
        "postgres_connected": st.db is not None,
        "redis_connected": st.redis is not None,
        "impact_zones": stats["impact_zones"],
        "training_hours": stats["training_hours"],
        "road_nodes": stats["road_nodes"],
        "road_edges": stats["road_edges"],
        "poi_count": st.pois.total_count,
        "vehicle_components": {
            "walk": stats["comp_walk_nodes"],
            "moto": stats["comp_moto_nodes"],
            "car": stats["comp_car_nodes"],
        },
        "road_classes": stats["road_classes"],
        "phnom_penh_hour_utc7": round(hour, 1),
        "month": month,
        "is_weekend": is_weekend,
    }
