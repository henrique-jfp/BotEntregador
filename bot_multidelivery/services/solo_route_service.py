# -*- coding: utf-8 -*-
"""
⚡ SOLO ROUTE SERVICE (Modo Zeo / Circuit)
Otimização de rota individual por veículo (bicicleta ou carro),
com endereço inicial fixo, paradas otimizadas e destino final opcional.
Totalmente independente dos roteirizadores multi-entregador.
"""
import asyncio
import json
import logging
import math
import uuid
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from bot_multidelivery.database import SoloRouteDB, db_manager
from bot_multidelivery.services.geocoding_service import geocoding_service
from bot_multidelivery.services.osrm_service import OSRMClient
from bot_multidelivery.services.google_routes_service import (
    compute_google_matrix_async,
    compute_google_route_async,
    refine_tsp_order_or_opt,
)
from bot_multidelivery.services.route_engine import (
    build_vehicle_matrices,
    compute_path_metrics,
    service_minutes,
)
from bot_multidelivery.services.street_sequencer import (
    generate_alternative_sequences,
    sequence_stops_by_street,
)
from bot_multidelivery.utils.address_normalizer import normalize_stop_key

logger = logging.getLogger(__name__)

try:
    from ortools.constraint_solver import pywrapcp, routing_enums_pb2
    HAS_ORTOOLS = True
except ImportError:
    HAS_ORTOOLS = False

FALLBACK_FILE = Path("data/solo_routes.json")

# Clientes OSRM dedicados por tipo de veículo
# Carro: perfil 'driving' (respeita 100% mão única, retornos e conversões)
_OSRM_CAR = OSRMClient(
    base_url="https://router.project-osrm.org",
    profile="driving",
    cache_path="data/osrm_cache_solo_car.json",
    timeout=20.0,
    max_points=100,
)

# Bicicleta urbana: perfil 'foot' (ignora mão única de carro -> permite contramão e atalhos curtos)
# A estimativa de tempo é calibrada para velocidade real de bicicleta urbana (~15 km/h)
_OSRM_BIKE = OSRMClient(
    base_url="https://routing.openstreetmap.de/routed-foot",
    profile="foot",
    cache_path="data/osrm_cache_solo_bike_free.json",
    timeout=20.0,
    max_points=100,
)


def _get_osrm_client(vehicle: str) -> OSRMClient:
    return _OSRM_BIKE if vehicle == "bike" else _OSRM_CAR


def _haversine_km(p1: Tuple[float, float], p2: Tuple[float, float]) -> float:
    lat1, lon1 = math.radians(p1[0]), math.radians(p1[1])
    lat2, lon2 = math.radians(p2[0]), math.radians(p2[1])
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    a = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(a))


def _solve_tsp_order(
    cost_matrix: List[List[int]],
    start_idx: int,
    end_idx: Optional[int],
) -> List[int]:
    """
    Resolve TSP com início fixo e fim fixo (ou aberto quando end_idx is None).
    Retorna a sequência ordenada de índices (excluindo dummy se houver).
    """
    n = len(cost_matrix)
    if n <= 2:
        if end_idx is not None and end_idx != start_idx:
            return [start_idx, end_idx]
        return list(range(n))

    # Se fim for aberto (sem destino fixo), criamos um nó dummy com custo 0 saindo de qualquer parada
    use_dummy_end = end_idx is None
    if use_dummy_end:
        size = n + 1
        dummy = n
        mat = [row + [0] for row in cost_matrix]
        mat.append([0] * size)
        starts = [start_idx]
        ends = [dummy]
    else:
        size = n
        mat = cost_matrix
        starts = [start_idx]
        ends = [end_idx]

    if HAS_ORTOOLS:
        try:
            manager = pywrapcp.RoutingIndexManager(size, 1, starts, ends)
            routing = pywrapcp.RoutingModel(manager)

            def cost_cb(from_index, to_index):
                f = manager.IndexToNode(from_index)
                t = manager.IndexToNode(to_index)
                return mat[f][t]

            cb_idx = routing.RegisterTransitCallback(cost_cb)
            routing.SetArcCostEvaluatorOfAllVehicles(cb_idx)

            search_params = pywrapcp.DefaultRoutingSearchParameters()
            search_params.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
            search_params.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
            search_params.time_limit.seconds = 3

            solution = routing.SolveWithParameters(search_params)
            if solution:
                order = []
                idx = routing.Start(0)
                while not routing.IsEnd(idx):
                    node = manager.IndexToNode(idx)
                    if not use_dummy_end or node != n:
                        order.append(node)
                    idx = solution.Value(routing.NextVar(idx))
                end_node = manager.IndexToNode(idx)
                if not use_dummy_end and end_node not in order:
                    order.append(end_node)
                if end_idx is not None and end_idx == start_idx:
                    closed = refine_tsp_order_or_opt(order + [start_idx], cost_matrix, fixed_end=True)
                    return closed[:-1] if len(closed) > 1 and closed[-1] == start_idx else closed
                return refine_tsp_order_or_opt(order, cost_matrix, fixed_end=(end_idx is not None))
        except Exception as e:
            logger.warning(f"⚠️ OR-Tools falhou no solo_route, usando fallback guloso+2opt: {e}")

    # Fallback Nearest Neighbor + Or-Opt/2-opt caso OR-Tools não encontre
    middle = [i for i in range(n) if i != start_idx and i != end_idx]
    order = [start_idx]
    curr = start_idx
    remaining = set(middle)
    while remaining:
        nxt = min(remaining, key=lambda j: cost_matrix[curr][j])
        order.append(nxt)
        remaining.remove(nxt)
        curr = nxt
    if end_idx is not None and end_idx != start_idx:
        order.append(end_idx)
    if end_idx is not None and end_idx == start_idx:
        closed = refine_tsp_order_or_opt(order + [start_idx], cost_matrix, fixed_end=True)
        return closed[:-1] if len(closed) > 1 and closed[-1] == start_idx else closed
    return refine_tsp_order_or_opt(order, cost_matrix, fixed_end=(end_idx is not None))


async def _geocode_one(address: str, lat: Optional[float] = None, lng: Optional[float] = None) -> Dict:
    """Geocodifica um endereço (ou reutiliza lat/lng caso venha do GPS)."""
    if lat is not None and lng is not None:
        return {"address": address or f"{lat:.5f}, {lng:.5f}", "lat": float(lat), "lng": float(lng)}

    coords = await asyncio.to_thread(geocoding_service.geocode, address)
    if not coords or coords[0] is None or coords[1] is None:
        raise ValueError(f"Não foi possível localizar o endereço: '{address}'")
    return {"address": address.strip(), "lat": float(coords[0]), "lng": float(coords[1])}


async def create_optimized_solo_route(
    name: Optional[str],
    vehicle: str,
    start_address: str,
    stops_addresses: List,
    end_address: Optional[str] = None,
    return_to_start: bool = False,
    start_lat: Optional[float] = None,
    start_lng: Optional[float] = None,
    end_lat: Optional[float] = None,
    end_lng: Optional[float] = None,
) -> Dict:
    """
    Geocodifica (ou reutiliza lat/lng do autocomplete), calcula matriz OSRM (bike ou carro),
    otimiza com OR-Tools e salva a rota solo no banco de dados.
    """
    vehicle_clean = "bike" if (vehicle or "").lower() in ("bike", "bicycle", "bicicleta", "cycling") else "car"
    clean_stops = []
    for item in stops_addresses or []:
        if isinstance(item, dict):
            addr = (item.get("address") or "").strip()
            if addr:
                clean_stops.append({
                    "address": addr,
                    "lat": item.get("lat"),
                    "lng": item.get("lng"),
                    "bairro": item.get("bairro") or "",
                    "cep": item.get("cep") or "",
                    "packages_count": int(item.get("packages_count") or 1),
                    "tracking_codes": list(item.get("tracking_codes") or []),
                })
        elif isinstance(item, str) and item.strip():
            clean_stops.append({"address": item.strip(), "lat": None, "lng": None, "bairro": "", "cep": ""})

    if not clean_stops:
        raise ValueError("Adicione pelo menos 1 endereço de entrega.")

    # 1. Geocodificar início, paradas e fim (se informado)
    start_pt = await _geocode_one(start_address, start_lat, start_lng)

    geocoded_stops = []
    failed_addresses = []
    for item in clean_stops:
        try:
            query_addr = item["address"]
            if (item.get("lat") is None or item.get("lng") is None):
                extra = []
                if item.get("bairro") and item["bairro"].lower() not in query_addr.lower():
                    extra.append(item["bairro"])
                if item.get("cep") and item["cep"] not in query_addr:
                    extra.append(item["cep"])
                if extra:
                    query_addr = f"{query_addr}, {', '.join(extra)}"
            pt = await _geocode_one(query_addr, item.get("lat"), item.get("lng"))
            pt["address"] = item["address"]
            pt["bairro"] = item.get("bairro") or ""
            pt["cep"] = item.get("cep") or ""
            pt["packages_count"] = int(item.get("packages_count") or 1)
            pt["tracking_codes"] = list(item.get("tracking_codes") or [])
            geocoded_stops.append(pt)
        except Exception:
            failed_addresses.append(item["address"])

    if not geocoded_stops:
        raise ValueError(
            "Nenhum endereço de parada pôde ser localizado. Tente incluir rua, número e bairro/cidade."
        )

    # Agrupa paradas no mesmo endereço/número (ex.: entrada manual/voz duplicada ou Shopee)
    merged_map: Dict[str, Dict] = {}
    merged_stops: List[Dict] = []
    for pt in geocoded_stops:
        s_key = normalize_stop_key(pt["address"], pt["lat"], pt["lng"])
        if s_key in merged_map:
            existing = merged_map[s_key]
            existing["packages_count"] += int(pt.get("packages_count") or 1)
            for tc in pt.get("tracking_codes") or []:
                tc_clean = str(tc).strip()
                if tc_clean and tc_clean not in existing["tracking_codes"]:
                    existing["tracking_codes"].append(tc_clean)
        else:
            entry = dict(pt)
            entry["tracking_codes"] = [str(c).strip() for c in (pt.get("tracking_codes") or []) if str(c).strip()]
            entry["packages_count"] = max(int(pt.get("packages_count") or 1), len(entry["tracking_codes"]) or 1)
            merged_map[s_key] = entry
            merged_stops.append(entry)

    # Garante códigos individuais quando houver 2+ pacotes sem código de rastreio (entrada manual/voz)
    for entry in merged_stops:
        pkg_n = max(int(entry.get("packages_count") or 1), len(entry["tracking_codes"]))
        entry["packages_count"] = pkg_n
        while len(entry["tracking_codes"]) < pkg_n:
            entry["tracking_codes"].append(f"Pacote #{len(entry['tracking_codes']) + 1}")
    geocoded_stops = merged_stops

    end_pt = None
    if return_to_start:
        end_pt = dict(start_pt)
    elif end_address and end_address.strip():
        end_pt = await _geocode_one(end_address, end_lat, end_lng)
    elif end_lat is not None and end_lng is not None:
        end_pt = await _geocode_one(end_address or "Destino final", end_lat, end_lng)

    # 2. Montar lista de nós: [start, stop_0, stop_1, ..., (end opcional)]
    nodes: List[Dict] = [start_pt] + geocoded_stops
    end_idx: Optional[int] = None
    if end_pt is not None:
        nodes.append(end_pt)
        end_idx = len(nodes) - 1

    coords_list: List[Tuple[float, float]] = [(n["lat"], n["lng"]) for n in nodes]

    # 3. Matriz real (Google Routes para carro / OSRM foot para bike) + Sequenciador por Ruas (zigue-zague)
    dur_sec, dist_m, _ = await build_vehicle_matrices(coords_list, vehicle_clean)
    stop_node_indices = [i for i in range(1, len(nodes)) if i != end_idx]

    # 4. Resolver ordem por trechos de rua (dois lados juntos, sem voltas desnecessárias)
    stop_indices = sequence_stops_by_street(
        nodes,
        stop_node_indices,
        dur_sec,
        dist_m,
        vehicle=vehicle_clean,
        start_node=0,
        end_node=end_idx,
    )

    ordered_stops = []
    for seq, node_idx in enumerate(stop_indices, start=1):
        pt = nodes[node_idx]
        ordered_stops.append(
            {
                "index": seq,
                "address": pt["address"],
                "lat": pt["lat"],
                "lng": pt["lng"],
                "bairro": pt.get("bairro") or "",
                "cep": pt.get("cep") or "",
                "packages_count": int(pt.get("packages_count") or 1),
                "tracking_codes": list(pt.get("tracking_codes") or []),
                "status": "pending",
                "failure_reason": None,
                "notes": "",
                "completed_at": None,
            }
        )

    # 5. Calcular geometria, km total e duração total exatos do trajeto final
    full_path_coords = [(start_pt["lat"], start_pt["lng"])] + [
        (s["lat"], s["lng"]) for s in ordered_stops
    ]
    if end_pt is not None:
        full_path_coords.append((end_pt["lat"], end_pt["lng"]))

    metrics = await compute_path_metrics(full_path_coords, vehicle_clean)
    total_distance_km = metrics["distance_km"]
    raw_travel_min = metrics["travel_min"]
    route_geometry_final = metrics["geometry"] or []

    # Tempo realista de serviço nas entregas (3 min por parada + pacotes extras no mesmo prédio)
    num_stops = len(ordered_stops)
    total_packages = sum(int(s.get("packages_count") or 1) for s in ordered_stops)
    total_duration_min = round(raw_travel_min + service_minutes(num_stops, total_packages), 1)

    now = datetime.now()
    vehicle_label = "Bike" if vehicle_clean == "bike" else "Carro"
    route_name = (name or "").strip() or f"Rota {vehicle_label} — {now.strftime('%d/%m %H:%M')}"

    route_dict = {
        "id": str(uuid.uuid4())[:12],
        "name": route_name,
        "vehicle": vehicle_clean,
        "status": "active",
        "start_address": start_pt["address"],
        "start_lat": start_pt["lat"],
        "start_lng": start_pt["lng"],
        "end_address": end_pt["address"] if end_pt else None,
        "end_lat": end_pt["lat"] if end_pt else None,
        "end_lng": end_pt["lng"] if end_pt else None,
        "stops": ordered_stops,
        "route_geometry": route_geometry_final or None,
        "total_distance_km": total_distance_km,
        "total_duration_min": total_duration_min,
        "actual_duration_min": None,
        "total_stops": len(ordered_stops),
        "delivered_count": 0,
        "failed_count": 0,
        "revenue_value": None,
        "cost_value": None,
        "created_at": now.isoformat(),
        "started_at": None,
        "completed_at": None,
        "failed_addresses": failed_addresses,
    }
    route_dict.update(_compute_solo_package_counts(ordered_stops))

    _save_solo_route(route_dict)
    return route_dict


def _compute_solo_package_counts(stops: List[Dict]) -> Dict[str, int]:
    """Calcula total, entregues e falhas a nível de PACOTES individuais (Shopee e agrupados)."""
    total_pkgs = 0
    delivered_pkgs = 0
    failed_pkgs = 0
    for s in (stops or []):
        codes = [str(c).strip() for c in (s.get("tracking_codes") or []) if str(c).strip()]
        pkg_count = max(int(s.get("packages_count") or 1), len(codes), 1)
        total_pkgs += pkg_count

        pkg_statuses = s.get("package_statuses") or {}
        if codes and isinstance(pkg_statuses, dict) and pkg_statuses:
            for code in codes:
                st = (pkg_statuses.get(code) or {}).get("status") or (s.get("status") or "pending")
                if st == "delivered":
                    delivered_pkgs += 1
                elif st == "failed":
                    failed_pkgs += 1
        else:
            st = s.get("status") or "pending"
            if st == "delivered":
                delivered_pkgs += pkg_count
            elif st == "failed":
                failed_pkgs += pkg_count

    return {
        "total_packages_count": total_pkgs,
        "delivered_packages_count": delivered_pkgs,
        "failed_packages_count": failed_pkgs,
    }


def _row_to_dict(row: SoloRouteDB) -> Dict:
    stops = row.stops or []
    pkg_counts = _compute_solo_package_counts(stops)
    return {
        "id": row.id,
        "name": row.name,
        "vehicle": row.vehicle,
        "status": row.status,
        "start_address": row.start_address,
        "start_lat": row.start_lat,
        "start_lng": row.start_lng,
        "end_address": row.end_address,
        "end_lat": row.end_lat,
        "end_lng": row.end_lng,
        "stops": stops,
        "route_geometry": row.route_geometry,
        "total_distance_km": row.total_distance_km or 0.0,
        "total_duration_min": row.total_duration_min or 0.0,
        "actual_duration_min": getattr(row, "actual_duration_min", None),
        "total_stops": row.total_stops or len(stops),
        "delivered_count": row.delivered_count or 0,
        "failed_count": row.failed_count or 0,
        **pkg_counts,
        "revenue_value": getattr(row, "revenue_value", None),
        "cost_value": getattr(row, "cost_value", None),
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "started_at": row.started_at.isoformat() if getattr(row, "started_at", None) else None,
        "completed_at": row.completed_at.isoformat() if row.completed_at else None,
    }


def _load_fallback() -> List[Dict]:
    if not FALLBACK_FILE.exists():
        return []
    try:
        return json.loads(FALLBACK_FILE.read_text(encoding="utf-8"))
    except Exception:
        return []


def _save_fallback(items: List[Dict]) -> None:
    FALLBACK_FILE.parent.mkdir(parents=True, exist_ok=True)
    FALLBACK_FILE.write_text(json.dumps(items, indent=2, ensure_ascii=False), encoding="utf-8")


def _save_solo_route(data: Dict) -> None:
    if db_manager.is_connected:
        with db_manager.get_session() as session:
            existing = session.query(SoloRouteDB).filter_by(id=data["id"]).first()
            if existing:
                existing.name = data["name"]
                existing.status = data["status"]
                existing.stops = data["stops"]
                existing.route_geometry = data.get("route_geometry")
                existing.total_distance_km = data.get("total_distance_km", existing.total_distance_km)
                existing.total_duration_min = data.get("total_duration_min", existing.total_duration_min)
                existing.total_stops = data.get("total_stops", len(data["stops"]))
                existing.delivered_count = data["delivered_count"]
                existing.failed_count = data["failed_count"]
                existing.revenue_value = data.get("revenue_value")
                existing.cost_value = data.get("cost_value")
                existing.actual_duration_min = data.get("actual_duration_min")
                existing.started_at = (
                    datetime.fromisoformat(data["started_at"]) if data.get("started_at") else None
                )
                existing.completed_at = (
                    datetime.fromisoformat(data["completed_at"]) if data.get("completed_at") else None
                )
            else:
                session.add(
                    SoloRouteDB(
                        id=data["id"],
                        name=data["name"],
                        vehicle=data["vehicle"],
                        status=data["status"],
                        start_address=data["start_address"],
                        start_lat=data["start_lat"],
                        start_lng=data["start_lng"],
                        end_address=data.get("end_address"),
                        end_lat=data.get("end_lat"),
                        end_lng=data.get("end_lng"),
                        stops=data["stops"],
                        route_geometry=data.get("route_geometry"),
                        total_distance_km=data["total_distance_km"],
                        total_duration_min=data["total_duration_min"],
                        actual_duration_min=data.get("actual_duration_min"),
                        total_stops=data["total_stops"],
                        delivered_count=data["delivered_count"],
                        failed_count=data["failed_count"],
                        revenue_value=data.get("revenue_value"),
                        cost_value=data.get("cost_value"),
                        created_at=datetime.fromisoformat(data["created_at"]) if data.get("created_at") else datetime.now(),
                        started_at=datetime.fromisoformat(data["started_at"]) if data.get("started_at") else None,
                        completed_at=datetime.fromisoformat(data["completed_at"]) if data.get("completed_at") else None,
                    )
                )
        return

    items = [r for r in _load_fallback() if r.get("id") != data["id"]]
    items.insert(0, data)
    _save_fallback(items)


def list_solo_routes(limit: int = 50) -> List[Dict]:
    if db_manager.is_connected:
        with db_manager.get_session() as session:
            rows = (
                session.query(SoloRouteDB)
                .order_by(SoloRouteDB.created_at.desc())
                .limit(limit)
                .all()
            )
            return [_row_to_dict(r) for r in rows]
    return _load_fallback()[:limit]


def get_solo_route(route_id: str) -> Optional[Dict]:
    if db_manager.is_connected:
        with db_manager.get_session() as session:
            row = session.query(SoloRouteDB).filter_by(id=route_id).first()
            return _row_to_dict(row) if row else None
    return next((r for r in _load_fallback() if r.get("id") == route_id), None)


def get_active_solo_route() -> Optional[Dict]:
    if db_manager.is_connected:
        with db_manager.get_session() as session:
            row = (
                session.query(SoloRouteDB)
                .filter_by(status="active")
                .order_by(SoloRouteDB.created_at.desc())
                .first()
            )
            return _row_to_dict(row) if row else None
    return next((r for r in _load_fallback() if r.get("status") == "active"), None)


def _compute_actual_duration_min(started_at_iso: Optional[str], completed_at_iso: Optional[str]) -> Optional[float]:
    if not started_at_iso or not completed_at_iso:
        return None
    try:
        dt_start = datetime.fromisoformat(started_at_iso)
        dt_end = datetime.fromisoformat(completed_at_iso)
        mins = max(0.0, (dt_end - dt_start).total_seconds() / 60.0)
        return round(mins, 1)
    except Exception:
        return None


def start_solo_route(route_id: str) -> Optional[Dict]:
    """Inicia a contagem de tempo real da rota solo."""
    route = get_solo_route(route_id)
    if not route:
        return None
    if not route.get("started_at"):
        route["started_at"] = datetime.now().isoformat()
        _save_solo_route(route)
    return route


async def generate_solo_route_alternatives(route_id: str) -> Optional[Dict]:
    """
    Gera 1 ou 2 rotas alternativas estilo Waze para uma Rota Rápida existente,
    sem alterar a rota atual até que o usuário escolha trocar.
    """
    route = get_solo_route(route_id)
    if not route:
        return None

    stops = list(route.get("stops") or [])
    if len(stops) < 2:
        return {"original": route, "alternatives": []}

    vehicle_clean = "bike" if (route.get("vehicle") or "car").lower() == "bike" else "car"
    start_lat = float(route["start_lat"])
    start_lng = float(route["start_lng"])
    end_pt = None
    if route.get("end_lat") is not None and route.get("end_lng") is not None:
        end_pt = (float(route["end_lat"]), float(route["end_lng"]))

    nodes: List[Dict] = [{"address": route.get("start_address") or "", "lat": start_lat, "lng": start_lng}] + [
        {"address": s.get("address") or "", "lat": float(s["lat"]), "lng": float(s["lng"])}
        for s in stops
    ]
    coords_list: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
        (float(s["lat"]), float(s["lng"])) for s in stops
    ]
    end_idx: Optional[int] = None
    if end_pt is not None:
        nodes.append({"address": route.get("end_address") or "", "lat": end_pt[0], "lng": end_pt[1]})
        coords_list.append(end_pt)
        end_idx = len(coords_list) - 1

    dur_sec, dist_m, _ = await build_vehicle_matrices(coords_list, vehicle_clean)
    stop_node_indices = list(range(1, 1 + len(stops)))

    raw_alts = generate_alternative_sequences(
        nodes=nodes,
        stop_nodes=stop_node_indices,
        base_order=stop_node_indices,
        dur_sec=dur_sec,
        dist_m=dist_m,
        vehicle=vehicle_clean,
        start_node=0,
        end_node=end_idx,
        max_alternatives=2,
    )

    total_pkgs = sum(int(s.get("packages_count") or 1) for s in stops)
    svc_min = service_minutes(len(stops), total_pkgs)

    options: List[Dict] = []
    for idx_opt, alt in enumerate(raw_alts, start=1):
        ordered_stops = []
        for seq, node_idx in enumerate(alt["order"], start=1):
            st_copy = dict(stops[node_idx - 1])
            st_copy["index"] = seq
            ordered_stops.append(st_copy)

        full_path: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
            (float(s["lat"]), float(s["lng"])) for s in ordered_stops
        ]
        if end_pt is not None:
            full_path.append(end_pt)

        metrics = await compute_path_metrics(full_path, vehicle_clean)
        options.append({
            "id": f"alt-{idx_opt}",
            "label": alt["label"],
            "description": alt["description"],
            "first_streets": alt["first_streets"],
            "total_distance_km": metrics["distance_km"],
            "total_duration_min": round(metrics["travel_min"] + svc_min, 1),
            "route_geometry": metrics["geometry"],
            "stops": ordered_stops,
        })

    return {"original": route, "alternatives": options}


def select_solo_route_alternative(
    route_id: str,
    stops: List[Dict],
    route_geometry: Optional[Dict],
    total_distance_km: float,
    total_duration_min: float,
) -> Optional[Dict]:
    """Aplica a alternativa escolhida pelo usuário na Rota Rápida e inicia a rota."""
    route = get_solo_route(route_id)
    if not route:
        return None

    clean_stops = []
    for seq, st in enumerate(stops or [], start=1):
        st_copy = dict(st)
        st_copy["index"] = seq
        clean_stops.append(st_copy)

    route["stops"] = clean_stops
    route["route_geometry"] = route_geometry
    route["total_distance_km"] = round(float(total_distance_km or 0.0), 2)
    route["total_duration_min"] = round(float(total_duration_min or 0.0), 1)
    route["total_stops"] = len(clean_stops)
    route.update(_compute_solo_package_counts(clean_stops))
    if not route.get("started_at"):
        route["started_at"] = datetime.now().isoformat()

    _save_solo_route(route)
    return route


def update_solo_stop_status(
    route_id: str,
    stop_index: int,
    status: str,
    failure_reason: Optional[str] = None,
    notes: Optional[str] = None,
) -> Optional[Dict]:
    """Marca uma parada como delivered, failed ou pending e atualiza contadores."""
    route = get_solo_route(route_id)
    if not route:
        return None

    # Se o usuário marcar uma parada antes de clicar em Iniciar, inicia o cronômetro automaticamente
    if status in ("delivered", "failed") and not route.get("started_at"):
        route["started_at"] = datetime.now().isoformat()

    stops = list(route.get("stops") or [])
    found = False
    for s in stops:
        if int(s.get("index", 0)) == int(stop_index):
            s["status"] = status
            s["failure_reason"] = failure_reason if status == "failed" else None
            if notes is not None:
                s["notes"] = notes
            s["completed_at"] = datetime.now().isoformat() if status in ("delivered", "failed") else None
            # Sincroniza status individual de todos os códigos do prédio
            codes = [str(c).strip() for c in (s.get("tracking_codes") or []) if str(c).strip()]
            if codes:
                s["package_statuses"] = {
                    code: {
                        "status": status,
                        "failure_reason": failure_reason if status == "failed" else None,
                    }
                    for code in codes
                }
            found = True
            break

    if not found:
        return None

    delivered = sum(1 for s in stops if s.get("status") == "delivered")
    failed = sum(1 for s in stops if s.get("status") == "failed")
    all_done = len(stops) > 0 and (delivered + failed) >= len(stops)

    route["stops"] = stops
    route["delivered_count"] = delivered
    route["failed_count"] = failed
    route["all_stops_done"] = all_done
    route.update(_compute_solo_package_counts(stops))
    # Nota: não fecha status='completed' automaticamente aqui para permitir
    # que o fluxo de fechamento financeiro (valor recebido + custo) salve tudo junto via /finish.

    _save_solo_route(route)
    return route


async def generate_solo_route_alternatives(route_id: str) -> Optional[Dict]:
    """
    Gera 1 ou 2 rotas alternativas estilo Waze para uma Rota Rápida existente,
    sem alterar a rota atual até que o usuário escolha trocar.
    """
    route = get_solo_route(route_id)
    if not route:
        return None

    stops = list(route.get("stops") or [])
    if len(stops) < 2:
        return {"original": route, "alternatives": []}

    vehicle_clean = "bike" if (route.get("vehicle") or "car").lower() == "bike" else "car"
    start_lat = float(route["start_lat"])
    start_lng = float(route["start_lng"])
    end_pt = None
    if route.get("end_lat") is not None and route.get("end_lng") is not None:
        end_pt = (float(route["end_lat"]), float(route["end_lng"]))

    nodes: List[Dict] = [{"address": route.get("start_address") or "", "lat": start_lat, "lng": start_lng}] + [
        {"address": s.get("address") or "", "lat": float(s["lat"]), "lng": float(s["lng"])}
        for s in stops
    ]
    coords_list: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
        (float(s["lat"]), float(s["lng"])) for s in stops
    ]
    end_idx: Optional[int] = None
    if end_pt is not None:
        nodes.append({"address": route.get("end_address") or "", "lat": end_pt[0], "lng": end_pt[1]})
        coords_list.append(end_pt)
        end_idx = len(coords_list) - 1

    dur_sec, dist_m, _ = await build_vehicle_matrices(coords_list, vehicle_clean)
    stop_node_indices = list(range(1, 1 + len(stops)))

    raw_alts = generate_alternative_sequences(
        nodes=nodes,
        stop_nodes=stop_node_indices,
        base_order=stop_node_indices,
        dur_sec=dur_sec,
        dist_m=dist_m,
        vehicle=vehicle_clean,
        start_node=0,
        end_node=end_idx,
        max_alternatives=2,
    )

    total_pkgs = sum(int(s.get("packages_count") or 1) for s in stops)
    svc_min = service_minutes(len(stops), total_pkgs)

    options: List[Dict] = []
    for idx_opt, alt in enumerate(raw_alts, start=1):
        ordered_stops = []
        for seq, node_idx in enumerate(alt["order"], start=1):
            st_copy = dict(stops[node_idx - 1])
            st_copy["index"] = seq
            ordered_stops.append(st_copy)

        full_path: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
            (float(s["lat"]), float(s["lng"])) for s in ordered_stops
        ]
        if end_pt is not None:
            full_path.append(end_pt)

        metrics = await compute_path_metrics(full_path, vehicle_clean)
        options.append({
            "id": f"alt-{idx_opt}",
            "label": alt["label"],
            "description": alt["description"],
            "first_streets": alt["first_streets"],
            "total_distance_km": metrics["distance_km"],
            "total_duration_min": round(metrics["travel_min"] + svc_min, 1),
            "route_geometry": metrics["geometry"],
            "stops": ordered_stops,
        })

    return {"original": route, "alternatives": options}


def select_solo_route_alternative(
    route_id: str,
    stops: List[Dict],
    route_geometry: Optional[Dict],
    total_distance_km: float,
    total_duration_min: float,
) -> Optional[Dict]:
    """Aplica a alternativa escolhida pelo usuário na Rota Rápida e inicia a rota."""
    route = get_solo_route(route_id)
    if not route:
        return None

    clean_stops = []
    for seq, st in enumerate(stops or [], start=1):
        st_copy = dict(st)
        st_copy["index"] = seq
        clean_stops.append(st_copy)

    route["stops"] = clean_stops
    route["route_geometry"] = route_geometry
    route["total_distance_km"] = round(float(total_distance_km or 0.0), 2)
    route["total_duration_min"] = round(float(total_duration_min or 0.0), 1)
    route["total_stops"] = len(clean_stops)
    route.update(_compute_solo_package_counts(clean_stops))
    if not route.get("started_at"):
        route["started_at"] = datetime.now().isoformat()

    _save_solo_route(route)
    return route


def update_solo_package_status(
    route_id: str,
    stop_index: int,
    tracking_code: str,
    status: str,
    failure_reason: Optional[str] = None,
) -> Optional[Dict]:
    """Marca um pacote individual (tracking_code) dentro de uma parada com múltiplos pacotes."""
    route = get_solo_route(route_id)
    if not route:
        return None

    now_iso = datetime.now().isoformat()
    if status in ("delivered", "failed") and not route.get("started_at"):
        route["started_at"] = now_iso

    clean_code = str(tracking_code or "").strip()
    stops = list(route.get("stops") or [])
    found = False
    for s in stops:
        if int(s.get("index", 0)) == int(stop_index):
            codes = [str(c).strip() for c in (s.get("tracking_codes") or []) if str(c).strip()]
            if clean_code not in codes:
                return None
            pkg_statuses = dict(s.get("package_statuses") or {})
            base_status = s.get("status") or "pending"
            for c in codes:
                if c not in pkg_statuses:
                    pkg_statuses[c] = {"status": base_status, "failure_reason": s.get("failure_reason")}
            pkg_statuses[clean_code] = {
                "status": status,
                "failure_reason": failure_reason if status == "failed" else None,
            }
            s["package_statuses"] = pkg_statuses

            # Recalcula status agregado da parada
            st_list = [pkg_statuses[c]["status"] for c in codes]
            if any(x == "pending" for x in st_list):
                s["status"] = "pending"
                s["failure_reason"] = None
            elif any(x == "delivered" for x in st_list):
                s["status"] = "delivered"
                s["failure_reason"] = None
                s["completed_at"] = now_iso
            else:
                s["status"] = "failed"
                s["failure_reason"] = failure_reason or next(
                    (pkg_statuses[c].get("failure_reason") for c in codes if pkg_statuses[c].get("failure_reason")),
                    "Insucesso",
                )
                s["completed_at"] = now_iso
            found = True
            break

    if not found:
        return None

    delivered = sum(1 for s in stops if s.get("status") == "delivered")
    failed = sum(1 for s in stops if s.get("status") == "failed")
    route["stops"] = stops
    route["delivered_count"] = delivered
    route["failed_count"] = failed
    route["all_stops_done"] = len(stops) > 0 and (delivered + failed) >= len(stops)
    route.update(_compute_solo_package_counts(stops))
    _save_solo_route(route)
    return route


async def generate_solo_route_alternatives(route_id: str) -> Optional[Dict]:
    """
    Gera 1 ou 2 rotas alternativas estilo Waze para uma Rota Rápida existente,
    sem alterar a rota atual até que o usuário escolha trocar.
    """
    route = get_solo_route(route_id)
    if not route:
        return None

    stops = list(route.get("stops") or [])
    if len(stops) < 2:
        return {"original": route, "alternatives": []}

    vehicle_clean = "bike" if (route.get("vehicle") or "car").lower() == "bike" else "car"
    start_lat = float(route["start_lat"])
    start_lng = float(route["start_lng"])
    end_pt = None
    if route.get("end_lat") is not None and route.get("end_lng") is not None:
        end_pt = (float(route["end_lat"]), float(route["end_lng"]))

    nodes: List[Dict] = [{"address": route.get("start_address") or "", "lat": start_lat, "lng": start_lng}] + [
        {"address": s.get("address") or "", "lat": float(s["lat"]), "lng": float(s["lng"])}
        for s in stops
    ]
    coords_list: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
        (float(s["lat"]), float(s["lng"])) for s in stops
    ]
    end_idx: Optional[int] = None
    if end_pt is not None:
        nodes.append({"address": route.get("end_address") or "", "lat": end_pt[0], "lng": end_pt[1]})
        coords_list.append(end_pt)
        end_idx = len(coords_list) - 1

    dur_sec, dist_m, _ = await build_vehicle_matrices(coords_list, vehicle_clean)
    stop_node_indices = list(range(1, 1 + len(stops)))

    raw_alts = generate_alternative_sequences(
        nodes=nodes,
        stop_nodes=stop_node_indices,
        base_order=stop_node_indices,
        dur_sec=dur_sec,
        dist_m=dist_m,
        vehicle=vehicle_clean,
        start_node=0,
        end_node=end_idx,
        max_alternatives=2,
    )

    total_pkgs = sum(int(s.get("packages_count") or 1) for s in stops)
    svc_min = service_minutes(len(stops), total_pkgs)

    options: List[Dict] = []
    for idx_opt, alt in enumerate(raw_alts, start=1):
        ordered_stops = []
        for seq, node_idx in enumerate(alt["order"], start=1):
            st_copy = dict(stops[node_idx - 1])
            st_copy["index"] = seq
            ordered_stops.append(st_copy)

        full_path: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
            (float(s["lat"]), float(s["lng"])) for s in ordered_stops
        ]
        if end_pt is not None:
            full_path.append(end_pt)

        metrics = await compute_path_metrics(full_path, vehicle_clean)
        options.append({
            "id": f"alt-{idx_opt}",
            "label": alt["label"],
            "description": alt["description"],
            "first_streets": alt["first_streets"],
            "total_distance_km": metrics["distance_km"],
            "total_duration_min": round(metrics["travel_min"] + svc_min, 1),
            "route_geometry": metrics["geometry"],
            "stops": ordered_stops,
        })

    return {"original": route, "alternatives": options}


def select_solo_route_alternative(
    route_id: str,
    stops: List[Dict],
    route_geometry: Optional[Dict],
    total_distance_km: float,
    total_duration_min: float,
) -> Optional[Dict]:
    """Aplica a alternativa escolhida pelo usuário na Rota Rápida e inicia a rota."""
    route = get_solo_route(route_id)
    if not route:
        return None

    clean_stops = []
    for seq, st in enumerate(stops or [], start=1):
        st_copy = dict(st)
        st_copy["index"] = seq
        clean_stops.append(st_copy)

    route["stops"] = clean_stops
    route["route_geometry"] = route_geometry
    route["total_distance_km"] = round(float(total_distance_km or 0.0), 2)
    route["total_duration_min"] = round(float(total_duration_min or 0.0), 1)
    route["total_stops"] = len(clean_stops)
    route.update(_compute_solo_package_counts(clean_stops))
    if not route.get("started_at"):
        route["started_at"] = datetime.now().isoformat()

    _save_solo_route(route)
    return route


def mark_all_pending_solo_delivered(route_id: str) -> Optional[Dict]:
    """Marca todas as paradas ainda pendentes da Rota Rápida como entregues (preservando insucessos)."""
    route = get_solo_route(route_id)
    if not route:
        return None

    now_iso = datetime.now().isoformat()
    if not route.get("started_at"):
        route["started_at"] = now_iso

    stops = list(route.get("stops") or [])
    for s in stops:
        if (s.get("status") or "pending") == "pending":
            s["status"] = "delivered"
            s["failure_reason"] = None
            s["completed_at"] = now_iso
            codes = [str(c).strip() for c in (s.get("tracking_codes") or []) if str(c).strip()]
            if codes:
                pkg_statuses = dict(s.get("package_statuses") or {})
                for code in codes:
                    cur = pkg_statuses.get(code)
                    if not cur or cur.get("status") == "pending":
                        pkg_statuses[code] = {"status": "delivered", "failure_reason": None}
                s["package_statuses"] = pkg_statuses

    delivered = sum(1 for s in stops if s.get("status") == "delivered")
    failed = sum(1 for s in stops if s.get("status") == "failed")
    route["stops"] = stops
    route["delivered_count"] = delivered
    route["failed_count"] = failed
    route["all_stops_done"] = len(stops) > 0 and (delivered + failed) >= len(stops)
    route.update(_compute_solo_package_counts(stops))
    _save_solo_route(route)
    return route


async def generate_solo_route_alternatives(route_id: str) -> Optional[Dict]:
    """
    Gera 1 ou 2 rotas alternativas estilo Waze para uma Rota Rápida existente,
    sem alterar a rota atual até que o usuário escolha trocar.
    """
    route = get_solo_route(route_id)
    if not route:
        return None

    stops = list(route.get("stops") or [])
    if len(stops) < 2:
        return {"original": route, "alternatives": []}

    vehicle_clean = "bike" if (route.get("vehicle") or "car").lower() == "bike" else "car"
    start_lat = float(route["start_lat"])
    start_lng = float(route["start_lng"])
    end_pt = None
    if route.get("end_lat") is not None and route.get("end_lng") is not None:
        end_pt = (float(route["end_lat"]), float(route["end_lng"]))

    nodes: List[Dict] = [{"address": route.get("start_address") or "", "lat": start_lat, "lng": start_lng}] + [
        {"address": s.get("address") or "", "lat": float(s["lat"]), "lng": float(s["lng"])}
        for s in stops
    ]
    coords_list: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
        (float(s["lat"]), float(s["lng"])) for s in stops
    ]
    end_idx: Optional[int] = None
    if end_pt is not None:
        nodes.append({"address": route.get("end_address") or "", "lat": end_pt[0], "lng": end_pt[1]})
        coords_list.append(end_pt)
        end_idx = len(coords_list) - 1

    dur_sec, dist_m, _ = await build_vehicle_matrices(coords_list, vehicle_clean)
    stop_node_indices = list(range(1, 1 + len(stops)))

    raw_alts = generate_alternative_sequences(
        nodes=nodes,
        stop_nodes=stop_node_indices,
        base_order=stop_node_indices,
        dur_sec=dur_sec,
        dist_m=dist_m,
        vehicle=vehicle_clean,
        start_node=0,
        end_node=end_idx,
        max_alternatives=2,
    )

    total_pkgs = sum(int(s.get("packages_count") or 1) for s in stops)
    svc_min = service_minutes(len(stops), total_pkgs)

    options: List[Dict] = []
    for idx_opt, alt in enumerate(raw_alts, start=1):
        ordered_stops = []
        for seq, node_idx in enumerate(alt["order"], start=1):
            st_copy = dict(stops[node_idx - 1])
            st_copy["index"] = seq
            ordered_stops.append(st_copy)

        full_path: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
            (float(s["lat"]), float(s["lng"])) for s in ordered_stops
        ]
        if end_pt is not None:
            full_path.append(end_pt)

        metrics = await compute_path_metrics(full_path, vehicle_clean)
        options.append({
            "id": f"alt-{idx_opt}",
            "label": alt["label"],
            "description": alt["description"],
            "first_streets": alt["first_streets"],
            "total_distance_km": metrics["distance_km"],
            "total_duration_min": round(metrics["travel_min"] + svc_min, 1),
            "route_geometry": metrics["geometry"],
            "stops": ordered_stops,
        })

    return {"original": route, "alternatives": options}


def select_solo_route_alternative(
    route_id: str,
    stops: List[Dict],
    route_geometry: Optional[Dict],
    total_distance_km: float,
    total_duration_min: float,
) -> Optional[Dict]:
    """Aplica a alternativa escolhida pelo usuário na Rota Rápida e inicia a rota."""
    route = get_solo_route(route_id)
    if not route:
        return None

    clean_stops = []
    for seq, st in enumerate(stops or [], start=1):
        st_copy = dict(st)
        st_copy["index"] = seq
        clean_stops.append(st_copy)

    route["stops"] = clean_stops
    route["route_geometry"] = route_geometry
    route["total_distance_km"] = round(float(total_distance_km or 0.0), 2)
    route["total_duration_min"] = round(float(total_duration_min or 0.0), 1)
    route["total_stops"] = len(clean_stops)
    route.update(_compute_solo_package_counts(clean_stops))
    if not route.get("started_at"):
        route["started_at"] = datetime.now().isoformat()

    _save_solo_route(route)
    return route


def rename_solo_route(route_id: str, new_name: str) -> Optional[Dict]:
    """Renomeia uma Rota Rápida (ativa ou no histórico)."""
    route = get_solo_route(route_id)
    if not route:
        return None
    clean = (new_name or "").strip()
    if not clean:
        return None
    route["name"] = clean
    _save_solo_route(route)
    return route


async def generate_solo_route_alternatives(route_id: str) -> Optional[Dict]:
    """
    Gera 1 ou 2 rotas alternativas estilo Waze para uma Rota Rápida existente,
    sem alterar a rota atual até que o usuário escolha trocar.
    """
    route = get_solo_route(route_id)
    if not route:
        return None

    stops = list(route.get("stops") or [])
    if len(stops) < 2:
        return {"original": route, "alternatives": []}

    vehicle_clean = "bike" if (route.get("vehicle") or "car").lower() == "bike" else "car"
    start_lat = float(route["start_lat"])
    start_lng = float(route["start_lng"])
    end_pt = None
    if route.get("end_lat") is not None and route.get("end_lng") is not None:
        end_pt = (float(route["end_lat"]), float(route["end_lng"]))

    nodes: List[Dict] = [{"address": route.get("start_address") or "", "lat": start_lat, "lng": start_lng}] + [
        {"address": s.get("address") or "", "lat": float(s["lat"]), "lng": float(s["lng"])}
        for s in stops
    ]
    coords_list: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
        (float(s["lat"]), float(s["lng"])) for s in stops
    ]
    end_idx: Optional[int] = None
    if end_pt is not None:
        nodes.append({"address": route.get("end_address") or "", "lat": end_pt[0], "lng": end_pt[1]})
        coords_list.append(end_pt)
        end_idx = len(coords_list) - 1

    dur_sec, dist_m, _ = await build_vehicle_matrices(coords_list, vehicle_clean)
    stop_node_indices = list(range(1, 1 + len(stops)))

    raw_alts = generate_alternative_sequences(
        nodes=nodes,
        stop_nodes=stop_node_indices,
        base_order=stop_node_indices,
        dur_sec=dur_sec,
        dist_m=dist_m,
        vehicle=vehicle_clean,
        start_node=0,
        end_node=end_idx,
        max_alternatives=2,
    )

    total_pkgs = sum(int(s.get("packages_count") or 1) for s in stops)
    svc_min = service_minutes(len(stops), total_pkgs)

    options: List[Dict] = []
    for idx_opt, alt in enumerate(raw_alts, start=1):
        ordered_stops = []
        for seq, node_idx in enumerate(alt["order"], start=1):
            st_copy = dict(stops[node_idx - 1])
            st_copy["index"] = seq
            ordered_stops.append(st_copy)

        full_path: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
            (float(s["lat"]), float(s["lng"])) for s in ordered_stops
        ]
        if end_pt is not None:
            full_path.append(end_pt)

        metrics = await compute_path_metrics(full_path, vehicle_clean)
        options.append({
            "id": f"alt-{idx_opt}",
            "label": alt["label"],
            "description": alt["description"],
            "first_streets": alt["first_streets"],
            "total_distance_km": metrics["distance_km"],
            "total_duration_min": round(metrics["travel_min"] + svc_min, 1),
            "route_geometry": metrics["geometry"],
            "stops": ordered_stops,
        })

    return {"original": route, "alternatives": options}


def select_solo_route_alternative(
    route_id: str,
    stops: List[Dict],
    route_geometry: Optional[Dict],
    total_distance_km: float,
    total_duration_min: float,
) -> Optional[Dict]:
    """Aplica a alternativa escolhida pelo usuário na Rota Rápida e inicia a rota."""
    route = get_solo_route(route_id)
    if not route:
        return None

    clean_stops = []
    for seq, st in enumerate(stops or [], start=1):
        st_copy = dict(st)
        st_copy["index"] = seq
        clean_stops.append(st_copy)

    route["stops"] = clean_stops
    route["route_geometry"] = route_geometry
    route["total_distance_km"] = round(float(total_distance_km or 0.0), 2)
    route["total_duration_min"] = round(float(total_duration_min or 0.0), 1)
    route["total_stops"] = len(clean_stops)
    route.update(_compute_solo_package_counts(clean_stops))
    if not route.get("started_at"):
        route["started_at"] = datetime.now().isoformat()

    _save_solo_route(route)
    return route


def finish_solo_route(
    route_id: str,
    name: Optional[str] = None,
    revenue_value: Optional[float] = None,
    cost_value: Optional[float] = None,
    actual_duration_min: Optional[float] = None,
) -> Optional[Dict]:
    route = get_solo_route(route_id)
    if not route:
        return None
    if name and name.strip():
        route["name"] = name.strip()
    if revenue_value is not None:
        route["revenue_value"] = float(revenue_value)
    if cost_value is not None:
        route["cost_value"] = float(cost_value)
    now_iso = route.get("completed_at") or datetime.now().isoformat()
    route["status"] = "completed"
    route["completed_at"] = now_iso
    if actual_duration_min is not None and float(actual_duration_min) > 0:
        route["actual_duration_min"] = round(float(actual_duration_min), 1)
    elif route.get("actual_duration_min") is None:
        route["actual_duration_min"] = _compute_actual_duration_min(route.get("started_at"), now_iso)
    _save_solo_route(route)
    return route


async def generate_solo_route_alternatives(route_id: str) -> Optional[Dict]:
    """
    Gera 1 ou 2 rotas alternativas estilo Waze para uma Rota Rápida existente,
    sem alterar a rota atual até que o usuário escolha trocar.
    """
    route = get_solo_route(route_id)
    if not route:
        return None

    stops = list(route.get("stops") or [])
    if len(stops) < 2:
        return {"original": route, "alternatives": []}

    vehicle_clean = "bike" if (route.get("vehicle") or "car").lower() == "bike" else "car"
    start_lat = float(route["start_lat"])
    start_lng = float(route["start_lng"])
    end_pt = None
    if route.get("end_lat") is not None and route.get("end_lng") is not None:
        end_pt = (float(route["end_lat"]), float(route["end_lng"]))

    nodes: List[Dict] = [{"address": route.get("start_address") or "", "lat": start_lat, "lng": start_lng}] + [
        {"address": s.get("address") or "", "lat": float(s["lat"]), "lng": float(s["lng"])}
        for s in stops
    ]
    coords_list: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
        (float(s["lat"]), float(s["lng"])) for s in stops
    ]
    end_idx: Optional[int] = None
    if end_pt is not None:
        nodes.append({"address": route.get("end_address") or "", "lat": end_pt[0], "lng": end_pt[1]})
        coords_list.append(end_pt)
        end_idx = len(coords_list) - 1

    dur_sec, dist_m, _ = await build_vehicle_matrices(coords_list, vehicle_clean)
    stop_node_indices = list(range(1, 1 + len(stops)))

    raw_alts = generate_alternative_sequences(
        nodes=nodes,
        stop_nodes=stop_node_indices,
        base_order=stop_node_indices,
        dur_sec=dur_sec,
        dist_m=dist_m,
        vehicle=vehicle_clean,
        start_node=0,
        end_node=end_idx,
        max_alternatives=2,
    )

    total_pkgs = sum(int(s.get("packages_count") or 1) for s in stops)
    svc_min = service_minutes(len(stops), total_pkgs)

    options: List[Dict] = []
    for idx_opt, alt in enumerate(raw_alts, start=1):
        ordered_stops = []
        for seq, node_idx in enumerate(alt["order"], start=1):
            st_copy = dict(stops[node_idx - 1])
            st_copy["index"] = seq
            ordered_stops.append(st_copy)

        full_path: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
            (float(s["lat"]), float(s["lng"])) for s in ordered_stops
        ]
        if end_pt is not None:
            full_path.append(end_pt)

        metrics = await compute_path_metrics(full_path, vehicle_clean)
        options.append({
            "id": f"alt-{idx_opt}",
            "label": alt["label"],
            "description": alt["description"],
            "first_streets": alt["first_streets"],
            "total_distance_km": metrics["distance_km"],
            "total_duration_min": round(metrics["travel_min"] + svc_min, 1),
            "route_geometry": metrics["geometry"],
            "stops": ordered_stops,
        })

    return {"original": route, "alternatives": options}


def select_solo_route_alternative(
    route_id: str,
    stops: List[Dict],
    route_geometry: Optional[Dict],
    total_distance_km: float,
    total_duration_min: float,
) -> Optional[Dict]:
    """Aplica a alternativa escolhida pelo usuário na Rota Rápida e inicia a rota."""
    route = get_solo_route(route_id)
    if not route:
        return None

    clean_stops = []
    for seq, st in enumerate(stops or [], start=1):
        st_copy = dict(st)
        st_copy["index"] = seq
        clean_stops.append(st_copy)

    route["stops"] = clean_stops
    route["route_geometry"] = route_geometry
    route["total_distance_km"] = round(float(total_distance_km or 0.0), 2)
    route["total_duration_min"] = round(float(total_duration_min or 0.0), 1)
    route["total_stops"] = len(clean_stops)
    route.update(_compute_solo_package_counts(clean_stops))
    if not route.get("started_at"):
        route["started_at"] = datetime.now().isoformat()

    _save_solo_route(route)
    return route


def delete_solo_route(route_id: str) -> bool:
    if db_manager.is_connected:
        with db_manager.get_session() as session:
            deleted = session.query(SoloRouteDB).filter_by(id=route_id).delete()
            return deleted > 0
    items = _load_fallback()
    new_items = [r for r in items if r.get("id") != route_id]
    if len(new_items) < len(items):
        _save_fallback(new_items)
        return True
    return False


async def edit_solo_route_stops(
    route_id: str,
    action: str,
    stop_index: Optional[int] = None,
    address: Optional[str] = None,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    bairro: Optional[str] = None,
    cep: Optional[str] = None,
    packages_count: int = 1,
) -> Optional[Dict]:
    """
    Permite adicionar, corrigir ou remover paradas em uma Rota Rápida ativa.
    Preserva paradas já concluídas (delivered/failed), reotimiza as paradas pendentes
    com OSRM + OR-Tools no veículo original e recalcula KM, duração e geometria.
    """
    route = get_solo_route(route_id)
    if not route:
        return None

    if action not in ("add", "update", "remove"):
        raise ValueError("Ação inválida (use add, update ou remove)")

    stops = list(route.get("stops") or [])

    if action == "add":
        if not address or not address.strip():
            raise ValueError("Informe o endereço da nova parada.")
        pt = await _geocode_one(address.strip(), lat, lng)
        stops.append(
            {
                "index": len(stops) + 1,
                "address": address.strip(),
                "lat": pt["lat"],
                "lng": pt["lng"],
                "bairro": (bairro or "").strip(),
                "cep": (cep or "").strip(),
                "packages_count": int(packages_count or 1),
                "status": "pending",
                "failure_reason": None,
                "notes": "",
                "completed_at": None,
            }
        )
    elif action == "update":
        if stop_index is None:
            raise ValueError("Informe o índice da parada para editar.")
        if not address or not address.strip():
            raise ValueError("Informe o novo endereço.")
        target = next((s for s in stops if int(s.get("index", 0)) == int(stop_index)), None)
        if not target:
            raise ValueError("Parada não encontrada.")
        pt = await _geocode_one(address.strip(), lat, lng)
        target["address"] = address.strip()
        target["lat"] = pt["lat"]
        target["lng"] = pt["lng"]
        if bairro is not None:
            target["bairro"] = bairro.strip()
        if cep is not None:
            target["cep"] = cep.strip()
    elif action == "remove":
        if stop_index is None:
            raise ValueError("Informe o índice da parada para remover.")
        new_stops = [s for s in stops if int(s.get("index", 0)) != int(stop_index)]
        if len(new_stops) == len(stops):
            raise ValueError("Parada não encontrada.")
        if not new_stops:
            raise ValueError("A rota precisa manter pelo menos 1 parada.")
        stops = new_stops

    # Separa paradas já concluídas das pendentes para reotimizar apenas o que falta fazer
    done_stops = [s for s in stops if s.get("status") in ("delivered", "failed")]
    pending_stops = [s for s in stops if s.get("status") not in ("delivered", "failed")]

    vehicle_clean = "bike" if (route.get("vehicle") or "car").lower() == "bike" else "car"

    # Ponto de ancoragem para reotimizar as pendentes: última concluída ou início da rota
    if done_stops:
        anchor_lat = done_stops[-1]["lat"]
        anchor_lng = done_stops[-1]["lng"]
    else:
        anchor_lat = route["start_lat"]
        anchor_lng = route["start_lng"]

    end_pt = None
    if route.get("end_lat") is not None and route.get("end_lng") is not None:
        end_pt = (route["end_lat"], route["end_lng"])

    ordered_pending = pending_stops
    if len(pending_stops) >= 2:
        seq_nodes: List[Dict] = [{"address": "", "lat": anchor_lat, "lng": anchor_lng}] + [
            {"address": s.get("address") or "", "lat": s["lat"], "lng": s["lng"]}
            for s in pending_stops
        ]
        nodes_coords: List[Tuple[float, float]] = [(anchor_lat, anchor_lng)] + [
            (s["lat"], s["lng"]) for s in pending_stops
        ]
        end_idx: Optional[int] = None
        if end_pt is not None:
            seq_nodes.append({"address": "", "lat": end_pt[0], "lng": end_pt[1]})
            nodes_coords.append(end_pt)
            end_idx = len(nodes_coords) - 1

        dur_sec, dist_m, _ = await build_vehicle_matrices(nodes_coords, vehicle_clean)
        stop_node_indices = list(range(1, 1 + len(pending_stops)))
        stop_order = sequence_stops_by_street(
            seq_nodes,
            stop_node_indices,
            dur_sec,
            dist_m,
            vehicle=vehicle_clean,
            start_node=0,
            end_node=end_idx,
        )
        ordered_pending = [pending_stops[i - 1] for i in stop_order]

    final_stops = []
    for seq, st in enumerate(done_stops + ordered_pending, start=1):
        st_copy = dict(st)
        st_copy["index"] = seq
        final_stops.append(st_copy)

    # Recalcula geometria, KM e previsão de tempo realista
    full_path_coords = [(route["start_lat"], route["start_lng"])] + [
        (s["lat"], s["lng"]) for s in final_stops
    ]
    if end_pt is not None:
        full_path_coords.append(end_pt)

    metrics = await compute_path_metrics(full_path_coords, vehicle_clean)
    total_distance_km = metrics["distance_km"]
    raw_travel_min = metrics["travel_min"]

    num_stops = len(final_stops)
    total_packages = sum(int(s.get("packages_count") or 1) for s in final_stops)

    route["stops"] = final_stops
    route["route_geometry"] = metrics["geometry"] or route.get("route_geometry")
    route["total_distance_km"] = total_distance_km
    route["total_duration_min"] = round(raw_travel_min + service_minutes(num_stops, total_packages), 1)
    route["total_stops"] = len(final_stops)
    route["delivered_count"] = sum(1 for s in final_stops if s.get("status") == "delivered")
    route["failed_count"] = sum(1 for s in final_stops if s.get("status") == "failed")

    _save_solo_route(route)
    return route


async def generate_solo_route_alternatives(route_id: str) -> Optional[Dict]:
    """
    Gera 1 ou 2 rotas alternativas estilo Waze para uma Rota Rápida existente,
    sem alterar a rota atual até que o usuário escolha trocar.
    """
    route = get_solo_route(route_id)
    if not route:
        return None

    stops = list(route.get("stops") or [])
    if len(stops) < 2:
        return {"original": route, "alternatives": []}

    vehicle_clean = "bike" if (route.get("vehicle") or "car").lower() == "bike" else "car"
    start_lat = float(route["start_lat"])
    start_lng = float(route["start_lng"])
    end_pt = None
    if route.get("end_lat") is not None and route.get("end_lng") is not None:
        end_pt = (float(route["end_lat"]), float(route["end_lng"]))

    nodes: List[Dict] = [{"address": route.get("start_address") or "", "lat": start_lat, "lng": start_lng}] + [
        {"address": s.get("address") or "", "lat": float(s["lat"]), "lng": float(s["lng"])}
        for s in stops
    ]
    coords_list: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
        (float(s["lat"]), float(s["lng"])) for s in stops
    ]
    end_idx: Optional[int] = None
    if end_pt is not None:
        nodes.append({"address": route.get("end_address") or "", "lat": end_pt[0], "lng": end_pt[1]})
        coords_list.append(end_pt)
        end_idx = len(coords_list) - 1

    dur_sec, dist_m, _ = await build_vehicle_matrices(coords_list, vehicle_clean)
    stop_node_indices = list(range(1, 1 + len(stops)))

    raw_alts = generate_alternative_sequences(
        nodes=nodes,
        stop_nodes=stop_node_indices,
        base_order=stop_node_indices,
        dur_sec=dur_sec,
        dist_m=dist_m,
        vehicle=vehicle_clean,
        start_node=0,
        end_node=end_idx,
        max_alternatives=2,
    )

    total_pkgs = sum(int(s.get("packages_count") or 1) for s in stops)
    svc_min = service_minutes(len(stops), total_pkgs)

    options: List[Dict] = []
    for idx_opt, alt in enumerate(raw_alts, start=1):
        ordered_stops = []
        for seq, node_idx in enumerate(alt["order"], start=1):
            st_copy = dict(stops[node_idx - 1])
            st_copy["index"] = seq
            ordered_stops.append(st_copy)

        full_path: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
            (float(s["lat"]), float(s["lng"])) for s in ordered_stops
        ]
        if end_pt is not None:
            full_path.append(end_pt)

        metrics = await compute_path_metrics(full_path, vehicle_clean)
        options.append({
            "id": f"alt-{idx_opt}",
            "label": alt["label"],
            "description": alt["description"],
            "first_streets": alt["first_streets"],
            "total_distance_km": metrics["distance_km"],
            "total_duration_min": round(metrics["travel_min"] + svc_min, 1),
            "route_geometry": metrics["geometry"],
            "stops": ordered_stops,
        })

    return {"original": route, "alternatives": options}


def select_solo_route_alternative(
    route_id: str,
    stops: List[Dict],
    route_geometry: Optional[Dict],
    total_distance_km: float,
    total_duration_min: float,
) -> Optional[Dict]:
    """Aplica a alternativa escolhida pelo usuário na Rota Rápida e inicia a rota."""
    route = get_solo_route(route_id)
    if not route:
        return None

    clean_stops = []
    for seq, st in enumerate(stops or [], start=1):
        st_copy = dict(st)
        st_copy["index"] = seq
        clean_stops.append(st_copy)

    route["stops"] = clean_stops
    route["route_geometry"] = route_geometry
    route["total_distance_km"] = round(float(total_distance_km or 0.0), 2)
    route["total_duration_min"] = round(float(total_duration_min or 0.0), 1)
    route["total_stops"] = len(clean_stops)
    route.update(_compute_solo_package_counts(clean_stops))
    if not route.get("started_at"):
        route["started_at"] = datetime.now().isoformat()

    _save_solo_route(route)
    return route


async def reoptimize_solo_route_from_gps(
    route_id: str,
    gps_lat: float,
    gps_lng: float,
) -> Optional[Dict]:
    """
    Reotimiza apenas as paradas ainda pendentes da Rota Rápida a partir da
    posição atual do GPS do entregador, mantendo paradas já concluídas.
    """
    route = get_solo_route(route_id)
    if not route:
        return None

    stops = list(route.get("stops") or [])
    done_stops = [s for s in stops if s.get("status") in ("delivered", "failed")]
    pending_stops = [s for s in stops if s.get("status") not in ("delivered", "failed")]

    if len(pending_stops) < 2:
        return route

    vehicle_clean = "bike" if (route.get("vehicle") or "car").lower() == "bike" else "car"
    end_pt = None
    if route.get("end_lat") is not None and route.get("end_lng") is not None:
        end_pt = (float(route["end_lat"]), float(route["end_lng"]))

    seq_nodes: List[Dict] = [{"address": "", "lat": float(gps_lat), "lng": float(gps_lng)}] + [
        {"address": s.get("address") or "", "lat": float(s["lat"]), "lng": float(s["lng"])}
        for s in pending_stops
    ]
    nodes_coords: List[Tuple[float, float]] = [(float(gps_lat), float(gps_lng))] + [
        (float(s["lat"]), float(s["lng"])) for s in pending_stops
    ]
    end_idx: Optional[int] = None
    if end_pt is not None:
        seq_nodes.append({"address": "", "lat": end_pt[0], "lng": end_pt[1]})
        nodes_coords.append(end_pt)
        end_idx = len(nodes_coords) - 1

    dur_sec, dist_m, _ = await build_vehicle_matrices(nodes_coords, vehicle_clean)
    stop_node_indices = list(range(1, 1 + len(pending_stops)))
    stop_order = sequence_stops_by_street(
        seq_nodes,
        stop_node_indices,
        dur_sec,
        dist_m,
        vehicle=vehicle_clean,
        start_node=0,
        end_node=end_idx,
    )
    ordered_pending = [pending_stops[i - 1] for i in stop_order]

    final_stops = []
    for seq, st in enumerate(done_stops + ordered_pending, start=1):
        st_copy = dict(st)
        st_copy["index"] = seq
        final_stops.append(st_copy)

    # Calcula geometria, KM e ETA do restante a partir do GPS atual
    rem_path_coords: List[Tuple[float, float]] = [(float(gps_lat), float(gps_lng))] + [
        (float(s["lat"]), float(s["lng"])) for s in ordered_pending
    ]
    if end_pt is not None:
        rem_path_coords.append(end_pt)

    metrics = await compute_path_metrics(rem_path_coords, vehicle_clean)
    rem_stops_cnt = len(ordered_pending)
    rem_pkgs_cnt = sum(int(s.get("packages_count") or 1) for s in ordered_pending)

    route["stops"] = final_stops
    route["route_geometry"] = metrics["geometry"] or route.get("route_geometry")
    route["total_distance_km"] = metrics["distance_km"]
    route["total_duration_min"] = round(metrics["travel_min"] + service_minutes(rem_stops_cnt, rem_pkgs_cnt), 1)
    route.update(_compute_solo_package_counts(final_stops))

    _save_solo_route(route)
    return route


async def generate_solo_route_alternatives(route_id: str) -> Optional[Dict]:
    """
    Gera 1 ou 2 rotas alternativas estilo Waze para uma Rota Rápida existente,
    sem alterar a rota atual até que o usuário escolha trocar.
    """
    route = get_solo_route(route_id)
    if not route:
        return None

    stops = list(route.get("stops") or [])
    if len(stops) < 2:
        return {"original": route, "alternatives": []}

    vehicle_clean = "bike" if (route.get("vehicle") or "car").lower() == "bike" else "car"
    start_lat = float(route["start_lat"])
    start_lng = float(route["start_lng"])
    end_pt = None
    if route.get("end_lat") is not None and route.get("end_lng") is not None:
        end_pt = (float(route["end_lat"]), float(route["end_lng"]))

    nodes: List[Dict] = [{"address": route.get("start_address") or "", "lat": start_lat, "lng": start_lng}] + [
        {"address": s.get("address") or "", "lat": float(s["lat"]), "lng": float(s["lng"])}
        for s in stops
    ]
    coords_list: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
        (float(s["lat"]), float(s["lng"])) for s in stops
    ]
    end_idx: Optional[int] = None
    if end_pt is not None:
        nodes.append({"address": route.get("end_address") or "", "lat": end_pt[0], "lng": end_pt[1]})
        coords_list.append(end_pt)
        end_idx = len(coords_list) - 1

    dur_sec, dist_m, _ = await build_vehicle_matrices(coords_list, vehicle_clean)
    stop_node_indices = list(range(1, 1 + len(stops)))

    raw_alts = generate_alternative_sequences(
        nodes=nodes,
        stop_nodes=stop_node_indices,
        base_order=stop_node_indices,
        dur_sec=dur_sec,
        dist_m=dist_m,
        vehicle=vehicle_clean,
        start_node=0,
        end_node=end_idx,
        max_alternatives=2,
    )

    total_pkgs = sum(int(s.get("packages_count") or 1) for s in stops)
    svc_min = service_minutes(len(stops), total_pkgs)

    options: List[Dict] = []
    for idx_opt, alt in enumerate(raw_alts, start=1):
        ordered_stops = []
        for seq, node_idx in enumerate(alt["order"], start=1):
            st_copy = dict(stops[node_idx - 1])
            st_copy["index"] = seq
            ordered_stops.append(st_copy)

        full_path: List[Tuple[float, float]] = [(start_lat, start_lng)] + [
            (float(s["lat"]), float(s["lng"])) for s in ordered_stops
        ]
        if end_pt is not None:
            full_path.append(end_pt)

        metrics = await compute_path_metrics(full_path, vehicle_clean)
        options.append({
            "id": f"alt-{idx_opt}",
            "label": alt["label"],
            "description": alt["description"],
            "first_streets": alt["first_streets"],
            "total_distance_km": metrics["distance_km"],
            "total_duration_min": round(metrics["travel_min"] + svc_min, 1),
            "route_geometry": metrics["geometry"],
            "stops": ordered_stops,
        })

    return {"original": route, "alternatives": options}


def select_solo_route_alternative(
    route_id: str,
    stops: List[Dict],
    route_geometry: Optional[Dict],
    total_distance_km: float,
    total_duration_min: float,
) -> Optional[Dict]:
    """Aplica a alternativa escolhida pelo usuário na Rota Rápida e inicia a rota."""
    route = get_solo_route(route_id)
    if not route:
        return None

    clean_stops = []
    for seq, st in enumerate(stops or [], start=1):
        st_copy = dict(st)
        st_copy["index"] = seq
        clean_stops.append(st_copy)

    route["stops"] = clean_stops
    route["route_geometry"] = route_geometry
    route["total_distance_km"] = round(float(total_distance_km or 0.0), 2)
    route["total_duration_min"] = round(float(total_duration_min or 0.0), 1)
    route["total_stops"] = len(clean_stops)
    route.update(_compute_solo_package_counts(clean_stops))
    if not route.get("started_at"):
        route["started_at"] = datetime.now().isoformat()

    _save_solo_route(route)
    return route
