# -*- coding: utf-8 -*-
"""
Histórico unificado de todas as rotas:
- Roteirizador (sessões de romaneio multi-entregador)
- Rápida (rotas solo estilo Zeo / Circuit)
Tudo em uma única lista cronológica com o mesmo formato de card.
"""
import logging
from fastapi import APIRouter
from bot_multidelivery.session import session_manager
from bot_multidelivery.services.solo_route_service import list_solo_routes

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/history", tags=["History"])


@router.delete("/sessions/{session_id}")
async def delete_session(session_id: str):
    """Exclui permanentemente uma sessão (limpando o histórico)"""
    success = session_manager.delete_session(session_id)
    if success:
        return {"status": "success", "message": "Sessão excluída com sucesso"}
    return {"status": "warning", "message": "Sessão não encontrada ou já excluída"}


@router.get("/sessions")
async def list_history_sessions(limit: int = 100):
    """Lista todas as rotas (Roteirizador + Rápida) unificadas e ordenadas por data."""
    sessions = session_manager.list_sessions(finalized_only=False)
    solo_routes = list_solo_routes(limit=limit)

    result = []

    # 1. Sessões do Roteirizador (romaneios)
    for s in sessions[:limit]:
        is_completed = bool(s.is_finalized)

        if is_completed:
            status = "completed"
        elif s.total_packages == 0:
            status = "empty"
        elif s.current_step == "separating":
            status = "separating"
        else:
            status = "active"

        failure_stats = {}
        total_failed = 0
        total_delivered = 0

        for route in (s.routes or []):
            for point in (route.optimized_order or []):
                if point.status == "failed":
                    total_failed += 1
                    reason = point.failure_reason or "Não especificado"
                    failure_stats[reason] = failure_stats.get(reason, 0) + 1
                elif point.status == "delivered":
                    total_delivered += 1

        created_iso = s.created_at.isoformat() if s.created_at else None
        completed_iso = s.finalized_at.isoformat() if s.finalized_at else None

        result.append({
            "id": s.session_id,
            "source": "roteirizador",
            "session_name": s.session_name or f"Sessão {s.session_id[:8]}",
            "created_at": created_iso,
            "completed_at": completed_iso,
            "addresses_count": s.total_packages,
            "deliverers_count": s.num_deliverers or len(s.routes or []),
            "statistics": {
                "step": s.current_step,
                "is_finalized": is_completed,
                "total_delivered": total_delivered,
                "total_failed": total_failed,
                "failure_reasons": failure_stats,
            },
            "status": status,
            "last_updated": completed_iso or created_iso,
            "is_completed": is_completed,
        })

    # 2. Rotas Rápidas (Modo Solo)
    for r in solo_routes:
        stops = r.get("stops") or []
        failure_stats = {}
        for st in stops:
            if st.get("status") == "failed":
                reason = st.get("failure_reason") or "Não especificado"
                failure_stats[reason] = failure_stats.get(reason, 0) + 1

        is_completed = r.get("status") == "completed"
        created_iso = r.get("created_at")
        completed_iso = r.get("completed_at")

        result.append({
            "id": r["id"],
            "source": "rapida",
            "vehicle": r.get("vehicle") or "car",
            "session_name": r.get("name") or f"Rota Rápida {r['id'][:6]}",
            "created_at": created_iso,
            "completed_at": completed_iso,
            "addresses_count": r.get("total_stops") or len(stops),
            "deliverers_count": 1,
            "distance_km": r.get("total_distance_km") or 0.0,
            "duration_min": r.get("total_duration_min") or 0.0,
            "actual_duration_min": r.get("actual_duration_min"),
            "start_address": r.get("start_address"),
            "end_address": r.get("end_address"),
            "stops": stops,
            "statistics": {
                "step": "completed" if is_completed else "delivering",
                "is_finalized": is_completed,
                "total_delivered": r.get("delivered_count") or 0,
                "total_failed": r.get("failed_count") or 0,
                "failure_reasons": failure_stats,
            },
            "status": "completed" if is_completed else "active",
            "last_updated": completed_iso or created_iso,
            "is_completed": is_completed,
        })

    # Ordena tudo junto por data mais recente primeiro
    result.sort(key=lambda item: item.get("created_at") or "", reverse=True)
    return {"sessions": result[:limit]}
