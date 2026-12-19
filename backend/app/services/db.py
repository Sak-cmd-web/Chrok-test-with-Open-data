import logging
import asyncpg
import redis.asyncio as aioredis

logger = logging.getLogger("chrok.db")


async def init_postgres(database_url: str | None) -> asyncpg.Pool | None:
    if not database_url:
        return None
    try:
        pool = await asyncpg.create_pool(dsn=database_url, min_size=1, max_size=5, timeout=6.0)
        async with pool.acquire() as conn:
            await conn.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id SERIAL PRIMARY KEY,
                    full_name TEXT NOT NULL DEFAULT '',
                    username TEXT NOT NULL,
                    email TEXT UNIQUE NOT NULL,
                    phone TEXT NOT NULL DEFAULT '',
                    password TEXT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """
            )
            await conn.execute(
                """
                CREATE TABLE IF NOT EXISTS rainfall_logs (
                    id SERIAL PRIMARY KEY,
                    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    mm_per_hr DOUBLE PRECISION NOT NULL,
                    next_hour_mm_hr DOUBLE PRECISION NOT NULL,
                    bias_mm_hr DOUBLE PRECISION NOT NULL,
                    source TEXT NOT NULL
                )
                """
            )
            await conn.execute(
                """
                CREATE TABLE IF NOT EXISTS user_events (
                    id SERIAL PRIMARY KEY,
                    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    session_id TEXT NOT NULL,
                    action TEXT NOT NULL,
                    lat DOUBLE PRECISION,
                    lng DOUBLE PRECISION,
                    payload TEXT NOT NULL DEFAULT '{}'
                )
                """
            )
            await conn.execute(
                """
                INSERT INTO users (full_name, username, email, phone, password)
                VALUES ('Demo Rider', 'demo', 'demo@chrok.app', '12345678', 'demo')
                ON CONFLICT (email) DO NOTHING
                """
            )
        logger.info("Connected to PostgreSQL and verified schema")
        return pool
    except Exception as exc:
        logger.warning("PostgreSQL unavailable, using in-memory fallback: %s", exc)
        return None


async def init_redis(redis_url: str | None) -> aioredis.Redis | None:
    if not redis_url:
        return None
    try:
        client = aioredis.from_url(redis_url, decode_responses=True, socket_connect_timeout=5)
        await client.ping()
        logger.info("Connected to Redis cache")
        return client
    except Exception as exc:
        logger.warning("Redis unavailable, using in-memory fallback: %s", exc)
        return None
