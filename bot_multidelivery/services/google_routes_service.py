# -*- coding: utf-8 -*-
"""
Serviço de Roteirização com Google Routes API v2 (computeRouteMatrix + computeRoutes).
- Carro: travelMode=DRIVE + TRAFFIC_AWARE (tempo real com trânsito ao vivo do Google).
- Bicicleta: travelMode=BICYCLE (ciclovias, atalhos e sentido de bicicleta).
- Inclui refinamento Or-Opt pós-TSP para evitar pular paradas no caminho ("parada 35 na ida da 22").
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx

logger = logging.getLogger(__name__)

_ROUTES_MATRIX_URL = "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix"
_ROUTES_COMPUTE_URL = "https://routes.googleapis.com/directions/v2:computeRoutes"

_MATRIX_CACHE_PATH = Path("data/google_matrix_cache.json")
# TTL do cache por par (seg): curto para carro (trânsito ao vivo), longo para bike
_CAR_CACHE_TTL_SEC = 20 * 60
_BIKE_CACHE_TTL_SEC = 12 * 3600
_MAX_CACHE_ENTRIES = 8000
_memory_matrix_cache: Optional[Dict[str, Dict[str, float]]] = None


def _load_matrix_cache() -> Dict[str, Dict[str, float]]:
    global _memory_matrix_cache
    if _memory_matrix_cache is not None:
        return _memory_matrix_cache
    if _MATRIX_CACHE_PATH.exists():
        try:
            with open(_MATRIX_CACHE_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, dict):
                    _memory_matrix_cache = data
                    return _memory_matrix_cache
        except Exception:
            pass
    _memory_matrix_cache = {}
    return _memory_matrix_cache


def _save_matrix_cache() -> None:
    if _memory_matrix_cache is None:
        return
    try:
        now = time.time()
        # Limpa entradas expiradas antes de gravar
        cleaned = {
            k: v
            for k, v in _memory_matrix_cache.items()
            if isinstance(v, dict) and v.get("exp", 0) > now
        }
        if len(cleaned) > _MAX_CACHE_ENTRIES:
            sorted_items = sorted(cleaned.items(), key=lambda kv: kv[1].get("exp", 0), reverse=True)
            cleaned = dict(sorted_items[:_MAX_CACHE_ENTRIES])
        _memory_matrix_cache.clear()
        _memory_matrix_cache.update(cleaned)
        _MATRIX_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        with open(_MATRIX_CACHE_PATH, "w", encoding="utf-8") as f:
            json.dump(_memory_matrix_cache, f)
    except Exception as exc:
        logger.debug(f"Falha ao salvar cache da matriz Google: {exc}")


def _pair_key(vehicle: str, a: Tuple[float, float], b: Tuple[float, float]) -> str:
    return f"{vehicle}:{a[0]:.5f},{a[1]:.5f}->{b[0]:.5f},{b[1]:.5f}"


def get_google_maps_api_key() -> Optional[str]:
    # Trava de segurança: Google Routes API desativada por padrão para evitar cobrança por elemento.
    # Só habilita se ENABLE_GOOGLE_ROUTES=true estiver explicitamente configurado no ambiente.
    if (os.getenv("ENABLE_GOOGLE_ROUTES") or "").strip().lower() not in ("1", "true", "yes"):
        return None
    for env_name in ("GOOGLE_MAPS_API_KEY", "GOOGLE_API_KEY", "MAPS_API_KEY"):
        val = (os.getenv(env_name) or "").strip()
        if val:
            return val
    return None


def _parse_google_duration_sec(duration_val: Any) -> float:
    """Converte '456s' -> 456.0 segundos."""
    if duration_val is None:
        return 0.0
    s = str(duration_val).strip()
    if s.endswith("s"):
        s = s[:-1]
    try:
        return float(s)
    except ValueError:
        return 0.0


def _decode_polyline(encoded: str) -> List[List[float]]:
    """Decodifica encodedPolyline do Google para lista de [lat, lng]."""
    coords: List[List[float]] = []
    index = 0
    lat = 0
    lng = 0
    length = len(encoded or "")

    while index < length:
        for is_lng in (False, True):
            shift = 0
            result = 0
            while index < length:
                b = ord(encoded[index]) - 63
                index += 1
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            delta = ~(result >> 1) if (result & 1) else (result >> 1)
            if is_lng:
                lng += delta
            else:
                lat += delta
        coords.append([lat / 1e5, lng / 1e5])

    return coords


async def compute_google_matrix_async(
    coords: List[Tuple[float, float]],
    vehicle: str = "car",
) -> Optional[Tuple[List[List[float]], List[List[float]]]]:
    """
    Calcula matriz N x N de distâncias (km) e durações (min) via Google Routes API.
    Para Carro usa TRAFFIC_AWARE (limite de 100 elementos/req -> blocos 10x10).
    Para Bike usa BICYCLE (blocos 15x15).
    Retorna (distances_km, durations_min) ou None se não houver chave / falhar.
    """
    api_key = get_google_maps_api_key()
    n = len(coords)
    if not api_key or n < 2:
        return None

    # Se for muito grande (> 60 paradas), limita para evitar custo/tempo excessivo e usa OSRM
    if n > 60:
        return None

    is_car = vehicle != "bike"
    v_tag = "car" if is_car else "bike"
    ttl_sec = _CAR_CACHE_TTL_SEC if is_car else _BIKE_CACHE_TTL_SEC
    block_size = 10 if is_car else 15

    distances_km: List[List[float]] = [[0.0] * n for _ in range(n)]
    durations_min: List[List[float]] = [[0.0] * n for _ in range(n)]

    # 1. Reaproveita pares válidos do cache (evita estourar cota em reotimizações)
    cache = _load_matrix_cache()
    now = time.time()
    missing_pairs = 0
    block_needs_fetch: Dict[Tuple[int, int], bool] = {}

    for o_s in range(0, n, block_size):
        o_e = min(n, o_s + block_size)
        for d_s in range(0, n, block_size):
            d_e = min(n, d_s + block_size)
            needs = False
            for i in range(o_s, o_e):
                for j in range(d_s, d_e):
                    if i == j:
                        continue
                    entry = cache.get(_pair_key(v_tag, coords[i], coords[j]))
                    if entry and entry.get("exp", 0) > now:
                        distances_km[i][j] = float(entry["km"])
                        durations_min[i][j] = float(entry["min"])
                    else:
                        needs = True
                        missing_pairs += 1
            block_needs_fetch[(o_s, d_s)] = needs

    if missing_pairs == 0:
        logger.info(f"⚡ Matriz Google ({v_tag}) {n}x{n} 100% atendida pelo cache.")
        return distances_km, durations_min

    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": api_key,
        "X-Goog-FieldMask": "originIndex,destinationIndex,duration,distanceMeters,condition",
    }

    # Concorrência reduzida + espaçamento suave para evitar HTTP 429 (cota por minuto)
    sem = asyncio.Semaphore(2)
    cache_updated = False

    def _wp(lat: float, lng: float) -> Dict[str, Any]:
        return {"waypoint": {"location": {"latLng": {"latitude": float(lat), "longitude": float(lng)}}}}

    async def _fetch_block(client: httpx.AsyncClient, o_start: int, o_end: int, d_start: int, d_end: int) -> bool:
        nonlocal cache_updated
        body: Dict[str, Any] = {
            "origins": [_wp(coords[i][0], coords[i][1]) for i in range(o_start, o_end)],
            "destinations": [_wp(coords[j][0], coords[j][1]) for j in range(d_start, d_end)],
            "travelMode": "DRIVE" if is_car else "BICYCLE",
        }
        if is_car:
            body["routingPreference"] = "TRAFFIC_AWARE"

        async with sem:
            for attempt in range(3):
                if attempt > 0:
                    await asyncio.sleep(1.2 * attempt)
                else:
                    await asyncio.sleep(0.12)

                resp = await client.post(_ROUTES_MATRIX_URL, headers=headers, json=body)
                if resp.status_code in (429, 503) and attempt < 2:
                    logger.info(f"⏳ Google computeRouteMatrix HTTP {resp.status_code}, aguardando retry ({attempt + 1}/2)...")
                    continue
                if resp.status_code != 200:
                    logger.warning(f"⚠️ Google computeRouteMatrix HTTP {resp.status_code}: {resp.text[:200]}")
                    return False

                items = resp.json()
                if not isinstance(items, list):
                    return False
                exp_ts = time.time() + ttl_sec
                for item in items:
                    oi = o_start + int(item.get("originIndex", 0))
                    di = d_start + int(item.get("destinationIndex", 0))
                    if oi == di:
                        continue
                    if item.get("condition") == "ROUTE_EXISTS":
                        dist_km_val = float(item.get("distanceMeters") or 0.0) / 1000.0
                        dur_min_val = _parse_google_duration_sec(item.get("duration")) / 60.0
                        distances_km[oi][di] = dist_km_val
                        durations_min[oi][di] = dur_min_val
                        cache[_pair_key(v_tag, coords[oi], coords[di])] = {
                            "km": dist_km_val,
                            "min": dur_min_val,
                            "exp": exp_ts,
                        }
                        cache_updated = True
                return True
            return False

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            tasks = []
            for o_s in range(0, n, block_size):
                o_e = min(n, o_s + block_size)
                for d_s in range(0, n, block_size):
                    if not block_needs_fetch.get((o_s, d_s)):
                        continue
                    d_e = min(n, d_s + block_size)
                    tasks.append(_fetch_block(client, o_s, o_e, d_s, d_e))
            results = await asyncio.gather(*tasks)
            if cache_updated:
                _save_matrix_cache()
            if not all(results):
                return None
        return distances_km, durations_min
    except Exception as exc:
        if cache_updated:
            _save_matrix_cache()
        logger.warning(f"⚠️ Falha em compute_google_matrix_async: {exc}")
        return None


async def compute_google_route_async(
    ordered_coords: List[Tuple[float, float]],
    vehicle: str = "car",
) -> Optional[Dict[str, Any]]:
    """
    Calcula distância total (km), duração real com trânsito (min) e geometria [lat, lng]
    seguindo exatamente a ordem fornecida via Google Routes API v2 (computeRoutes).
    Divide automaticamente em trechos caso haja > 27 pontos (limite de 25 intermediates).
    """
    api_key = get_google_maps_api_key()
    n = len(ordered_coords)
    if not api_key or n < 2:
        return None

    is_car = vehicle != "bike"
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": api_key,
        "X-Goog-FieldMask": "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline",
    }

    def _loc(lat: float, lng: float) -> Dict[str, Any]:
        return {"location": {"latLng": {"latitude": float(lat), "longitude": float(lng)}}}

    total_distance_m = 0.0
    total_duration_s = 0.0
    full_geometry: List[List[float]] = []

    try:
        async with httpx.AsyncClient(timeout=18.0) as client:
            idx = 0
            while idx < n - 1:
                # Máximo 25 waypoints intermediários -> 27 pontos por trecho (0..26)
                end_idx = min(n - 1, idx + 26)
                segment = ordered_coords[idx : end_idx + 1]
                body: Dict[str, Any] = {
                    "origin": _loc(segment[0][0], segment[0][1]),
                    "destination": _loc(segment[-1][0], segment[-1][1]),
                    "travelMode": "DRIVE" if is_car else "BICYCLE",
                    "polylineQuality": "HIGH_QUALITY",
                }
                if len(segment) > 2:
                    body["intermediates"] = [_loc(p[0], p[1]) for p in segment[1:-1]]
                if is_car:
                    body["routingPreference"] = "TRAFFIC_AWARE"

                resp = await client.post(_ROUTES_COMPUTE_URL, headers=headers, json=body)
                if resp.status_code != 200:
                    logger.warning(f"⚠️ Google computeRoutes HTTP {resp.status_code}: {resp.text[:200]}")
                    return None
                data = resp.json()
                routes = data.get("routes") or []
                if not routes:
                    return None
                rt = routes[0]
                total_distance_m += float(rt.get("distanceMeters") or 0.0)
                total_duration_s += _parse_google_duration_sec(rt.get("duration"))
                encoded = (rt.get("polyline") or {}).get("encodedPolyline")
                if encoded:
                    # _decode_polyline retorna [lat, lng]; GeoJSON LineString usa [lng, lat]
                    pts = [[pt[1], pt[0]] for pt in _decode_polyline(encoded)]
                    if full_geometry and pts:
                        full_geometry.extend(pts[1:])
                    else:
                        full_geometry.extend(pts)

                idx = end_idx

        return {
            "distance_km": round(total_distance_m / 1000.0, 2),
            "duration_min": round(total_duration_s / 60.0, 1),
            "geometry": {"type": "LineString", "coordinates": full_geometry} if full_geometry else None,
        }
    except Exception as exc:
        logger.warning(f"⚠️ Falha em compute_google_route_async: {exc}")
        return None


def refine_tsp_order_or_opt(
    order: List[int],
    cost_matrix: List[List[int]],
    fixed_end: bool = False,
) -> List[int]:
    """
    Refinamento pós-TSP (2-opt + Or-opt para mover paradas deixadas para trás):
    - 2-opt: remove cruzamentos na rota.
    - Or-opt (realocação de 1 nó): se uma parada posterior (#35) estiver no caminho
      entre duas paradas anteriores (#21 -> #22), antecipa #35 se reduzir o custo total!
    """
    n = len(order)
    if n <= 3:
        return list(order)

    best = list(order)
    end_limit = n - 1 if fixed_end else n

    def route_cost(seq: List[int]) -> int:
        return sum(cost_matrix[seq[i]][seq[i + 1]] for i in range(len(seq) - 1))

    best_cost = route_cost(best)
    improved = True
    passes = 0

    while improved and passes < 15:
        improved = False
        passes += 1

        # 1. 2-opt clássico (inverte segmentos para eliminar cruzamentos)
        for i in range(1, end_limit - 1):
            for j in range(i + 1, end_limit):
                cand = best[:i] + best[i : j + 1][::-1] + best[j + 1 :]
                c = route_cost(cand)
                if c < best_cost:
                    best = cand
                    best_cost = c
                    improved = True

        # 2. Or-opt (move 1 parada para o ponto ótimo do trajeto — evita voltar no final)
        for i in range(1, end_limit):
            node = best[i]
            prev_n = best[i - 1]
            next_n = best[i + 1] if i + 1 < n else None
            remove_gain = cost_matrix[prev_n][node] + (cost_matrix[node][next_n] if next_n is not None else 0)
            skip_cost = cost_matrix[prev_n][next_n] if next_n is not None else 0
            delta_remove = skip_cost - remove_gain

            best_insert_pos = None
            best_delta = 0
            without = best[:i] + best[i + 1 :]
            ins_limit = len(without) - 1 if fixed_end else len(without)

            for pos in range(1, ins_limit + 1):
                a = without[pos - 1]
                b = without[pos] if pos < len(without) else None
                add_cost = cost_matrix[a][node] + (cost_matrix[node][b] if b is not None else 0)
                old_edge = cost_matrix[a][b] if b is not None else 0
                delta = delta_remove + (add_cost - old_edge)
                if delta < best_delta:
                    best_delta = delta
                    best_insert_pos = pos

            if best_insert_pos is not None:
                best = without[:best_insert_pos] + [node] + without[best_insert_pos:]
                best_cost += best_delta
                improved = True
                break

    return best
