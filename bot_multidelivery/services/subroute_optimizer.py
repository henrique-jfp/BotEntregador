# -*- coding: utf-8 -*-
"""
Otimizador compartilhado de subrotas (Modo Automático e Modo Criativo/Manual).
Reutiliza os clientes OSRM de bike (contramão) e carro e o cálculo realista de ETA urbano.
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Tuple

from bot_multidelivery.models import DeliveryPoint
from bot_multidelivery.utils.address_normalizer import normalize_stop_key
from bot_multidelivery.services.solo_route_service import _get_osrm_client
from bot_multidelivery.services.route_engine import (
    build_vehicle_matrices,
    compute_path_metrics,
    service_minutes,
)
from bot_multidelivery.services.street_sequencer import sequence_stops_by_street

logger = logging.getLogger(__name__)


def normalize_vehicle(vehicle: str | None) -> str:
    """Normaliza o identificador de veículo para 'bike' ou 'car'."""
    val = (vehicle or "bike").strip().lower()
    if val in ("car", "carro", "vehicle", "auto"):
        return "car"
    return "bike"


def group_ordered_points_into_stops(points: List[DeliveryPoint]) -> List[Dict[str, Any]]:
    """
    Agrupa uma lista já ordenada de DeliveryPoint em paradas únicas numeradas (1, 2, 3...),
    mantendo todos os pacotes do mesmo endereço juntos com packages_count e package_ids.
    """
    if not points:
        return []

    ordered_groups: List[Dict[str, Any]] = []
    group_map: Dict[str, Dict[str, Any]] = {}

    for p in points:
        addr = getattr(p, "address", "") or ""
        p_lat = float(getattr(p, "lat", 0.0) or 0.0)
        p_lng = float(getattr(p, "lng", 0.0) or 0.0)
        addr_key = normalize_stop_key(addr, p_lat, p_lng)
        if not addr or addr.strip().lower() == "unknown":
            addr_key = f"coord_{round(p_lat, 5)}_{round(p_lng, 5)}_{getattr(p, 'package_id', '')}"

        if addr_key not in group_map:
            entry = {
                "address": addr,
                "lat": p_lat,
                "lng": p_lng,
                "bairro": getattr(p, "bairro", "") or "",
                "cep": getattr(p, "cep", "") or "",
                "points": [],
            }
            group_map[addr_key] = entry
            ordered_groups.append(entry)
        group_map[addr_key]["points"].append(p)

    stops: List[Dict[str, Any]] = []
    for idx, grp in enumerate(ordered_groups, 1):
        pts = grp["points"]
        pkg_ids = [str(getattr(x, "package_id", "") or "") for x in pts]
        statuses = [(getattr(x, "status", "pending") or "pending") for x in pts]
        if any(s == "pending" for s in statuses):
            agg_status = "pending"
        elif any(s == "delivered" for s in statuses):
            agg_status = "delivered"
        else:
            agg_status = statuses[0] if statuses else "pending"

        failure_reason = next((getattr(x, "failure_reason", None) for x in pts if getattr(x, "failure_reason", None)), None)
        stops.append({
            "index": idx,
            "id": pkg_ids[0] if pkg_ids else str(idx),
            "package_id": pkg_ids[0] if pkg_ids else str(idx),
            "package_ids": pkg_ids,
            "packages_count": len(pts),
            "packages": [
                {
                    "package_id": str(getattr(x, "package_id", "") or ""),
                    "tracking_code": getattr(x, "tracking_code", None) or str(getattr(x, "package_id", "") or ""),
                    "status": getattr(x, "status", "pending") or "pending",
                    "failure_reason": getattr(x, "failure_reason", None),
                }
                for x in pts
            ],
            "address": grp["address"],
            "lat": grp["lat"],
            "lng": grp["lng"],
            "bairro": grp["bairro"],
            "cep": grp["cep"],
            "status": agg_status,
            "failure_reason": failure_reason,
        })

    return stops


async def optimize_subroute_points(
    points: List[DeliveryPoint],
    base_lat: float,
    base_lng: float,
    vehicle: str = "bike",
    return_to_base: bool = False,
    end_lat: float | None = None,
    end_lng: float | None = None,
) -> Dict[str, Any]:
    """
    Agrupa pacotes do mesmo endereço em paradas únicas, sequencia via OSRM + TSP
    respeitando o veículo ('bike' com contramão ou 'car' respeitando mão única),
    e retorna os pontos ordenados + distância real (km), ETA (min) e geometria.
    Quando return_to_base=True, fecha o ciclo na base (Laço Perfeito).
    """
    vehicle_clean = normalize_vehicle(vehicle)
    if not points:
        return {
            "ordered_points": [],
            "vehicle": vehicle_clean,
            "distance_km": 0.0,
            "estimated_duration_min": 0.0,
            "unique_stops_count": 0,
            "geometry": None,
        }

    # 1. Separa pontos com e sem coordenadas e agrupa por endereço (parada única)
    with_coords: List[DeliveryPoint] = []
    without_coords: List[DeliveryPoint] = []
    for p in points:
        lat = float(getattr(p, "lat", 0) or 0)
        lng = float(getattr(p, "lng", 0) or 0)
        if lat != 0.0 and lng != 0.0:
            with_coords.append(p)
        else:
            without_coords.append(p)

    stop_groups: Dict[str, List[DeliveryPoint]] = {}
    for p in with_coords:
        addr_key = normalize_stop_key(
            getattr(p, "address", "") or "",
            float(getattr(p, "lat", 0.0) or 0.0),
            float(getattr(p, "lng", 0.0) or 0.0),
        )
        stop_groups.setdefault(addr_key, []).append(p)

    stops_list: List[Dict[str, Any]] = []
    for _, grp in stop_groups.items():
        avg_lat = sum(float(x.lat) for x in grp) / len(grp)
        avg_lng = sum(float(x.lng) for x in grp) / len(grp)
        stops_list.append({"lat": avg_lat, "lng": avg_lng, "points": grp})

    if not stops_list:
        return {
            "ordered_points": list(without_coords),
            "vehicle": vehicle_clean,
            "distance_km": 0.0,
            "estimated_duration_min": round(len(without_coords) * 2.0, 1),
            "unique_stops_count": len(without_coords),
            "geometry": None,
        }

    # Se a base não foi configurada pelo usuário (0.0, 0.0), inicia direto na primeira parada
    has_custom_base = bool(base_lat and base_lng and abs(float(base_lat)) > 0.01 and abs(float(base_lng)) > 0.01)
    b_lat = float(base_lat) if has_custom_base else stops_list[0]["lat"]
    b_lng = float(base_lng) if has_custom_base else stops_list[0]["lng"]

    # Suporta ponto final distinto da partida (ex.: troca de veículo no meio da rota fechando na base real)
    has_distinct_end = bool(
        return_to_base
        and end_lat is not None
        and end_lng is not None
        and abs(float(end_lat)) > 0.01
        and abs(float(end_lng)) > 0.01
        and (abs(float(end_lat) - b_lat) > 1e-5 or abs(float(end_lng) - b_lng) > 1e-5)
    )
    e_lat = float(end_lat) if has_distinct_end else b_lat
    e_lng = float(end_lng) if has_distinct_end else b_lng

    all_coords: List[Tuple[float, float]] = (
        [(b_lat, b_lng)] + [(s["lat"], s["lng"]) for s in stops_list]
        if has_custom_base
        else [(s["lat"], s["lng"]) for s in stops_list]
    )
    if has_distinct_end:
        all_coords.append((e_lat, e_lng))

    # Nós completos para o sequenciador por ruas (endereço + lat/lng)
    seq_nodes: List[Dict[str, Any]] = []
    if has_custom_base:
        seq_nodes.append({"address": "", "lat": b_lat, "lng": b_lng})
    stop_node_offset = len(seq_nodes)
    for st in stops_list:
        rep = st["points"][0]
        seq_nodes.append({
            "address": getattr(rep, "address", "") or "",
            "lat": st["lat"],
            "lng": st["lng"],
        })
    if has_distinct_end:
        seq_nodes.append({"address": "", "lat": e_lat, "lng": e_lng})

    stop_node_indices = list(range(stop_node_offset, stop_node_offset + len(stops_list)))
    start_node = 0 if has_custom_base else None
    if has_distinct_end:
        end_node = len(seq_nodes) - 1
    elif return_to_base and has_custom_base:
        end_node = 0
    else:
        end_node = None

    # 2. Matriz (Google Routes para carro / OSRM foot para bike) + Sequenciador por Ruas (zigue-zague)
    osrm_cli = _get_osrm_client(vehicle_clean)
    try:
        dur_sec, dist_m, _ = await build_vehicle_matrices(all_coords, vehicle_clean, osrm_client=osrm_cli)
        ordered_node_indices = sequence_stops_by_street(
            seq_nodes,
            stop_node_indices,
            dur_sec,
            dist_m,
            vehicle=vehicle_clean,
            start_node=start_node,
            end_node=end_node,
        )
        ordered_stops = [stops_list[idx - stop_node_offset] for idx in ordered_node_indices]
    except Exception as exc:
        logger.warning(f"⚠️ Fallback na otimização de subrota ({vehicle_clean}): {exc}")
        ordered_stops = list(stops_list)

    ordered_points: List[DeliveryPoint] = []
    for st in ordered_stops:
        ordered_points.extend(st["points"])
    ordered_points.extend(without_coords)

    # 3. Distância real + Geometria + ETA urbano realista (3 min/parada + trânsito ao vivo Google)
    if has_custom_base:
        full_path = [(b_lat, b_lng)] + [(s["lat"], s["lng"]) for s in ordered_stops]
        if return_to_base:
            full_path.append((e_lat, e_lng))
    else:
        full_path = [(s["lat"], s["lng"]) for s in ordered_stops]
        if return_to_base and has_distinct_end:
            full_path.append((e_lat, e_lng))
        elif return_to_base and len(full_path) > 1:
            full_path.append(full_path[0])

    metrics = await compute_path_metrics(full_path, vehicle_clean, osrm_client=osrm_cli)
    distance_km = metrics["distance_km"]
    raw_travel_min = metrics["travel_min"]
    geometry = metrics["geometry"]

    num_stops = len(ordered_stops)
    total_packages = len(ordered_points)
    estimated_duration_min = round(raw_travel_min + service_minutes(num_stops, total_packages), 1)

    return {
        "ordered_points": ordered_points,
        "vehicle": vehicle_clean,
        "distance_km": distance_km,
        "estimated_duration_min": estimated_duration_min,
        "unique_stops_count": num_stops,
        "geometry": geometry,
    }
