# -*- coding: utf-8 -*-
"""
⚡ ROUTER DE ROTA RÁPIDA (MODO SOLO - ZEO / CIRCUIT)
Permite montar, otimizar (bike ou carro), executar com Waze e salvar no Histórico.
"""
import os
import time
from typing import Dict, List, Optional, Tuple, Union
import httpx
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from bot_multidelivery.services.solo_route_service import (
    create_optimized_solo_route,
    delete_solo_route,
    finish_solo_route,
    get_active_solo_route,
    get_solo_route,
    list_solo_routes,
    start_solo_route,
    update_solo_stop_status,
)

router = APIRouter(prefix="/solo-routes", tags=["Solo Routes"])

# Cliente HTTP persistente (reuso de conexão TLS -> autocomplete muito mais rápido)
_AUTOCOMPLETE_CLIENT = httpx.AsyncClient(
    timeout=httpx.Timeout(3.5, connect=2.0),
    limits=httpx.Limits(max_keepalive_connections=10, max_connections=20),
)
# Cache simples em memória (query -> (timestamp, suggestions))
_AUTOCOMPLETE_CACHE: Dict[str, Tuple[float, List[dict]]] = {}
_AUTOCOMPLETE_TTL = 300.0


class StopAddressItem(BaseModel):
    address: str
    lat: Optional[float] = None
    lng: Optional[float] = None
    bairro: Optional[str] = None
    cep: Optional[str] = None


class CreateSoloRouteInput(BaseModel):
    name: Optional[str] = None
    vehicle: str = "car"  # 'bike' | 'car'
    start_address: str
    start_lat: Optional[float] = None
    start_lng: Optional[float] = None
    stops: List[Union[str, StopAddressItem]]
    end_address: Optional[str] = None
    end_lat: Optional[float] = None
    end_lng: Optional[float] = None
    return_to_start: bool = False


@router.get("/autocomplete")
async def autocomplete_address(
    q: str = Query(..., min_length=3),
    lat: Optional[float] = Query(default=None),
    lng: Optional[float] = Query(default=None),
):
    """
    Autocomplete de endereços em tempo real (Geoapify primário + Photon OSM fallback).
    Prioriza endereços no Brasil e próximos à cidade/localização atual.
    """
    query = q.strip()
    if len(query) < 3:
        return {"suggestions": []}

    bias_lat = lat if lat is not None else float(os.getenv("FALLBACK_LAT", "-22.9068"))
    bias_lng = lng if lng is not None else float(os.getenv("FALLBACK_LNG", "-43.1729"))
    geoapify_key = (os.getenv("GEOAPIFY_API_KEY") or "").strip()

    cache_key = f"{query.lower()}|{round(bias_lat, 2)}|{round(bias_lng, 2)}"
    cached = _AUTOCOMPLETE_CACHE.get(cache_key)
    if cached and (time.time() - cached[0]) < _AUTOCOMPLETE_TTL:
        return {"suggestions": cached[1]}

    suggestions = []

    # 1. Geoapify Address Autocomplete (rápido e preciso no Brasil, com conexão reutilizada)
    if geoapify_key:
        try:
            params = {
                "text": query,
                "lang": "pt",
                "limit": 6,
                "filter": "countrycode:br",
                "bias": f"proximity:{bias_lng},{bias_lat}",
                "apiKey": geoapify_key,
            }
            res = await _AUTOCOMPLETE_CLIENT.get(
                "https://api.geoapify.com/v1/geocode/autocomplete", params=params
            )
            if res.status_code == 200:
                data = res.json()
                for feat in data.get("features", []):
                    props = feat.get("properties") or {}
                    formatted = props.get("formatted")
                    f_lat = props.get("lat")
                    f_lon = props.get("lon")
                    if formatted and f_lat is not None and f_lon is not None:
                        street = props.get("street") or props.get("address_line1") or ""
                        number = props.get("housenumber") or ""
                        primary = f"{street}, {number}" if street and number and number not in street else (props.get("address_line1") or formatted)
                        bairro = props.get("suburb") or props.get("district") or props.get("neighbourhood") or ""
                        cep = props.get("postcode") or ""
                        city = props.get("city") or props.get("town") or props.get("municipality") or ""
                        state = props.get("state_code") or props.get("state") or ""
                        city_state = f"{city} - {state}" if city and state else (city or state)
                        secondary_parts = [p for p in [bairro, city_state] if p]
                        secondary = " • ".join(secondary_parts) or (props.get("address_line2") or "")
                        full_parts = [primary]
                        if bairro:
                            full_parts.append(bairro)
                        if city_state:
                            full_parts.append(city_state)
                        if cep:
                            full_parts.append(f"CEP {cep}")
                        label = ", ".join(full_parts) if len(full_parts) > 1 else formatted
                        suggestions.append(
                            {
                                "label": label,
                                "primary": primary,
                                "secondary": secondary,
                                "bairro": bairro,
                                "cep": cep,
                                "city_state": city_state,
                                "lat": float(f_lat),
                                "lng": float(f_lon),
                            }
                        )
        except Exception:
            pass

    # 2. Fallback Photon (OpenStreetMap gratuito)
    if not suggestions:
        try:
            params = {
                "q": query,
                "limit": 6,
                "lat": bias_lat,
                "lon": bias_lng,
            }
            res = await _AUTOCOMPLETE_CLIENT.get("https://photon.komoot.io/api/", params=params)
            if res.status_code == 200:
                for feat in res.json().get("features", []):
                    props = feat.get("properties") or {}
                    coords = (feat.get("geometry") or {}).get("coordinates") or []
                    if len(coords) == 2:
                        street = props.get("street") or props.get("name") or ""
                        number = props.get("housenumber") or ""
                        primary = f"{street}, {number}" if street and number else street
                        bairro = props.get("district") or props.get("suburb") or ""
                        cep = props.get("postcode") or ""
                        city = props.get("city") or ""
                        state = props.get("state") or ""
                        city_state = f"{city} - {state}" if city and state else (city or state)
                        full_parts = [p for p in [primary, bairro, city_state, f"CEP {cep}" if cep else ""] if p]
                        label = ", ".join(full_parts)
                        if label:
                            suggestions.append(
                                {
                                    "label": label,
                                    "primary": primary or label,
                                    "secondary": " • ".join([p for p in [bairro, city_state] if p]),
                                    "bairro": bairro,
                                    "cep": cep,
                                    "city_state": city_state,
                                    "lat": float(coords[1]),
                                    "lng": float(coords[0]),
                                }
                            )
        except Exception:
            pass

    final = suggestions[:6]
    if final:
        if len(_AUTOCOMPLETE_CACHE) > 300:
            _AUTOCOMPLETE_CACHE.clear()
        _AUTOCOMPLETE_CACHE[cache_key] = (time.time(), final)
    return {"suggestions": final}


class UpdateSoloStopInput(BaseModel):
    status: str  # 'delivered' | 'failed' | 'pending'
    failure_reason: Optional[str] = None
    notes: Optional[str] = None


class FinishSoloRouteInput(BaseModel):
    name: Optional[str] = None
    revenue_value: Optional[float] = None
    cost_value: Optional[float] = None


@router.post("/optimize")
async def optimize_solo_route(data: CreateSoloRouteInput):
    """Geocodifica e otimiza a rota mais rápida e de menor KM para bike ou carro."""
    try:
        normalized_stops = [
            s.model_dump() if isinstance(s, StopAddressItem) else s
            for s in data.stops
        ]
        route = await create_optimized_solo_route(
            name=data.name,
            vehicle=data.vehicle,
            start_address=data.start_address,
            stops_addresses=normalized_stops,
            end_address=data.end_address,
            return_to_start=data.return_to_start,
            start_lat=data.start_lat,
            start_lng=data.start_lng,
            end_lat=data.end_lat,
            end_lng=data.end_lng,
        )
        return {"status": "success", "route": route}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erro ao otimizar rota: {e}")


@router.get("")
async def get_solo_routes(limit: int = 50):
    """Lista todas as rotas solo (ativas e finalizadas) para o Histórico."""
    return {"routes": list_solo_routes(limit=limit)}


@router.get("/active")
async def get_current_active_solo_route():
    """Retorna a rota solo ativa mais recente (para retomar após fechar o app)."""
    route = get_active_solo_route()
    return {"active": bool(route), "route": route}


@router.get("/{route_id}")
async def get_solo_route_detail(route_id: str):
    route = get_solo_route(route_id)
    if not route:
        raise HTTPException(status_code=404, detail="Rota não encontrada")
    return {"route": route}


@router.post("/{route_id}/stops/{stop_index}")
async def mark_solo_stop(route_id: str, stop_index: int, data: UpdateSoloStopInput):
    if data.status not in ("delivered", "failed", "pending"):
        raise HTTPException(status_code=400, detail="Status inválido (use delivered, failed ou pending)")
    route = update_solo_stop_status(
        route_id=route_id,
        stop_index=stop_index,
        status=data.status,
        failure_reason=data.failure_reason,
        notes=data.notes,
    )
    if not route:
        raise HTTPException(status_code=404, detail="Rota ou parada não encontrada")
    return {"status": "success", "route": route}


@router.post("/{route_id}/start")
async def start_route(route_id: str):
    """Inicia a rota e começa a contar o tempo real de execução."""
    route = start_solo_route(route_id)
    if not route:
        raise HTTPException(status_code=404, detail="Rota não encontrada")
    return {"status": "success", "route": route}


@router.post("/{route_id}/finish")
async def finish_route(route_id: str, data: Optional[FinishSoloRouteInput] = None):
    route = finish_solo_route(
        route_id,
        name=data.name if data else None,
        revenue_value=data.revenue_value if data else None,
        cost_value=data.cost_value if data else None,
    )
    if not route:
        raise HTTPException(status_code=404, detail="Rota não encontrada")
    return {"status": "success", "route": route}


@router.delete("/{route_id}")
async def remove_solo_route(route_id: str):
    deleted = delete_solo_route(route_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Rota não encontrada")
    return {"status": "success", "deleted_id": route_id}
