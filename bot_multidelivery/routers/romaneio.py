"""
Router para Importação de Romaneios (PDF, CSV, Shopee, etc.)
Suporta múltiplas importações na mesma sessão
"""
import logging
import io
import os
import tempfile
from fastapi import APIRouter, UploadFile, File, HTTPException, Query, Form
from pydantic import BaseModel
from typing import List, Optional
from bot_multidelivery.parsers.pdf_parser import extract_addresses_from_pdf
from bot_multidelivery.parsers.csv_parser import parse_csv_addresses
from bot_multidelivery.parsers.shopee_parser import parse_shopee_excel
from bot_multidelivery.parsers.md_romaneio_parser import parse_md_romaneio_excel
from bot_multidelivery.session import session_manager, Romaneio, DailySession
from bot_multidelivery.persistence import data_store
from bot_multidelivery.models import DeliveryPoint
from bot_multidelivery.utils.address_normalizer import detect_suspicious_pins
from datetime import datetime
import uuid
import re

router = APIRouter(prefix="/romaneio", tags=["Import"])
logger = logging.getLogger(__name__)

@router.post("/import")
async def import_romaneio(
    file: UploadFile = File(None),
    route_value: float = Query(None),
    manual_addresses: str = Form(None),
    session_id: Optional[str] = Form(None),
    new_session: bool = Form(False),
):
    """
    Importa romaneio E/OU adiciona endereços manualmente
    Pode ser chamado múltiplas vezes para a mesma sessão
    """
    if not file and not manual_addresses:
        raise HTTPException(status_code=400, detail="Arquivo ou endereços obrigatórios")
    
    addresses = []
    session_id = None
    session = None
    
    try:
        # ===== IMPORTAR DE ARQUIVO =====
        if file:
            filename = file.filename.lower()
            content = await file.read()
            
            if filename.endswith('.pdf'):
                try:
                    # Shopee "PDF" function actually expects bytes and handles temp file creation
                    addresses = parse_shopee_pdf(content)
                    logger.info(f"✅ Shopee PDF: {len(addresses)} endereços")
                except Exception as e:
                    logger.warning(f"Falha no parser Shopee (Tentativa PDF): {e}")
                    # Fallback para PDF real
                    addresses = extract_addresses_from_pdf(io.BytesIO(content))
                    logger.info(f"✅ PDF genérico: {len(addresses)} endereços")
            
            elif filename.endswith('.csv'):
                addresses = parse_csv_addresses(io.BytesIO(content))
                logger.info(f"✅ CSV: {len(addresses)} endereços")
            
            elif filename.endswith('.xlsx') or filename.endswith('.xls'):
                import openpyxl
                from io import BytesIO
                buffer = BytesIO(content)
                try:
                    wb = openpyxl.load_workbook(buffer)
                    try:
                        ws = wb.active
                        headers = [str(ws.cell(1, col).value or '').strip().lower() for col in range(1, ws.max_column + 1)]
                    finally:
                        wb.close()
                    buffer.seek(0)
                    if any('spx tn' in h or 'destination address' in h for h in headers):
                        addresses = parse_shopee_excel(buffer)
                        logger.info(f"✅ Excel Shopee: {len(addresses)} endereços")
                    elif any('endereço completo' in h or 'endereco completo' in h for h in headers):
                        addresses = parse_md_romaneio_excel(buffer)
                        logger.info(f"✅ Excel Nova Transportadora: {len(addresses)} endereços")
                    else:
                        raise HTTPException(status_code=400, detail="Modelo de Excel não reconhecido. Envie Shopee ou Transportadora.")
                except Exception as e:
                    logger.error(f"Erro no parser Excel: {e}")
                    raise HTTPException(status_code=400, detail=f"Erro ao processar Excel: {str(e)}")

            else:
                raise HTTPException(
                    status_code=400, 
                    detail="Formato não suportado. Use PDF, CSV ou Excel."
                )
        
        # ===== ADICIONAR ENDEREÇOS MANUALMENTE =====
        if manual_addresses:
            # Aceita múltiplos formatos colados:
            # - Uma linha por endereço ("Rua X, 100")
            # - Duas colunas por linha ("Bairro<TAB>Endereço" ou "Endereço<TAB>Bairro")
            #   Algumas planilhas (novo cliente) têm a coluna 'Endereço' como primeira coluna
            manual_list = []

            def is_probably_address(s: str) -> bool:
                if not s:
                    return False
                low = s.lower()
                # números normalmente indicam endereço (número da rua / apt)
                if any(ch.isdigit() for ch in s):
                    return True
                # palavras comuns em endereços
                address_tokens = ['rua', 'r.', 'avenida', 'av.', 'av', 'travessa', 'alameda', 'praça', 'praca', 'rod', 'rodovia', 'estrada', 'apto', 'apt', 'bloco']
                if any(t in low for t in address_tokens):
                    return True
                return False

            for raw in manual_addresses.split('\n'):
                line = raw.strip()
                if not line:
                    continue

                bairro = ''
                address_part = ''
                lat = None
                lon = None
                pkg_id = None

                # Tenta detectar separador de colunas (tab, ponto-e-vírgula, pipe)
                if '\t' in line:
                    parts = [p.strip() for p in line.split('\t') if p.strip()]
                elif ';' in line and line.count(';') <= 4:
                    parts = [p.strip() for p in line.split(';') if p.strip()]
                elif '|' in line:
                    parts = [p.strip() for p in line.split('|') if p.strip()]
                else:
                    parts = None

                # Se detectamos cabeçalho como "endereco"/"endereço"/"bairro", pular
                if parts and len(parts) >= 2:
                    header_tokens = [p.lower() for p in parts[:2]]
                    if any('endereco' in h or 'endereço' in h or 'end' in h or 'bairro' in h for h in header_tokens):
                        # cabeçalho detectado -> pular linha
                        # (ex: "Endereço\tBairro\tNF")
                        continue

                if parts and len(parts) >= 2:
                    # Heurística: detecta qual coluna é endereço
                    first, second = parts[0], ' '.join(parts[1:])
                    # Detecta modelo com NF,Bairro,Endereço,Latitude,Longitude
                    if len(parts) >= 5:
                        # tente extrair lat/lon das últimas duas colunas
                        try:
                            maybe_lat = float(parts[-2].replace(',', '.'))
                            maybe_lon = float(parts[-1].replace(',', '.'))
                            # Considera como lat/lon válidos
                            lat = maybe_lat
                            lon = maybe_lon
                            # Monta endereco a partir das colunas do meio
                            # Ex: [NF, Bairro, Endereço Completo, Latitude, Longitude]
                            # Endereço pode ocupar mais de uma coluna, então juntamos da 3ª até a penúltima
                            if len(parts) >= 5:
                                # NF na primeira coluna
                                pkg_id = parts[0]
                                bairro = parts[1]
                                address_part = ' '.join(parts[2:-2]).strip()
                        except Exception:
                            pass
                    if is_probably_address(first) and not is_probably_address(second):
                        address_part = first
                        # tenta pegar bairro na segunda coluna se for curto
                        bairro = parts[1] if len(parts) >= 2 else ''
                    elif is_probably_address(second) and not is_probably_address(first):
                        address_part = second
                        bairro = parts[0]
                    else:
                        # Ambíguo: assume primeira coluna é endereço (novo cliente pode usar esse formato)
                        # Se a primeira coluna for curta (ex: apenas bairro), tenta inverter
                        if len(first) > len(second):
                            address_part = first
                            bairro = second
                        else:
                            address_part = second
                            bairro = first
                else:
                    # Fallback: usa a linha inteira como endereço
                    address_part = line

                # Normalizar: preferimos um dict para que o fluxo posterior
                # consiga usar o campo 'bairro' ao geocodificar
                entry = {'bairro': bairro or '', 'address': address_part}
                if lat is not None and lon is not None:
                    entry['lat'] = lat
                    entry['lon'] = lon
                if pkg_id:
                    entry['id'] = pkg_id
                manual_list.append(entry)

            addresses.extend(manual_list)
            logger.info(f"✅ {len(manual_list)} endereços manuais adicionados")
        
        if not addresses:
            raise HTTPException(
                status_code=400,
                detail="Nenhum endereço encontrado"
            )
        
        # ===== CRIAR OU PEGAR SESSÃO =====
        # Usa APENAS sessão explicitamente informada (para "+ Adicionar Romaneio") ou a sessão
        # atualmente em foco (get_current_session). Nunca faz fallback para sessões antigas
        # fora de foco/canceladas (evita misturar romaneio cancelado com novo romaneio).
        from bot_multidelivery.session import session_manager
        target_session = None
        if not new_session:
            if session_id:
                cand = session_manager.get_session(session_id)
                if cand and not cand.is_finalized:
                    target_session = cand
            else:
                cand = session_manager.get_current_session()
                if cand and not cand.is_finalized:
                    target_session = cand

        if target_session is not None:
            session = target_session
            session_id = session.session_id
            logger.info(f"📝 Continuando sessão em foco: {session_id}")
        else:
            # Criar nova sessão limpa - TRUNCAR session_name para máximo 50 caracteres
            filename = file.filename if file else "Manual"
            session_name = f"Romaneio: {filename}"
            if len(session_name) > 50:
                session_name = session_name[:47] + "..."
            
            session = DailySession(
                session_name=session_name,
                date=datetime.now().strftime("%Y-%m-%d"),
                route_value=route_value or 0.0
            )
            session_id = session.session_id
            logger.info(f"🆕 Nova sessão limpa criada: {session_id}")
        
        # ===== CONVERTER ENDEREÇOS EM PONTOS DE ENTREGA =====
        delivery_points = []
        rom_id = str(uuid.uuid4())[:8]
        
        for idx, addr in enumerate(addresses):
            # Normalização de dados (suporta Dict ou String)
            addr_text = addr
            pkg_id = f"{session_id}_pkg_{idx}"
            prio = "normal"
            
            # Variáveis para coordenadas
            addr_lat = 0.0
            addr_lng = 0.0
            addr_bairro = ""
            addr_cep = ""
            
            if isinstance(addr, dict):
                addr_text = addr.get('address', '')
                # Tenta pegar ID do pacote se existir
                if 'id' in addr:
                    pkg_id = str(addr['id'])
                if 'priority' in addr:
                    prio = addr['priority']
                # Usa coordenadas do Excel quando disponíveis
                if addr.get('lat') and addr.get('lon'):
                    try:
                        addr_lat = float(addr['lat'])
                        addr_lng = float(addr['lon'])
                    except (ValueError, TypeError):
                        pass
                # Pega bairro para geocoding
                if addr.get('bairro'):
                    addr_bairro = addr['bairro']
                # Pega CEP do arquivo
                if addr.get('cep'):
                    addr_cep = addr['cep']
            
            if not addr_text:
                continue

            # Heurística: tentar extrair um código de rastreio da linha (ex: GRDN1044014160)
            # Se encontrarmos algo que pareça um tracking (letras+digitos, >=8 caracteres),
            # usamos isso como package_id para permitir bipagem direta.
            if not pkg_id or str(pkg_id).startswith(f"{session_id}_pkg_"):
                try:
                    txt = addr_text.upper()
                    # padrão: prefixos comuns (GRD, GRDN, AWB...) seguido de dígitos/letras
                    m = re.search(r"\b(GRD[A-Z0-9-]{4,}|GRDN[0-9A-Z-]{4,}|AWB[0-9A-Z-]{4,}|[A-Z0-9]{8,20})\b", txt)
                    if m:
                        candidate = m.group(0).replace('-', '').strip()
                        # requer pelo menos uma letra e um dígito para reduzir falsos positivos
                        if re.search(r"[A-Z]", candidate) and re.search(r"\d", candidate) and len(candidate) >= 8:
                            pkg_id = candidate
                except Exception:
                    pass

            # Se tivermos bairro separado (do input colado), anexa ao texto
            # para melhorar a chance de geocoding correto sem alterar DeliveryPoint.
            if addr_bairro:
                # Evita duplicar caso o bairro já esteja no texto
                if addr_bairro.strip().lower() not in addr_text.strip().lower():
                    addr_text = f"{addr_text}, {addr_bairro}"

            # Adaptação para o Dataclass DeliveryPoint
            # Usa coordenadas do Excel se disponíveis, senão será geocodificado depois
            try:
                point = DeliveryPoint(
                    address=addr_text,
                    lat=addr_lat,
                    lng=addr_lng,
                    romaneio_id=rom_id,
                    package_id=pkg_id,
                    priority=prio,
                    bairro=addr_bairro,
                    cep=addr_cep
                )
            except TypeError:
                # Fallback para definição antiga se houver mismatch de campos
                point = DeliveryPoint(
                    address=addr_text,
                    lat=0.0,
                    lng=0.0,
                    package_id=pkg_id, # Assume que package_id existe
                    # romaneio_id pode estar faltando em versões antigas
                )
                # Monkey patch se necessário
                if not hasattr(point, 'romaneio_id'):
                    point.romaneio_id = rom_id
                # Garantir bairro no fallback
                if not hasattr(point, 'bairro'):
                    point.bairro = addr_bairro
                if not hasattr(point, 'cep'):
                    point.cep = addr_cep

            delivery_points.append(point)
        
        # ===== DETECTAR PINOS SUSPEITOS (OUTLIERS DE GEOCODIFICAÇÃO) =====
        suspicious_pins = detect_suspicious_pins(delivery_points)
        if suspicious_pins:
            logger.warning(
                f"⚠️ {len(suspicious_pins)} pino(s) suspeito(s) detectado(s) na importação do romaneio {rom_id}: "
                + ", ".join(f"{s['address']} (~{s['deviation_m']}m)" for s in suspicious_pins[:5])
            )

        # ===== ADICIONAR À SESSÃO =====
        rom = Romaneio(
            id=rom_id,
            uploaded_at=datetime.now(),
            points=delivery_points,
            filename=file.filename if file else "Manual"  # Rastreia o nome do arquivo
        )
        session.romaneios.append(rom)
        session.current_step = "importing"
        session_manager.save_session(session, set_as_current=True)
        session_manager.set_current_session(session_id)  # Garantir que está como sessão ativa
        
        logger.info(f"✅ Sessão {session_id} agora tem {sum(len(r.points) for r in session.romaneios)} pacotes totais")
        logger.info(f"📌 Sessão {session_id} definida como sessão ativa atual")
        
        return {
            "status": "success",
            "session_id": session_id,
            "romaneio_id": rom.id,
            "total_addresses": len(addresses),
            "session_total_packages": sum(len(r.points) for r in session.romaneios),
            "route_value": session.route_value,
            "imported_romaneios": len(session.romaneios),
            "suspicious_pins_count": len(suspicious_pins),
            "suspicious_pins": suspicious_pins,
            "message": f"Importado com sucesso: {len(addresses)} endereços"
        }
    
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erro ao importar: {str(e)}")
        raise HTTPException(status_code=400, detail=f"Erro: {str(e)}")


@router.get("/session/{session_id}/summary")
async def get_romaneio_summary(session_id: str):
    """
    Retorna resumo de todos os romaneios importados na sessão
    """
    try:
        session = session_manager.get_session(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Sessão não encontrada")
        
        return {
            "session_id": session_id,
            "session_name": session.session_name,
            "route_value": session.route_value,
            "total_romaneios": len(session.romaneios),
            "total_packages": sum(len(r.points) for r in session.romaneios),
            "romaneios": [
                {
                    "id": r.id,
                    "filename": r.filename,
                    "uploaded_at": r.uploaded_at.isoformat(),
                    "package_count": len(r.points),
                    "sample": [p.address for p in r.points[:3]]
                }
                for r in session.romaneios
            ]
        }
    
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/romaneio/{session_id}/{romaneio_id}")
async def remove_romaneio(session_id: str, romaneio_id: str):
    """
    Remove um romaneio específico da sessão
    """
    try:
        session = session_manager.get_session(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Sessão não encontrada")
        
        session.romaneios = [r for r in session.romaneios if r.id != romaneio_id]
        session_manager.save_session(session)
        
        logger.info(f"✅ Romaneio {romaneio_id} removido da sessão {session_id}")
        
        return {
            "status": "success",
            "message": "Romaneio removido",
            "total_packages_remaining": sum(len(r.points) for r in session.romaneios)
        }
    
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/session/{session_id}")
async def delete_session(session_id: str, force: bool = False):
    """
    Exclui uma sessão completamente incluindo:
    - Todos os pacotes, rotas, ganhos e custos
    """
    try:
        session = session_manager.get_session(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Sessão não encontrada")
        
        # Remove da memória (pode levantar se protegido)
        session_manager.delete_session(session_id, force=force)
        
        logger.info(f"🗑️ Sessão {session_id} excluída completamente")
        
        return {
            "status": "success",
            "message": "Sessão excluída com sucesso"
        }
    
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/{session_id}/reoptimize")
async def reoptimize_session(
    session_id: str,
    num_deliverers: int = None,
    vehicle: str = "bike",
    strategy: str = "loop",
    balance_mode: str = "equal",
    base_lat: Optional[float] = None,
    base_lng: Optional[float] = None,
):
    """
    Re-otimiza a divisão e rotas para a sessão usando o otimizador unificado
    (`optimize_subroute_points`).
    Se `num_deliverers` for informado, usa esse valor, senão usa `session.num_deliverers`.
    """
    try:
        session = session_manager.get_session(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Sessão não encontrada")

        # Coleta todos os pontos dos romaneios
        all_points = []
        for rom in session.romaneios:
            all_points.extend(rom.points)

        if not all_points:
            return {"status": "empty", "message": "Nenhum ponto para otimizar"}

        # Decide número de entregadores
        k = num_deliverers if num_deliverers and num_deliverers > 0 else (session.num_deliverers or max(1, len(all_points) // 20))

        from bot_multidelivery.clustering import TerritoryDivider
        from bot_multidelivery.session import Route as SessionRoute
        from bot_multidelivery.services.subroute_optimizer import optimize_subroute_points, normalize_vehicle
        from bot_multidelivery.routers.logistic import _resolve_and_persist_base
        from bot_multidelivery.colors import get_color_for_index
        import uuid

        vehicle_clean = normalize_vehicle(vehicle)
        strategy_clean = (strategy or "loop").strip().lower()
        if strategy_clean not in ("street", "loop"):
            strategy_clean = "loop"
        balance_mode_clean = (balance_mode or "equal").strip().lower()
        if balance_mode_clean not in ("equal", "lighter_far"):
            balance_mode_clean = "equal"
        is_loop = (strategy_clean == "loop")

        resolved_lat, resolved_lng = _resolve_and_persist_base(
            session,
            req_lat=base_lat,
            req_lng=base_lng,
            points=all_points,
        )

        divider = TerritoryDivider(resolved_lat, resolved_lng, mode=vehicle_clean)
        clusters = divider.divide_into_clusters(
            all_points,
            k=k,
            strategy=strategy_clean,
            balance_mode=balance_mode_clean,
        )

        new_routes = []
        for i, cluster in enumerate(clusters):
            opt = await optimize_subroute_points(
                cluster.points,
                resolved_lat,
                resolved_lng,
                vehicle=vehicle_clean,
                return_to_base=is_loop,
            )
            route = SessionRoute(
                id=f"{session.session_id}_ROTA_{cluster.id + 1}_{uuid.uuid4().hex[:6]}",
                cluster=cluster,
                color=get_color_for_index(i),
                optimized_order=opt["ordered_points"],
                vehicle=opt["vehicle"],
                return_to_base=is_loop,
                distance_km=opt["distance_km"],
                estimated_duration_min=opt["estimated_duration_min"],
                unique_stops_count=opt["unique_stops_count"],
                route_geometry=opt["geometry"],
            )
            new_routes.append(route)

        # PRESERVAR ATRIBUIÇÕES: tenta mapear entregadores antigos para novos clusters
        old_assignments = [r.assigned_to_telegram_id for r in session.routes if r.assigned_to_telegram_id]
        if old_assignments:
            # calcula centroides dos novos clusters
            def centroid_of(route_obj):
                pts = [p for p in route_obj.optimized_order]
                if not pts:
                    return (0.0, 0.0)
                return (sum(p.lat for p in pts) / len(pts), sum(p.lng for p in pts) / len(pts))

            assigned = {}
            remaining_deliverers = old_assignments.copy()
            # match greedy: para cada deliverer tenta encontrar cluster mais próximo do seu última posição anterior
            # pega último centro conhecido baseado nas rotas antigas
            old_centroids = []
            for r in session.routes:
                pts = [p for p in r.optimized_order]
                if pts:
                    old_centroids.append(((sum(p.lat for p in pts) / len(pts), sum(p.lng for p in pts) / len(pts)), r.assigned_to_telegram_id))

            # para cada novo route, escolha deliverer cujo old_centroid estiver mais próximo
            used_deliverers = set()
            for nr in new_routes:
                nc = centroid_of(nr)
                best = None
                best_dist = float('inf')
                for oc, did in old_centroids:
                    if did in used_deliverers:
                        continue
                    # haversine quick
                    from bot_multidelivery.clustering import haversine_distance
                    d = haversine_distance(nc[0], nc[1], oc[0], oc[1])
                    if d < best_dist:
                        best_dist = d
                        best = did
                if best is not None:
                    nr.assigned_to_telegram_id = best
                    used_deliverers.add(best)

        session.routes = new_routes
        session.current_step = 'optimized'
        session.num_deliverers = k
        session_manager.save_session(session)

        return {
            "status": "success",
            "session_id": session_id,
            "num_deliverers": k,
            "routes_created": len(new_routes),
            "total_packages": sum(len(r.optimized_order) for r in new_routes)
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erro ao reotimizar: {e}")
        raise HTTPException(status_code=500, detail=str(e))


class RemovePackagesInput(BaseModel):
    session_id: str
    package_ids: List[str]


@router.get("/session/{session_id}/packages")
async def list_session_packages(session_id: str):
    """Lista todos os pacotes importados na sessão para revisão e exclusão antes da quebra."""
    session = session_manager.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Sessão não encontrada")

    items = []
    for rom in session.romaneios:
        for p in rom.points:
            items.append({
                "package_id": p.package_id,
                "romaneio_id": rom.id,
                "romaneio_name": rom.filename,
                "address": p.address,
                "bairro": getattr(p, "bairro", "") or "",
                "cep": getattr(p, "cep", "") or "",
                "lat": getattr(p, "lat", 0.0) or 0.0,
                "lng": getattr(p, "lng", 0.0) or 0.0,
            })

    return {
        "session_id": session_id,
        "total_packages": len(items),
        "packages": items,
    }


@router.post("/remove-packages")
async def remove_session_packages(data: RemovePackagesInput):
    """Remove pacotes específicos (ex.: devolução/cancelamento) do romaneio e das rotas."""
    session = session_manager.get_session(data.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Sessão não encontrada")

    target_ids = {str(pid).strip() for pid in (data.package_ids or []) if str(pid).strip()}
    if not target_ids:
        raise HTTPException(status_code=400, detail="Nenhum pacote informado para exclusão")

    removed_count = 0
    for rom in session.romaneios:
        before = len(rom.points)
        rom.points = [p for p in rom.points if str(getattr(p, "package_id", "")) not in target_ids]
        removed_count += before - len(rom.points)

    # Também remove das rotas caso já tenham sido geradas
    for route in (session.routes or []):
        if route.optimized_order:
            route.optimized_order = [
                p for p in route.optimized_order if str(getattr(p, "package_id", "")) not in target_ids
            ]
        if route.cluster and route.cluster.points:
            route.cluster.points = [
                p for p in route.cluster.points if str(getattr(p, "package_id", "")) not in target_ids
            ]
        if route.delivered_packages:
            route.delivered_packages = [pid for pid in route.delivered_packages if str(pid) not in target_ids]

    session_manager.save_session(session)

    remaining = sum(len(rom.points) for rom in session.romaneios)
    return {
        "status": "success",
        "removed_count": removed_count,
        "total_packages": remaining,
    }
