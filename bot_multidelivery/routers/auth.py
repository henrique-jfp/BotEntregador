# -*- coding: utf-8 -*-
"""
Autenticação PWA (Admin por usuário/senha + Entregador por telefone/PIN)
Sessões via cookie HttpOnly assinado com HMAC-SHA256, sem dependência do Telegram.
"""
import hashlib
import hmac
import os
import re
import secrets
import time
from collections import defaultdict
from typing import Dict, List, Optional

from fastapi import APIRouter, Cookie, HTTPException, Request, Response
from pydantic import BaseModel

router = APIRouter(prefix="/auth", tags=["Auth"])

SESSION_COOKIE_NAME = "botentregador_session"
ADMIN_SESSION_MAX_AGE = 43200      # 12 horas
DELIVERER_SESSION_MAX_AGE = 2592000  # 30 dias (PWA instalado no celular)

# Rate limit simples em memória por IP (anti-brute-force)
_LOGIN_FAILURES: Dict[str, List[float]] = defaultdict(list)
_RATE_WINDOW_SECONDS = 300
_RATE_MAX_FAILURES = 10


class LoginInput(BaseModel):
    username: str
    password: str


class DelivererLoginInput(BaseModel):
    phone: str
    pin: str


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _check_rate_limit(ip: str) -> None:
    now = time.time()
    recent = [ts for ts in _LOGIN_FAILURES.get(ip, []) if now - ts < _RATE_WINDOW_SECONDS]
    _LOGIN_FAILURES[ip] = recent
    if len(recent) >= _RATE_MAX_FAILURES:
        raise HTTPException(
            status_code=429,
            detail="Muitas tentativas de login. Aguarde alguns minutos e tente novamente.",
        )


def _register_failure(ip: str) -> None:
    _LOGIN_FAILURES[ip].append(time.time())


def _clear_failures(ip: str) -> None:
    _LOGIN_FAILURES.pop(ip, None)


def normalize_phone(phone: Optional[str]) -> str:
    """Remove todos os caracteres não numéricos do telefone."""
    return re.sub(r"\D+", "", phone or "")


def phones_match(input_phone: str, stored_phone: Optional[str]) -> bool:
    """Compara telefones ignorando formatação e código do país (+55) opcional."""
    a = normalize_phone(input_phone)
    b = normalize_phone(stored_phone)
    if not a or not b:
        return False
    if a == b:
        return True
    # Remove prefixo 55 (Brasil) se houver
    a_local = a[2:] if len(a) >= 12 and a.startswith("55") else a
    b_local = b[2:] if len(b) >= 12 and b.startswith("55") else b
    return len(a_local) >= 10 and a_local == b_local


def hash_secret(raw_value: str) -> str:
    """Gera hash pbkdf2_sha256 seguro para senha ou PIN."""
    iterations = 260000
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", raw_value.encode("utf-8"), bytes.fromhex(salt), iterations
    ).hex()
    return f"pbkdf2_sha256${iterations}${salt}${digest}"


def verify_secret(raw_value: str, stored: Optional[str]) -> bool:
    """Valida senha ou PIN contra hash pbkdf2_sha256."""
    if not stored or not raw_value:
        return False
    try:
        algorithm, iterations, salt, digest = stored.split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        calculated = hashlib.pbkdf2_hmac(
            "sha256", raw_value.encode("utf-8"), bytes.fromhex(salt), int(iterations)
        ).hex()
        return hmac.compare_digest(calculated, digest)
    except (TypeError, ValueError):
        return False


def _session_signature(value: str) -> str:
    secret = os.getenv("AUTH_SESSION_SECRET") or os.getenv("API_SECRET_KEY") or "change-me"
    return hmac.new(secret.encode(), value.encode(), hashlib.sha256).hexdigest()


def _create_cookie_value(role: str, user_id: int) -> str:
    value = f"{role}:{user_id}:{secrets.token_urlsafe(24)}"
    return f"{value}.{_session_signature(value)}"


def parse_session(cookie: Optional[str]) -> Optional[dict]:
    """
    Valida e decodifica o cookie de sessão.
    Retorna {"role": "admin" | "deliverer", "user_id": int} ou None.
    """
    if not cookie or "." not in cookie:
        return None
    value, signature = cookie.rsplit(".", 1)
    if not hmac.compare_digest(signature, _session_signature(value)):
        return None

    parts = value.split(":")
    # Novo formato: role:user_id:nonce
    if len(parts) == 3 and parts[0] in ("admin", "deliverer"):
        try:
            return {"role": parts[0], "user_id": int(parts[1])}
        except ValueError:
            return None

    # Compatibilidade com formato antigo: username:nonce (admin)
    if len(parts) == 2:
        return {"role": "admin", "user_id": 0}

    return None


def has_admin_session(cookie: Optional[str]) -> bool:
    sess = parse_session(cookie)
    return bool(sess and sess["role"] == "admin")


def has_any_session(cookie: Optional[str]) -> Optional[dict]:
    return parse_session(cookie)


def _is_secure_cookie(request: Request) -> bool:
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    host = (request.headers.get("host") or "").lower()
    if host.startswith("localhost") or host.startswith("127.0.0.1"):
        return False
    return proto == "https" or os.getenv("ENVIRONMENT", "production").lower() == "production"


def _build_session_payload(sess: dict) -> dict:
    if sess["role"] == "admin":
        return {"id": 0, "role": "admin", "name": "Administrador", "is_partner": True, "access": "full"}

    from bot_multidelivery.services import deliverer_service

    deliverer = deliverer_service.get_deliverer(sess["user_id"])
    if not deliverer or not deliverer.is_active:
        raise HTTPException(status_code=401, detail="Entregador inativo ou não encontrado")

    return {
        "id": deliverer.telegram_id,
        "role": "deliverer",
        "name": deliverer.name,
        "phone": deliverer.whatsapp_phone,
        "is_partner": deliverer.is_partner,
        "access": "full" if deliverer.is_partner else "restricted",
    }


@router.post("/login")
async def login(data: LoginInput, request: Request, response: Response):
    """Login administrativo (usuário + senha)."""
    ip = _client_ip(request)
    _check_rate_limit(ip)

    username = os.getenv("ADMIN_USERNAME", "")
    stored_hash = os.getenv("ADMIN_PASSWORD_HASH", "")
    if not username or not hmac.compare_digest(data.username, username) or not verify_secret(data.password, stored_hash):
        _register_failure(ip)
        raise HTTPException(status_code=401, detail="Usuário ou senha inválidos")

    _clear_failures(ip)
    response.set_cookie(
        SESSION_COOKIE_NAME,
        _create_cookie_value("admin", 0),
        max_age=ADMIN_SESSION_MAX_AGE,
        httponly=True,
        secure=_is_secure_cookie(request),
        samesite="lax",
    )
    return {"id": 0, "role": "admin", "name": "Administrador", "is_partner": True, "access": "full"}


@router.post("/deliverer-login")
async def deliverer_login(data: DelivererLoginInput, request: Request, response: Response):
    """Login de entregador (telefone + PIN numérico)."""
    ip = _client_ip(request)
    _check_rate_limit(ip)

    phone_digits = normalize_phone(data.phone)
    pin = (data.pin or "").strip()
    if len(phone_digits) < 10 or not pin:
        _register_failure(ip)
        raise HTTPException(status_code=401, detail="Informe telefone e PIN válidos")

    from bot_multidelivery.services import deliverer_service

    deliverers = deliverer_service.get_active_deliverers()
    matched = next((d for d in deliverers if phones_match(phone_digits, d.whatsapp_phone)), None)

    if not matched or not matched.pin_hash or not verify_secret(pin, matched.pin_hash):
        _register_failure(ip)
        raise HTTPException(status_code=401, detail="Telefone ou PIN incorretos")

    _clear_failures(ip)
    response.set_cookie(
        SESSION_COOKIE_NAME,
        _create_cookie_value("deliverer", matched.telegram_id),
        max_age=DELIVERER_SESSION_MAX_AGE,
        httponly=True,
        secure=_is_secure_cookie(request),
        samesite="lax",
    )
    return {
        "id": matched.telegram_id,
        "role": "deliverer",
        "name": matched.name,
        "phone": matched.whatsapp_phone,
        "is_partner": matched.is_partner,
        "access": "full" if matched.is_partner else "restricted",
    }


@router.get("/session")
async def session(cookie: Optional[str] = Cookie(default=None, alias=SESSION_COOKIE_NAME)):
    sess = parse_session(cookie)
    if not sess:
        raise HTTPException(status_code=401, detail="Sessão não autenticada")
    return _build_session_payload(sess)


@router.post("/logout")
async def logout(response: Response):
    response.delete_cookie(SESSION_COOKIE_NAME)
    return {"status": "ok"}


@router.get("/me")
async def get_me(
    cookie: Optional[str] = Cookie(default=None, alias=SESSION_COOKIE_NAME),
):
    sess = parse_session(cookie)
    if not sess:
        return {"id": 0, "role": "guest", "name": "Visitante", "access": "none"}
    return _build_session_payload(sess)
