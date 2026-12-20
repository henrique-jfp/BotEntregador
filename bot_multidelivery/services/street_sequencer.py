# -*- coding: utf-8 -*-
"""
🧭 SEQUENCIADOR POR RUAS (zigue-zague de entregador real)

Problema do TSP "ponto a ponto" puro:
- Trata cada número como um destino que o carro precisa ALCANÇAR dirigindo. Em rua de mão única,
  o nº 128 (lado par, 50 m atrás do 127) vira "dar a volta no quarteirão" e é empurrado para o fim,
  gerando sequências bizarras como 12 → 1 → 2 na mesma calçada e ruas visitadas 2-3 vezes.

Como o entregador realmente trabalha (e como este módulo modela):
1. Agrupa as paradas em TRECHOS DE RUA (mesmo logradouro normalizado, contínuos no espaço).
   Os dois lados (par e ímpar) ficam no MESMO trecho e são ordenados pela posição real ao longo
   do eixo da rua — nunca mais "12, 1, 2" na mesma rua.
2. Cada trecho pode ser percorrido em um dos dois sentidos. No CARRO, o custo de percorrer o trecho
   vem da matriz de direção (Google/OSRM driving), então o sentido contra a mão fica caro e o
   otimizador escolhe naturalmente o sentido do fluxo. Paradas a poucos metros uma da outra são
   feitas a pé (estaciona e entrega), sem forçar volta no quarteirão.
   Na BIKE, a matriz é de pedestre (permite contramão), então os dois sentidos valem.
3. Resolve um TSP GENERALIZADO (OR-Tools com disjunções: exatamente 1 sentido por trecho) para achar
   a ordem dos trechos que minimiza tempo + km, a partir do ponto de partida real.

Resultado: a rota entra num trecho, limpa tudo dos dois lados e só então segue para a rua seguinte,
na ordem que encadeia as ruas com o menor deslocamento possível.
"""
from __future__ import annotations

import logging
import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

from bot_multidelivery.utils.address_normalizer import (
    extract_house_number,
    haversine_meters,
    normalize_street_key,
)

logger = logging.getLogger(__name__)

try:
    from ortools.constraint_solver import pywrapcp, routing_enums_pb2

    HAS_ORTOOLS = True
except ImportError:  # pragma: no cover - OR-Tools está no requirements
    HAS_ORTOOLS = False


# ==================== PARÂMETROS DE NEGÓCIO ====================

# Distância máxima entre paradas consecutivas da MESMA rua para continuarem no mesmo trecho.
# Acima disso a rua é quebrada em trechos independentes (ex.: avenida longa com paradas esparsas).
SEGMENT_SPLIT_GAP_M = 350.0
ARTERIAL_SPLIT_GAP_M = 200.0
_ARTERIAL_PREFIXES = ("avenida ", "praia ", "estrada ", "rodovia ")

# Carro: dentro do mesmo trecho, paradas até esta distância são feitas a pé (estaciona e entrega
# os dois lados), evitando "voltas no quarteirão" por causa de mão única.
CAR_WALK_HOP_M = 110.0

# Carro: entre trechos diferentes (esquina / travessa colada), até esta distância também vai a pé.
CAR_WALK_TRANSFER_M = 60.0

# Velocidade de caminhada com pacote (m/s) e fator de ida+volta até o veículo estacionado.
WALK_SPEED_MPS = 1.25
CAR_WALK_ROUND_TRIP_FACTOR = 2.0

# Pesos do custo: décimos de segundo de deslocamento + leve peso por metro rodado (combustível/km).
TIME_WEIGHT = 10.0
DIST_WEIGHT = 0.25


@dataclass
class StreetSegment:
    """Trecho contínuo de uma rua com as paradas ordenadas ao longo do eixo (dois lados juntos)."""

    street_key: str
    nodes: List[int] = field(default_factory=list)  # índices dos nós (paradas) na ordem do eixo


# ==================== GEOMETRIA AUXILIAR ====================

def _local_xy(lat: float, lng: float, ref_lat: float, ref_lng: float) -> Tuple[float, float]:
    m_per_deg_lat = 111_320.0
    m_per_deg_lng = 111_320.0 * math.cos(math.radians(ref_lat))
    return ((lng - ref_lng) * m_per_deg_lng, (lat - ref_lat) * m_per_deg_lat)


def _principal_axis(xy: Sequence[Tuple[float, float]]) -> Tuple[float, float]:
    """Vetor unitário do eixo principal (PCA 2D) de um conjunto de pontos."""
    n = len(xy)
    mx = sum(p[0] for p in xy) / n
    my = sum(p[1] for p in xy) / n
    sxx = sum((p[0] - mx) ** 2 for p in xy)
    syy = sum((p[1] - my) ** 2 for p in xy)
    sxy = sum((p[0] - mx) * (p[1] - my) for p in xy)
    angle = 0.5 * math.atan2(2.0 * sxy, sxx - syy)
    return (math.cos(angle), math.sin(angle))


def build_street_segments(
    nodes: Sequence[Dict],
    stop_nodes: Sequence[int],
    split_gap_m: float = SEGMENT_SPLIT_GAP_M,
) -> List[StreetSegment]:
    """
    Agrupa as paradas em trechos de rua. Os dois lados da rua ficam juntos e são ordenados pela
    posição real ao longo do eixo da rua (PCA), com desempate pelo número do imóvel.
    """
    by_street: Dict[str, List[int]] = {}
    for idx in stop_nodes:
        nd = nodes[idx]
        s_key = normalize_street_key(nd.get("address") or "", nd.get("lat") or 0.0, nd.get("lng") or 0.0)
        by_street.setdefault(s_key, []).append(idx)

    segments: List[StreetSegment] = []
    for s_key, idxs in by_street.items():
        if len(idxs) == 1:
            segments.append(StreetSegment(street_key=s_key, nodes=list(idxs)))
            continue

        ref_lat = sum(float(nodes[i]["lat"]) for i in idxs) / len(idxs)
        ref_lng = sum(float(nodes[i]["lng"]) for i in idxs) / len(idxs)
        xy = [_local_xy(float(nodes[i]["lat"]), float(nodes[i]["lng"]), ref_lat, ref_lng) for i in idxs]
        span = max(math.hypot(a[0] - b[0], a[1] - b[1]) for a in xy for b in xy)

        numbers = [extract_house_number(nodes[i].get("address") or "") for i in idxs]
        if span < 25.0:
            # Pontos praticamente sobrepostos: ordena só pelo número do imóvel
            order = sorted(range(len(idxs)), key=lambda k: (numbers[k] is None, numbers[k] or 0))
        else:
            ux, uy = _principal_axis(xy)
            proj = [p[0] * ux + p[1] * uy for p in xy]
            # Orienta o eixo no sentido crescente da numeração (covariância projeção x número)
            num_pairs = [(proj[k], numbers[k]) for k in range(len(idxs)) if numbers[k] is not None]
            if len(num_pairs) >= 2:
                n_mean = sum(n for _, n in num_pairs) / len(num_pairs)
                p_mean = sum(p for p, _ in num_pairs) / len(num_pairs)
                cov = sum((p - p_mean) * (n - n_mean) for p, n in num_pairs)
                if cov < 0:
                    proj = [-p for p in proj]

            # Se a numeração acompanha o eixo físico da rua, ordena pelo número do imóvel
            # (elimina zigue-zague causado por ruído de GPS entre lado par e lado ímpar).
            # Paradas sem número (ou com pino fora de ordem > 120m) usam a projeção no eixo.
            numbered_ks = sorted((k for k in range(len(idxs)) if numbers[k] is not None), key=lambda k: numbers[k])
            if len(numbered_ks) >= 2:
                # Verifica se a sequência por número não faz saltos absurdos (> 150m pra trás)
                max_backtrack = max(
                    proj[numbered_ks[i]] - proj[numbered_ks[i + 1]]
                    for i in range(len(numbered_ks) - 1)
                )
                if max_backtrack < 150.0:
                    # Interpola a posição das paradas sem número via projeção
                    sort_key = {}
                    for pos, k in enumerate(numbered_ks):
                        sort_key[k] = float(numbers[k])
                    for k in range(len(idxs)):
                        if numbers[k] is None:
                            # Acha o número mais próximo na projeção
                            nearest = min(numbered_ks, key=lambda nk: abs(proj[k] - proj[nk]))
                            sort_key[k] = float(numbers[nearest]) + (0.1 if proj[k] >= proj[nearest] else -0.1)
                    order = sorted(range(len(idxs)), key=lambda k: (sort_key[k], proj[k]))
                else:
                    order = sorted(range(len(idxs)), key=lambda k: (round(proj[k], 1), numbers[k] or 0))
            else:
                order = sorted(range(len(idxs)), key=lambda k: (round(proj[k], 1), numbers[k] or 0))

        ordered_idxs = [idxs[k] for k in order]

        # Quebra a rua em trechos quando houver salto grande entre paradas consecutivas
        # (vias arteriais como avenidas/praias quebram mais cedo que ruas locais)
        eff_gap = ARTERIAL_SPLIT_GAP_M if s_key.startswith(_ARTERIAL_PREFIXES) else split_gap_m
        current: List[int] = [ordered_idxs[0]]
        for prev, nxt in zip(ordered_idxs, ordered_idxs[1:]):
            gap = haversine_meters(
                float(nodes[prev]["lat"]), float(nodes[prev]["lng"]),
                float(nodes[nxt]["lat"]), float(nodes[nxt]["lng"]),
            )
            if gap > eff_gap:
                segments.append(StreetSegment(street_key=s_key, nodes=current))
                current = [nxt]
            else:
                current.append(nxt)
        segments.append(StreetSegment(street_key=s_key, nodes=current))

    return segments


# ==================== MODELO DE CUSTO ====================

class _CostModel:
    """Custo de deslocamento entre nós considerando veículo, mão de direção e trechos a pé."""

    def __init__(
        self,
        nodes: Sequence[Dict],
        dur_sec: Sequence[Sequence[float]],
        dist_m: Sequence[Sequence[float]],
        vehicle: str,
    ) -> None:
        self.nodes = nodes
        self.dur_sec = dur_sec
        self.dist_m = dist_m
        self.is_car = vehicle == "car"
        self._hav_cache: Dict[Tuple[int, int], float] = {}

    def hav(self, a: int, b: int) -> float:
        key = (a, b) if a < b else (b, a)
        val = self._hav_cache.get(key)
        if val is None:
            na, nb = self.nodes[a], self.nodes[b]
            val = haversine_meters(float(na["lat"]), float(na["lng"]), float(nb["lat"]), float(nb["lng"]))
            self._hav_cache[key] = val
        return val

    def drive(self, a: int, b: int) -> float:
        if a == b:
            return 0.0
        return float(self.dur_sec[a][b] or 0.0) * TIME_WEIGHT + float(self.dist_m[a][b] or 0.0) * DIST_WEIGHT

    def walk(self, a: int, b: int) -> float:
        return (self.hav(a, b) / WALK_SPEED_MPS) * CAR_WALK_ROUND_TRIP_FACTOR * TIME_WEIGHT

    def hop(self, a: int, b: int, same_segment: bool) -> float:
        """Custo de ir da parada a para a parada b."""
        if a == b:
            return 0.0
        best = self.drive(a, b)
        if self.is_car:
            limit = CAR_WALK_HOP_M if same_segment else CAR_WALK_TRANSFER_M
            if self.hav(a, b) <= limit:
                best = min(best, self.walk(a, b))
            elif not same_segment:
                # Se 'a' fica numa travessa/vila sem saída perto de uma parada 'k' da via principal
                # (<= CAR_WALK_TRANSFER_M), o motorista estaciona em 'k', entrega 'a' a pé e segue de 'k' para 'b'.
                for k in range(len(self.nodes)):
                    if k != a and k != b and self.hav(a, k) <= CAR_WALK_TRANSFER_M:
                        via_k = self.walk(a, k) + self.drive(k, b)
                        if via_k < best:
                            best = via_k
        return best

    def internal(self, seq: Sequence[int]) -> float:
        return sum(self.hop(a, b, True) for a, b in zip(seq, seq[1:]))


def route_cost(
    order: Sequence[int],
    nodes: Sequence[Dict],
    dur_sec: Sequence[Sequence[float]],
    dist_m: Sequence[Sequence[float]],
    vehicle: str,
    start_node: Optional[int] = None,
    end_node: Optional[int] = None,
) -> float:
    """Custo total (mesma métrica do otimizador) de uma sequência de paradas — útil para comparar rotas."""
    model = _CostModel(nodes, dur_sec, dist_m, vehicle)
    street_of = {
        idx: normalize_street_key(nodes[idx].get("address") or "", nodes[idx]["lat"], nodes[idx]["lng"])
        for idx in order
    }
    total = 0.0
    if start_node is not None and order:
        total += model.drive(start_node, order[0])
    for a, b in zip(order, order[1:]):
        total += model.hop(a, b, street_of[a] == street_of[b])
    if end_node is not None and order:
        total += model.drive(order[-1], end_node)
    return total


# ==================== SOLVER (TSP GENERALIZADO) ====================

def sequence_stops_by_street(
    nodes: Sequence[Dict],
    stop_nodes: Sequence[int],
    dur_sec: Sequence[Sequence[float]],
    dist_m: Sequence[Sequence[float]],
    vehicle: str = "bike",
    start_node: Optional[int] = None,
    end_node: Optional[int] = None,
    time_limit_s: Optional[int] = None,
    forced_first_segment: Optional[int] = None,
    dist_priority: bool = False,
) -> List[int]:
    """
    Retorna a ordem ótima das paradas (`stop_nodes`) respeitando a lógica de trechos de rua.

    - `nodes`: lista de dicts com `lat`, `lng`, `address` (inclui partida/chegada, se houver).
    - `dur_sec` / `dist_m`: matrizes N x N (segundos / metros) do veículo, indexadas como `nodes`.
    - `start_node` / `end_node`: índices de partida e chegada (None = aberto).
    """
    stop_nodes = list(stop_nodes)
    if len(stop_nodes) <= 1:
        return stop_nodes

    vehicle_clean = "car" if vehicle == "car" else "bike"
    model = _CostModel(nodes, dur_sec, dist_m, vehicle_clean)
    if dist_priority:
        # Variante focada em menor distância percorrida (útil para gerar alternativa econômica)
        old_drive = model.drive
        model.drive = lambda a, b: (0.0 if a == b else float(dist_m[a][b] or 0.0) * 1.5 + float(dur_sec[a][b] or 0.0) * 1.0)
    segments = build_street_segments(nodes, stop_nodes)

    # Variantes: cada trecho com >1 parada pode ser percorrido nos dois sentidos
    variants: List[Tuple[int, List[int]]] = []  # (segment_idx, sequência de nós)
    seg_variant_ids: List[List[int]] = []
    for s_idx, seg in enumerate(segments):
        ids = [len(variants)]
        variants.append((s_idx, list(seg.nodes)))
        if len(seg.nodes) > 1:
            ids.append(len(variants))
            variants.append((s_idx, list(reversed(seg.nodes))))
        seg_variant_ids.append(ids)

    internal_cost = [model.internal(seq) for _, seq in variants]

    def start_cost(v: int) -> float:
        entry = variants[v][1][0]
        base = model.drive(start_node, entry) if start_node is not None else 0.0
        penalty = 0.0
        if forced_first_segment is not None and variants[v][0] != forced_first_segment:
            penalty = 10 ** 6
        return base + internal_cost[v] + penalty

    def transfer_cost(u: int, v: int) -> float:
        if variants[u][0] == variants[v][0]:
            return 0.0
        exit_node = variants[u][1][-1]
        entry_node = variants[v][1][0]
        return model.hop(exit_node, entry_node, False) + internal_cost[v]

    def end_cost(u: int) -> float:
        if end_node is None:
            return 0.0
        return model.drive(variants[u][1][-1], end_node)

    n_var = len(variants)
    order_variants: Optional[List[int]] = None

    if HAS_ORTOOLS:
        try:
            order_variants = _solve_gtsp_ortools(
                n_var, seg_variant_ids, start_cost, transfer_cost, end_cost, time_limit_s
            )
        except Exception as exc:  # pragma: no cover - fallback defensivo
            logger.warning(f"⚠️ OR-Tools falhou no sequenciador por ruas, usando guloso: {exc}")

    if order_variants is None:
        order_variants = _solve_gtsp_greedy(n_var, seg_variant_ids, variants, start_cost, transfer_cost)

    ordered: List[int] = []
    for v in order_variants:
        ordered.extend(variants[v][1])

    logger.info(
        f"🧭 Sequenciador por ruas ({vehicle_clean}): {len(stop_nodes)} paradas em {len(segments)} trechos "
        f"→ ruas na ordem: {[segments[variants[v][0]].street_key for v in order_variants]}"
    )
    return ordered


def generate_alternative_sequences(
    nodes: Sequence[Dict],
    stop_nodes: Sequence[int],
    base_order: Sequence[int],
    dur_sec: Sequence[Sequence[float]],
    dist_m: Sequence[Sequence[float]],
    vehicle: str = "bike",
    start_node: Optional[int] = None,
    end_node: Optional[int] = None,
    max_alternatives: int = 2,
) -> List[Dict]:
    """
    Gera até `max_alternatives` (padrão 2) rotas alternativas válidas e distintas
    da `base_order`, reutilizando exatamente a mesma matriz já calculada:
    - Entrando por outros trechos próximos (ex.: outro acesso ao bairro)
    - Priorizando menor KM rodado / sentido inverso de circuito
    """
    stop_nodes = list(stop_nodes)
    base_list = list(base_order)
    if len(stop_nodes) <= 2:
        return []

    vehicle_clean = "car" if vehicle == "car" else "bike"
    segments = build_street_segments(nodes, stop_nodes)
    if len(segments) <= 1:
        return []

    base_cost = route_cost(base_list, nodes, dur_sec, dist_m, vehicle_clean, start_node, end_node)
    base_first_street = normalize_street_key(
        nodes[base_list[0]].get("address") or "",
        nodes[base_list[0]]["lat"],
        nodes[base_list[0]]["lng"],
    )

    # Ordena trechos candidatos pela distância a partir da partida (excluindo a rua inicial da rota padrão)
    model = _CostModel(nodes, dur_sec, dist_m, vehicle_clean)
    seg_candidates = []
    for s_idx, seg in enumerate(segments):
        if seg.street_key == base_first_street:
            continue
        entry_cost = min(
            model.drive(start_node, seg.nodes[0]) if start_node is not None else 0.0,
            model.drive(start_node, seg.nodes[-1]) if start_node is not None else 0.0,
        )
        seg_candidates.append((entry_cost, s_idx, seg.street_key))
    seg_candidates.sort(key=lambda x: x[0])

    seen_orders = {tuple(base_list)}
    alternatives: List[Dict] = []

    def _try_add(label: str, desc: str, cand_order: List[int]) -> None:
        if len(alternatives) >= max_alternatives:
            return
        t_ord = tuple(cand_order)
        if t_ord in seen_orders or len(cand_order) != len(base_list):
            return
        c = route_cost(cand_order, nodes, dur_sec, dist_m, vehicle_clean, start_node, end_node)
        if base_cost > 0 and c > max(base_cost * 1.45, base_cost + 6000.0):
            return
        seen_orders.add(t_ord)
        # Primeiras 3 ruas distintas da alternativa para resumo estilo Waze
        first_streets: List[str] = []
        for idx in cand_order:
            sk = (nodes[idx].get("address") or "").split(",")[0].strip()
            if sk and sk not in first_streets:
                first_streets.append(sk)
            if len(first_streets) >= 3:
                break
        alternatives.append({
            "label": label,
            "description": desc,
            "order": cand_order,
            "first_streets": first_streets,
        })

    # 1. Alternativa por outra entrada próxima (2º e 3º acessos)
    for rank, (_, s_idx, s_key) in enumerate(seg_candidates[:3], start=1):
        cand = sequence_stops_by_street(
            nodes,
            stop_nodes,
            dur_sec,
            dist_m,
            vehicle=vehicle_clean,
            start_node=start_node,
            end_node=end_node,
            time_limit_s=2,
            forced_first_segment=s_idx,
        )
        _try_add(
            f"Alternativa {len(alternatives) + 1}",
            f"Entrando por {s_key.title()}",
            cand,
        )
        if len(alternatives) >= max_alternatives:
            break

    # 2. Alternativa focada em menor distância (KM) caso ainda falte opção
    if len(alternatives) < max_alternatives:
        cand_km = sequence_stops_by_street(
            nodes,
            stop_nodes,
            dur_sec,
            dist_m,
            vehicle=vehicle_clean,
            start_node=start_node,
            end_node=end_node,
            time_limit_s=2,
            dist_priority=True,
        )
        _try_add(
            f"Alternativa {len(alternatives) + 1}",
            "Trajeto focado em menor KM",
            cand_km,
        )

    return alternatives


def _solve_gtsp_ortools(
    n_var: int,
    seg_variant_ids: List[List[int]],
    start_cost,
    transfer_cost,
    end_cost,
    time_limit_s: Optional[int],
) -> Optional[List[int]]:
    # Nós do modelo: 0 = partida, 1..n_var = variantes, n_var+1 = chegada
    size = n_var + 2
    start_m, end_m = 0, n_var + 1

    cost = [[0] * size for _ in range(size)]
    for v in range(n_var):
        cost[start_m][v + 1] = int(round(start_cost(v)))
        cost[v + 1][end_m] = int(round(end_cost(v)))
        for w in range(n_var):
            if v != w:
                cost[v + 1][w + 1] = int(round(transfer_cost(v, w)))
    cost[start_m][end_m] = 10 ** 9  # rota não pode ser vazia

    manager = pywrapcp.RoutingIndexManager(size, 1, [start_m], [end_m])
    routing = pywrapcp.RoutingModel(manager)

    def cb(from_index, to_index):
        return cost[manager.IndexToNode(from_index)][manager.IndexToNode(to_index)]

    transit = routing.RegisterTransitCallback(cb)
    routing.SetArcCostEvaluatorOfAllVehicles(transit)

    big_penalty = 10 ** 8
    for ids in seg_variant_ids:
        if len(ids) > 1:
            # Exatamente um sentido por trecho (penalidade enorme impede pular o trecho)
            routing.AddDisjunction([manager.NodeToIndex(v + 1) for v in ids], big_penalty, 1)

    params = pywrapcp.DefaultRoutingSearchParameters()
    params.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
    params.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    if time_limit_s is None:
        time_limit_s = 2 if n_var <= 30 else (4 if n_var <= 80 else 6)
    params.time_limit.seconds = int(time_limit_s)

    solution = routing.SolveWithParameters(params)
    if not solution:
        return None

    order: List[int] = []
    idx = routing.Start(0)
    while not routing.IsEnd(idx):
        node = manager.IndexToNode(idx)
        if 1 <= node <= n_var:
            order.append(node - 1)
        idx = solution.Value(routing.NextVar(idx))

    # Garante que todo trecho foi visitado (segurança contra penalidade aceita)
    visited_segments = set()
    for v in order:
        for s_idx, ids in enumerate(seg_variant_ids):
            if v in ids:
                visited_segments.add(s_idx)
    if len(visited_segments) != len(seg_variant_ids):
        return None
    return order


def _solve_gtsp_greedy(n_var, seg_variant_ids, variants, start_cost, transfer_cost) -> List[int]:
    seg_of = {v: variants[v][0] for v in range(n_var)}
    remaining_segments = set(range(len(seg_variant_ids)))
    order: List[int] = []
    current: Optional[int] = None
    while remaining_segments:
        candidates = [v for s in remaining_segments for v in seg_variant_ids[s]]
        if current is None:
            best = min(candidates, key=start_cost)
        else:
            best = min(candidates, key=lambda v: transfer_cost(current, v))
        order.append(best)
        remaining_segments.discard(seg_of[best])
        current = best
    return order
