import asyncio
import hashlib
import hmac
import json
import logging
import secrets
import time

import jwt
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

logger = logging.getLogger("chrok.auth")
router = APIRouter(prefix="/auth", tags=["auth"])

_OTP_TTL_SECONDS = 300
_OTP_MAX_ATTEMPTS = 5
_RESET_TOKEN_TTL_SECONDS = 600


class SignInRequest(BaseModel):
    method: str = "email"
    identifier: str
    secret: str


class RegisterRequest(BaseModel):
    full_name: str | None = None
    username: str | None = None
    email: str
    phone: str = ""
    password: str | None = None


class RecoveryRequest(BaseModel):
    method: str = "email"
    target: str


class VerifyRequest(BaseModel):
    code: str
    target: str = ""


class ResetRequest(BaseModel):
    secret: str
    reset_token: str = ""


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def verify_password(stored: str | None, provided: str) -> bool:
    if not stored or not provided:
        return False
    if stored.startswith("scrypt$"):
        parts = stored.split("$")
        if len(parts) != 3:
            return False
        try:
            salt = bytes.fromhex(parts[1])
            expected = bytes.fromhex(parts[2])
        except ValueError:
            return False
        actual = hashlib.scrypt(provided.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=len(expected))
        return hmac.compare_digest(actual, expected)
    # Constant-time fallback only for legacy non-empty plaintext rows
    return hmac.compare_digest(stored, provided)


def _issue_token(secret: str, subject: str, ttl_seconds: int = 86400) -> str:
    now = int(time.time())
    return jwt.encode({"sub": subject, "iat": now, "exp": now + ttl_seconds}, secret, algorithm="HS256")


def verify_bearer_token(request: Request) -> str | None:
    auth_header = request.headers.get("authorization") or ""
    if not auth_header.lower().startswith("bearer "):
        return None
    token = auth_header[7:].strip()
    if not token:
        return None
    st = request.app.state.chrok
    try:
        payload = jwt.decode(token, st.cfg.jwt_secret, algorithms=["HS256"])
        sub = payload.get("sub")
        return str(sub) if sub else None
    except jwt.PyJWTError:
        return None


def _hash_otp(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def _normalize_phone(raw: str) -> str:
    digits = "".join(ch for ch in raw if ch.isdigit())
    if digits.startswith("855") and 8 <= len(digits) - 3 <= 10:
        digits = digits[3:]
    if digits.startswith("0"):
        digits = digits[1:]
    return digits


def _normalize_target(raw: str, method: str | None = None) -> str:
    cleaned = raw.strip().lower()
    if not cleaned:
        return ""
    if method == "phone" or ("@" not in cleaned and len(_normalize_phone(cleaned)) >= 8):
        return _normalize_phone(cleaned)
    return cleaned


@router.post("/login")
async def login(request: Request, payload: SignInRequest):
    st = request.app.state.chrok
    ident = payload.identifier.strip().lower()
    ident_phone = _normalize_phone(ident) if (payload.method == "phone" or "@" not in ident) else ""
    if not ident or not payload.secret.strip():
        return {"ok": False, "code": "missing_credentials", "access_token": None}

    if st.db is not None:
        try:
            row = await st.db.fetchrow(
                "SELECT email, password FROM users WHERE LOWER(email) = $1 OR phone = $1 OR ($2 != '' AND phone = $2) OR LOWER(username) = $1 LIMIT 1",
                ident,
                ident_phone,
            )
        except Exception as exc:
            logger.error("Auth DB error during login: %s", exc)
            return JSONResponse(
                status_code=503,
                content={"ok": False, "code": "service_unavailable", "access_token": None},
            )
        if row is None or not await asyncio.to_thread(verify_password, row["password"], payload.secret):
            return {"ok": False, "code": "invalid_credentials", "access_token": None}
        subject = (row["email"] or ident).lower()
        return {
            "ok": True,
            "code": None,
            "access_token": _issue_token(st.cfg.jwt_secret, subject, st.cfg.jwt_ttl_seconds),
        }

    user = st.users.get(ident) or next(
        (
            u
            for u in st.users.values()
            if u["phone"] == ident
            or (ident_phone and _normalize_phone(u["phone"]) == ident_phone)
            or u["username"].lower() == ident
        ),
        None,
    )
    if user is None or not await asyncio.to_thread(verify_password, user.get("password"), payload.secret):
        return {"ok": False, "code": "invalid_credentials", "access_token": None}

    return {
        "ok": True,
        "code": None,
        "access_token": _issue_token(st.cfg.jwt_secret, user["email"], st.cfg.jwt_ttl_seconds),
    }


@router.post("/register")
async def register(request: Request, payload: RegisterRequest):
    st = request.app.state.chrok
    email = payload.email.strip().lower()
    full_name = (payload.full_name or "").strip()
    username = (payload.username or email).strip()
    phone = _normalize_phone(payload.phone or "")
    password = payload.password or ""

    if not email:
        return {"ok": False, "code": "missing_credentials", "access_token": None}
    if len(password.strip()) < 6:
        return {"ok": False, "code": "weak_password", "access_token": None}

    pw_hash = await asyncio.to_thread(hash_password, password)

    if st.db is not None:
        try:
            await st.db.execute(
                "INSERT INTO users (full_name, username, email, phone, password) VALUES ($1, $2, $3, $4, $5)",
                full_name,
                username,
                email,
                phone,
                pw_hash,
            )
        except Exception as exc:
            exc_name = type(exc).__name__
            if "UniqueViolation" in exc_name or "unique" in str(exc).lower():
                return {"ok": False, "code": "already_exists", "access_token": None}
            logger.error("Auth DB error during register: %s", exc)
            return JSONResponse(
                status_code=503,
                content={"ok": False, "code": "service_unavailable", "access_token": None},
            )
    else:
        if email in st.users or any(
            (phone and u["phone"] == phone) or u["username"].lower() == username.lower()
            for u in st.users.values()
        ):
            return {"ok": False, "code": "already_exists", "access_token": None}

    st.users[email] = {
        "full_name": full_name,
        "username": username,
        "email": email,
        "phone": phone,
        "password": pw_hash,
    }
    return {
        "ok": True,
        "code": None,
        "access_token": _issue_token(st.cfg.jwt_secret, email, st.cfg.jwt_ttl_seconds),
    }


@router.post("/recover")
async def recover(request: Request, payload: RecoveryRequest) -> dict:
    st = request.app.state.chrok
    target = _normalize_target(payload.target, payload.method)
    if not target:
        return {"ok": False, "code": "missing_target", "access_token": None}

    otp_code = f"{secrets.randbelow(1_000_000):06d}"
    record = {
        "code_hash": _hash_otp(otp_code),
        "attempts": 0,
        "expires_at": time.time() + _OTP_TTL_SECONDS,
    }

    stored = False
    if st.redis is not None:
        try:
            await st.redis.setex(f"chrok:otp:{target}", _OTP_TTL_SECONDS, json.dumps(record))
            stored = True
        except Exception as exc:
            logger.warning("Redis OTP store failed, falling back to memory: %s", exc)
    if not stored:
        st.otps[target] = record

    logger.info("Password recovery OTP generated for target=%s (delivery stub)", target)
    return {"ok": True, "code": "otp_sent", "access_token": None}


@router.post("/verify")
async def verify(request: Request, payload: VerifyRequest) -> dict:
    st = request.app.state.chrok
    entered = payload.code.strip()
    target = _normalize_target(payload.target)
    if len(entered) != 6 or not entered.isdigit() or not target:
        return {"ok": False, "code": "invalid_code", "access_token": None}

    record = None
    from_redis = False
    if st.redis is not None:
        try:
            raw = await st.redis.get(f"chrok:otp:{target}")
            if raw:
                record = json.loads(raw)
                from_redis = True
        except Exception as exc:
            logger.warning("Redis OTP read failed: %s", exc)

    if record is None:
        record = st.otps.get(target)

    if not record or time.time() > float(record.get("expires_at", 0)):
        st.otps.pop(target, None)
        return {"ok": False, "code": "invalid_code", "access_token": None}

    if int(record.get("attempts", 0)) >= _OTP_MAX_ATTEMPTS:
        st.otps.pop(target, None)
        if from_redis and st.redis is not None:
            try:
                await st.redis.delete(f"chrok:otp:{target}")
            except Exception:
                pass
        return {"ok": False, "code": "too_many_attempts", "access_token": None}

    expected_hash = str(record.get("code_hash") or "")
    if not hmac.compare_digest(_hash_otp(entered), expected_hash):
        record["attempts"] = int(record.get("attempts", 0)) + 1
        if from_redis and st.redis is not None:
            try:
                ttl = max(1, int(float(record["expires_at"]) - time.time()))
                await st.redis.setex(f"chrok:otp:{target}", ttl, json.dumps(record))
            except Exception:
                pass
        else:
            st.otps[target] = record
        return {"ok": False, "code": "invalid_code", "access_token": None}

    # Verified: consume OTP and issue single-use short-lived reset token
    st.otps.pop(target, None)
    if from_redis and st.redis is not None:
        try:
            await st.redis.delete(f"chrok:otp:{target}")
        except Exception:
            pass

    reset_token = secrets.token_urlsafe(32)
    reset_record = {"target": target, "expires_at": time.time() + _RESET_TOKEN_TTL_SECONDS}
    stored = False
    if st.redis is not None:
        try:
            await st.redis.setex(f"chrok:reset:{reset_token}", _RESET_TOKEN_TTL_SECONDS, json.dumps(reset_record))
            stored = True
        except Exception as exc:
            logger.warning("Redis reset token store failed, falling back to memory: %s", exc)
    if not stored:
        st.reset_tokens[reset_token] = reset_record

    return {"ok": True, "code": None, "access_token": None, "reset_token": reset_token}


@router.post("/reset")
async def reset(request: Request, payload: ResetRequest):
    st = request.app.state.chrok
    if len(payload.secret.strip()) < 6:
        return {"ok": False, "code": "weak_password", "access_token": None}

    reset_token = payload.reset_token.strip()
    if not reset_token:
        return {"ok": False, "code": "invalid_reset_token", "access_token": None}

    record = None
    if st.redis is not None:
        try:
            raw = await st.redis.get(f"chrok:reset:{reset_token}")
            if raw:
                record = json.loads(raw)
                await st.redis.delete(f"chrok:reset:{reset_token}")
        except Exception as exc:
            logger.warning("Redis reset token read failed: %s", exc)

    if record is None:
        record = st.reset_tokens.pop(reset_token, None)

    if not record or time.time() > float(record.get("expires_at", 0)):
        return {"ok": False, "code": "invalid_reset_token", "access_token": None}

    target = str(record.get("target") or "").strip().lower()
    if not target:
        return {"ok": False, "code": "invalid_reset_token", "access_token": None}

    pw_hash = await asyncio.to_thread(hash_password, payload.secret)

    if st.db is not None:
        try:
            await st.db.execute(
                "UPDATE users SET password = $1 WHERE LOWER(email) = $2 OR phone = $2 OR LOWER(username) = $2",
                pw_hash,
                target,
            )
        except Exception as exc:
            logger.error("Auth DB error during password reset: %s", exc)
            return JSONResponse(
                status_code=503,
                content={"ok": False, "code": "service_unavailable", "access_token": None},
            )

    user = st.users.get(target) or next(
        (u for u in st.users.values() if u["phone"] == target or u["username"].lower() == target),
        None,
    )
    if user is not None:
        user["password"] = pw_hash

    return {"ok": True, "code": None, "access_token": None}
