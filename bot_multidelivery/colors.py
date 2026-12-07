# 🎨 PALETA DE CORES PARA SUB-ROTAS E CLUSTERS — DESPACHAÍ ("RADAR URBANO")
# Cores de alto contraste em mapas claros e escuros (sem vermelho puro, reservado para erros/falhas)
DELIVERER_COLORS = [
    '#10B981',  # Esmeralda (Primária Despachaí)
    '#06B6D4',  # Ciano
    '#8B5CF6',  # Violeta
    '#F59E0B',  # Âmbar
    '#38BDF8',  # Azul Céu
    '#EC4899',  # Magenta
    '#FB923C',  # Laranja
    '#818CF8',  # Índigo
]

COLOR_NAMES = {
    '#10B981': '🟢 ESMERALDA',
    '#06B6D4': '💎 CIANO',
    '#8B5CF6': '🟣 VIOLETA',
    '#F59E0B': '🟡 ÂMBAR',
    '#38BDF8': '🔵 AZUL CÉU',
    '#EC4899': '🌸 MAGENTA',
    '#FB923C': '🟠 LARANJA',
    '#818CF8': '🔷 ÍNDIGO',
    # Compatibilidade com rotas salvas anteriormente
    '#3B82F6': '🔵 AZUL',
    '#EF4444': '🔴 VERMELHO',
    '#F97316': '🟠 LARANJA',
    '#14B8A6': '💎 TURQUESA',
}


def get_color_for_index(idx: int) -> str:
    """Retorna cor baseada no índice da sub-rota/entregador"""
    return DELIVERER_COLORS[idx % len(DELIVERER_COLORS)]


def get_color_name(hex_color: str) -> str:
    """Retorna nome amigável da cor"""
    return COLOR_NAMES.get(hex_color, hex_color)
