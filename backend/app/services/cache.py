import asyncio
import hashlib
import math
import time
import zlib
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any

from fastapi import Request, Response

_GZIP_MIN_SIZE = 500
_GZIP_LEVEL = 5
_GZIP_THREAD_THRESHOLD = 65536


@dataclass(slots=True)
class CachedPayload:
    """Pre-encoded HTTP response payload with ETag and lazy gzip representation."""

    body: bytes
    etag: str
    gzip_etag: str
    expires_at: float
    version: int
    gzip_body: bytes | None = None


def make_cached_payload(body: bytes | str, ttl_seconds: float, *, version: int = 0) -> CachedPayload:
    raw = body.encode("utf-8") if isinstance(body, str) else body
    digest = hashlib.blake2b(raw, digest_size=8).hexdigest()
    expires_at = math.inf if math.isinf(ttl_seconds) else (time.monotonic() + ttl_seconds)
    return CachedPayload(
        body=raw,
        etag=f'"{digest}"',
        gzip_etag=f'"{digest}-gz"',
        expires_at=expires_at,
        version=version,
    )


class TTLCache:
    """Bounded in-memory LRU+TTL cache for pre-serialized API payloads."""

    def __init__(self, maxsize: int = 512):
        self.maxsize = max(16, maxsize)
        self._entries: OrderedDict[Any, CachedPayload] = OrderedDict()

    def get(self, key: Any, *, version: int | None = None) -> CachedPayload | None:
        entry = self._entries.get(key)
        if entry is None:
            return None
        if (version is not None and entry.version != version) or time.monotonic() >= entry.expires_at:
            self._entries.pop(key, None)
            return None
        self._entries.move_to_end(key)
        return entry

    def set(self, key: Any, body: bytes | str, ttl_seconds: float, *, version: int = 0) -> CachedPayload:
        entry = make_cached_payload(body, ttl_seconds, version=version)
        self._entries[key] = entry
        self._entries.move_to_end(key)
        while len(self._entries) > self.maxsize:
            self._entries.popitem(last=False)
        return entry


def _etag_matches(header_value: str | None, candidate: str) -> bool:
    if not header_value:
        return False
    stripped = header_value.strip()
    if stripped == "*":
        return True
    bare_candidate = candidate[2:] if candidate.startswith("W/") else candidate
    for part in stripped.split(","):
        token = part.strip()
        if not token:
            continue
        if token == "*":
            return True
        bare_token = token[2:] if token.startswith("W/") else token
        if bare_token == bare_candidate:
            return True
    return False


def _compress_gzip(data: bytes) -> bytes:
    comp = zlib.compressobj(_GZIP_LEVEL, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
    return comp.compress(data) + comp.flush()


async def build_cached_response(
    request: Request,
    entry: CachedPayload,
    cache_control: str,
    *,
    extra_headers: dict[str, str] | None = None,
) -> Response:
    """Return 304 Not Modified or a cached (optionally pre-gzipped) JSON response."""
    accept_encoding = (request.headers.get("accept-encoding") or "").lower()
    use_gzip = "gzip" in accept_encoding and len(entry.body) >= _GZIP_MIN_SIZE
    etag = entry.gzip_etag if use_gzip else entry.etag

    headers: dict[str, str] = {
        "Cache-Control": cache_control,
        "ETag": etag,
        "Vary": "Accept-Encoding",
    }
    if extra_headers:
        headers.update(extra_headers)

    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=headers)

    if use_gzip:
        gz = entry.gzip_body
        if gz is None:
            if len(entry.body) >= _GZIP_THREAD_THRESHOLD:
                gz = await asyncio.to_thread(_compress_gzip, entry.body)
            else:
                gz = _compress_gzip(entry.body)
            entry.gzip_body = gz
        headers["Content-Encoding"] = "gzip"
        return Response(content=gz, media_type="application/json", headers=headers)

    return Response(content=entry.body, media_type="application/json", headers=headers)
