# -*- coding: utf-8 -*-
"""
⚡ ROUTER DE ROTA RÁPIDA (MODO SOLO - ZEO / CIRCUIT)
Permite montar, otimizar (bike ou carro), executar com Waze e salvar no Histórico.
"""
import io
import os
import re
import time
import unicodedata
from typing import Dict, List, Optional, Tuple, Union
import httpx
from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from pydantic import BaseModel

from bot_multidelivery.services.solo_route_service import (
    create_optimized_solo_route,
    delete_solo_route,
    edit_solo_route_stops,
    finish_solo_route,
    generate_solo_route_alternatives,
    get_active_solo_route,
    get_solo_route,
    list_solo_routes,
    mark_all_pending_solo_delivered,
    reoptimize_solo_route_from_gps,
    select_solo_route_alternative,
    start_solo_route,
    update_solo_package_status,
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
    packages_count: Optional[int] = 1
    tracking_codes: Optional[List[str]] = None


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

    # Extrai eventual número de prédio digitado pelo usuário (evita confundir com CEP de 5-8 dígitos)
    typed_num_match = re.search(r'(?:,|\s|n[º°.]?\s*)(\d{1,5}[A-Za-z]?)\b(?!-\d{3})', query)
    typed_number = typed_num_match.group(1) if typed_num_match else ""

    def _build_primary(street_val: str, api_number: str, fallback_line: str) -> str:
        st = (street_val or "").strip()
        num = (api_number or "").strip() or typed_number
        if st:
            if num and not re.search(rf'\b{re.escape(num)}\b', st):
                return f"{st}, {num}"
            return st
        fb = (fallback_line or "").strip()
        if fb and num and not re.search(rf'\b{re.escape(num)}\b', fb):
            return f"{fb}, {num}"
        return fb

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
                        street = props.get("street") or ""
                        number = str(props.get("housenumber") or "").strip()
                        primary = _build_primary(street, number, props.get("address_line1") or formatted)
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
                        number = str(props.get("housenumber") or "").strip()
                        primary = _build_primary(street, number, props.get("name") or "")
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
    actual_duration_min: Optional[float] = None


def _normalize_addr_key(addr: str) -> str:
    """Chave normalizada para agrupar pacotes no mesmo endereço (Opção B)."""
    s = unicodedata.normalize("NFD", (addr or "").strip().lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


@router.post("/parse-file")
async def parse_romaneio_for_solo_route(file: UploadFile = File(...)):
    """
    Importa um arquivo de romaneio (Excel Shopee/Transportadora, CSV ou PDF)
    para a Rota Rápida (totalmente independente das sessões de romaneio multi-rotas).
    Agrupa automaticamente pacotes no mesmo endereço em uma única parada (packages_count).
    """
    if not file or not file.filename:
        raise HTTPException(status_code=400, detail="Envie um arquivo válido (.xlsx, .xls, .csv ou .pdf)")

    filename_orig = file.filename
    filename = filename_orig.lower()
    content = await file.read()
    raw_items = []

    is_shopee_file = False
    try:
        if filename.endswith(".xlsx") or filename.endswith(".xls"):
            import openpyxl
            from bot_multidelivery.parsers.shopee_parser import parse_shopee_excel
            from bot_multidelivery.parsers.md_romaneio_parser import parse_md_romaneio_excel

            buffer = io.BytesIO(content)
            wb = openpyxl.load_workbook(buffer)
            try:
                ws = wb.active
                headers = [str(ws.cell(1, col).value or "").strip().lower() for col in range(1, ws.max_column + 1)]
            finally:
                wb.close()
            buffer.seek(0)
            if any("spx tn" in h or "destination address" in h for h in headers):
                raw_items = parse_shopee_excel(buffer)
                is_shopee_file = True
            elif any("endereço completo" in h or "endereco completo" in h for h in headers):
                raw_items = parse_md_romaneio_excel(buffer)
            else:
                raise HTTPException(
                    status_code=400,
                    detail="Modelo de Excel não reconhecido. Envie um romaneio Shopee ou Transportadora.",
                )
        elif filename.endswith(".csv"):
            from bot_multidelivery.parsers.csv_parser import parse_csv_addresses
            raw_items = parse_csv_addresses(io.BytesIO(content))
        elif filename.endswith(".pdf"):
            from bot_multidelivery.parsers.pdf_parser import extract_addresses_from_pdf
            raw_items = extract_addresses_from_pdf(io.BytesIO(content))
        else:
            raise HTTPException(status_code=400, detail="Formato não suportado. Use Excel (.xlsx/.xls), CSV ou PDF.")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Erro ao ler arquivo: {e}")

    if not raw_items:
        raise HTTPException(status_code=400, detail="Nenhum endereço encontrado neste arquivo.")

    # Agrupar automaticamente pacotes no mesmo endereço (Opção B)
    grouped: Dict[str, dict] = {}
    order_keys: List[str] = []

    for item in raw_items:
        if isinstance(item, dict):
            addr = (item.get("address") or "").strip()
            lat = item.get("lat") if item.get("lat") is not None else item.get("latitude")
            lng = (
                item.get("lng")
                if item.get("lng") is not None
                else (item.get("lon") if item.get("lon") is not None else item.get("longitude"))
            )
            bairro = (item.get("bairro") or "").strip()
            cep = (item.get("cep") or "").strip()
            raw_tracking = str(item.get("id") or item.get("tracking") or "").strip().upper()
            # Só guarda código de rastreio real da Shopee (para habilitar modo Separação)
            tracking_code = raw_tracking if (is_shopee_file and len(raw_tracking) >= 6) else ""
        else:
            addr = str(item).strip()
            lat = None
            lng = None
            bairro = ""
            cep = ""
            tracking_code = ""

        if not addr:
            continue

        # Converte coordenadas se válidas (Shopee já traz lat/lon exatos!)
        try:
            lat_f = float(str(lat).replace(",", ".")) if lat not in (None, "", 0, "0") else None
            lng_f = float(str(lng).replace(",", ".")) if lng not in (None, "", 0, "0") else None
        except (TypeError, ValueError):
            lat_f, lng_f = None, None

        # Se não tiver coordenada, garante bairro/CEP no endereço para o geocoder não confundir cidade
        display_addr = addr
        if bairro and bairro.lower() not in display_addr.lower():
            display_addr = f"{display_addr} - {bairro}"

        key = _normalize_addr_key(addr)
        if not key:
            continue

        if key in grouped:
            grouped[key]["packages_count"] += 1
            if tracking_code and tracking_code not in grouped[key]["tracking_codes"]:
                grouped[key]["tracking_codes"].append(tracking_code)
            if not grouped[key]["lat"] and lat_f is not None and lng_f is not None:
                grouped[key]["lat"] = lat_f
                grouped[key]["lng"] = lng_f
            if not grouped[key]["bairro"] and bairro:
                grouped[key]["bairro"] = bairro
            if not grouped[key]["cep"] and cep:
                grouped[key]["cep"] = cep
        else:
            order_keys.append(key)
            grouped[key] = {
                "address": display_addr,
                "lat": lat_f,
                "lng": lng_f,
                "bairro": bairro,
                "cep": cep,
                "packages_count": 1,
                "tracking_codes": [tracking_code] if tracking_code else [],
            }

    stops = [grouped[k] for k in order_keys]
    suggested_name = os.path.splitext(filename_orig)[0].replace("_", " ").strip()[:80]

    return {
        "status": "success",
        "filename": filename_orig,
        "suggested_name": suggested_name,
        "total_packages": len(raw_items),
        "unique_stops": len(stops),
        "stops": stops,
    }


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


class UpdateSoloPackageInput(BaseModel):
    tracking_code: str
    status: str  # 'delivered' | 'failed' | 'pending'
    failure_reason: Optional[str] = None


@router.post("/{route_id}/stops/{stop_index}/package")
async def mark_solo_package(route_id: str, stop_index: int, data: UpdateSoloPackageInput):
    if data.status not in ("delivered", "failed", "pending"):
        raise HTTPException(status_code=400, detail="Status inválido")
    route = update_solo_package_status(
        route_id=route_id,
        stop_index=stop_index,
        tracking_code=data.tracking_code,
        status=data.status,
        failure_reason=data.failure_reason,
    )
    if not route:
        raise HTTPException(status_code=404, detail="Rota, parada ou código não encontrado")
    return {"status": "success", "route": route}


@router.post("/{route_id}/deliver-all-pending")
async def deliver_all_pending_stops(route_id: str):
    """Marca todas as paradas pendentes restantes como entregues de uma vez (mantendo insucessos)."""
    route = mark_all_pending_solo_delivered(route_id)
    if not route:
        raise HTTPException(status_code=404, detail="Rota não encontrada")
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
        actual_duration_min=data.actual_duration_min if data else None,
    )
    if not route:
        raise HTTPException(status_code=404, detail="Rota não encontrada")
    return {"status": "success", "route": route}


class EditSoloStopsInput(BaseModel):
    action: str  # 'add' | 'update' | 'remove'
    stop_index: Optional[int] = None
    address: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    bairro: Optional[str] = None
    cep: Optional[str] = None
    packages_count: Optional[int] = 1


@router.post("/{route_id}/edit-stops")
async def edit_route_stops(route_id: str, data: EditSoloStopsInput):
    """Adiciona, edita ou remove uma parada da rota ativa e reotimiza automaticamente as pendentes."""
    try:
        route = await edit_solo_route_stops(
            route_id=route_id,
            action=data.action,
            stop_index=data.stop_index,
            address=data.address,
            lat=data.lat,
            lng=data.lng,
            bairro=data.bairro,
            cep=data.cep,
            packages_count=data.packages_count or 1,
        )
        if not route:
            raise HTTPException(status_code=404, detail="Rota não encontrada")
        return {"status": "success", "route": route}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erro ao editar paradas: {e}")


class GpsReoptimizeInput(BaseModel):
    lat: float
    lng: float


@router.post("/{route_id}/reoptimize-gps")
async def reoptimize_solo_from_gps(route_id: str, data: GpsReoptimizeInput):
    """Reotimiza as paradas pendentes da Rota Rápida a partir da posição atual do GPS."""
    route = await reoptimize_solo_route_from_gps(route_id, data.lat, data.lng)
    if not route:
        raise HTTPException(status_code=404, detail="Rota não encontrada")
    return {"status": "success", "route": route}


class SelectAlternativeInput(BaseModel):
    stops: List[Dict]
    route_geometry: Optional[Dict] = None
    total_distance_km: float
    total_duration_min: float


@router.post("/{route_id}/alternatives")
async def get_solo_alternatives(route_id: str):
    """Gera 1 ou 2 rotas alternativas estilo Waze para a Rota Rápida."""
    result = await generate_solo_route_alternatives(route_id)
    if not result:
        raise HTTPException(status_code=404, detail="Rota não encontrada")
    return {"status": "success", **result}


@router.post("/{route_id}/select-alternative")
async def apply_solo_alternative(route_id: str, data: SelectAlternativeInput):
    """Aplica uma rota alternativa escolhida e inicia a rota."""
    route = select_solo_route_alternative(
        route_id=route_id,
        stops=data.stops,
        route_geometry=data.route_geometry,
        total_distance_km=data.total_distance_km,
        total_duration_min=data.total_duration_min,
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
