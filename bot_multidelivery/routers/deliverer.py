"""
Router para Entregadores - Rota do Dia e Confirmação de Entregas
"""
import asyncio
import logging
import os
from fastapi import APIRouter, Cookie, HTTPException, Query, Body
from bot_multidelivery.routers.auth import SESSION_COOKIE_NAME, parse_session
import uuid
import time
import base64
import hashlib
import hmac
import json
from datetime import datetime
from urllib.parse import quote
from io import BytesIO
from fastapi.responses import StreamingResponse
from bot_multidelivery.session import session_manager, RouteStatus
from bot_multidelivery.persistence import data_store
from bot_multidelivery.services.osrm_service import osrm_client

# Para broadcast de atualizações em tempo real
from bot_multidelivery.routers.map_realtime import broadcast_delivery_update
router = APIRouter(prefix="/deliverer", tags=["Deliverer"])
logger = logging.getLogger(__name__)

# Tokens públicos temporários para abrir a rota do entregador em página minimalista
# Estrutura: { token: { "route_id": <id>, "expires_at": <epoch_seconds> } }
PUBLIC_LINK_TTL = 172800


def _public_token(route_id: str, expires_at: int) -> str:
    payload = f"{route_id}.{expires_at}"
    secret = os.getenv("PUBLIC_ROUTE_SECRET") or os.getenv("API_SECRET_KEY") or "botentregador-public-route"
    signature = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()[:32]
    return base64.urlsafe_b64encode(f"{payload}.{signature}".encode()).decode().rstrip("=")


def _decode_public_token(token: str):
    try:
        raw = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)).decode()
        route_id, expires_at, signature = raw.rsplit(".", 2)
        expected = _public_token(route_id, int(expires_at))
        if not hmac.compare_digest(token, expected) or int(time.time()) > int(expires_at):
            return None
        return route_id
    except (ValueError, TypeError, UnicodeDecodeError):
        return None


async def check_all_routes_completed(session):
    """
    Verifica se todas as rotas foram finalizadas (100% de conclusão).
    Se sim, notifica o administrador via Web Push (PWA).
    """
    all_completed = all(
        route.completion_rate >= 100.0 
        for route in session.routes
    )
    
    if all_completed:
        logger.info(f"🎉 TODAS as rotas foram finalizadas na sessão {session.session_id}")
        try:
            from bot_multidelivery.services.push_service import notify_all_routes_completed_push
            sent = await notify_all_routes_completed_push(
                session_name=session.session_name or session.session_id[:8],
                total_packages=session.total_packages,
                total_routes=len(session.routes),
            )
            logger.info(f"🔔 Web Push de finalização enviado ao admin ({sent} dispositivo(s))")
        except Exception as e:
            logger.error(f"❌ Erro ao enviar Web Push de finalização: {e}")


def _build_stops_from_route(user_route):
    """Agrupa pacotes por endereço/coordenadas em paradas únicas (ordem preservada)."""
    stops = []
    stop_index_by_key = {}

    for point in user_route.optimized_order:
        if not hasattr(point, 'lat') or not hasattr(point, 'lng'):
            continue
        if point.lat is None or point.lng is None:
            continue

        key = (round(point.lat, 4), round(point.lng, 4), (point.address or "").strip().lower())
        if key not in stop_index_by_key:
            stop_index_by_key[key] = len(stops)
            stops.append({
                "id": len(stops) + 1,
                "address": point.address,
                "lat": point.lat,
                "lng": point.lng,
                    "packages": [],
                    "package_details": []
                })

        pkg_id = getattr(point, "package_id", None) or getattr(point, "id", None)
        if not pkg_id:
            pkg_id = f"pkg_{len(stops[stop_index_by_key[key]]['packages']) + 1}"
        stops[stop_index_by_key[key]]["packages"].append(pkg_id)
        stops[stop_index_by_key[key]]["package_details"].append({
            "id": pkg_id,
            "address": point.address,
            "bairro": getattr(point, "bairro", ""),
            "cep": getattr(point, "cep", ""),
            "status": getattr(point, "status", "pending"),
            "notes": getattr(point, "notes", "") or getattr(point, "status_detail", ""),
            "priority": getattr(point, "priority", "normal"),
        })

    return stops

@router.get("/route")
async def get_deliverer_route(
    user_id: int = Query(default=0),
    cookie: str = Cookie(default=None, alias=SESSION_COOKIE_NAME),
):
    """
    Retorna a rota do entregador para o dia
    Apenas sua rota, com mapa, sequência e próxima parada
    """
    try:
        sess = parse_session(cookie)
        if sess and sess["role"] == "deliverer":
            user_id = sess["user_id"]
        if not user_id:
            raise HTTPException(status_code=400, detail="Entregador não identificado")

        # 1. Verificar se entregador existe
        deliverer = data_store.get_deliverer(user_id)
        if not deliverer:
            raise HTTPException(status_code=404, detail="Entregador não encontrado")
        
        # 2. Buscar sessão ativa
        session = session_manager.get_active_session()
        if not session or session.is_finalized:
            return {
                "has_route": False,
                "session_id": None,
                "message": "Nenhuma sessão ativa no momento."
            }
        
        # 3. Procurar rota do entregador (prioriza primeira rota ainda não concluída caso tenha múltiplas subrotas)
        user_routes = [r for r in session.routes if r.assigned_to_telegram_id == user_id]
        user_route = next((r for r in user_routes if r.status != RouteStatus.COMPLETED and r.pending_count > 0), None)
        if not user_route and user_routes:
            user_route = user_routes[0]
        
        if not user_route:
            # Retornar objeto neutro em vez de erro para permitir que o frontend carregue
            return {
                "has_route": False, 
                "session_id": session.session_id,
                "message": "Sua rota será definida em breve."
            }

        # 4. Agrupar pacotes por parada
        stops = _build_stops_from_route(user_route)
        logger.info(f"🔎 Deliverer route debug: route_id={user_route.id} stops_count={len(stops)} base=({session.base_lat},{session.base_lng})")

        # Tentar obter geometria via OSRM para desenhar rota real nas apps
        try:
            # Sequência: base -> paradas (coords em (lat,lng))
            session_base = session.base_lat, session.base_lng
            coords = [session_base] + [(s['lat'], s['lng']) for s in stops]
            geom_result = osrm_client.get_route_geometry(coords)
            route_geometry = geom_result.geometry if geom_result else {}
            geometry_fallback = getattr(geom_result, 'fallback_used', True)
        except Exception:
            route_geometry = {}
            geometry_fallback = True

        return {
            "route_id": user_route.id,
            "color": user_route.color,
            "deliverer_name": user_route.assigned_to_name,
            "status": user_route.status,
            "total_distance_km": user_route.total_distance_km,
            "stops": stops,
            "route_geometry": route_geometry,
            "route_geometry_fallback": geometry_fallback,
            "completed": user_route.delivered_count,
            "total": user_route.total_packages,
            "completion_rate": user_route.completion_rate,
            "has_route": True
        }
    
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erro ao carregar rota: {str(e)}")
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/complete-stop")
async def complete_stop(
    route_id: str = Query(...),
    stop_index: int = Query(...),
    status: str = Query("delivered"),  # delivered, failed, returned
    reason: str = Query(None), # Motivo da falha
    status_detail: str = Query(None), # Observações
    lat: float = Query(None),
    lng: float = Query(None),
    token: str = Query(None),
    failed_packages: list[str] = Body(default=[]) # Lista de IDs de pacotes que falharam especificamente
):
    """
    Marca uma parada com status. Permite baixa parcial (alguns entregues, outros falharam).
    """
    try:
        # Procurar sessão e rota
        session = session_manager.get_active_session()
        if not session:
            raise HTTPException(status_code=400, detail="Sessão não ativa")
        
        route = None
        for r in session.routes:
            if r.id == route_id:
                route = r
                break
        
        if not route:
            raise HTTPException(status_code=404, detail="Rota não encontrada")
        if token and _decode_public_token(token) != str(route_id):
            raise HTTPException(status_code=403, detail="Token da rota inválido")
        if route.status == RouteStatus.COMPLETED:
            raise HTTPException(status_code=409, detail="Rota já concluída")
        
        # Recria paradas para mapear índice de parada -> pacotes
        stops = _build_stops_from_route(route)
        if stop_index >= len(stops):
            raise HTTPException(status_code=400, detail="Índice inválido")

        # Marcar TODOS os pacotes da parada com o status apropriado
        stop_packages = stops[stop_index].get("packages", [])
        for pkg_id in stop_packages:
            if pkg_id:
                if pkg_id in failed_packages:
                    # Se pacote está na lista de falhas, força falha
                    route.mark_as_failed(pkg_id, reason=reason or "Baixa parcial - Insucesso", detail=status_detail)
                else:
                    if status == "delivered":
                        route.mark_as_delivered(pkg_id, detail=status_detail)
                    elif status == "failed":
                        route.mark_as_failed(pkg_id, reason=reason, detail=status_detail)
                    elif status == "returned":
                        route.mark_as_returned(pkg_id, reason=reason, detail=status_detail)

        route_completed = route.pending_count == 0
        if route_completed:
            route.status = RouteStatus.COMPLETED
            route.finished_at = datetime.now()
            logger.info(f"✅ Rota {route_id} concluída automaticamente após a última baixa")
        
        logger.info(f"✅ Parada {stop_index + 1} marcada como {status} ({reason or ''}) na rota {route.color}")
        
        # Salvar sessão
        session_manager.save_session(session)
        
        # 🔴 IMPORTANTE: Broadcast em tempo real para o mapa do admin
        if stop_packages:
            asyncio.create_task(broadcast_delivery_update(
                session_id=session.session_id,
                point_id=stop_packages[0],  # Usar primeiro pacote como referência
                status=status,
                route_id=route_id
            ))
        
        # 🚨 VERIFICAR SE TODAS AS ROTAS FORAM FINALIZADAS
        await check_all_routes_completed(session)
        
        return {
            "status": "success",
            "action": status,
            "completed": route.delivered_count,
            "resolved": route.resolved_count,
            "failed": route.failed_count,
            "pending": route.pending_count,
            "route_completed": route_completed,
            "session_still_active": not session.is_finalized,
            "total": route.total_packages,
            "completion_rate": route.completion_rate
        }
    
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erro ao confirmar parada: {str(e)}")
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/transfer-stop")
async def transfer_stop(
    route_id: str = Query(...),
    stop_index: int = Query(...),
    target_deliverer: str = Query(...)
):
    """
    Transfere uma parada (e seus pacotes) para outro entregador
    """
    try:
        session = session_manager.get_active_session()
        if not session:
            raise HTTPException(status_code=400, detail="Sessão não ativa")
        
        # Encontrar rota de origem
        source_route = None
        for r in session.routes:
            if r.id == route_id:
                source_route = r
                break
        
        if not source_route:
            raise HTTPException(status_code=404, detail="Rota não encontrada")
        
        # Encontrar rota de destino (por nome ou telegram_id)
        target_route = None
        for r in session.routes:
            if (r.assigned_to_name and target_deliverer.lower() in r.assigned_to_name.lower()) or \
               (r.assigned_to_telegram_id and str(r.assigned_to_telegram_id) == target_deliverer):
                target_route = r
                break
        
        if not target_route:
            raise HTTPException(status_code=404, detail=f"Entregador '{target_deliverer}' não encontrado")
        
        # Reconstruir paradas
        stops = _build_stops_from_route(source_route)
        if stop_index >= len(stops):
            raise HTTPException(status_code=400, detail="Índice inválido")
        
        transfer_stop = stops[stop_index]
        
        # Remover pacotes da rota de origem e adicionar na de destino
        packages_to_transfer = []
        for point in source_route.optimized_order[:]:
            point_key = (round(point.lat, 4), round(point.lng, 4), (point.address or "").strip().lower())
            stop_key = (round(transfer_stop['lat'], 4), round(transfer_stop['lng'], 4), transfer_stop['address'].strip().lower())
            
            if point_key == stop_key:
                packages_to_transfer.append(point)
                source_route.optimized_order.remove(point)
        
        # Adicionar na rota de destino
        target_route.optimized_order.extend(packages_to_transfer)
        
        logger.info(f"📦 Transferidos {len(packages_to_transfer)} pacotes de {source_route.color} para {target_route.color}")
        
        # Salvar sessão
        session_manager.save_session(session)
        
        return {
            "status": "success",
            "transferred_packages": len(packages_to_transfer),
            "from_route": source_route.color,
            "to_route": target_route.color,
            "to_deliverer": target_route.assigned_to_name
        }
    
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erro ao transferir parada: {str(e)}")
        raise HTTPException(status_code=400, detail=str(e))


@router.post('/link')
async def create_deliverer_link(route_id: str = Body(...), ttl_seconds: int = Body(3600)):
    """
    Gera um token público temporário que permite abrir a visualização minimalista
    da rota do entregador sem expor controles administrativos.
    Retorna { token, url, expires_at } (url é o caminho relativo que o frontend usa).
    """
    try:
        # Validar rota existe na sessão atual
        session = session_manager.get_active_session()
        if not session:
            raise HTTPException(status_code=400, detail="Sessão não ativa")

        found = None
        for r in session.routes:
            if str(r.id) == str(route_id):
                found = r
                break

        if not found:
            raise HTTPException(status_code=404, detail="Rota não encontrada")

        token = uuid.uuid4().hex
        expires_at = int(time.time()) + int(ttl_seconds)
        token = _public_token(str(route_id), expires_at)
        webapp_url = (os.getenv("WEBAPP_URL") or "http://localhost:8080").rstrip("/")
        url = f"{webapp_url}/public/deliverer/{token}"
        deliverer = data_store.get_deliverer(found.assigned_to_telegram_id) if found.assigned_to_telegram_id else None
        phone = getattr(deliverer, "whatsapp_phone", None) if deliverer else None
        message = (
            f"Olá, {found.assigned_to_name or 'entregador'}!\\n\\n"
            f"Sua rota está pronta ({found.total_packages} pacotes).\\n"
            f"Veja o mapa e baixe o romaneio completo:\\n{url}"
        )
        whatsapp_url = None
        if phone:
            digits = "".join(ch for ch in phone if ch.isdigit())
            if digits:
                whatsapp_url = f"https://wa.me/{digits}?text={quote(message)}"
        return {"token": token, "url": url, "expires_at": expires_at, "whatsapp_url": whatsapp_url, "message": message}

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erro ao gerar link público: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get('/public-route/{token}')
async def get_public_route_json(token: str):
    """
    Retorna DADOS DA ROTA (JSON) para um token público.
    Usado pelo frontend React quando acessado via /public/deliverer/{token}
    """
    try:
        logger.info(f"🔍 Buscando rota pública para token: {token}")
        route_id = _decode_public_token(token)
        if not route_id:
            raise HTTPException(status_code=404, detail="Link inválido ou expirado")

        session = session_manager.get_active_session()
        if not session or session.is_finalized:
            raise HTTPException(status_code=400, detail="Sessão não ativa")

        user_route = None
        for route in session.routes:
            if str(route.id) == str(route_id):
                user_route = route
                break

        if not user_route:
            raise HTTPException(status_code=404, detail="Rota não encontrada")

        stops = _build_stops_from_route(user_route)
        
        try:
            session_base = session.base_lat, session.base_lng
            coords = [session_base] + [(s['lat'], s['lng']) for s in stops]
            geom_result = osrm_client.get_route_geometry(coords)
            route_geometry = geom_result.geometry if geom_result else {}
            geometry_fallback = getattr(geom_result, 'fallback_used', True)
        except Exception:
            route_geometry = {}
            geometry_fallback = True

        return {
            "route_id": user_route.id,
            "color": user_route.color,
            "deliverer_name": user_route.assigned_to_name,
            "status": user_route.status,
            "total_distance_km": user_route.total_distance_km,
            "stops": stops,
            "route_geometry": route_geometry,
            "route_geometry_fallback": geometry_fallback,
            "completed": user_route.delivered_count,
            "total": user_route.total_packages,
            "completion_rate": user_route.completion_rate,
            "has_route": True,
            "is_public_view": True,
            "session_name": session.session_name,
            "date": session.date,
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erro ao resolver token público JSON: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get('/public-route/{token}/excel')
async def download_public_route_excel(token: str):
    """Gera o romaneio completo da rota pública em Excel."""
    data = await get_public_route_json(token)
    try:
        import openpyxl
        from openpyxl.styles import Font, PatternFill
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = "Romaneio"
        sheet.append(["ROMANEIO DE ENTREGA", data.get("session_name", "")])
        sheet.append(["Entregador", data.get("deliverer_name", "")])
        sheet.append(["Data", data.get("date", "")])
        sheet.append([])
        sheet.append(["Ordem", "Pacote", "Endereço", "Bairro", "CEP", "Prioridade", "Status", "Observações", "Latitude", "Longitude"])
        for cell in sheet[5]:
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="1A73E8")
        for index, stop in enumerate(data.get("stops", []), 1):
            packages = stop.get("package_details") or []
            if not isinstance(packages, list):
                packages = [{"id": package} for package in packages]
            for package in packages:
                sheet.append([
                    index, package.get("id", ""), stop.get("address", ""),
                    package.get("bairro", ""), package.get("cep", ""),
                    package.get("priority", "normal"), package.get("status", "pending"),
                    package.get("notes", ""), stop.get("lat", ""), stop.get("lng", "")
                ])
        for column in sheet.columns:
            sheet.column_dimensions[column[0].column_letter].width = min(
                max(len(str(cell.value or "")) for cell in column) + 2, 45
            )
        output = BytesIO()
        workbook.save(output)
        output.seek(0)
        filename = f"romaneio_{data.get('route_id', 'rota')}.xlsx"
        return StreamingResponse(
            output,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'}
        )
    except ImportError as exc:
        raise HTTPException(status_code=503, detail="Exportação Excel indisponível") from exc


@router.get('/public-route/{token}/pdf')
async def download_public_route_pdf(token: str):
    """Gera uma versão simples e legível do romaneio em PDF."""
    data = await get_public_route_json(token)
    try:
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle
        from reportlab.lib import colors
        output = BytesIO()
        document = SimpleDocTemplate(output, pagesize=A4, rightMargin=28, leftMargin=28)
        styles = getSampleStyleSheet()
        rows = [["Ordem", "Endereço", "Pacotes", "Status"]]
        for index, stop in enumerate(data.get("stops", []), 1):
            packages = stop.get("packages") or []
            rows.append([str(index), stop.get("address", ""), str(len(packages)), " / ".join(
                str(package.get("status", "pending")) for package in packages
            )])
        table = Table(rows, colWidths=[40, 300, 55, 75], repeatRows=1)
        table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1a73e8")),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("GRID", (0, 0), (-1, -1), 0.3, colors.grey),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ]))
        document.build([
            Paragraph("ROMANEIO DE ENTREGA", styles["Title"]),
            Paragraph(f"Entregador: {data.get('deliverer_name', '')}", styles["Normal"]),
            Paragraph(f"Data: {data.get('date', '')}", styles["Normal"]),
            Spacer(1, 12), table
        ])
        output.seek(0)
        return StreamingResponse(
            output, media_type="application/pdf",
            headers={"Content-Disposition": f'attachment; filename="romaneio_{data.get("route_id", "rota")}.pdf"'}
        )
    except ImportError as exc:
        raise HTTPException(status_code=503, detail="Exportação PDF indisponível") from exc


@router.get('/config')
async def get_deliverer_config():
    """Retorna configurações públicas úteis para a UI do entregador (ex: GEOAPIFY key).
    Esta rota é segura para expor a chave de tiles para o cliente (somente leitura).
    """
    try:
        return {
            "geoapify_key": os.getenv('GEOAPIFY_API_KEY', '') or ''
        }
    except Exception:
        return {"geoapify_key": ''}
