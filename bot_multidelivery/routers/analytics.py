# -*- coding: utf-8 -*-
"""
🧠 Analytics Router: Geração de Insights Geográficos
Transforma dados brutos de entregas em inteligência de negócio
"""
import logging
import math
import re
import unicodedata
from fastapi import APIRouter, HTTPException, Query
from typing import Dict, List, Any, Optional
from collections import defaultdict
from datetime import datetime, timedelta
from sqlalchemy import text
from bot_multidelivery.database import db_manager, SoloRouteDB

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/analytics", tags=["Analytics"])

# 18 bairros oficiais do mapa Cérebro Geográfico (Zona Sul RJ) com centróides reais
ZONA_SUL_CENTROIDS = {
    "Glória": (-22.9210, -43.1760),
    "Catete": (-22.9258, -43.1785),
    "Flamengo": (-22.9335, -43.1765),
    "Laranjeiras": (-22.9345, -43.1890),
    "Cosme Velho": (-22.9410, -43.2000),
    "Botafogo": (-22.9505, -43.1840),
    "Urca": (-22.9510, -43.1650),
    "Leme": (-22.9630, -43.1670),
    "Copacabana": (-22.9710, -43.1850),
    "Humaitá": (-22.9565, -43.1990),
    "Lagoa": (-22.9680, -43.2080),
    "Jardim Botânico": (-22.9660, -43.2240),
    "Gávea": (-22.9770, -43.2320),
    "Ipanema": (-22.9840, -43.2040),
    "Leblon": (-22.9845, -43.2230),
    "Vidigal": (-22.9930, -43.2360),
    "Rocinha": (-22.9885, -43.2480),
    "São Conrado": (-22.9995, -43.2640),
}


def _strip_accents(value: str) -> str:
    return "".join(
        ch for ch in unicodedata.normalize("NFD", value or "")
        if unicodedata.category(ch) != "Mn"
    ).lower().strip()


_CANONICAL_BAIRROS = {_strip_accents(name): name for name in ZONA_SUL_CENTROIDS}


def _match_canonical_bairro(text_value: Optional[str]) -> Optional[str]:
    norm = _strip_accents(text_value or "")
    if not norm:
        return None
    if norm in _CANONICAL_BAIRROS:
        return _CANONICAL_BAIRROS[norm]
    # Busca nome de bairro dentro do endereço (prioriza nomes mais longos primeiro)
    for key in sorted(_CANONICAL_BAIRROS.keys(), key=len, reverse=True):
        if key in norm:
            return _CANONICAL_BAIRROS[key]
    return None


def get_neighborhood_from_coords(
    lat: float,
    lng: float,
    address: Optional[str] = None,
    explicit_bairro: Optional[str] = None,
) -> str:
    """
    Identifica o bairro exato com prioridade:
    1) Campo bairro explícito (normalizado para os 18 bairros oficiais)
    2) Nome do bairro presente no endereço
    3) Centróide mais próximo entre os 18 bairros da Zona Sul RJ (raio máx ~3.5 km)
    """
    if explicit_bairro:
        matched = _match_canonical_bairro(explicit_bairro)
        if matched:
            return matched
        clean = explicit_bairro.strip()
        if clean:
            return clean

    if address:
        matched = _match_canonical_bairro(address)
        if matched:
            return matched

    # Distância euclidiana aproximada em km para o centróide mais próximo
    best_name = "Outros"
    best_dist_km = 999.0
    for name, (clat, clng) in ZONA_SUL_CENTROIDS.items():
        dlat = (lat - clat) * 111.0
        dlng = (lng - clng) * 111.0 * math.cos(math.radians(clat))
        dist = math.hypot(dlat, dlng)
        if dist < best_dist_km:
            best_dist_km = dist
            best_name = name

    return best_name if best_dist_km <= 3.5 else "Outros"


def _parse_dt(val) -> Optional[datetime]:
    """Converte string ISO ou datetime para datetime naive."""
    if isinstance(val, datetime):
        return val
    if isinstance(val, str) and val:
        try:
            return datetime.fromisoformat(val.replace("Z", "+00:00")).replace(tzinfo=None)
        except Exception:
            return None
    return None


def _solo_stop_package_outcomes(st: Dict[str, Any]) -> List[tuple]:
    """
    Retorna lista de (status, failure_reason) para cada pacote individual de uma parada.
    1 código de rastreio = 1 pacote; caso não haja lista de códigos, usa packages_count.
    """
    stop_status = st.get("status") or "pending"
    stop_reason = st.get("failure_reason") or None
    tracking_codes = st.get("tracking_codes") or []
    pkg_statuses = st.get("package_statuses") or {}

    if isinstance(tracking_codes, list) and len(tracking_codes) > 0:
        outcomes = []
        for code in tracking_codes:
            entry = pkg_statuses.get(code) if isinstance(pkg_statuses, dict) else None
            if isinstance(entry, dict):
                p_st = entry.get("status") or stop_status
                p_reason = entry.get("failure_reason") or stop_reason
            elif isinstance(entry, str):
                p_st = entry or stop_status
                p_reason = stop_reason
            else:
                p_st = stop_status
                p_reason = stop_reason
            outcomes.append((p_st, p_reason))
        return outcomes

    count = max(1, int(st.get("packages_count") or 1))
    return [(stop_status, stop_reason)] * count


def _fetch_solo_deliveries_since(days: int) -> List[Dict[str, Any]]:
    """
    Extrai entregas/insucessos individuais (por pacote) das Rotas Rápidas (solo_routes)
    no período, para integrar nativamente ao Cérebro Geográfico e Heatmap.
    """
    if not db_manager.is_connected:
        return []
    cutoff = datetime.now() - timedelta(days=days)
    items: List[Dict[str, Any]] = []
    try:
        with db_manager.get_session() as session:
            rows = (
                session.query(SoloRouteDB)
                .filter(SoloRouteDB.created_at >= cutoff)
                .all()
            )
            for r in rows:
                vehicle_tag = "Bike" if r.vehicle == "bike" else "Carro"
                deliverer_label = f"Rota Rápida ({vehicle_tag})"
                for idx, s in enumerate(r.stops or []):
                    lat = s.get("lat")
                    lng = s.get("lng")
                    if lat is None or lng is None:
                        continue
                    stop_key = f"solo:{r.id}:{idx}"
                    for p_st, p_reason in _solo_stop_package_outcomes(s):
                        if p_st not in ("delivered", "failed", "returned"):
                            continue
                        norm_st = "failed" if p_st == "returned" else p_st
                        items.append(
                            {
                                "lat": float(lat),
                                "lng": float(lng),
                                "status": norm_st,
                                "address": s.get("address") or "",
                                "bairro": (s.get("bairro") or "").strip(),
                                "deliverer_name": deliverer_label,
                                "failure_reason": p_reason,
                                "created_at": r.created_at,
                                "stop_key": stop_key,
                            }
                        )
    except Exception as e:
        logger.warning(f"⚠️ Erro ao ler solo_routes para analytics: {e}")
    return items


@router.get("/neighborhood-stats")
async def get_neighborhood_stats(days: int = 7):
    """
    Retorna estatísticas simples por bairro para o dashboard
    Formato esperado pelo frontend: { neighborhoods: [{ name, total_deliveries, success_rate }] }
    """
    try:
        if not db_manager.is_connected:
            raise HTTPException(status_code=503, detail="Banco de dados indisponível")

        start_date = (datetime.now() - timedelta(days=days)).strftime('%Y-%m-%d')

        query = text("""
            SELECT 
                p.lat AS delivery_lat,
                p.lng AS delivery_lng,
                p.status AS status
            FROM packages p
            WHERE p.lat IS NOT NULL 
              AND p.lng IS NOT NULL
              AND DATE(COALESCE(p.delivered_at, p.created_at)) >= :start_date
        """)

        with db_manager.get_session() as session:
            deliveries = session.execute(query, {"start_date": start_date}).fetchall()

        neighborhood_data = defaultdict(lambda: {"total": 0, "success": 0})

        for delivery in deliveries:
            lat, lng, status = delivery
            neighborhood = get_neighborhood_from_coords(lat, lng)
            neighborhood_data[neighborhood]["total"] += 1
            if status == "delivered":
                neighborhood_data[neighborhood]["success"] += 1

        # Integrar entregas concluídas das Rotas Rápidas (Solo)
        for item in _fetch_solo_deliveries_since(days):
            neighborhood = get_neighborhood_from_coords(
                item["lat"], item["lng"], address=item.get("address"), explicit_bairro=item.get("bairro")
            )
            neighborhood_data[neighborhood]["total"] += 1
            if item["status"] == "delivered":
                neighborhood_data[neighborhood]["success"] += 1

        neighborhoods = []
        for name, data in neighborhood_data.items():
            total = data["total"]
            success_rate = (data["success"] / total * 100) if total > 0 else 0
            neighborhoods.append({
                "name": name,
                "total_deliveries": total,
                "success_rate": round(success_rate, 1)
            })

        neighborhoods.sort(key=lambda x: x["total_deliveries"], reverse=True)

        return {"neighborhoods": neighborhoods, "period_days": days}

    except Exception as e:
        logger.error(f"❌ Erro ao gerar analytics de neighborhoods: {e}")
        raise HTTPException(status_code=500, detail=f"Erro ao processar analytics: {str(e)}")


@router.get("/heatmap")
async def get_heatmap_data(days: int = 7):
    """
    🎨 Retorna dados para renderizar mapa de calor inteligente
    
    Returns:
    - neighborhood_stats: Volume e performance por bairro
    - failure_heatmap: Coordenadas de insucessos (manchas vermelhas)
    - top_performers: Melhores entregadores por região
    """
    try:
        if not db_manager.is_connected:
            raise HTTPException(status_code=503, detail="Banco de dados indisponível")
        
        # Período de análise (mesma janela usada na aba Análises)
        cutoff = datetime.now() - timedelta(days=days)
        
        # ==== 2. AGRUPAR POR BAIRRO, COORDENADA E RUA ====
        neighborhood_data = defaultdict(lambda: {
            'total': 0,
            'success': 0,
            'failures': 0,
            'deliverers': defaultdict(int),
            'failure_reasons': defaultdict(int),
            'avg_time': [],
            'coords': []
        })

        coord_buckets: Dict[str, Dict] = {}
        street_buckets: Dict[str, Dict] = {}
        stop_keys: set = set()

        def _extract_street_label(addr: str) -> str:
            if not addr:
                return ""
            head = addr.split(",")[0].split(" - ")[0].strip()
            head = re.sub(r"\s+\d+.*$", "", head).strip()
            return head

        def _accumulate_point(lat_val: float, lng_val: float, status_val: str, deliverer_val: Optional[str], reason_val: Optional[str], addr_val: str, explicit_bairro: Optional[str] = None, stop_key: Optional[str] = None):
            if not lat_val or not lng_val or abs(float(lat_val)) < 0.01 or abs(float(lng_val)) < 0.01:
                return
            lat_f, lng_f = float(lat_val), float(lng_val)
            if stop_key:
                stop_keys.add(stop_key)
            else:
                stop_keys.add(f"coord:{round(lat_f, 5)},{round(lng_f, 5)}")
            neighborhood = get_neighborhood_from_coords(
                lat_f, lng_f, address=addr_val, explicit_bairro=explicit_bairro
            )
            neighborhood_data[neighborhood]['total'] += 1
            neighborhood_data[neighborhood]['coords'].append([lat_f, lng_f])

            is_delivered = (status_val == 'delivered')
            is_failed = (status_val == 'failed')
            clean_reason = (reason_val or 'Não especificado').strip() if is_failed else None

            if is_delivered:
                neighborhood_data[neighborhood]['success'] += 1
            elif is_failed:
                neighborhood_data[neighborhood]['failures'] += 1
                neighborhood_data[neighborhood]['failure_reasons'][clean_reason] += 1

            if deliverer_val:
                neighborhood_data[neighborhood]['deliverers'][deliverer_val] += 1

            # Agrupamento espacial (~11m) para bolhas de calor no Leaflet
            ckey = f"{round(lat_f, 4)},{round(lng_f, 4)}"
            if ckey not in coord_buckets:
                coord_buckets[ckey] = {
                    'lat': lat_f,
                    'lng': lng_f,
                    'address': addr_val or f"{lat_f:.5f}, {lng_f:.5f}",
                    'neighborhood': neighborhood,
                    'total': 0,
                    'delivered': 0,
                    'failed': 0,
                    'reasons': defaultdict(int),
                }
            b = coord_buckets[ckey]
            b['total'] += 1
            if is_delivered:
                b['delivered'] += 1
            elif is_failed:
                b['failed'] += 1
                b['reasons'][clean_reason] += 1

            st_label = _extract_street_label(addr_val)
            if st_label:
                st_key = _strip_accents(st_label)
                if st_key not in street_buckets:
                    street_buckets[st_key] = {
                        'street': st_label,
                        'neighborhood': neighborhood,
                        'total': 0,
                        'delivered': 0,
                        'failed': 0,
                        'lat': lat_f,
                        'lng': lng_f,
                    }
                sb = street_buckets[st_key]
                sb['total'] += 1
                if is_delivered:
                    sb['delivered'] += 1
                elif is_failed:
                    sb['failed'] += 1

        # 1. Sessões de Romaneio (mesma fonte da aba Análises)
        from bot_multidelivery.session import session_manager
        for s in session_manager.list_sessions(finalized_only=False):
            ref_dt = _parse_dt(s.finalized_at) or _parse_dt(s.created_at)
            if ref_dt is None or ref_dt.replace(tzinfo=None) < cutoff:
                continue
            for route in (s.routes or []):
                deliverer_label = getattr(route, "assigned_to_name", None) or "Romaneio"
                for pt in (route.optimized_order or []):
                    st = getattr(pt, "status", "pending") or "pending"
                    if st not in ("delivered", "failed", "returned"):
                        continue
                    norm_st = "failed" if st == "returned" else st
                    lat = getattr(pt, "lat", None)
                    lng = getattr(pt, "lng", None)
                    if not lat or not lng:
                        continue
                    addr = getattr(pt, "address", "") or ""
                    addr_norm = _strip_accents(addr)
                    s_key = (
                        f"sess:{s.session_id}:{addr_norm}"
                        if addr_norm
                        else f"sess:{s.session_id}:{round(float(lat), 5)},{round(float(lng), 5)}"
                    )
                    _accumulate_point(
                        lat,
                        lng,
                        norm_st,
                        deliverer_label,
                        getattr(pt, "failure_reason", None),
                        addr,
                        explicit_bairro=getattr(pt, "bairro", None),
                        stop_key=s_key,
                    )

        # 2. Entregas concluídas das Rotas Rápidas (Solo)
        for item in _fetch_solo_deliveries_since(days):
            _accumulate_point(
                item["lat"],
                item["lng"],
                item["status"],
                item.get("deliverer_name"),
                item.get("failure_reason"),
                item.get("address") or "",
                explicit_bairro=item.get("bairro"),
                stop_key=item.get("stop_key"),
            )
        
        # ==== 3. CALCULAR ESTATÍSTICAS POR BAIRRO ====
        neighborhood_stats = []
        
        for neighborhood, data in neighborhood_data.items():
            total = data['total']
            success_rate = (data['success'] / total * 100) if total > 0 else 0
            
            # Melhor entregador (top performer)
            top_deliverer = max(data['deliverers'].items(), key=lambda x: x[1])[0] if data['deliverers'] else "N/A"
            top_deliverer_count = data['deliverers'][top_deliverer] if data['deliverers'] else 0
            
            # Motivo de falha mais comum
            top_failure_reason = max(data['failure_reasons'].items(), key=lambda x: x[1])[0] if data['failure_reasons'] else "N/A"
            
            # Centro do bairro (média das coordenadas)
            center_lat = sum(c[0] for c in data['coords']) / len(data['coords'])
            center_lng = sum(c[1] for c in data['coords']) / len(data['coords'])
            
            neighborhood_stats.append({
                'name': neighborhood,
                'volume': total,
                'success_rate': round(success_rate, 1),
                'failures': data['failures'],
                'top_deliverer': top_deliverer,
                'top_deliverer_deliveries': top_deliverer_count,
                'top_failure_reason': top_failure_reason,
                'center': [center_lat, center_lng],
                'color_intensity': min(total / 50, 1.0)  # Normalizar para cor (max 50 entregas = 100%)
            })
        
        concentration_points = []
        failure_points = []
        for b in coord_buckets.values():
            total_b = b['total']
            rate_b = round((b['delivered'] / total_b) * 100, 1) if total_b > 0 else 0.0
            top_reason = max(b['reasons'].items(), key=lambda x: x[1])[0] if b['reasons'] else None
            concentration_points.append({
                'lat': b['lat'],
                'lng': b['lng'],
                'address': b['address'],
                'neighborhood': b['neighborhood'],
                'total': total_b,
                'delivered': b['delivered'],
                'failed': b['failed'],
                'success_rate': rate_b,
                'top_reason': top_reason,
            })
            if b['failed'] > 0:
                failure_points.append({
                    'lat': b['lat'],
                    'lng': b['lng'],
                    'address': b['address'],
                    'neighborhood': b['neighborhood'],
                    'count': b['failed'],
                    'total': total_b,
                    'reason': top_reason or 'Insucesso',
                })

        concentration_points.sort(key=lambda x: x['total'], reverse=True)
        failure_points.sort(key=lambda x: x['count'], reverse=True)
        hot_streets = sorted(street_buckets.values(), key=lambda x: x['total'], reverse=True)[:15]

        total_delivered = sum(b['delivered'] for b in coord_buckets.values())
        total_failed = sum(b['failed'] for b in coord_buckets.values())
        resolved_total = total_delivered + total_failed
        success_rate = round((total_delivered / resolved_total) * 100, 1) if resolved_total > 0 else 0.0

        return {
            'neighborhood_stats': sorted(neighborhood_stats, key=lambda x: x['volume'], reverse=True),
            'concentration_points': concentration_points[:400],
            'failure_heatmap': failure_points[:200],
            'hot_streets': hot_streets,
            'problem_addresses': failure_points[:12],
            'period_days': days,
            'total_deliveries': resolved_total,
            'total_packages': resolved_total,
            'total_stops': len(stop_keys),
            'total_delivered': total_delivered,
            'total_failed': total_failed,
            'success_rate': success_rate,
            'unique_locations': len(coord_buckets),
            'generated_at': datetime.now().isoformat()
        }
        
    except Exception as e:
        logger.error(f"❌ Erro ao gerar analytics de heatmap: {e}")
        raise HTTPException(status_code=500, detail=f"Erro ao processar analytics: {str(e)}")


@router.get("/neighborhood/{name}")
async def get_neighborhood_detail(name: str, days: int = 7):
    """
    🔍 Detalhes de um bairro específico (para modal ao clicar)
    """
    try:
        if not db_manager.is_connected:
            raise HTTPException(status_code=503, detail="Banco de dados indisponível")
        
        start_date = (datetime.now() - timedelta(days=days)).strftime('%Y-%m-%d')
        
        # Buscar todas entregas (filtro por bairro será feito em memória por agora)
        query = text("""
            SELECT 
                p.lat AS delivery_lat,
                p.lng AS delivery_lng,
                p.status AS status,
                d.name AS deliverer_name,
                p.delivered_at AS delivered_at,
                p.notes AS failure_reason,
                p.created_at AS created_at
            FROM packages p
            LEFT JOIN deliverers d ON p.assigned_to_telegram_id = d.telegram_id
            WHERE p.lat IS NOT NULL 
              AND p.lng IS NOT NULL
              AND DATE(COALESCE(p.delivered_at, p.created_at)) >= :start_date
        """)
        
        with db_manager.get_session() as session:
            deliveries = session.execute(query, {"start_date": start_date}).fetchall()
        
        # Filtrar por bairro (packages + solo_routes)
        target_norm = _strip_accents(name)
        neighborhood_deliveries = [
            d for d in deliveries 
            if _strip_accents(get_neighborhood_from_coords(d[0], d[1])) == target_norm
        ]

        for item in _fetch_solo_deliveries_since(days):
            nb = get_neighborhood_from_coords(
                item["lat"], item["lng"], address=item.get("address"), explicit_bairro=item.get("bairro")
            )
            if _strip_accents(nb) == target_norm:
                neighborhood_deliveries.append((
                    item["lat"],
                    item["lng"],
                    item["status"],
                    item["deliverer_name"],
                    item["created_at"],
                    item["failure_reason"],
                    item["created_at"],
                ))
        
        if not neighborhood_deliveries:
            raise HTTPException(status_code=404, detail=f"Nenhuma entrega encontrada para {name}")
        
        # Calcular estatísticas detalhadas
        total = len(neighborhood_deliveries)
        success = sum(1 for d in neighborhood_deliveries if d[2] == 'delivered')
        
        deliverer_stats = defaultdict(lambda: {'total': 0, 'success': 0})
        failure_reasons = defaultdict(int)
        
        for d in neighborhood_deliveries:
            deliverer = d[3]
            if deliverer:
                deliverer_stats[deliverer]['total'] += 1
                if d[2] == 'delivered':
                    deliverer_stats[deliverer]['success'] += 1
            
            if d[2] != 'delivered':
                failure_reasons[d[5] or 'Não especificado'] += 1
        
        # Top performers
        top_deliverers = sorted(
            [
                {
                    'name': name,
                    'total_deliveries': stats['total'],
                    'success_rate': round(stats['success'] / stats['total'] * 100, 1)
                }
                for name, stats in deliverer_stats.items()
            ],
            key=lambda x: x['success_rate'],
            reverse=True
        )[:5]
        
        return {
            'neighborhood': name,
            'total_deliveries': total,
            'success_rate': round(success / total * 100, 1),
            'total_failures': total - success,
            'top_deliverers': top_deliverers,
            'failure_breakdown': [
                {'reason': reason, 'count': count}
                for reason, count in sorted(failure_reasons.items(), key=lambda x: x[1], reverse=True)
            ],
            'period_days': days
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erro ao buscar detalhes do bairro {name}: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/operations")
async def get_operations_analytics(period: str = Query(default="30d")):
    """
    📊 Análise Completa de Operação (Despachaí):
    Consolida métricas financeiras (recebido, custo, lucro, R$/entrega, R$/hora),
    operacionais (rotas, pacotes, taxa de sucesso, km rodados, tempo real, pacotes/hora),
    comparativo Rápida vs Romaneio, série diária, motivos de falha e top bairros.
    """
    from bot_multidelivery.session import session_manager
    from bot_multidelivery.services.solo_route_service import list_solo_routes

    now = datetime.now()
    if period == "today":
        cutoff = now.replace(hour=0, minute=0, second=0, microsecond=0)
    elif period == "7d":
        cutoff = now - timedelta(days=7)
    elif period == "30d":
        cutoff = now - timedelta(days=30)
    else:
        cutoff = None  # 'all'

    def _in_period(dt):
        if cutoff is None:
            return True
        if dt is None:
            return False
        return dt.replace(tzinfo=None) >= cutoff

    import re as _re

    APP_KEYWORDS = [
        ("Shopee", ["shopee", "shope", "spx"]),
        ("Mercado Livre", ["mercado livre", "mercadolivre", "meli", "ml flex", "envios flex", "ml "]),
        ("iFood", ["ifood", "i-food"]),
        ("Loggi", ["loggi"]),
        ("Lalamove", ["lalamove", "lala"]),
        ("Amazon", ["amazon", "amz"]),
        ("Rappi", ["rappi"]),
        ("Uber Flash", ["uber"]),
        ("99 Entrega", ["99"]),
        ("Magalu", ["magalu", "magazine"]),
        ("Shein", ["shein"]),
        ("Jadlog", ["jadlog"]),
        ("Total Express", ["total express", "totalexpress"]),
        ("Correios", ["correios", "sedex", "pac "]),
    ]

    def _detect_app_name(raw_name: str) -> str:
        text_raw = (raw_name or "").strip()
        if not text_raw:
            return "Outros / Sem app"
        norm = _strip_accents(text_raw)
        for canonical, kws in APP_KEYWORDS:
            if any(kw in norm for kw in kws):
                return canonical
        # Ignora nomes automáticos padrão (ex: "Rota Bike — 07/12 09:24", "Segunda Manhã", "Sessão xxxx")
        if _re.match(r"^(rota\s+(bike|carro|rapida)|sessao|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b", norm):
            return "Outros / Sem app"
        # Limpa prefixos "Rota " / "Romaneio " e datas para agrupar nomes customizados
        cleaned = _re.sub(r"^(rota|romaneio)\s*[:\-]?\s*", "", text_raw, flags=_re.IGNORECASE)
        cleaned = _re.sub(r"\b\d{1,2}[/\-]\d{1,2}([/\-]\d{2,4})?\b", "", cleaned)
        cleaned = _re.sub(r"\b\d{1,2}:\d{2}\b", "", cleaned)
        cleaned = _re.sub(r"\s*[\-—|]+\s*$", "", cleaned).strip()
        return cleaned[:32] if cleaned else "Outros / Sem app"

    # Acumuladores globais
    by_app = defaultdict(lambda: {
        "routes": 0,
        "delivered": 0,
        "failed": 0,
        "revenue": 0.0,
        "cost": 0.0,
    })
    revenue_total = 0.0
    cost_total = 0.0
    routes_with_finance = 0

    total_routes = 0
    completed_routes = 0
    total_packages = 0
    total_stops = 0
    delivered_total = 0
    failed_total = 0
    pending_total = 0
    total_km = 0.0
    total_actual_min = 0.0
    routes_with_time = 0

    by_source = {
        "rapida": {"routes": 0, "stops": 0, "packages": 0, "delivered": 0, "failed": 0, "revenue": 0.0, "cost": 0.0, "km": 0.0},
        "roteirizador": {"routes": 0, "stops": 0, "packages": 0, "delivered": 0, "failed": 0, "revenue": 0.0, "cost": 0.0, "km": 0.0},
    }

    daily = defaultdict(lambda: {
        "delivered": 0,
        "failed": 0,
        "routes": 0,
        "revenue": 0.0,
        "cost": 0.0,
        "km": 0.0,
    })
    failure_reasons = defaultdict(int)
    neighborhoods = defaultdict(lambda: {"total": 0, "delivered": 0, "failed": 0})

    # 1. Sessões de Romaneio (Roteirizador Automático / Manual)
    for s in session_manager.list_sessions(finalized_only=False):
        ref_dt = _parse_dt(s.finalized_at) or _parse_dt(s.created_at)
        if not _in_period(ref_dt):
            continue

        day_key = (ref_dt or now).strftime("%Y-%m-%d")
        s_delivered = 0
        s_failed = 0
        s_pending = 0
        s_km = 0.0
        s_stop_keys: set = set()

        for route in (s.routes or []):
            s_km += float(getattr(route, "distance_km", 0.0) or 0.0)
            for pt in (route.optimized_order or []):
                st = getattr(pt, "status", "pending") or "pending"
                if st == "delivered":
                    s_delivered += 1
                elif st in ("failed", "returned"):
                    s_failed += 1
                    failure_reasons[getattr(pt, "failure_reason", None) or "Não especificado"] += 1
                else:
                    s_pending += 1

                addr_norm = _strip_accents(getattr(pt, "address", "") or "")
                if addr_norm:
                    s_stop_keys.add(addr_norm)
                elif getattr(pt, "lat", None) and getattr(pt, "lng", None):
                    s_stop_keys.add(f"{round(float(pt.lat), 5)},{round(float(pt.lng), 5)}")

                if getattr(pt, "lat", None) and getattr(pt, "lng", None):
                    nb = get_neighborhood_from_coords(
                        pt.lat, pt.lng, address=getattr(pt, "address", ""), explicit_bairro=getattr(pt, "bairro", "")
                    )
                    neighborhoods[nb]["total"] += 1
                    if st == "delivered":
                        neighborhoods[nb]["delivered"] += 1
                    elif st in ("failed", "returned"):
                        neighborhoods[nb]["failed"] += 1

        s_total = s_delivered + s_failed + s_pending
        if s_total == 0:
            s_total = s.total_packages or 0
            s_pending = s_total
        s_stops = len(s_stop_keys) if s_stop_keys else s_total

        rev = float(getattr(s, "route_value", 0.0) or 0.0)
        cst = float(getattr(s, "cost_value", 0.0) or 0.0)
        if rev > 0 or cst > 0:
            routes_with_finance += 1

        total_routes += 1
        if s.is_finalized:
            completed_routes += 1
        total_packages += s_total
        total_stops += s_stops
        delivered_total += s_delivered
        failed_total += s_failed
        pending_total += s_pending
        revenue_total += rev
        cost_total += cst
        total_km += s_km

        # Tempo real da sessão (se criada e finalizada no mesmo dia)
        c_dt = _parse_dt(s.created_at)
        f_dt = _parse_dt(s.finalized_at)
        if c_dt and f_dt and f_dt > c_dt:
            diff_min = (f_dt - c_dt).total_seconds() / 60.0
            if 1.0 <= diff_min <= 960.0:
                total_actual_min += diff_min
                routes_with_time += 1

        by_source["roteirizador"]["routes"] += 1
        by_source["roteirizador"]["stops"] += s_stops
        by_source["roteirizador"]["packages"] += s_total
        by_source["roteirizador"]["delivered"] += s_delivered
        by_source["roteirizador"]["failed"] += s_failed
        by_source["roteirizador"]["revenue"] += rev
        by_source["roteirizador"]["cost"] += cst
        by_source["roteirizador"]["km"] += s_km

        app_label = _detect_app_name(s.session_name or "")
        by_app[app_label]["routes"] += 1
        by_app[app_label]["delivered"] += s_delivered
        by_app[app_label]["failed"] += s_failed
        by_app[app_label]["revenue"] += rev
        by_app[app_label]["cost"] += cst

        daily[day_key]["routes"] += 1
        daily[day_key]["delivered"] += s_delivered
        daily[day_key]["failed"] += s_failed
        daily[day_key]["revenue"] += rev
        daily[day_key]["cost"] += cst
        daily[day_key]["km"] += s_km

    # 2. Rotas Rápidas (Modo Solo)
    for r in list_solo_routes(limit=500):
        ref_dt = _parse_dt(r.get("completed_at")) or _parse_dt(r.get("created_at"))
        if not _in_period(ref_dt):
            continue

        day_key = (ref_dt or now).strftime("%Y-%m-%d")
        stops = r.get("stops") or []
        r_delivered = 0
        r_failed = 0
        r_pending = 0
        r_total_pkgs = 0
        r_stops = len(stops)

        for st in stops:
            outcomes = _solo_stop_package_outcomes(st)
            pkgs = len(outcomes)
            r_total_pkgs += pkgs
            has_nb = bool(st.get("lat") and st.get("lng"))
            nb = (
                get_neighborhood_from_coords(
                    st["lat"], st["lng"], address=st.get("address", ""), explicit_bairro=st.get("bairro", "")
                )
                if has_nb
                else None
            )
            for p_st, p_reason in outcomes:
                if p_st == "delivered":
                    r_delivered += 1
                    if nb:
                        neighborhoods[nb]["total"] += 1
                        neighborhoods[nb]["delivered"] += 1
                elif p_st in ("failed", "returned"):
                    r_failed += 1
                    failure_reasons[p_reason or "Não especificado"] += 1
                    if nb:
                        neighborhoods[nb]["total"] += 1
                        neighborhoods[nb]["failed"] += 1
                else:
                    r_pending += 1
                    if nb:
                        neighborhoods[nb]["total"] += 1

        rev = float(r.get("revenue_value") or 0.0)
        cst = float(r.get("cost_value") or 0.0)
        km = float(r.get("total_distance_km") or 0.0)
        if rev > 0 or cst > 0:
            routes_with_finance += 1

        total_routes += 1
        if r.get("status") == "completed":
            completed_routes += 1
        total_packages += r_total_pkgs
        total_stops += r_stops
        delivered_total += r_delivered
        failed_total += r_failed
        pending_total += r_pending
        revenue_total += rev
        cost_total += cst
        total_km += km

        act_min = r.get("actual_duration_min")
        if act_min is not None and float(act_min) > 0:
            total_actual_min += float(act_min)
            routes_with_time += 1

        by_source["rapida"]["routes"] += 1
        by_source["rapida"]["stops"] += r_stops
        by_source["rapida"]["packages"] += r_total_pkgs
        by_source["rapida"]["delivered"] += r_delivered
        by_source["rapida"]["failed"] += r_failed
        by_source["rapida"]["revenue"] += rev
        by_source["rapida"]["cost"] += cst
        by_source["rapida"]["km"] += km

        app_label = _detect_app_name(r.get("name") or "")
        by_app[app_label]["routes"] += 1
        by_app[app_label]["delivered"] += r_delivered
        by_app[app_label]["failed"] += r_failed
        by_app[app_label]["revenue"] += rev
        by_app[app_label]["cost"] += cst

        daily[day_key]["routes"] += 1
        daily[day_key]["delivered"] += r_delivered
        daily[day_key]["failed"] += r_failed
        daily[day_key]["revenue"] += rev
        daily[day_key]["cost"] += cst
        daily[day_key]["km"] += km

    profit_total = round(revenue_total - cost_total, 2)
    margin_pct = round((profit_total / revenue_total) * 100, 1) if revenue_total > 0 else 0.0
    resolved_total = delivered_total + failed_total
    success_rate = round((delivered_total / resolved_total) * 100, 1) if resolved_total > 0 else 0.0
    hours_worked = total_actual_min / 60.0 if total_actual_min > 0 else 0.0

    daily_series = []
    for day_key in sorted(daily.keys()):
        d = daily[day_key]
        try:
            label = datetime.strptime(day_key, "%Y-%m-%d").strftime("%d/%m")
        except Exception:
            label = day_key
        daily_series.append({
            "date": day_key,
            "label": label,
            "routes": d["routes"],
            "delivered": d["delivered"],
            "failed": d["failed"],
            "revenue": round(d["revenue"], 2),
            "cost": round(d["cost"], 2),
            "profit": round(d["revenue"] - d["cost"], 2),
            "km": round(d["km"], 1),
        })

    top_failures = [
        {"reason": k, "count": v}
        for k, v in sorted(failure_reasons.items(), key=lambda x: x[1], reverse=True)[:6]
    ]

    top_neighborhoods = []
    for nb_name, stats in sorted(neighborhoods.items(), key=lambda x: x[1]["total"], reverse=True)[:6]:
        res_nb = stats["delivered"] + stats["failed"]
        top_neighborhoods.append({
            "name": nb_name,
            "total": stats["total"],
            "delivered": stats["delivered"],
            "failed": stats["failed"],
            "success_rate": round((stats["delivered"] / res_nb) * 100, 1) if res_nb > 0 else 0.0,
        })

    app_ranking = []
    for app_name, st_app in by_app.items():
        rev_a = round(st_app["revenue"], 2)
        cst_a = round(st_app["cost"], 2)
        prof_a = round(rev_a - cst_a, 2)
        rts_a = st_app["routes"]
        del_a = st_app["delivered"]
        app_ranking.append({
            "app": app_name,
            "routes": rts_a,
            "delivered": del_a,
            "failed": st_app["failed"],
            "revenue": rev_a,
            "cost": cst_a,
            "profit": prof_a,
            "avg_per_route": round(rev_a / rts_a, 2) if rts_a > 0 else 0.0,
            "avg_per_delivery": round(rev_a / del_a, 2) if del_a > 0 else 0.0,
        })
    app_ranking.sort(key=lambda x: (x["revenue"], x["profit"], x["delivered"]), reverse=True)

    return {
        "period": period,
        "app_ranking": app_ranking,
        "financial": {
            "revenue": round(revenue_total, 2),
            "cost": round(cost_total, 2),
            "profit": profit_total,
            "margin_pct": margin_pct,
            "revenue_per_delivery": round(revenue_total / delivered_total, 2) if delivered_total > 0 else 0.0,
            "profit_per_delivery": round(profit_total / delivered_total, 2) if delivered_total > 0 else 0.0,
            "profit_per_hour": round(profit_total / hours_worked, 2) if hours_worked > 0 else 0.0,
            "routes_with_finance": routes_with_finance,
        },
        "operations": {
            "total_routes": total_routes,
            "completed_routes": completed_routes,
            "total_stops": total_stops,
            "total_packages": total_packages,
            "delivered": delivered_total,
            "failed": failed_total,
            "pending": pending_total,
            "success_rate": success_rate,
            "total_km": round(total_km, 1),
            "avg_km_per_route": round(total_km / total_routes, 1) if total_routes > 0 else 0.0,
            "total_actual_min": round(total_actual_min, 1),
            "avg_actual_min": round(total_actual_min / routes_with_time, 1) if routes_with_time > 0 else 0.0,
            "packages_per_hour": round(delivered_total / hours_worked, 1) if hours_worked > 0 else 0.0,
        },
        "by_source": {
            k: {
                **v,
                "revenue": round(v["revenue"], 2),
                "cost": round(v["cost"], 2),
                "profit": round(v["revenue"] - v["cost"], 2),
                "km": round(v["km"], 1),
                "success_rate": round((v["delivered"] / (v["delivered"] + v["failed"])) * 100, 1) if (v["delivered"] + v["failed"]) > 0 else 0.0,
            }
            for k, v in by_source.items()
        },
        "daily_series": daily_series,
        "failure_reasons": top_failures,
        "top_neighborhoods": top_neighborhoods,
    }
