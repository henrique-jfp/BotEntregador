"""
🎨 SEPARAÇÃO POR COR - Sistema de marcação visual
Bipa pacote → Identifica rota → Mostra cor DO ENTREGADOR
"""
from typing import Dict, Optional, List, Tuple
from dataclasses import dataclass
from ..utils.address_normalizer import normalize_stop_key


@dataclass
class PackageAssignment:
    """Atribuição de pacote a rota colorida"""
    package_id: str
    route_id: str
    route_number: int
    deliverer_name: str
    color: str  # Hex color da rota (ex: '#FF4444')
    color_name: str  # Nome amigável (ex: '🔴 VERMELHO')
    address: str
    position: int  # Ordem exata da PARADA na rota (ex: Parada 4 de 18)
    total_in_route: int  # Total de paradas únicas na rota
    packages_in_stop: int = 1  # Quantos pacotes vão para esta mesma parada


class BarcodeSeparator:
    """Gerencia separação física por código de barras"""
    
    def __init__(self):
        self.active = False
        self.assignments: Dict[str, PackageAssignment] = {}  # package_id -> assignment
        self.scanned = set()  # IDs já escaneados
        self.session_id: Optional[str] = None

    def clear(self):
        """Limpa somente o estado temporário da separação física."""
        self.active = False
        self.assignments.clear()
        self.scanned.clear()
        self.session_id = None
    
    def reset_scans(self, route_id: Optional[str] = None) -> int:
        """
        Zera a contagem de pacotes já bipados mantendo o mapeamento ativo,
        permitindo rebipagem em múltiplas rodadas (ex.: 1ª separar por cor,
        2ª ordenar cada cor por sequência de entrega).
        Se `route_id` for informado, zera apenas os pacotes daquela rota.
        """
        if not route_id:
            removed = len(self.scanned)
            self.scanned.clear()
            return removed
        to_remove = {
            pid for pid in self.scanned
            if (pid in self.assignments and str(self.assignments[pid].route_id) == str(route_id))
        }
        self.scanned.difference_update(to_remove)
        return len(to_remove)

    def get_route_progress(self, route_id: str) -> Tuple[int, int]:
        """Retorna (bipados_na_rota, total_na_rota) para a subrota informada."""
        route_pids = [
            pid for pid, asg in self.assignments.items()
            if str(asg.route_id) == str(route_id)
        ]
        total = len(route_pids)
        scanned = sum(1 for pid in route_pids if pid in self.scanned)
        return scanned, total

    def start_separation_mode(self, session, preserve_scanned: bool = False) -> str:
        """
        Inicia modo separação usando sessão ativa
        
        Args:
            session: DailySession com rotas já atribuídas
            preserve_scanned: Se True e a mesma sessão já estiver carregada, mantém o progresso de bipes.
        """
        if not session or not session.routes:
            return "❌ Nenhuma sessão ativa com rotas definidas!"
        
        previous_scanned = set(self.scanned) if (preserve_scanned and self.session_id == session.session_id) else set()
        self.active = True
        self.session_id = session.session_id
        self.assignments.clear()
        self.scanned.clear()
        
        # Importa função de cores
        try:
            from ..colors import get_color_name
        except:
            get_color_name = lambda x: x  # Fallback
        
        # Mapeia todos os pacotes das rotas (mesmo rotas do Admin sem entregador delegado)
        for route_idx, route in enumerate(session.routes, 1):
            if str(getattr(route.status, "value", route.status)) == "completed":
                continue

            deliverer = route.assigned_to_name or f"Rota {route_idx} (Você)"
            color = route.color  # Hex color tipo '#10B981'
            color_name = get_color_name(color)
            packages = route.optimized_order or []

            # Agrupa pacotes por parada canônica na ordem exata de entrega (1, 2, 3...)
            ordered_stops: List[Dict] = []
            stop_map: Dict[str, Dict] = {}
            for pkg in packages:
                addr = getattr(pkg, "address", "") or ""
                p_lat = float(getattr(pkg, "lat", 0.0) or 0.0)
                p_lng = float(getattr(pkg, "lng", 0.0) or 0.0)
                addr_key = normalize_stop_key(addr, p_lat, p_lng)
                if not addr or addr.strip().lower() == "unknown":
                    addr_key = f"coord_{round(p_lat, 5)}_{round(p_lng, 5)}_{getattr(pkg, 'package_id', '')}"
                if addr_key not in stop_map:
                    entry = {"address": pkg.address, "packages": []}
                    stop_map[addr_key] = entry
                    ordered_stops.append(entry)
                stop_map[addr_key]["packages"].append(pkg)

            total_stops = len(ordered_stops)

            for stop_idx, st in enumerate(ordered_stops, 1):
                pkgs_in_stop = len(st["packages"])
                for pkg in st["packages"]:
                    pkg_id = str(getattr(pkg, "package_id", "") or "").strip().upper()
                    if not pkg_id:
                        continue
                    self.assignments[pkg_id] = PackageAssignment(
                        package_id=pkg_id,
                        route_id=route.id,
                        route_number=route_idx,
                        deliverer_name=deliverer,
                        color=color,
                        color_name=color_name,
                        address=pkg.address[:80],
                        position=stop_idx,
                        total_in_route=total_stops,
                        packages_in_stop=pkgs_in_stop,
                    )

        if previous_scanned:
            self.scanned.update(pid for pid in previous_scanned if pid in self.assignments)
        
        return f"✅ Modo separação ativado!\n\n📦 {len(self.assignments)} pacotes mapeados\n🎨 Bipe os códigos de barras para identificar"
    
    def scan_package(self, barcode: str) -> Optional[str]:
        """
        Processa código de barras escaneado
        
        Returns:
            Mensagem formatada com cor/entregador ou None se não encontrado
        """
        if not self.active:
            return "⚠️ Modo separação não está ativo. Use /modo_separacao primeiro."
        
        # Limpa código (remove espaços, quebras de linha)
        barcode = barcode.strip().upper()
        
        # Busca no mapa
        assignment = self.assignments.get(barcode)
        
        if not assignment:
            return f"❌ Pacote não encontrado: {barcode}\n\n💡 Verifique se o código está correto"
        
        # Marca como escaneado
        self.scanned.add(barcode)
        
        # Extrai emoji da cor (primeiro caractere do color_name)
        emoji = assignment.color_name.split()[0]
        
        # Formata número pra pistola (8 dígitos)
        numero_pistola = f"{assignment.position:08d}"
        
        response = (
            f"{emoji} {emoji} {emoji}\n"
            f"<b>{assignment.color_name}</b>\n"
            f"━━━━━━━━━━━━━━━━━━━━━━━\n"
            f"👤 <b>{assignment.deliverer_name}</b>\n"
            f"📍 {assignment.address[:50]}...\n"
            f"🎯 <b>ENTREGA #{assignment.position} de {assignment.total_in_route}</b>\n"
            f"━━━━━━━━━━━━━━━━━━━━━━━\n\n"
            f"🔢 <b>Configure pistola: {numero_pistola}</b>\n\n"
            f"━━━━━━━━━━━━━━━━━━━━━━━\n"
            f"✅ {len(self.scanned)}/{len(self.assignments)} separados"
        )
        
        return response
    
    def end_separation(self) -> str:
        """Finaliza modo separação e gera relatório"""
        if not self.active:
            return "⚠️ Modo separação não está ativo."
        
        # Conta por cor
        color_counts = {}
        for assignment in self.assignments.values():
            color_name = assignment.color_name
            color_counts[color_name] = color_counts.get(color_name, 0) + 1
        
        report = "📊 <b>SEPARAÇÃO CONCLUÍDA</b>\n\n"
        
        for color_name, count in color_counts.items():
            emoji = color_name.split()[0]
            report += f"{emoji} <b>{color_name}</b>: {count} pacotes\n"
        
        report += f"\n✅ Total separado: {len(self.scanned)}/{len(self.assignments)}"
        
        # Reseta
        self.active = False
        self.assignments.clear()
        self.scanned.clear()
        self.session_id = None
        
        return report
    
    def get_status(self) -> str:
        """Status atual da separação"""
        if not self.active:
            return "⚠️ Modo separação inativo"
        
        return (
            f"🎨 <b>MODO SEPARAÇÃO ATIVO</b>\n\n"
            f"📦 Total: {len(self.assignments)} pacotes\n"
            f"✅ Separados: {len(self.scanned)}\n"
            f"⏳ Faltam: {len(self.assignments) - len(self.scanned)}"
        )
    
    def _extract_package_id(self, package: dict) -> str:
        """
        Extrai ID do pacote que corresponde ao código de barras
        
        Shopee: geralmente "order_id" ou "tracking_code"
        Mercado Livre: "shipment_id"
        """
        # Tenta várias chaves possíveis
        for key in ["tracking_code", "order_id", "shipment_id", "barcode", "id"]:
            if key in package and package[key]:
                return str(package[key]).strip().upper()
        
        # Fallback: usa endereço completo como ID (não ideal)
        return package.get("address", "UNKNOWN").strip().upper()


# Instância global
barcode_separator = BarcodeSeparator()
