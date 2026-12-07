# -*- coding: utf-8 -*-
"""
🧠 Analytics Router: Geração de Insights Geográficos
Transforma dados brutos de entregas em inteligência de negócio
"""
import logging
import math
import unicodedata
from fastapi import APIRouter, HTTPException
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


def _fetch_solo_deliveries_since(days: int) -> List[Dict[str, Any]]:
    """
    Extrai entregas/insucessos das Rotas Rápidas (solo_routes) no período,
    para integrar nativamente ao Cérebro Geográfico e Heatmap.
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
                for s in (r.stops or []):
                    st = s.get("status")
                    if st not in ("delivered", "failed"):
                        continue
                    lat = s.get("lat")
                    lng = s.get("lng")
                    if lat is None or lng is None:
                        continue
                    items.append(
                        {
                            "lat": float(lat),
                            "lng": float(lng),
                            "status": st,
                            "address": s.get("address") or "",
                            "bairro": (s.get("bairro") or "").strip(),
                            "deliverer_name": deliverer_label,
                            "failure_reason": s.get("failure_reason") or None,
                            "created_at": r.created_at,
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
        
        # Período de análise
        start_date = (datetime.now() - timedelta(days=days)).strftime('%Y-%m-%d')
        
        # ==== 1. BUSCAR TODAS AS ENTREGAS DO PERÍODO ====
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
        
        # ==== 2. AGRUPAR POR BAIRRO ====
        neighborhood_data = defaultdict(lambda: {
            'total': 0,
            'success': 0,
            'failures': 0,
            'deliverers': defaultdict(int),
            'failure_reasons': defaultdict(int),
            'avg_time': [],
            'coords': []
        })
        
        failure_points = []  # Para heatmap de problemas
        
        for delivery in deliveries:
            lat, lng, status, deliverer_name, delivered_at, failure_reason, created_at = delivery
            
            # Identificar bairro
            neighborhood = get_neighborhood_from_coords(lat, lng)
            
            # Acumular métricas
            neighborhood_data[neighborhood]['total'] += 1
            neighborhood_data[neighborhood]['coords'].append([lat, lng])
            
            if status == 'delivered':
                neighborhood_data[neighborhood]['success'] += 1
            else:
                neighborhood_data[neighborhood]['failures'] += 1
                failure_points.append({
                    'lat': lat,
                    'lng': lng,
                    'intensity': 0.8,
                    'reason': failure_reason or 'Não especificado'
                })
                neighborhood_data[neighborhood]['failure_reasons'][failure_reason or 'Não especificado'] += 1
            
            # Rastrear entregadores
            if deliverer_name:
                neighborhood_data[neighborhood]['deliverers'][deliverer_name] += 1

        # Integrar entregas concluídas das Rotas Rápidas (Solo) no Cérebro Geográfico / Heatmap
        for item in _fetch_solo_deliveries_since(days):
            lat, lng = item["lat"], item["lng"]
            neighborhood = get_neighborhood_from_coords(
                lat, lng, address=item.get("address"), explicit_bairro=item.get("bairro")
            )
            neighborhood_data[neighborhood]['total'] += 1
            neighborhood_data[neighborhood]['coords'].append([lat, lng])
            if item["status"] == "delivered":
                neighborhood_data[neighborhood]['success'] += 1
            else:
                neighborhood_data[neighborhood]['failures'] += 1
                reason = item["failure_reason"] or 'Não especificado'
                failure_points.append({
                    'lat': lat,
                    'lng': lng,
                    'intensity': 0.8,
                    'reason': reason,
                })
                neighborhood_data[neighborhood]['failure_reasons'][reason] += 1
            if item["deliverer_name"]:
                neighborhood_data[neighborhood]['deliverers'][item["deliverer_name"]] += 1
        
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
        
        return {
            'neighborhood_stats': sorted(neighborhood_stats, key=lambda x: x['volume'], reverse=True),
            'failure_heatmap': failure_points[:200],  # Limitar para performance
            'period_days': days,
            'total_deliveries': sum(d['volume'] for d in neighborhood_stats),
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
