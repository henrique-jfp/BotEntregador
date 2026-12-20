# -*- coding: utf-8 -*-
"""
Normalização unificada de endereços e detecção de pinos suspeitos (outliers).

Centraliza a lógica usada por:
- bot_multidelivery/parsers/shopee_parser.py
- bot_multidelivery/clustering.py
- bot_multidelivery/services/subroute_optimizer.py
- bot_multidelivery/routers/romaneio.py
"""
from __future__ import annotations

import math
import re
import unicodedata
from typing import Any, Dict, Iterable, List, Optional, Tuple


_CEP_RE = re.compile(r"\b\d{5}-?\d{3}\b")
_COMPLEMENT_TAIL_RE = re.compile(
    r"\s+(?:apt\.?|ap\.?|apto\.?|bloco|bl\.?|loja|lj\.?|casa|sl\.?|sala|portaria|guarita|fundos|cobertura|cob\.?)\b.*$",
    flags=re.IGNORECASE,
)
_NUMBER_LABEL_TAIL_RE = re.compile(
    r"\s+(?:n[º°o]\.?|numero|num\.?|nr\.?|no\.?)\s*$",
    flags=re.IGNORECASE,
)
_SN_TAIL_RE = re.compile(r",?\s*s\s*/\s*n\.?\s*$", flags=re.IGNORECASE)

# Prefixos normalizados (sem acento, minúsculos) -> forma canônica
_STREET_PREFIX_MAP: Tuple[Tuple[str, str], ...] = (
    ("r ", "rua "),
    ("av ", "avenida "),
    ("trv ", "travessa "),
    ("tv ", "travessa "),
    ("pca ", "praca "),
    ("prc ", "praca "),
    ("pc ", "praca "),
    ("estr ", "estrada "),
    ("est ", "estrada "),
    ("al ", "alameda "),
    ("lad ", "ladeira "),
    ("rod ", "rodovia "),
    ("lgo ", "largo "),
)

# Prefixos para exibição legível (preserva acentuação e capitalização)
_DISPLAY_PREFIX_RE: Tuple[Tuple[re.Pattern, str], ...] = (
    (re.compile(r"^(?:r\.?|rua)\s+", re.IGNORECASE), "Rua "),
    (re.compile(r"^(?:av\.?|avenida)\s+", re.IGNORECASE), "Avenida "),
    (re.compile(r"^(?:trv\.?|tv\.?|travessa)\s+", re.IGNORECASE), "Travessa "),
    (re.compile(r"^(?:p[çc]a\.?|prc\.?|pc\.?|pra[çc]a)\s+", re.IGNORECASE), "Praça "),
    (re.compile(r"^(?:estr\.?|est\.?|estrada)\s+", re.IGNORECASE), "Estrada "),
    (re.compile(r"^(?:al\.?|alameda)\s+", re.IGNORECASE), "Alameda "),
    (re.compile(r"^(?:lad\.?|ladeira)\s+", re.IGNORECASE), "Ladeira "),
    (re.compile(r"^(?:rod\.?|rodovia)\s+", re.IGNORECASE), "Rodovia "),
    (re.compile(r"^(?:lgo\.?|largo)\s+", re.IGNORECASE), "Largo "),
)

# Abreviações internas comuns em nomes de logradouro
_INTERNAL_ABBREV_RE: Tuple[Tuple[re.Pattern, str], ...] = (
    (re.compile(r"\bprof\b"), "professor"),
    (re.compile(r"\bdr\b"), "doutor"),
    (re.compile(r"\bdra\b"), "doutora"),
    (re.compile(r"\bvol\b"), "voluntarios"),
    (re.compile(r"\balm\b"), "almirante"),
    (re.compile(r"\bgen\b"), "general"),
    (re.compile(r"\bmal\b"), "marechal"),
    (re.compile(r"\beng\b"), "engenheiro"),
    (re.compile(r"\bcel\b"), "coronel"),
    (re.compile(r"\bvisc\b"), "visconde"),
    (re.compile(r"\bnsa\b"), "nossa senhora"),
    (re.compile(r"\bn\s+s\b"), "nossa senhora"),
)


def haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Calcula distância em metros entre duas coordenadas (Haversine)."""
    r_m = 6_371_000.0
    lat1_r = math.radians(lat1)
    lat2_r = math.radians(lat2)
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = (
        math.sin(dlat * 0.5) ** 2
        + math.cos(lat1_r) * math.cos(lat2_r) * math.sin(dlng * 0.5) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return r_m * c


def _strip_accents(text: str) -> str:
    norm = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in norm if not unicodedata.combining(ch))


def extract_house_number(address: str) -> Optional[int]:
    """
    Extrai o número do imóvel de forma robusta, ignorando CEP, bloco e apartamento.
    Ex.: 'R Bolívar, 7 - Copacabana' -> 7
         'Rua Barata Ribeiro, 540, Apt 201' -> 540
    """
    if not address:
        return None
    without_cep = _CEP_RE.sub(" ", str(address))
    # Caso 1: número logo após a primeira vírgula (padrão Shopee / geocoders)
    after_comma = re.search(r",\s*(?:n[º°o.]*\s*)?(\d{1,5})[A-Za-z]?\b", without_cep, flags=re.IGNORECASE)
    if after_comma:
        return int(after_comma.group(1))
    # Caso 2: sem vírgula — trecho antes de ' - ', '(' ou '/'
    head = re.split(r"\s+-\s+|\(|/", without_cep, maxsplit=1)[0]
    head = _COMPLEMENT_TAIL_RE.sub("", head).strip()
    trailing = re.search(r"(?:\s+n[º°o.]*\s*|\s+)(\d{1,5})[A-Za-z]?\s*$", head, flags=re.IGNORECASE)
    if trailing:
        return int(trailing.group(1))
    generic = re.search(r"\b(\d{1,5})\b", head)
    return int(generic.group(1)) if generic else None


def normalize_street_key(address: str, lat: float = 0.0, lng: float = 0.0) -> str:
    """
    Normaliza o logradouro para uma chave canônica única (sem acento, sem número/complemento,
    com prefixos e abreviações unificados).
    Ex.: 'R Bolívar, 7' e 'Rua Bolivar, 7 - Copacabana' -> 'rua bolivar'
    """
    raw = (address or "").strip()
    if not raw or raw.lower() == "unknown":
        return f"coord_{round(float(lat or 0.0), 3)}_{round(float(lng or 0.0), 3)}"

    # Remove CEP e complementos depois de vírgula, ' - ', barra ou parêntese
    head = _CEP_RE.sub(" ", raw)
    head = head.split(",")[0].split(" - ")[0]
    head = re.sub(r"\s*/.*$", "", head)
    head = re.sub(r"\s*\(.*?\)", " ", head).replace("(", " ").replace(")", " ")
    head = _COMPLEMENT_TAIL_RE.sub("", head)
    head = _SN_TAIL_RE.sub("", head)
    head = re.sub(r"\s+(?:n[º°o.]*\s*)?\d+.*$", "", head, flags=re.IGNORECASE)
    head = _NUMBER_LABEL_TAIL_RE.sub("", head).strip()

    norm = _strip_accents(head.lower())
    norm = re.sub(r"[^\w\s]", " ", norm)
    norm = " ".join(norm.split())

    for prefix, full in _STREET_PREFIX_MAP:
        if norm.startswith(prefix):
            norm = full + norm[len(prefix):]
            break

    for pat, repl in _INTERNAL_ABBREV_RE:
        norm = pat.sub(repl, norm)

    norm = " ".join(norm.split())
    return norm or f"coord_{round(float(lat or 0.0), 3)}_{round(float(lng or 0.0), 3)}"


def normalize_stop_key(address: str, lat: float = 0.0, lng: float = 0.0) -> str:
    """
    Gera a chave canônica de PARADA (logradouro normalizado + número do imóvel).
    Unifica variações como 'R Bolívar, 7' e 'Rua Bolivar, 7' numa única parada ('rua bolivar|7').
    """
    raw = (address or "").strip()
    if not raw or raw.lower() == "unknown":
        return f"coord_{round(float(lat or 0.0), 4)}_{round(float(lng or 0.0), 4)}"

    s_key = normalize_street_key(raw, lat, lng)
    if s_key.startswith("coord_"):
        return f"coord_{round(float(lat or 0.0), 4)}_{round(float(lng or 0.0), 4)}"

    num = extract_house_number(raw)
    if num is not None:
        return f"{s_key}|{num}"
    return s_key


def clean_display_address(raw_address: str) -> str:
    """
    Limpa um endereço bruto para exibição e armazenamento consistente:
    - Padroniza prefixo inicial ('R.'/'R ' -> 'Rua ', 'Av.' -> 'Avenida ', etc.)
    - Remove complementos após número (apt, bloco, loja, observações entre parênteses)
    - Mantém 'Logradouro, Número' limpo.
    """
    if not raw_address:
        return ""

    address = " ".join(str(raw_address).strip().split())
    parts = address.split(",", 2)

    street_part = parts[0].strip()
    street_part = re.sub(r"\s*/.*$", "", street_part)
    street_part = re.sub(r"\s*\(.*?\)", " ", street_part).replace("(", " ").replace(")", " ")
    street_part = _COMPLEMENT_TAIL_RE.sub("", street_part)
    street_part = _NUMBER_LABEL_TAIL_RE.sub("", street_part).strip()

    for pat, repl in _DISPLAY_PREFIX_RE:
        if pat.search(street_part):
            street_part = pat.sub(repl, street_part, count=1)
            break

    street_part = " ".join(street_part.split())

    if len(parts) < 2:
        # Tenta extrair número se vier sem vírgula no final (ex: "R Bolívar 7")
        num_inline = re.search(r"^(.*?)\s+(?:n[º°o.]*\s*)?(\d{1,5}[A-Za-z]?)$", street_part, flags=re.IGNORECASE)
        if num_inline and num_inline.group(1).strip():
            return f"{num_inline.group(1).strip()}, {num_inline.group(2)}"
        return street_part

    number_part = parts[1].strip()
    number_part = re.sub(r"^n[º°o.]*\s*", "", number_part, flags=re.IGNORECASE)
    number_match = re.match(r"^(\d+[A-Za-z]?)", number_part)
    if number_match:
        building_number = number_match.group(1)
    else:
        building_number = number_part.split()[0] if " " in number_part else number_part

    if not building_number:
        return street_part
    return f"{street_part}, {building_number}"


def _median(values: List[float]) -> float:
    s = sorted(values)
    n = len(s)
    if n == 0:
        return 0.0
    mid = n // 2
    if n % 2 == 1:
        return s[mid]
    return 0.5 * (s[mid - 1] + s[mid])


def detect_suspicious_pins(
    points: Iterable[Any],
    min_street_points: int = 3,
    min_deviation_m: float = 180.0,
) -> List[Dict[str, Any]]:
    """
    Detecta coordenadas suspeitas (outliers de geocodificação) na importação do romaneio.

    Critério:
    - Agrupa paradas com coordenadas válidas pelo logradouro normalizado (`normalize_street_key`).
    - Em ruas com >= `min_street_points` números distintos, estima o eixo geográfico
      crescente da rua (usando mediana dos vetores unitários entre pares de números)
      de forma robusta (leave-one-out).
    - Sinaliza o pino quando:
      1. A distância perpendicular ao eixo da rua excede `min_deviation_m`; OU
      2. A posição projetada ao longo da rua contradiz a ordem numérica dos vizinhos
         por mais de `min_deviation_m` (ex.: Rua Sá Ferreira, 25 geocodificada do lado
         oposto da rua em relação aos números 40, 80, 120); OU
      3. Em uma extremidade numérica, há salto extremo incompatível com o espaçamento
         dos outros números da mesma rua.
    """
    # 1. Agrupa por rua -> número -> lista de registros originais
    street_groups: Dict[str, Dict[int, List[Dict[str, Any]]]] = {}

    for p in points:
        if isinstance(p, dict):
            addr = str(p.get("address") or "")
            lat = float(p.get("lat") or 0.0)
            lng = float(p.get("lng") if p.get("lng") is not None else (p.get("lon") or 0.0))
            pkg_id = str(p.get("package_id") or p.get("id") or "")
        else:
            addr = str(getattr(p, "address", "") or "")
            lat = float(getattr(p, "lat", 0.0) or 0.0)
            lng = float(getattr(p, "lng", 0.0) or 0.0)
            pkg_id = str(getattr(p, "package_id", "") or "")

        if abs(lat) < 0.01 or abs(lng) < 0.01:
            continue

        s_key = normalize_street_key(addr, lat, lng)
        if s_key.startswith("coord_"):
            continue

        num = extract_house_number(addr)
        if num is None:
            continue

        street_groups.setdefault(s_key, {}).setdefault(num, []).append({
            "package_id": pkg_id,
            "address": addr,
            "lat": lat,
            "lng": lng,
            "number": num,
        })

    suspicious: List[Dict[str, Any]] = []

    for s_key, num_map in street_groups.items():
        if len(num_map) < min_street_points:
            continue

        # Um representante por número (mediana das coords do mesmo número)
        ordered_stops: List[Dict[str, Any]] = []
        for num in sorted(num_map.keys()):
            items = num_map[num]
            ordered_stops.append({
                "number": num,
                "lat": _median([it["lat"] for it in items]),
                "lng": _median([it["lng"] for it in items]),
                "items": items,
            })

        m = len(ordered_stops)
        ref_lat = _median([st["lat"] for st in ordered_stops])
        ref_lng = _median([st["lng"] for st in ordered_stops])
        m_per_deg_lat = 111_320.0
        m_per_deg_lng = 111_320.0 * math.cos(math.radians(ref_lat))

        xy = [
            ((st["lng"] - ref_lng) * m_per_deg_lng, (st["lat"] - ref_lat) * m_per_deg_lat)
            for st in ordered_stops
        ]

        # Avalia cada parada usando leave-one-out para que o outlier não distorça o eixo da rua
        for idx in range(m):
            others = [j for j in range(m) if j != idx]
            ux_list: List[float] = []
            uy_list: List[float] = []
            rates_m_per_num: List[float] = []

            for a_pos in range(len(others)):
                ia = others[a_pos]
                for b_pos in range(a_pos + 1, len(others)):
                    ib = others[b_pos]
                    dx = xy[ib][0] - xy[ia][0]
                    dy = xy[ib][1] - xy[ia][1]
                    dist = math.hypot(dx, dy)
                    dnum = ordered_stops[ib]["number"] - ordered_stops[ia]["number"]
                    if dist >= 15.0 and dnum > 0:
                        ux_list.append(dx / dist)
                        uy_list.append(dy / dist)
                        rates_m_per_num.append(dist / dnum)

            if not ux_list:
                continue

            ux = _median(ux_list)
            uy = _median(uy_list)
            norm_u = math.hypot(ux, uy)
            if norm_u < 1e-6:
                continue
            ux /= norm_u
            uy /= norm_u

            # Centro robusto dos demais pontos
            cx = _median([xy[j][0] for j in others])
            cy = _median([xy[j][1] for j in others])

            def _proj(j: int) -> float:
                return (xy[j][0] - cx) * ux + (xy[j][1] - cy) * uy

            def _perp(j: int) -> float:
                return abs(-(xy[j][0] - cx) * uy + (xy[j][1] - cy) * ux)

            proj_i = _proj(idx)
            perp_i = _perp(idx)
            reason: Optional[str] = None
            deviation_m = 0.0
            neighbor_ref = ""

            # 1) Desvio perpendicular fora do eixo da rua
            if perp_i >= min_deviation_m:
                reason = f"Pino a {round(perp_i)} m fora do eixo da rua '{s_key}'."
                deviation_m = perp_i
            else:
                # 2) Contradição com a ordem numérica dos vizinhos na rua
                if 0 < idx < m - 1:
                    p_prev = _proj(idx - 1)
                    p_next = _proj(idx + 1)
                    low_b = min(p_prev, p_next)
                    high_b = max(p_prev, p_next)
                    if proj_i < low_b - min_deviation_m:
                        deviation_m = low_b - proj_i
                        neighbor_ref = f"entre nº {ordered_stops[idx - 1]['number']} e {ordered_stops[idx + 1]['number']}"
                        reason = f"Posição contradiz a ordem numérica ({neighbor_ref}, desvio ~{round(deviation_m)} m)."
                    elif proj_i > high_b + min_deviation_m:
                        deviation_m = proj_i - high_b
                        neighbor_ref = f"entre nº {ordered_stops[idx - 1]['number']} e {ordered_stops[idx + 1]['number']}"
                        reason = f"Posição contradiz a ordem numérica ({neighbor_ref}, desvio ~{round(deviation_m)} m)."
                elif idx == 0:
                    p_next = _proj(1)
                    # Como números crescem na direção +u, nº menor não deve ficar muito adiante do próximo
                    if proj_i > p_next + min_deviation_m:
                        deviation_m = proj_i - p_next
                        neighbor_ref = f"nº {ordered_stops[1]['number']}"
                        reason = f"Nº {ordered_stops[0]['number']} está {round(deviation_m)} m após o {neighbor_ref} (ordem invertida)."
                    else:
                        # Checa salto extremo para trás incompatível com a densidade dos outros números
                        gap_m = p_next - proj_i
                        dnum = max(1, ordered_stops[1]["number"] - ordered_stops[0]["number"])
                        med_rate = _median(rates_m_per_num) if rates_m_per_num else 2.5
                        expected_max = max(min_deviation_m * 1.5, dnum * max(med_rate * 2.5, 3.0) + min_deviation_m)
                        if gap_m > expected_max:
                            deviation_m = gap_m - expected_max + min_deviation_m
                            neighbor_ref = f"nº {ordered_stops[1]['number']}"
                            reason = f"Distância anômala ({round(gap_m)} m) até o vizinho {neighbor_ref}."
                else:
                    # idx == m - 1 (maior número da rua)
                    p_prev = _proj(m - 2)
                    if proj_i < p_prev - min_deviation_m:
                        deviation_m = p_prev - proj_i
                        neighbor_ref = f"nº {ordered_stops[m - 2]['number']}"
                        reason = f"Nº {ordered_stops[-1]['number']} está {round(deviation_m)} m antes do {neighbor_ref} (ordem invertida)."
                    else:
                        gap_m = proj_i - p_prev
                        dnum = max(1, ordered_stops[-1]["number"] - ordered_stops[-2]["number"])
                        med_rate = _median(rates_m_per_num) if rates_m_per_num else 2.5
                        expected_max = max(min_deviation_m * 1.5, dnum * max(med_rate * 2.5, 3.0) + min_deviation_m)
                        if gap_m > expected_max:
                            deviation_m = gap_m - expected_max + min_deviation_m
                            neighbor_ref = f"nº {ordered_stops[m - 2]['number']}"
                            reason = f"Distância anômala ({round(gap_m)} m) até o vizinho {neighbor_ref}."

            if reason:
                for it in ordered_stops[idx]["items"]:
                    suspicious.append({
                        "package_id": it["package_id"],
                        "address": it["address"],
                        "street": s_key,
                        "number": it["number"],
                        "lat": it["lat"],
                        "lng": it["lng"],
                        "deviation_m": round(deviation_m, 1),
                        "expected_neighbor": neighbor_ref,
                        "reason": reason,
                    })

    suspicious.sort(key=lambda x: x["deviation_m"], reverse=True)
    return suspicious
