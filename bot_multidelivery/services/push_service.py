# -*- coding: utf-8 -*-
"""
🔔 SERVIÇO DE WEB PUSH NOTIFICATIONS (PWA / VAPID)
Substitui o antigo telegram_notifier enviando notificações push nativas
diretamente para o navegador/PWA instalado dos entregadores e do admin.
"""
import asyncio
import json
import logging
import os
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

logger = logging.getLogger(__name__)

try:
    from pywebpush import webpush, WebPushException
    HAS_PYWEBPUSH = True
except ImportError:
    webpush = None
    WebPushException = Exception
    HAS_PYWEBPUSH = False

from bot_multidelivery.database import db_manager, PushSubscriptionDB

FALLBACK_FILE = Path("data/push_subscriptions.json")


def get_vapid_public_key() -> str:
    return (os.getenv("VAPID_PUBLIC_KEY") or "").strip()


def get_vapid_private_key() -> str:
    return (os.getenv("VAPID_PRIVATE_KEY") or "").strip()


def get_vapid_subject() -> str:
    return (os.getenv("VAPID_SUBJECT") or "mailto:admin@henriquedejesus.dev").strip()


def is_push_configured() -> bool:
    return HAS_PYWEBPUSH and bool(get_vapid_public_key() and get_vapid_private_key())


def _load_fallback_subs() -> List[dict]:
    if not FALLBACK_FILE.exists():
        return []
    try:
        return json.loads(FALLBACK_FILE.read_text(encoding="utf-8"))
    except Exception:
        return []


def _save_fallback_subs(subs: List[dict]) -> None:
    FALLBACK_FILE.parent.mkdir(parents=True, exist_ok=True)
    FALLBACK_FILE.write_text(json.dumps(subs, indent=2, ensure_ascii=False), encoding="utf-8")


def save_subscription(
    user_role: str,
    user_id: int,
    endpoint: str,
    p256dh: str,
    auth: str,
    user_agent: Optional[str] = None,
) -> None:
    """Salva ou atualiza uma inscrição Web Push no PostgreSQL (ou fallback JSON)."""
    if db_manager.is_connected:
        with db_manager.get_session() as session:
            existing = session.query(PushSubscriptionDB).filter_by(endpoint=endpoint).first()
            if existing:
                existing.user_role = user_role
                existing.user_id = user_id
                existing.p256dh = p256dh
                existing.auth = auth
                existing.user_agent = (user_agent or "")[:255]
                existing.updated_at = datetime.now()
            else:
                session.add(
                    PushSubscriptionDB(
                        user_role=user_role,
                        user_id=user_id,
                        endpoint=endpoint,
                        p256dh=p256dh,
                        auth=auth,
                        user_agent=(user_agent or "")[:255],
                    )
                )
        return

    subs = _load_fallback_subs()
    subs = [s for s in subs if s.get("endpoint") != endpoint]
    subs.append(
        {
            "user_role": user_role,
            "user_id": user_id,
            "endpoint": endpoint,
            "p256dh": p256dh,
            "auth": auth,
            "user_agent": (user_agent or "")[:255],
            "updated_at": datetime.now().isoformat(),
        }
    )
    _save_fallback_subs(subs)


def remove_subscription(endpoint: str) -> None:
    """Remove inscrição expirada ou cancelada pelo usuário."""
    if db_manager.is_connected:
        try:
            with db_manager.get_session() as session:
                session.query(PushSubscriptionDB).filter_by(endpoint=endpoint).delete()
        except Exception as e:
            logger.warning(f"Erro ao remover push subscription do DB: {e}")
        return

    subs = [s for s in _load_fallback_subs() if s.get("endpoint") != endpoint]
    _save_fallback_subs(subs)


def get_subscriptions(user_role: str, user_id: Optional[int] = None) -> List[Dict]:
    """Retorna inscrições Web Push ativas para o perfil/usuário."""
    if db_manager.is_connected:
        try:
            with db_manager.get_session() as session:
                query = session.query(PushSubscriptionDB).filter_by(user_role=user_role)
                if user_id is not None:
                    query = query.filter_by(user_id=user_id)
                rows = query.all()
                return [
                    {
                        "endpoint": r.endpoint,
                        "keys": {"p256dh": r.p256dh, "auth": r.auth},
                    }
                    for r in rows
                ]
        except Exception as e:
            logger.error(f"Erro ao consultar push subscriptions: {e}")
            return []

    subs = _load_fallback_subs()
    return [
        {"endpoint": s["endpoint"], "keys": {"p256dh": s["p256dh"], "auth": s["auth"]}}
        for s in subs
        if s.get("user_role") == user_role and (user_id is None or s.get("user_id") == user_id)
    ]


def _send_one_sync(sub_info: dict, payload_str: str) -> Optional[str]:
    """Envia uma notificação síncrona via pywebpush. Retorna endpoint se expirado (404/410)."""
    try:
        webpush(
            subscription_info=sub_info,
            data=payload_str,
            vapid_private_key=get_vapid_private_key(),
            vapid_claims={"sub": get_vapid_subject()},
            ttl=3600,
        )
        return None
    except WebPushException as exc:
        status_code = getattr(getattr(exc, "response", None), "status_code", None)
        if status_code in (404, 410):
            logger.info(f"🧹 Removendo push subscription expirada (HTTP {status_code})")
            return sub_info.get("endpoint")
        logger.warning(f"⚠️ Falha Web Push (status={status_code}): {exc}")
        return None
    except Exception as exc:
        logger.warning(f"⚠️ Erro inesperado ao enviar Web Push: {exc}")
        return None


async def send_push_to_user(
    user_role: str,
    user_id: Optional[int],
    title: str,
    body: str,
    url: str = "/",
    tag: Optional[str] = None,
) -> int:
    """Envia Web Push para todos os dispositivos registrados de um usuário."""
    if not is_push_configured():
        logger.info("ℹ️ Web Push não configurado (VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY ou pywebpush ausente).")
        return 0

    subs = get_subscriptions(user_role=user_role, user_id=user_id)
    if not subs:
        return 0

    payload = json.dumps(
        {
            "title": title,
            "body": body,
            "url": url,
            "tag": tag or f"botentregador-{user_role}",
        },
        ensure_ascii=False,
    )

    sent = 0
    for sub in subs:
        expired_endpoint = await asyncio.to_thread(_send_one_sync, sub, payload)
        if expired_endpoint:
            remove_subscription(expired_endpoint)
        else:
            sent += 1
    return sent


async def notify_route_assigned_push(
    deliverer_id: int,
    route_color: str,
    total_packages: int,
    distance_km: float = 0.0,
    duration_min: Optional[float] = None,
) -> int:
    """Notifica o entregador via Web Push quando uma nova rota é atribuída."""
    parts = [f"{total_packages} pacote(s)"]
    if distance_km and distance_km > 0:
        parts.append(f"{distance_km:.1f} km")
    if duration_min and duration_min > 0:
        parts.append(f"~{int(round(duration_min))} min")

    body = f"Rota {route_color} atribuída: " + " • ".join(parts) + ". Toque para abrir no app."
    return await send_push_to_user(
        user_role="deliverer",
        user_id=deliverer_id,
        title="🚚 Nova rota disponível!",
        body=body,
        url="/?tab=routes",
        tag=f"route-assigned-{deliverer_id}",
    )


async def notify_all_routes_completed_push(
    session_name: str,
    total_packages: int,
    total_routes: int,
) -> int:
    """Notifica o administrador via Web Push quando todas as rotas da sessão são finalizadas."""
    body = (
        f"Sessão {session_name}: {total_routes}/{total_routes} rotas concluídas "
        f"({total_packages} pacotes). Abra o app para fazer o fechamento."
    )
    return await send_push_to_user(
        user_role="admin",
        user_id=0,
        title="🎉 Todas as rotas foram finalizadas!",
        body=body,
        url="/?tab=dashboard",
        tag="all-routes-completed",
    )
