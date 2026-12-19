import logging
import os
import secrets
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger("chrok.config")


@dataclass(frozen=True)
class Config:
    port: int
    jwt_secret: str
    jwt_ttl_seconds: int
    cors_origins: tuple[str, ...]
    database_url: str | None
    redis_url: str | None
    phnom_penh_lat: float
    phnom_penh_lng: float
    models_dir: Path

    @classmethod
    def from_env(cls) -> "Config":
        default_models = Path(__file__).resolve().parents[1] / "models"
        models_dir = Path(os.environ.get("MODELS_DIR", str(default_models)))
        db_url = (os.environ.get("DATABASE_URL") or "").strip() or None
        redis_url = (os.environ.get("REDIS_URL") or "").strip() or None

        jwt_secret = (os.environ.get("JWT_SECRET") or "").strip()
        if not jwt_secret:
            env = (os.environ.get("ENV") or os.environ.get("APP_ENV") or "").strip().lower()
            if env in ("prod", "production"):
                raise RuntimeError("JWT_SECRET environment variable must be set in production")
            jwt_secret = secrets.token_urlsafe(32)
            logger.warning("JWT_SECRET not set; generated an ephemeral per-process secret for local development")

        raw_origins = (os.environ.get("CORS_ORIGINS") or "").strip()
        if raw_origins:
            cors_origins = tuple(o.strip() for o in raw_origins.split(",") if o.strip())
        else:
            cors_origins = (
                "http://localhost:5173",
                "http://127.0.0.1:5173",
                "http://localhost:4173",
                "http://127.0.0.1:4173",
            )

        return cls(
            port=int(os.environ.get("PORT", "8000")),
            jwt_secret=jwt_secret,
            jwt_ttl_seconds=int(os.environ.get("JWT_TTL_SECONDS", "86400")),
            cors_origins=cors_origins,
            database_url=db_url,
            redis_url=redis_url,
            phnom_penh_lat=float(os.environ.get("PHNOM_PENH_LAT", "11.5564")),
            phnom_penh_lng=float(os.environ.get("PHNOM_PENH_LNG", "104.9282")),
            models_dir=models_dir,
        )
