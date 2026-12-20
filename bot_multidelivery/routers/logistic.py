# -*- coding: utf-8 -*-
import os
import math
import logging
import uuid
from datetime import datetime
from fastapi import APIRouter, HTTPException, BackgroundTasks, status, Query, Body
from fastapi.responses import JSONResponse
from typing import List, Dict, Optional
from pydantic import BaseModel
from bot_multidelivery.schemas_models import OptimizeInput, AssignRouteInput, SaveCreativeRoutesInput, ChangeRouteVehicleInput
from bot_multidelivery.session import session_manager, Route, RouteStatus
from bot_multidelivery.models import DeliveryPoint, Cluster
from bot_multidelivery.clustering import TerritoryDivider
from bot_multidelivery.services.deliverer_service import deliverer_service
from bot_multidelivery.services.subroute_optimizer import optimize_subroute_points, normalize_vehicle, group_ordered_points_into_stops
from bot_multidelivery.persistence import data_store
from bot_multidelivery.colors import get_color_for_index

router = APIRouter(prefix="/routes", tags=["Routes"])
logger = logging.getLogger(__name__)


def _is_valid_coord(lat: Optional[float], lng: Optional[float]) -> bool:
    if lat is None or lng is None:
        return False
    try:
        lat_f = float(lat)
        lng_f = float(lng)
    except (TypeError, ValueError):
        return False
    if not (math.isfinite(lat_f) and math.isfinite(lng_f)):
        return False
    if not (-90.0 <= lat_f <= 90.0 and -180.0 <= lng_f <= 180.0):
        return False
    return abs(lat_f) > 0.01 and abs(lng_f) > 0.01


def _resolve_and_persist_base(
    session,
    req_lat: Optional[float] = None,
    req_lng: Optional[float] = None,
    req_address: Optional[str] = None,
    points: Optional[List[DeliveryPoint]] = None,
) -> tuple[float, float]:
    """
    Resolve a base real da sessão priorizando:
    1) Coordenadas explicitamente enviadas no request (e persiste na sessão);
    2) Base já salva na sessão;
    3) Centroide dos pontos da entrega (nunca joga para o Centro do Rio sem necessidade);
    4) Fallback padrão (-22.9068, -43.1729) apenas se não houver nenhum ponto válido.
    """
    if _is_valid_coord(req_lat, req_lng):
        lat_f = float(req_lat)
        lng_f = float(req_lng)
        addr = (
            req_address.strip()
            if isinstance(req_address, str) and req_address.strip()
            else (session.base_address or "")
        )
        session_manager.set_base_location(addr, lat_f, lng_f, session.session_id)
        return lat_f, lng_f

    if _is_valid_coord(getattr(session, "base_lat", None), getattr(session, "base_lng", None)):
        return float(session.base_lat), float(session.base_lng)

    if points:
        valid_pts = [
            p for p in points
            if _is_valid_coord(getattr(p, "lat", None), getattr(p, "lng", None))
        ]
        if valid_pts:
            c_lat = sum(float(p.lat) for p in valid_pts) / len(valid_pts)
            c_lng = sum(float(p.lng) for p in valid_pts) / len(valid_pts)
            return c_lat, c_lng

    return -22.9068, -43.1729

# --- Pydantic Models ---
class AssignRoutesRequest(BaseModel):
    session_id: str
    assignments: Dict[str, int]  # {route_id: deliverer_telegram_id}


def build_route_preview(route: Route, idx: int) -> Dict:
    points = route.optimized_order or []
    total_packages = len(points)
    stops = group_ordered_points_into_stops(points)
    unique_stops = len(stops)
    dist_km = getattr(route, "distance_km", None)
    if dist_km is None:
        dist_km = route.total_distance_km
    has_tracking = any(
        getattr(p, "tracking_code", None)
        or (getattr(p, "package_id", None) and not str(p.package_id).startswith("pkg_"))
        for p in points
    )
    return {
        "route_id": route.id,
        "id": route.id,
        "name": f"Rota {idx + 1}",
        "vehicle": getattr(route, "vehicle", "bike") or "bike",
        "return_to_base": bool(getattr(route, "return_to_base", False)),
        "distance_km": round(float(dist_km or 0.0), 2),
        "estimated_duration_min": getattr(route, "estimated_duration_min", None),
        "unique_stops_count": unique_stops,
        "total_stops": unique_stops,
        "total_packages": total_packages,
        "total_points": total_packages,
        "packages_count": total_packages,
        "has_tracking": has_tracking,
        "percentage_load": 0,
        "color": route.color,
        "geometry": getattr(route, "route_geometry", None),
        "map_url": None,
        "points_sample": [
            {
                "index": st["index"],
                "id": st["id"],
                "address": st["address"],
                "lat": st["lat"],
                "lng": st["lng"],
                "bairro": st["bairro"],
                "cep": st["cep"],
                "packages_count": st["packages_count"],
                "status": st["status"],
            }
            for st in stops
            if st["lat"] and st["lng"]
        ],
        "stops": stops,
        "assigned_to": route.assigned_to_name,
        "assigned_to_id": route.assigned_to_telegram_id,
    }

# ============================================
# FUNÇÃO AUXILIAR DE NOTIFICAÇÃO (BACKGROUND)
# ============================================
async def process_notifications(session_id: str, assignments: Dict[str, int]):
    """Processa o envio de notificações Web Push (PWA) em segundo plano para não travar a UI"""
    from bot_multidelivery.services.push_service import notify_route_assigned_push
    
    session = session_manager.get_session(session_id)
    if not session:
        logger.error(f"❌ Sessão {session_id} não encontrada para notificações")
        return

    for route_id, deliverer_id in assignments.items():
        # Busca exata
        route = next((r for r in session.routes if str(r.id) == str(route_id)), None)
        if not route:
            # Fallback para rotas com prefixo (usado no modo criativo/automático)
            route = next((r for r in session.routes if str(r.id).endswith(str(route_id))), None)
            
        if not route:
            logger.warning(f"⚠️ Rota {route_id} não encontrada em process_notifications. Disponíveis: {[r.id for r in session.routes]}")
            continue

        logger.info(f"📱 Notificando entregador {deliverer_id} para rota {route.id}...")
        
        try:
            # Preparar dados e garantir tipos
            coordinates = None
            if hasattr(route, 'optimized_order') and route.optimized_order:
                 coordinates = [(float(p.lat), float(p.lng)) for p in route.optimized_order if hasattr(p, 'lat') and p.lat]
            
            # Usar pontos da rota para endereços (compatibilidade com manual e auto)
            pts = []
            if hasattr(route, 'cluster') and route.cluster and hasattr(route.cluster, 'points'):
                pts = route.cluster.points
            elif hasattr(route, 'optimized_order') and route.optimized_order:
                pts = route.optimized_order
                
            addresses = [str(p.address or '') for p in pts] if pts else []

            # Tentar pegar duração e distância exatas via OSRM
            exact_distance_km = route.total_distance_km or 0.0
            exact_duration_min = None
            
            if coordinates:
                try:
                    from bot_multidelivery.services.osrm_service import osrm_client
                    # Inclui a base como ponto inicial, convertendo para float
                    base_coords = [(float(session.base_lat or 0.0), float(session.base_lng or 0.0))] + coordinates
                    geom_result = await osrm_client.get_route_geometry_async(base_coords)
                    
                    if geom_result and not geom_result.fallback_used:
                        exact_distance_km = geom_result.distance_km
                        exact_duration_min = geom_result.duration_min
                except Exception as e:
                    logger.warning(f"⚠️ Não foi possível obter rota exata OSRM para notificação: {e}")

            await notify_route_assigned_push(
                deliverer_id=deliverer_id,
                route_color=route.color,
                total_packages=route.total_packages,
                distance_km=exact_distance_km,
                duration_min=exact_duration_min,
            )
        except Exception as e:
            logger.error(f"🚨 Erro ao notificar rota {route_id}: {e}", exc_info=True)

# ============================================
# ENDPOINTS DE GESTÃO DE ROTAS
# ============================================

@router.post("/divide-and-assign")
@router.post("/optimize")
async def optimize_routes(data: OptimizeInput):
    """Divide e otimiza a rota automaticamente."""
    session = session_manager.get_session(data.session_id) if data.session_id else session_manager.get_current_session()
    
    if not session or not session.romaneios:
        raise HTTPException(status_code=400, detail="Nenhum romaneio importado na sessão.")

    all_points: List[DeliveryPoint] = []
    completed_package_ids = {
        point.package_id
        for route in session.routes
        if route.status == RouteStatus.COMPLETED
        for point in route.optimized_order
    }
    for rom in session.romaneios:
        all_points.extend(
            point for point in rom.points
            if point.package_id not in completed_package_ids
        )

    if not all_points:
        raise HTTPException(status_code=400, detail="Não há pacotes novos para roteirizar nesta sessão.")

    vehicle_clean = normalize_vehicle(data.vehicle)
    strategy_clean = (data.strategy or "loop").strip().lower()
    if strategy_clean not in ("street", "loop"):
        strategy_clean = "loop"
    balance_mode_clean = (getattr(data, "balance_mode", None) or "equal").strip().lower()
    if balance_mode_clean not in ("equal", "lighter_far"):
        balance_mode_clean = "equal"
    is_loop = (strategy_clean == "loop")

    base_lat, base_lng = _resolve_and_persist_base(
        session,
        req_lat=getattr(data, "base_lat", None),
        req_lng=getattr(data, "base_lng", None),
        req_address=getattr(data, "base_address", None),
        points=all_points,
    )

    divider = TerritoryDivider(base_lat, base_lng, mode=vehicle_clean)
    clusters = divider.divide_into_clusters(
        all_points,
        k=data.num_deliverers,
        strategy=strategy_clean,
        balance_mode=balance_mode_clean,
    )

    routes: List[Route] = []
    for idx, cluster in enumerate(clusters):
        opt = await optimize_subroute_points(
            cluster.points,
            base_lat,
            base_lng,
            vehicle=vehicle_clean,
            return_to_base=is_loop,
        )
        color = get_color_for_index(idx)
        
        # ID Único: prefixado com session_id para evitar conflitos no DB
        route_id = (
            f"{session.session_id}_ROTA_{cluster.id + 1}_"
            f"{uuid.uuid4().hex[:6]}"
        )
        
        route = Route(
            id=route_id,
            cluster=cluster,
            color=color,
            optimized_order=opt["ordered_points"],
            vehicle=opt["vehicle"],
            return_to_base=is_loop,
            distance_km=opt["distance_km"],
            estimated_duration_min=opt["estimated_duration_min"],
            unique_stops_count=opt["unique_stops_count"],
            route_geometry=opt["geometry"],
        )
        routes.append(route)

    session_manager.set_routes(routes, session.session_id)

    preview = []
    entregadores_lista = [{'name': d.name, 'id': str(d.telegram_id)} for d in deliverer_service.get_all_deliverers()]

    total_route_packages = sum(len(r.optimized_order or []) for r in routes) or 1
    for idx, r in enumerate(routes):
        center = r.cluster.centroid if r.cluster else (session.base_lat, session.base_lng)
        route_preview = build_route_preview(r, idx)
        route_preview.update({
            "route_id": r.id,  # Mapeamento para o frontend RouteAnalysisView.jsx
            "id": r.id,
            "name": f"Rota {r.id.split('_')[-1]}",
            "total_packages": len(r.optimized_order), # Mapeamento frontend
            "total_points": len(r.optimized_order),   # Mapeamento frontend
            "packages_count": len(r.optimized_order),
            "percentage_load": round(len(r.optimized_order or []) / total_route_packages * 100),
            "color": r.color,
            "center": {"lat": center[0], "lng": center[1]},
            "deliverer_id": None
        })
        preview.append(route_preview)

    return {
        "status": "success",
        "base_lat": base_lat,
        "base_lng": base_lng,
        "base_address": session.base_address,
        "routes": preview,
        "available_deliverers": entregadores_lista
    }

@router.post("/assign-multiple")
async def assign_multiple_routes(background_tasks: BackgroundTasks, request: AssignRoutesRequest = Body(...)):
    """Atribui múltiplas rotas e notifica em background."""
    session = session_manager.get_session(request.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Sessão não encontrada")
    
    results = {}
    for route_id, deliverer_id in request.assignments.items():
        # Busca flexível por ID (string ou objeto)
        route = next((r for r in session.routes if str(r.id) == str(route_id)), None)
        if not route:
            # Fallback: se o frontend mandou apenas o sufixo (ex: ROTA_1), tenta encontrar
            route = next((r for r in session.routes if r.id.endswith(str(route_id))), None)
            
        if not route:
            logger.error(f"❌ Rota {route_id} não encontrada na sessão {session.session_id}. Disponíveis: {[r.id for r in session.routes]}")
            raise HTTPException(status_code=404, detail=f"Rota {route_id} não encontrada")
        
        deliverer = data_store.get_deliverer(deliverer_id)
        if not deliverer:
            raise HTTPException(status_code=404, detail=f"Entregador {deliverer_id} não encontrado")

        route.assigned_to_telegram_id = deliverer_id
        route.assigned_to_name = deliverer.name
        results[route_id] = {"deliverer_id": deliverer_id, "deliverer_name": deliverer.name}

    session_manager.save_session(session)
    background_tasks.add_task(process_notifications, request.session_id, request.assignments)

    return {"status": "success", "assignments": results}

@router.post("/assign")
async def assign_route(data: AssignRouteInput):
    """Atribuir rota individual."""
    # Busca por session_id se fornecido, senão usa atual
    session = session_manager.get_session(data.session_id) if data.session_id else session_manager.get_current_session()
    
    if not session:
        raise HTTPException(status_code=404, detail="Sessão não encontrada")
        
    success = session_manager.assign_route(data.route_id, data.deliverer_id, session_id=session.session_id)
    
    if not success:
        # Tenta busca flexível se falhou (compatibilidade com prefixos)
        for r in session.routes:
            if r.id.endswith(data.route_id):
                success = session_manager.assign_route(r.id, data.deliverer_id, session_id=session.session_id)
                break
                
    if not success:
         raise HTTPException(status_code=404, detail=f"Rota {data.route_id} não encontrada na sessão")
         
    return {"status": "success"}

@router.post("/creative/save")
async def save_creative_routes(data: SaveCreativeRoutesInput):
    """Salva rotas manuais e sequencia automaticamente conforme veículo (bike contramão / carro)."""
    session = session_manager.get_session(data.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Sessão não encontrada")
    
    all_points_map = {p.package_id: p for rom in session.romaneios for p in rom.points}
    default_vehicle = normalize_vehicle(data.vehicle)
    base_lat, base_lng = _resolve_and_persist_base(
        session,
        req_lat=getattr(data, "base_lat", None),
        req_lng=getattr(data, "base_lng", None),
        req_address=getattr(data, "base_address", None),
        points=list(all_points_map.values()),
    )
    new_routes = []
    
    for c_route in data.routes:
        route_points = [all_points_map[pid] for pid in c_route.package_ids if pid in all_points_map]
        if not route_points:
            continue

        route_vehicle = normalize_vehicle(c_route.vehicle or default_vehicle)
        route_return_to_base = (
            bool(c_route.return_to_base)
            if c_route.return_to_base is not None
            else bool(getattr(data, "return_to_base", False))
        )
        valid_coords = [p for p in route_points if getattr(p, "lat", 0) and getattr(p, "lng", 0)]
        center_lat = sum(p.lat for p in valid_coords) / len(valid_coords) if valid_coords else base_lat
        center_lng = sum(p.lng for p in valid_coords) / len(valid_coords) if valid_coords else base_lng

        cluster = Cluster(
            id=len(new_routes),
            center_lat=center_lat,
            center_lng=center_lng,
            points=route_points
        )
        opt = await optimize_subroute_points(
            route_points,
            base_lat,
            base_lng,
            vehicle=route_vehicle,
            return_to_base=route_return_to_base,
        )
        
        # ID Único prefixado
        creative_id = f"{session.session_id}_{c_route.id}"
        
        new_route = Route(
            id=creative_id,
            cluster=cluster,
            color=c_route.color,
            assigned_to_telegram_id=c_route.assigned_to_telegram_id,
            assigned_to_name=c_route.assigned_to_name,
            status=RouteStatus.PENDING,
            optimized_order=opt["ordered_points"],
            vehicle=opt["vehicle"],
            return_to_base=route_return_to_base,
            distance_km=opt["distance_km"],
            estimated_duration_min=opt["estimated_duration_min"],
            unique_stops_count=opt["unique_stops_count"],
            route_geometry=opt["geometry"],
        )
        new_routes.append(new_route)

    session.routes = new_routes
    session.current_step = 'routes_created'
    session_manager.save_session(session)

    total_route_packages = sum(len(r.optimized_order or []) for r in new_routes) or 1
    routes_preview = []
    for idx, route in enumerate(new_routes):
        route_preview = build_route_preview(route, idx)
        route_preview["percentage_load"] = round(len(route.optimized_order or []) / total_route_packages * 100)
        routes_preview.append(route_preview)

    return {
        "status": "success",
        "session_id": session.session_id,
        "routes": routes_preview,
        "assignments": {
            r.id: r.assigned_to_telegram_id
            for r in new_routes
            if r.assigned_to_telegram_id
        }
    }


@router.post("/{session_id}/{route_id}/vehicle")
async def change_subroute_vehicle(session_id: str, route_id: str, data: ChangeRouteVehicleInput):
    """Altera o veículo de uma subrota no meio do caminho e reotimiza sequência/KM/ETA."""
    session = session_manager.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Sessão não encontrada")

    route_idx = next((i for i, r in enumerate(session.routes) if str(r.id) == str(route_id)), None)
    if route_idx is None:
        raise HTTPException(status_code=404, detail="Subrota não encontrada")

    route = session.routes[route_idx]
    new_vehicle = normalize_vehicle(data.vehicle)
    all_pts = list(route.optimized_order or [])
    base_lat, base_lng = _resolve_and_persist_base(session, points=all_pts)

    # Preserva pacotes já entregues/falhados no início e reotimiza os pendentes (ou tudo se ainda não começou)
    delivered_set = set(route.delivered_packages or [])
    done_pts = [p for p in all_pts if p.package_id in delivered_set or getattr(p, "status", "pending") in ("delivered", "failed")]
    pending_pts = [p for p in all_pts if p not in done_pts]

    effective_return = (
        bool(data.return_to_base)
        if data.return_to_base is not None
        else bool(getattr(route, "return_to_base", False))
    )

    if pending_pts:
        start_lat = getattr(done_pts[-1], "lat", base_lat) if done_pts else base_lat
        start_lng = getattr(done_pts[-1], "lng", base_lng) if done_pts else base_lng
        opt = await optimize_subroute_points(
            pending_pts,
            start_lat or base_lat,
            start_lng or base_lng,
            vehicle=new_vehicle,
            return_to_base=effective_return,
            end_lat=base_lat if effective_return else None,
            end_lng=base_lng if effective_return else None,
        )
        route.optimized_order = done_pts + opt["ordered_points"]
        route.distance_km = opt["distance_km"]
        route.estimated_duration_min = opt["estimated_duration_min"]
        route.unique_stops_count = opt["unique_stops_count"]
        route.route_geometry = opt["geometry"]
    route.vehicle = new_vehicle
    route.return_to_base = effective_return
    session_manager.save_session(session)

    preview = build_route_preview(route, route_idx)
    total_route_packages = sum(len(r.optimized_order or []) for r in session.routes) or 1
    preview["percentage_load"] = round(len(route.optimized_order or []) / total_route_packages * 100)
    return {"status": "success", "route": preview}

class SubrouteGpsReoptimizeInput(BaseModel):
    lat: float
    lng: float


@router.post("/{session_id}/{route_id}/reoptimize-gps")
async def reoptimize_subroute_from_gps(session_id: str, route_id: str, data: SubrouteGpsReoptimizeInput):
    """Reotimiza os pacotes pendentes de uma subrota a partir da posição atual do GPS."""
    session = session_manager.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Sessão não encontrada")

    route_idx = next((i for i, r in enumerate(session.routes) if str(r.id) == str(route_id)), None)
    if route_idx is None:
        raise HTTPException(status_code=404, detail="Subrota não encontrada")

    route = session.routes[route_idx]
    all_pts = list(route.optimized_order or [])
    base_lat, base_lng = _resolve_and_persist_base(session, points=all_pts)

    delivered_set = set(route.delivered_packages or [])
    done_pts = [
        p for p in all_pts
        if p.package_id in delivered_set or getattr(p, "status", "pending") in ("delivered", "failed")
    ]
    pending_pts = [p for p in all_pts if p not in done_pts]

    effective_return = bool(getattr(route, "return_to_base", False))
    if pending_pts:
        opt = await optimize_subroute_points(
            pending_pts,
            float(data.lat),
            float(data.lng),
            vehicle=getattr(route, "vehicle", "bike") or "bike",
            return_to_base=effective_return,
            end_lat=base_lat if effective_return else None,
            end_lng=base_lng if effective_return else None,
        )
        route.optimized_order = done_pts + opt["ordered_points"]
        route.distance_km = opt["distance_km"]
        route.estimated_duration_min = opt["estimated_duration_min"]
        route.unique_stops_count = opt["unique_stops_count"]
        route.route_geometry = opt["geometry"]
        session_manager.save_session(session)

    preview = build_route_preview(route, route_idx)
    total_route_packages = sum(len(r.optimized_order or []) for r in session.routes) or 1
    preview["percentage_load"] = round(len(route.optimized_order or []) / total_route_packages * 100)
    return {"status": "success", "route": preview}


@router.post("/start")
async def start_routes(session_id: str = Query(...)):
    """Inicia as rotas para entrega."""
    session = session_manager.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Sessão não encontrada")
    for r in session.routes: r.status = RouteStatus.IN_TRANSIT
    session.current_step = "separating"
    session_manager.save_session(session)
    return {"status": "success"}


@router.post("/{route_id}/start")
async def start_route(route_id: str):
    session = session_manager.get_active_session()
    if not session:
        raise HTTPException(status_code=404, detail="Sessão não encontrada")
    route = next((item for item in session.routes if item.id == route_id), None)
    if not route:
        raise HTTPException(status_code=404, detail="Rota não encontrada")
    if route.status == RouteStatus.COMPLETED:
        raise HTTPException(status_code=409, detail="Rota já concluída")
    route.status = RouteStatus.IN_TRANSIT
    session.current_step = "separating"
    session_manager.save_session(session)
    return {"status": "started", "route_id": route_id}


@router.post("/{route_id}/finish")
async def finish_route(route_id: str):
    session = session_manager.get_active_session()
    if not session:
        raise HTTPException(status_code=404, detail="Sessão não encontrada")
    route = next((item for item in session.routes if item.id == route_id), None)
    if not route:
        raise HTTPException(status_code=404, detail="Rota não encontrada")
    if route.pending_count:
        raise HTTPException(
            status_code=409,
            detail=f"Rota ainda possui {route.pending_count} pacote(s) sem baixa",
        )
    route.status = RouteStatus.COMPLETED
    route.finished_at = datetime.now()
    session.current_step = "routes_completed"
    session_manager.save_session(session)
    return {
        "status": "completed",
        "route_id": route_id,
        "session_id": session.session_id,
        "session_open": True,
        "remaining_routes": sum(
            1 for item in session.routes if item.status != RouteStatus.COMPLETED
        ),
    }
