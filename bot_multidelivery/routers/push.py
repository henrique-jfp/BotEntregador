# -*- coding: utf-8 -*-
"""
Router de Web Push Notifications (PWA / VAPID)
"""
from fastapi import APIRouter, Cookie, HTTPException, Request
from pydantic import BaseModel

from bot_multidelivery.routers.auth import SESSION_COOKIE_NAME, parse_session
from bot_multidelivery.services.push_service import (
    get_vapid_public_key,
    is_push_configured,
    remove_subscription,
    save_subscription,
    send_push_to_user,
)

router = APIRouter(prefix="/push", tags=["Web Push"])


class PushKeys(BaseModel):
    p256dh: str
    auth: str


class PushSubscribeInput(BaseModel):
    endpoint: str
    keys: PushKeys


class PushUnsubscribeInput(BaseModel):
    endpoint: str


@router.get("/vapid-public-key")
async def vapid_public_key():
    """Retorna a chave pública VAPID para inscrição no navegador."""
    pub = get_vapid_public_key()
    return {
        "configured": is_push_configured(),
        "publicKey": pub,
    }


@router.post("/subscribe")
async def subscribe_push(
    data: PushSubscribeInput,
    request: Request,
    cookie: str = Cookie(default=None, alias=SESSION_COOKIE_NAME),
):
    """Registra inscrição Web Push vinculada ao usuário autenticado (admin ou entregador)."""
    sess = parse_session(cookie)
    if not sess:
        raise HTTPException(status_code=401, detail="Sessão não autenticada")

    save_subscription(
        user_role=sess["role"],
        user_id=sess["user_id"],
        endpoint=data.endpoint,
        p256dh=data.keys.p256dh,
        auth=data.keys.auth,
        user_agent=request.headers.get("user-agent"),
    )
    return {"status": "subscribed", "role": sess["role"], "user_id": sess["user_id"]}


@router.post("/unsubscribe")
async def unsubscribe_push(data: PushUnsubscribeInput):
    """Remove inscrição Web Push."""
    remove_subscription(data.endpoint)
    return {"status": "unsubscribed"}


@router.post("/test")
async def test_push(cookie: str = Cookie(default=None, alias=SESSION_COOKIE_NAME)):
    """Envia uma notificação de teste para o dispositivo atual do usuário autenticado."""
    sess = parse_session(cookie)
    if not sess:
        raise HTTPException(status_code=401, detail="Sessão não autenticada")

    sent = await send_push_to_user(
        user_role=sess["role"],
        user_id=sess["user_id"],
        title="✅ Notificações ativas!",
        body="Você receberá alertas de novas rotas e atualizações por aqui.",
        url="/?tab=routes" if sess["role"] == "deliverer" else "/?tab=dashboard",
        tag="push-test",
    )
    return {"status": "ok", "sent": sent, "configured": is_push_configured()}
