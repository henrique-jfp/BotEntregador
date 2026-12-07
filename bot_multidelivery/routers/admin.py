# -*- coding: utf-8 -*-
from datetime import datetime, timedelta
from fastapi import APIRouter, HTTPException, Query
from bot_multidelivery.persistence import data_store
from bot_multidelivery.services.deliverer_service import DelivererService
from bot_multidelivery.schemas_models import DelivererInput, DelivererUpdateInput
from bot_multidelivery.routers.auth import hash_secret, normalize_phone
from bot_multidelivery.session import session_manager
import time

router = APIRouter(prefix="/admin", tags=["Admin Team"])

@router.get("/team")
async def get_team():
    """Lista todos os entregadores cadastrados"""
    deliverers = data_store.load_deliverers()
    return [
        {
            "id": d.telegram_id,
            "name": d.name,
            "whatsapp_phone": d.whatsapp_phone,
            "has_pin": bool(d.pin_hash),
            "is_partner": d.is_partner,
            "deliveries": d.total_deliveries
        }
        for d in deliverers
    ]

@router.post("/team")
async def add_member(data: DelivererInput):
    """Adiciona novo membro à equipe"""
    try:
        pin_hash = None
        if data.pin:
            pin_clean = data.pin.strip()
            if len(pin_clean) < 4 or len(pin_clean) > 8 or not pin_clean.isdigit():
                raise HTTPException(status_code=400, detail="O PIN deve ter entre 4 e 8 dígitos numéricos")
            pin_hash = hash_secret(pin_clean)

        phone = normalize_phone(data.whatsapp_phone) if data.whatsapp_phone else None
        DelivererService.add_deliverer(
            telegram_id=data.telegram_id or -int(time.time() * 1000),
            name=data.name.strip(),
            whatsapp_phone=phone,
            pin_hash=pin_hash,
            is_partner=data.is_partner
        )
        return {"status": "success", "message": f"{data.name} adicionado!"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@router.patch("/team/{user_id}")
async def update_member(user_id: int, data: DelivererUpdateInput):
    """Atualiza telefone, nome ou PIN de um entregador existente"""
    updates = {}
    if data.name is not None and data.name.strip():
        updates["name"] = data.name.strip()
    if data.whatsapp_phone is not None:
        updates["whatsapp_phone"] = normalize_phone(data.whatsapp_phone) or None
    if data.is_partner is not None:
        updates["is_partner"] = data.is_partner
    if data.pin is not None and data.pin.strip():
        pin_clean = data.pin.strip()
        if len(pin_clean) < 4 or len(pin_clean) > 8 or not pin_clean.isdigit():
            raise HTTPException(status_code=400, detail="O PIN deve ter entre 4 e 8 dígitos numéricos")
        updates["pin_hash"] = hash_secret(pin_clean)

    if not updates:
        return {"status": "ok", "message": "Nenhuma alteração enviada"}

    updated = DelivererService.update_deliverer(user_id, **updates)
    if not updated:
        raise HTTPException(status_code=404, detail="Entregador não encontrado")
    return {"status": "success", "message": "Entregador atualizado com sucesso"}

@router.delete("/team/{user_id}")
async def remove_member(user_id: int):
    """Remove membro permanentemente utilizando a persistência"""
    try:
        data_store.delete_deliverer(user_id)
        return {"status": "success", "deleted_id": user_id}
    except Exception as e:
        return {"status": "success", "warning": str(e)}

@router.get("/stats")
async def get_stats(period: str = Query(default="today")):
    """
    Retorna métricas reais do Dashboard por período (today | week | month),
    somando Rotas Rápidas (solo_routes) + Sessões do Roteirizador,
    além de total acumulado histórico, rota ativa e últimas 3 rotas.
    """
    from bot_multidelivery.services.solo_route_service import list_solo_routes

    now = datetime.now()
    if period == "week":
        # Semana vigente (segunda-feira 00:00 até agora)
        start_dt = (now - timedelta(days=now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
    elif period == "month":
        # Mês vigente (dia 1 00:00 até agora)
        start_dt = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    else:
        period = "today"
        # Dia vigente (00:00 até agora — zera automaticamente todo dia)
        start_dt = now.replace(hour=0, minute=0, second=0, microsecond=0)

    deliverers = data_store.load_deliverers()
    solo_routes = list_solo_routes(limit=500)
    all_sessions = session_manager.list_sessions(finalized_only=False)

    # Métricas do período selecionado
    period_packages = 0
    period_delivered = 0
    period_failed = 0
    period_pending = 0
    period_distance_km = 0.0
    period_duration_min = 0.0
    period_routes_count = 0

    # Acumulado geral (histórico real)
    total_delivered_all = 0
    total_failed_all = 0
    total_distance_all = 0.0
    total_routes_all = 0

    # Lista unificada para extrair as 3 rotas mais recentes
    unified_recent = []

    for r in solo_routes:
        stops = r.get("stops") or []
        stops_total = r.get("total_stops") or len(stops)
        deliv = r.get("delivered_count") or 0
        fail = r.get("failed_count") or 0
        pend = max(0, stops_total - deliv - fail)
        dist = float(r.get("total_distance_km") or 0.0)
        dur = float(
            r.get("actual_duration_min")
            if r.get("actual_duration_min") is not None
            else (r.get("total_duration_min") or 0.0)
        )

        total_delivered_all += deliv
        total_failed_all += fail
        total_distance_all += dist
        total_routes_all += 1

        created_str = r.get("created_at")
        created_dt = None
        if created_str:
            try:
                created_dt = datetime.fromisoformat(created_str)
            except Exception:
                created_dt = None

        if created_dt and created_dt >= start_dt:
            period_packages += stops_total
            period_delivered += deliv
            period_failed += fail
            period_pending += pend
            period_distance_km += dist
            period_duration_min += dur
            period_routes_count += 1

        unified_recent.append({
            "id": r["id"],
            "source": "rapida",
            "vehicle": r.get("vehicle") or "car",
            "name": r.get("name") or f"Rota Rápida {r['id'][:6]}",
            "status": r.get("status") or "active",
            "total_stops": stops_total,
            "delivered": deliv,
            "failed": fail,
            "distance_km": round(dist, 1),
            "duration_min": round(dur, 0),
            "created_at": created_str,
        })

    for s in all_sessions:
        s_deliv = 0
        s_fail = 0
        s_total = s.total_packages or 0
        s_dist = 0.0
        for rt in (s.routes or []):
            s_dist += float(getattr(rt, "total_distance_km", 0.0) or 0.0)
            for pt in (rt.optimized_order or []):
                if pt.status == "delivered":
                    s_deliv += 1
                elif pt.status == "failed":
                    s_fail += 1
        s_pend = max(0, s_total - s_deliv - s_fail)

        total_delivered_all += s_deliv
        total_failed_all += s_fail
        total_distance_all += s_dist
        total_routes_all += 1

        if s.created_at and s.created_at >= start_dt:
            period_packages += s_total
            period_delivered += s_deliv
            period_failed += s_fail
            period_pending += s_pend
            period_distance_km += s_dist
            period_routes_count += 1

        unified_recent.append({
            "id": s.session_id,
            "source": "roteirizador",
            "vehicle": None,
            "name": s.session_name or f"Sessão {s.session_id[:8]}",
            "status": "completed" if s.is_finalized else "active",
            "total_stops": s_total,
            "delivered": s_deliv,
            "failed": s_fail,
            "distance_km": round(s_dist, 1),
            "duration_min": 0,
            "created_at": s.created_at.isoformat() if s.created_at else None,
        })

    unified_recent.sort(key=lambda x: x.get("created_at") or "", reverse=True)
    recent_routes = unified_recent[:3]

    finished_in_period = period_delivered + period_failed
    period_success_rate = round((period_delivered / finished_in_period) * 100, 1) if finished_in_period > 0 else 0.0

    finished_all = total_delivered_all + total_failed_all
    all_success_rate = round((total_delivered_all / finished_all) * 100, 1) if finished_all > 0 else 0.0

    # Detectar rota ativa (prioriza Rota Rápida ativa ou Sessão ativa)
    active_solo = next((r for r in solo_routes if r.get("status") == "active"), None)
    active_session = session_manager.get_active_session()

    active_route = None
    if active_solo:
        st_total = active_solo.get("total_stops") or len(active_solo.get("stops") or [])
        st_deliv = active_solo.get("delivered_count") or 0
        st_fail = active_solo.get("failed_count") or 0
        active_route = {
            "id": active_solo["id"],
            "source": "rapida",
            "vehicle": active_solo.get("vehicle") or "car",
            "name": active_solo.get("name") or "Rota Rápida",
            "total": st_total,
            "delivered": st_deliv,
            "failed": st_fail,
            "pending": max(0, st_total - st_deliv - st_fail),
        }
    elif active_session:
        all_r = active_session.routes or []
        s_tot = sum(r.total_packages for r in all_r)
        s_del = sum(r.delivered_count for r in all_r)
        active_route = {
            "id": active_session.session_id,
            "source": "roteirizador",
            "vehicle": None,
            "name": active_session.session_name or "Sessão Ativa",
            "total": s_tot,
            "delivered": s_del,
            "failed": 0,
            "pending": max(0, s_tot - s_del),
        }

    return {
        "period": period,
        "packages_total": period_packages,
        "delivered": period_delivered,
        "failed": period_failed,
        "pending": period_pending,
        "success_rate": period_success_rate,
        "distance_km": round(period_distance_km, 1),
        "duration_min": round(period_duration_min, 0),
        "routes_count": period_routes_count,
        "accumulated": {
            "total_delivered": total_delivered_all,
            "total_failed": total_failed_all,
            "success_rate": all_success_rate,
            "total_distance_km": round(total_distance_all, 1),
            "total_routes": total_routes_all,
        },
        "total_deliverers": len(deliverers),
        "total_packages_delivered": total_delivered_all,
        "system_status": "online",
        "active_session": bool(active_route),
        "session_id": active_route["id"] if active_route else None,
        "session_name": active_route["name"] if active_route else None,
        "active_route": active_route,
        "recent_routes": recent_routes,
    }


@router.post("/force_delete/{session_id}")
async def force_delete_session(session_id: str):
    """Força exclusão completa de sessão (uso administrativo)."""
    try:
        # Tenta forçar exclusão via SessionManager
        deleted = session_manager.delete_session(session_id, force=True)
        return {"status": "success", "deleted": bool(deleted), "session_id": session_id}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
