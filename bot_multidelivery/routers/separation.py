"""
Router para Aba Separação - Bipagem de Pacotes com Integração de Rotas
"""
import logging
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel
from bot_multidelivery.session import session_manager
from bot_multidelivery.persistence import data_store
from bot_multidelivery.services.barcode_separator import barcode_separator
from bot_multidelivery.services.solo_route_service import get_active_solo_route

# Rastreamento em memória de códigos já bipados em Rotas Rápidas Shopee (route_id -> set(codes))
_SOLO_SCANNED_CODES = {}


def _get_separable_solo_route():
    """
    Retorna a Rota Rápida ativa APENAS se ela possuir códigos de rastreio Shopee
    (tracking_codes). Rotas rápidas manuais/digitadas sem rastreio NÃO entram na separação.
    """
    solo = get_active_solo_route()
    if not solo:
        return None, {}
    code_map = {}
    for stop in (solo.get("stops") or []):
        for code in (stop.get("tracking_codes") or []):
            clean = str(code or "").strip().upper()
            if clean:
                code_map[clean] = stop
    if not code_map:
        return None, {}
    return solo, code_map

# Logger DEVE ser definido antes do try-except
logger = logging.getLogger(__name__)

# Import opcional para pyzbar (requer libzbar nativo)
try:
    from pyzbar.pyzbar import decode as decode_barcode
    BARCODE_SCANNER_AVAILABLE = True
except ImportError:
    logger.warning("⚠️ pyzbar não disponível - scanner de código de barras desabilitado")
    BARCODE_SCANNER_AVAILABLE = False
    decode_barcode = None

from PIL import Image
import io

router = APIRouter(prefix="/separation", tags=["Separation"])


@router.post("/start")
async def start_separation_session():
    """
    Inicia uma sessão de separação global.
    Retorna dados da sessão atual ativa.
    """
    try:
        # Usar sessão ativa atual de romaneio
        active_session = session_manager.get_active_session()
        has_active_romaneio = bool(
            active_session
            and active_session.routes
            and not all(route.status == "completed" for route in active_session.routes)
        )

        # Se não houver sessão de romaneio ativa, verifica se há Rota Rápida Shopee (com rastreio)
        if not has_active_romaneio:
            solo, code_map = _get_separable_solo_route()
            if solo and code_map:
                scanned_set = _SOLO_SCANNED_CODES.setdefault(solo["id"], set())
                total_codes = len(code_map)
                scanned_count = len(scanned_set)
                progress = int((scanned_count / total_codes) * 100) if total_codes > 0 else 0
                return {
                    "success": True,
                    "session": {
                        "id": f"solo:{solo['id']}",
                        "source": "rapida_shopee",
                        "route_name": solo.get("name") or "Rota Rápida Shopee",
                        "total_packages": total_codes,
                        "scanned_packages": scanned_count,
                        "progress": progress,
                        "completed": progress >= 100,
                    },
                }

        if not active_session:
            # Retornar estado vazio se não há sessão nem Rota Rápida Shopee
            return {
                "success": True,
                "session": {
                    "id": None,
                    "total_packages": 0,
                    "scanned_packages": 0,
                    "progress": 0
                }
            }

        if active_session.routes and all(
            route.status == "completed" for route in active_session.routes
        ):
            barcode_separator.clear()
            return {
                "success": True,
                "session": {
                    "id": active_session.session_id,
                    "total_packages": 0,
                    "scanned_packages": 0,
                    "progress": 0,
                    "completed": True,
                },
            }
        
        # Inicializa/atualiza modo separação preservando bipes da mesma sessão
        # Nunca limpa automaticamente ao atingir 100% para permitir rebipagem contínua
        # (ex.: 1ª passada por cor, 2ª passada ordenando cada cor por sequência de entrega).
        barcode_separator.start_separation_mode(active_session, preserve_scanned=True)
        total_points = len(barcode_separator.assignments)
        scanned_points = len(barcode_separator.scanned)
        progress = int((scanned_points / total_points) * 100) if total_points > 0 else 0
        completed = total_points > 0 and progress >= 100

        return {
            "success": True,
            "session": {
                "id": active_session.session_id,
                "total_packages": total_points,
                "scanned_packages": scanned_points,
                "progress": progress,
                "completed": completed,
            }
        }
    except Exception as e:
        logger.error(f"❌ Erro ao iniciar separação: {str(e)}")
        return {
            "success": False,
            "session": None,
            "error": str(e)
        }


@router.post("/reset")
async def reset_separation_scans(route_id: str = Query(None)):
    """
    Zera somente a contagem de pacotes bipados (global ou de uma cor/subrota),
    mantendo o mapeamento ativo para nova rodada de bipagem (ex.: ordenar por entrega).
    """
    try:
        active_session = session_manager.get_active_session()
        has_active_romaneio = bool(
            active_session
            and active_session.routes
            and not all(str(getattr(r.status, "value", r.status)) == "completed" for r in active_session.routes)
        )

        if has_active_romaneio:
            if (not barcode_separator.active) or (barcode_separator.session_id != active_session.session_id):
                barcode_separator.start_separation_mode(active_session, preserve_scanned=False)
            else:
                barcode_separator.reset_scans(route_id=route_id)

            total_points = len(barcode_separator.assignments)
            scanned_points = len(barcode_separator.scanned)
            progress = int((scanned_points / total_points) * 100) if total_points > 0 else 0
            return {
                "success": True,
                "session": {
                    "id": active_session.session_id,
                    "total_packages": total_points,
                    "scanned_packages": scanned_points,
                    "progress": progress,
                    "completed": False,
                },
                "message": "Contagem zerada! Pronto para nova rodada de bipagem.",
            }

        solo, code_map = _get_separable_solo_route()
        if solo and code_map:
            _SOLO_SCANNED_CODES[solo["id"]] = set()
            return {
                "success": True,
                "session": {
                    "id": f"solo:{solo['id']}",
                    "source": "rapida_shopee",
                    "route_name": solo.get("name") or "Rota Rápida Shopee",
                    "total_packages": len(code_map),
                    "scanned_packages": 0,
                    "progress": 0,
                    "completed": False,
                },
                "message": "Contagem zerada! Pronto para nova rodada de bipagem.",
            }

        return {
            "success": True,
            "session": {
                "id": None,
                "total_packages": 0,
                "scanned_packages": 0,
                "progress": 0,
                "completed": False,
            },
            "message": "Nenhuma carga ativa para zerar.",
        }
    except Exception as e:
        logger.error(f"❌ Erro ao zerar contagem de separação: {e}")
        raise HTTPException(status_code=500, detail="Não foi possível zerar a contagem")


@router.post("/skip")
async def skip_separation_session():
    """Encerra somente a etapa auxiliar de separação física."""
    try:
        active_session = session_manager.get_active_session()
        barcode_separator.clear()
        solo, _ = _get_separable_solo_route()
        if solo:
            _SOLO_SCANNED_CODES.pop(solo["id"], None)
        return {
            "success": True,
            "skipped": True,
            "session_id": active_session.session_id if active_session else None,
            "message": "Separação pulada. O sistema está pronto para uma nova separação.",
        }
    except Exception as e:
        logger.error(f"❌ Erro ao pular separação: {e}")
        raise HTTPException(status_code=500, detail="Não foi possível reiniciar a separação")


class ScanRequest(BaseModel):
    barcode: str


@router.post("/scan")
async def scan_barcode(request: ScanRequest):
    """
    Processa um código de barras bipado.
    Endpoint simplificado que usa a sessão ativa.
    """
    barcode = request.barcode.strip() if request.barcode else ""
    
    try:
        if not barcode:
            raise HTTPException(status_code=400, detail="Código de barras não informado")

        code_upper = barcode.strip().upper()
        active_session = session_manager.get_active_session()
        has_active_romaneio = bool(active_session and active_session.routes)

        # 1. Tenta localizar na sessão de Romaneio (se houver ativa)
        if has_active_romaneio:
            if (not barcode_separator.active) or (barcode_separator.session_id != active_session.session_id):
                barcode_separator.start_separation_mode(active_session)

            assignment = barcode_separator.assignments.get(code_upper)
            if assignment:
                already_scanned = assignment.package_id in barcode_separator.scanned
                barcode_separator.scanned.add(assignment.package_id)

                total_points = len(barcode_separator.assignments)
                scanned_points = len(barcode_separator.scanned)
                progress = int((scanned_points / total_points) * 100) if total_points > 0 else 0
                completed = total_points > 0 and progress >= 100
                r_scanned, r_total = barcode_separator.get_route_progress(assignment.route_id)

                return {
                    "status": "found",
                    "message": "🔁 Rebipe — pacote conferido!" if already_scanned else "✅ Pacote encontrado!",
                    "already_scanned": already_scanned,
                    "package_id": assignment.package_id,
                    "route_id": assignment.route_id,
                    "route_number": getattr(assignment, "route_number", 1),
                    "route_color": assignment.color,
                    "route_name": assignment.color_name,
                    "deliverer": assignment.deliverer_name,
                    "sequence": assignment.position,
                    "total_in_route": assignment.total_in_route,
                    "packages_in_stop": getattr(assignment, "packages_in_stop", 1),
                    "address": assignment.address,
                    "progress": {
                        "scanned": scanned_points,
                        "total": total_points,
                        "percentage": progress
                    },
                    "route_progress": {
                        "scanned": r_scanned,
                        "total": r_total,
                    },
                    "completed": completed
                }

        # 2. Tenta localizar na Rota Rápida Shopee (APENAS se tiver tracking_codes)
        solo, code_map = _get_separable_solo_route()
        if solo and code_map:
            stop = code_map.get(code_upper)
            if stop:
                scanned_set = _SOLO_SCANNED_CODES.setdefault(solo["id"], set())
                already_scanned = code_upper in scanned_set
                scanned_set.add(code_upper)
                total_codes = len(code_map)
                scanned_count = len(scanned_set)
                progress = int((scanned_count / total_codes) * 100) if total_codes > 0 else 0
                completed = total_codes > 0 and progress >= 100
                total_stops = len(solo.get("stops") or [])

                return {
                    "status": "found",
                    "message": f"🔁 Rebipe — Parada #{stop.get('index')}!" if already_scanned else f"✅ Parada #{stop.get('index')} encontrada!",
                    "already_scanned": already_scanned,
                    "package_id": code_upper,
                    "route_number": 1,
                    "route_color": "#10B981",
                    "route_name": f"PARADA #{stop.get('index')} • ROTA RÁPIDA",
                    "deliverer": solo.get("name") or "Rota Rápida Shopee",
                    "sequence": stop.get("index", 1),
                    "total_in_route": total_stops,
                    "packages_in_stop": stop.get("packages_count", 1),
                    "address": stop.get("address", ""),
                    "progress": {
                        "scanned": scanned_count,
                        "total": total_codes,
                        "percentage": progress,
                    },
                    "completed": completed,
                }

        if not has_active_romaneio and not solo:
            raise HTTPException(status_code=404, detail="Nenhuma sessão ativa ou Rota Rápida Shopee com código de rastreio")

        # Não encontrado
        logger.warning(f"⚠️ Código {barcode} não encontrado")
        return {
            "status": "not_found",
            "message": f"❌ Pacote '{barcode}' não encontrado nas rotas",
            "barcode": barcode
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erro ao processar scan: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/barcode-lookup")
async def lookup_barcode(
    session_id: str = Query(...),
    barcode: str = Query(...),
    image_base64: str = Query(None)
):
    """
    Quando um pacote é bipado:
    1. Procura o código de barras nos romaneios importados
    2. Identifica em qual rota ele está
    3. Retorna: "Este pacote é da ROTA AZUL PARADA 2"
    """
    try:
        session = session_manager.get_session(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Sessão não encontrada")
        
        if not session.routes:
            raise HTTPException(status_code=400, detail="Nenhuma rota iniciada")
        
        # Procurar o pacote em todas as rotas
        for route in session.routes:
            for sequence_idx, point in enumerate(route.optimized_order):
                # Comparar código de barras (pode estar no address ou ter sido parseado)
                if barcode.lower() in str(point.address).lower() or barcode == point.id:
                    
                    response = {
                        "status": "found",
                        "message": f"✅ Pacote encontrado",
                        "details": {
                            "route_color": route.color,
                            "deliverer": route.assigned_to_name or "Não atribuído",
                            "sequence": sequence_idx + 1,
                            "total_sequence": route.total_packages,
                            "address": point.address,
                            "lat": point.lat,
                            "lng": point.lng
                        },
                        "formatted_message": f"🎯 Rota {route.color} | Parada {sequence_idx + 1} de {route.total_packages}\n📍 {point.address}"
                    }
                    
                    logger.info(f"✅ Código encontrado: {barcode} → {route.color} Parada {sequence_idx + 1}")
                    return response
        
        # Não encontrado
        logger.warning(f"⚠️ Código {barcode} não encontrado nas rotas")
        return {
            "status": "not_found",
            "message": "❌ Pacote não encontrado nas rotas importadas",
            "barcode": barcode
        }
    
    except Exception as e:
        logger.error(f"❌ Erro ao procurar código: {str(e)}")
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/barcode-image")
async def lookup_barcode_from_image(
    session_id: str = Query(...),
    image_base64: str = Query(...)
):
    """
    Decodifica código de barras de uma imagem
    """
    if not BARCODE_SCANNER_AVAILABLE:
        raise HTTPException(
            status_code=503, 
            detail="Scanner de código de barras não disponível (libzbar ausente)"
        )
    
    try:
        # Decodificar base64 → imagem
        import base64
        image_data = base64.b64decode(image_base64)
        image = Image.open(io.BytesIO(image_data))
        
        # Ler código de barras
        barcodes = decode_barcode(image)
        
        if not barcodes:
            return {
                "status": "no_barcode",
                "message": "Nenhum código de barras detectado na imagem"
            }
        
        barcode_str = barcodes[0].data.decode('utf-8')
        
        # Procurar como acima
        return await lookup_barcode(session_id=session_id, barcode=barcode_str)
    
    except Exception as e:
        logger.error(f"❌ Erro ao decodificar imagem: {str(e)}")
        raise HTTPException(status_code=400, detail=f"Erro ao processar imagem: {str(e)}")


@router.get("/progress/{session_id}")
async def get_separation_progress(session_id: str):
    """
    Retorna progresso geral de separação
    """
    try:
        session = session_manager.get_session(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Sessão não encontrada")
        
        total_points = sum(len(r.optimized_order) for r in session.routes)
        total_separated = sum(len(r.delivered_packages) for r in session.routes)
        
        return {
            "session_id": session_id,
            "total_packages": total_points,
            "separated": total_separated,
            "pending": total_points - total_separated,
            "percentage": (total_separated / total_points * 100) if total_points > 0 else 0,
            "routes_status": [
                {
                    "route_id": r.id,
                    "color": r.color,
                    "deliverer": r.assigned_to_name,
                    "total": r.total_packages,
                    "separated": r.delivered_count,
                    "pending": r.pending_count,
                    "completion": f"{r.completion_rate:.1f}%"
                }
                for r in session.routes
            ]
        }
    
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
