# -*- coding: utf-8 -*-
"""
🛣️ ROUTE ENGINE — matrizes de deslocamento e métricas de trajeto compartilhadas.

Usado pela Rota Rápida (solo), pela Quebra Automática e pelo Modo Manual, para que todos os
roteirizadores usem exatamente a mesma fonte de tempo/distância e o mesmo sequenciador por ruas.

- Carro: Google Routes (TRAFFIC_AWARE, respeita mão de direção) → fallback OSRM driving.
- Bike:  OSRM perfil a pé (permite contramão) → fallback Google BICYCLE → fallback Haversine.
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional, Sequence, Tuple

from bot_multidelivery.services.google_routes_service import (
    compute_google_matrix_async,
    compute_google_route_async,
)
from bot_multidelivery.utils.address_normalizer import haversine_meters

logger = logging.getLogger(__name__)

BIKE_SPEED_KMH = 12.0
CAR_FALLBACK_SPEED_KMH = 16.0
# Fator de trânsito urbano aplicado sobre a duração "livre" do OSRM driving (semáforos, fluxo)
CAR_OSRM_TRAFFIC_FACTOR = 1.65
# Tempo de serviço por parada e por pacote extra no mesmo prédio
SERVICE_MIN_PER_STOP = 3.0
SERVICE_MIN_PER_EXTRA_PACKAGE = 0.35


def _osrm_client(vehicle: str):
    # Import tardio para evitar import circular com solo_route_service
    from bot_multidelivery.services.solo_route_service import _get_osrm_client

    return _get_osrm_client(vehicle)


def _haversine_fallback(coords: Sequence[Tuple[float, float]], vehicle: str) -> Tuple[List[List[float]], List[List[float]]]:
    speed_mps = (BIKE_SPEED_KMH if vehicle == "bike" else CAR_FALLBACK_SPEED_KMH) / 3.6
    n = len(coords)
    dist_m = [[0.0] * n for _ in range(n)]
    dur_sec = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(n):
            if i != j:
                d = haversine_meters(coords[i][0], coords[i][1], coords[j][0], coords[j][1]) * 1.25
                dist_m[i][j] = d
                dur_sec[i][j] = d / speed_mps
    return dur_sec, dist_m


async def build_vehicle_matrices(
    coords: Sequence[Tuple[float, float]],
    vehicle: str,
    osrm_client=None,
) -> Tuple[List[List[float]], List[List[float]], str]:
    """
    Retorna (dur_sec, dist_m, fonte) N x N para o veículo.
    Na bike a duração é derivada da distância a pé em velocidade de bicicleta urbana.
    """
    coords = list(coords)
    n = len(coords)
    if n < 2:
        return [[0.0] * n for _ in range(n)], [[0.0] * n for _ in range(n)], "trivial"

    if vehicle == "car":
        g_mat = await compute_google_matrix_async(coords, vehicle="car")
        if g_mat:
            dist_km, dur_min = g_mat
            return (
                [[float(v or 0.0) * 60.0 for v in row] for row in dur_min],
                [[float(v or 0.0) * 1000.0 for v in row] for row in dist_km],
                "google_car",
            )

    try:
        res = await (osrm_client or _osrm_client(vehicle)).get_distance_matrix_async(coords)
        if not res.fallback_used and res.distances_km and len(res.distances_km) == n:
            dist_m = [[float(v or 0.0) * 1000.0 for v in row] for row in res.distances_km]
            if vehicle == "bike":
                speed_mps = BIKE_SPEED_KMH / 3.6
                dur_sec = [[d / speed_mps for d in row] for row in dist_m]
                return dur_sec, dist_m, "osrm_foot"
            if res.durations_min and len(res.durations_min) == n:
                dur_sec = [[float(v or 0.0) * 60.0 for v in row] for row in res.durations_min]
                return dur_sec, dist_m, "osrm_driving"
    except Exception as exc:
        logger.warning(f"⚠️ Falha na matriz OSRM ({vehicle}): {exc}")

    if vehicle == "bike":
        g_bike = await compute_google_matrix_async(coords, vehicle="bike")
        if g_bike:
            dist_km, _ = g_bike
            dist_m = [[float(v or 0.0) * 1000.0 for v in row] for row in dist_km]
            speed_mps = BIKE_SPEED_KMH / 3.6
            return [[d / speed_mps for d in row] for row in dist_m], dist_m, "google_bike"

    dur_sec, dist_m = _haversine_fallback(coords, vehicle)
    return dur_sec, dist_m, "haversine"


async def compute_path_metrics(
    path: Sequence[Tuple[float, float]],
    vehicle: str,
    osrm_client=None,
) -> Dict[str, Any]:
    """Distância real (km), tempo de deslocamento (min) e geometria do trajeto na ordem dada."""
    path = list(path)
    if len(path) < 2:
        return {"distance_km": 0.0, "travel_min": 0.0, "geometry": None}

    try:
        if vehicle == "car":
            g_route = await compute_google_route_async(path, vehicle="car")
            if g_route and g_route.get("distance_km", 0) > 0:
                return {
                    "distance_km": float(g_route["distance_km"]),
                    "travel_min": float(g_route["duration_min"]),  # já inclui trânsito ao vivo
                    "geometry": g_route.get("geometry"),
                }

        geom = await (osrm_client or _osrm_client(vehicle)).get_route_geometry_async(path)
        distance_km = round(float(geom.distance_km or 0.0), 2)
        travel_min = float(geom.duration_min or 0.0)
        geometry = getattr(geom, "geometry", None)
        if getattr(geom, "fallback_used", False) or distance_km <= 0:
            raise ValueError("geometria OSRM indisponível")
        if vehicle == "bike":
            travel_min = (distance_km / BIKE_SPEED_KMH) * 60.0
        else:
            travel_min = travel_min * CAR_OSRM_TRAFFIC_FACTOR
        return {"distance_km": distance_km, "travel_min": travel_min, "geometry": geometry}
    except Exception as exc:
        logger.warning(f"⚠️ Métrica de trajeto em fallback Haversine ({vehicle}): {exc}")
        distance_km = round(
            sum(haversine_meters(a[0], a[1], b[0], b[1]) * 1.25 for a, b in zip(path, path[1:])) / 1000.0,
            2,
        )
        speed = BIKE_SPEED_KMH if vehicle == "bike" else CAR_FALLBACK_SPEED_KMH
        return {"distance_km": distance_km, "travel_min": (distance_km / speed) * 60.0, "geometry": None}


def service_minutes(num_stops: int, total_packages: int) -> float:
    """Tempo de serviço realista: 3 min por parada + adicional por pacote extra no mesmo prédio."""
    extra = max(0, int(total_packages) - int(num_stops))
    return (num_stops * SERVICE_MIN_PER_STOP) + (extra * SERVICE_MIN_PER_EXTRA_PACKAGE)
