# -*- coding: utf-8 -*-
"""
Testes unitários para:
- Normalização unificada de endereços e detecção de pinos suspeitos (outliers)
- Micro-bolsões reais via Union-Find (<= 95 m) sem corte artificial de grade
- Correção do ping-pong, trava de salto (gap penalty) e balance_mode em _divide_by_loop
- Preservação de return_to_base no Route / persistência / subroute_optimizer
- Remoção do método legado enforce_disjoint_street_segments
"""
import asyncio
import importlib.util
import json
import sys
import tempfile
import types
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Permite rodar os testes puros de algoritmos mesmo em ambientes sem dependências opcionais instaladas
for _opt_mod in ("openpyxl", "numpy", "requests", "httpx", "dotenv", "aiohttp", "aiohttp_cors"):
    if _opt_mod not in sys.modules and importlib.util.find_spec(_opt_mod) is None:
        _stub = types.ModuleType(_opt_mod)
        if _opt_mod == "dotenv":
            _stub.load_dotenv = lambda *a, **kw: False
        elif _opt_mod == "aiohttp":
            _stub.web = MagicMock()
        elif _opt_mod == "aiohttp_cors":
            _stub.setup = MagicMock()
            _stub.ResourceOptions = MagicMock()
        sys.modules[_opt_mod] = _stub

if "bot_multidelivery.database" not in sys.modules and importlib.util.find_spec("sqlalchemy") is None:
    _db_stub = types.ModuleType("bot_multidelivery.database")
    _db_stub.db_manager = MagicMock(is_connected=False)
    _db_stub.SessionDB = MagicMock()
    _db_stub.RouteDB = MagicMock()
    _db_stub.PackageDB = MagicMock()
    _db_stub.DelivererDB = MagicMock()
    _db_stub.SoloRouteDB = MagicMock()
    _db_stub.generate_session_name = lambda d, p: f"{d} {p}"
    sys.modules["bot_multidelivery.database"] = _db_stub

from bot_multidelivery.models import DeliveryPoint
from bot_multidelivery.utils.address_normalizer import (
    clean_display_address,
    detect_suspicious_pins,
    extract_house_number,
    haversine_meters,
    normalize_stop_key,
    normalize_street_key,
)
from bot_multidelivery.parsers.shopee_parser import clean_destination_address
from bot_multidelivery.clustering import TerritoryDivider
from bot_multidelivery.services.subroute_optimizer import (
    group_ordered_points_into_stops,
    optimize_subroute_points,
)
from bot_multidelivery.session import DailySession, Route
from bot_multidelivery.session_persistence import SessionStore


def _make_pt(pid: str, address: str, lat: float, lng: float) -> DeliveryPoint:
    return DeliveryPoint(
        address=address,
        lat=lat,
        lng=lng,
        romaneio_id="rom_test",
        package_id=pid,
    )


class TestAddressNormalizerAndOutliers(unittest.TestCase):
    def test_unifies_street_and_stop_variants(self):
        """'R Bolívar, 7' e 'Rua Bolivar, 7' devem gerar a mesma parada canônica."""
        variants = [
            "R Bolívar, 7",
            "Rua Bolivar, 7",
            "R. Bolívar, 7, Apt 201",
            "Rua Bolívar, 7 - Copacabana",
        ]
        keys = {normalize_stop_key(v, -22.976, -43.190) for v in variants}
        self.assertEqual(keys, {"rua bolivar|7"})
        self.assertEqual(normalize_street_key("Av. N. S. de Copacabana, 500"), "avenida nossa senhora de copacabana")
        self.assertEqual(normalize_street_key("Rua Prof. Álvaro Rodrigues/ Easy Botafogo, 120"), "rua professor alvaro rodrigues")
        self.assertEqual(extract_house_number("Rua Barata Ribeiro, 540 - 22040-002"), 540)
        self.assertEqual(clean_destination_address("R Bolívar, 7, Portaria"), "Rua Bolívar, 7")
        self.assertEqual(clean_display_address("Av. Atlântica, 1702, Bloco B (deixar portaria)"), "Avenida Atlântica, 1702")

    def test_clustering_and_optimizer_merge_bolivar_7_into_single_stop(self):
        pts = [
            _make_pt("p1", "R Bolívar, 7", -22.97610, -43.19010),
            _make_pt("p2", "Rua Bolivar, 7", -22.97612, -43.19011),
            _make_pt("p3", "Rua Bolívar, 54", -22.97660, -43.19050),
        ]
        divider = TerritoryDivider(-22.96647, -43.18888)
        stops_cluster = divider.group_packages_by_address(pts)
        self.assertEqual(len(stops_cluster), 2)
        self.assertEqual(sorted(s.package_count for s in stops_cluster), [1, 2])

        stops_opt = group_ordered_points_into_stops(pts)
        self.assertEqual(len(stops_opt), 2)
        self.assertEqual(stops_opt[0]["packages_count"], 2)

    def test_detect_suspicious_pins_flags_sa_ferreira_25_outlier(self):
        """Sinaliza Rua Sá Ferreira, 25 quando sua coordenada contradiz a ordem dos números da rua."""
        pts = [
            # Números normais em progressão leste->oeste ao longo da Sá Ferreira (~80 m entre si)
            _make_pt("ok_40", "Rua Sá Ferreira, 40", -22.98220, -43.19000),
            _make_pt("ok_80", "Rua Sá Ferreira, 80", -22.98220, -43.19080),
            _make_pt("ok_120", "Rua Sá Ferreira, 120", -22.98220, -43.19160),
            _make_pt("ok_160", "Rua Sá Ferreira, 160", -22.98220, -43.19240),
            # Outlier: nº 25 jogado ~400 m além do nº 160 (ordem invertida!)
            _make_pt("bad_25", "Rua Sá Ferreira, 25", -22.98220, -43.19600),
        ]
        flagged = detect_suspicious_pins(pts)
        flagged_ids = [f["package_id"] for f in flagged]
        self.assertIn("bad_25", flagged_ids)
        self.assertEqual(flagged_ids, ["bad_25"])
        self.assertGreater(flagged[0]["deviation_m"], 250.0)


class TestLoopClusteringAndMicroPockets(unittest.TestCase):
    def test_micro_pockets_preserve_short_streets_across_grid_boundary(self):
        """Ruas curtas atravessando fronteira de round(lat, 3) (ex: -22.9775) não devem ser partidas."""
        pts = []
        # Rua Almirante Gonçalves: 4 pts em -22.9774 + 2 pts em -22.9776 (~22 m de distância)
        for i in range(4):
            pts.append(_make_pt(f"ag_a_{i}", f"Rua Almirante Gonçalves, {10 + i * 2}", -22.97740, -43.19050))
        for i in range(2):
            pts.append(_make_pt(f"ag_b_{i}", f"Rua Almirante Gonçalves, {20 + i * 2}", -22.97760, -43.19055))

        # Rua Bolívar: 3 pts em -22.9764 + 2 pts em -22.9766 (~22 m de distância)
        for i in range(3):
            pts.append(_make_pt(f"bol_a_{i}", f"R Bolívar, {7 + i * 2}", -22.97640, -43.18950))
        for i in range(2):
            pts.append(_make_pt(f"bol_b_{i}", f"Rua Bolivar, {17 + i * 2}", -22.97660, -43.18955))

        # Avenida longa com 2 pontos separados por ~500 m (deve virar 2 micro-bolsões)
        pts.append(_make_pt("av_1", "Av. Nossa Senhora de Copacabana, 200", -22.96800, -43.18400))
        pts.append(_make_pt("av_2", "Av. Nossa Senhora de Copacabana, 900", -22.97250, -43.18700))

        blocks = TerritoryDivider._build_micro_pockets(pts, radius_m=95.0)
        by_street = {}
        for b in blocks:
            by_street.setdefault(b["street"], []).append(b["w"])

        self.assertEqual(by_street["rua almirante goncalves"], [6])
        self.assertEqual(by_street["rua bolivar"], [5])
        self.assertEqual(sorted(by_street["avenida nossa senhora de copacabana"]), [1, 1])

    def test_loop_no_ping_pong_and_blocks_369m_jump(self):
        """
        Reproduz o cenário de 94 pacotes em Copacabana (K=3, base -22.96647, -43.18888):
        - Bloco pesado Djalma Ulrich (w=13) na zona Sul;
        - Bloco Domingos Ferreira 192 (w=2) a ~99 m do Meio e ~369 m do Norte;
        - Garante ausência de ping-pong, sem regressão de spread e bloqueio do salto de 369 m.
        """
        base_lat, base_lng = -22.96647, -43.18888
        pts = []
        seq = 0

        def add_block(street: str, lat: float, lng: float, count: int):
            nonlocal seq
            for n in range(count):
                seq += 1
                pts.append(_make_pt(f"pkg_{seq}", f"{street}, {10 + n * 2}", lat, lng))

        # Zona Sul (~41 pacotes): inclui Djalma Ulrich (w=13) + blocos próximos
        add_block("Rua Djalma Ulrich", -22.97900, -43.19000, 13)
        add_block("Rua Almirante Gonçalves", -22.98020, -43.19080, 6)
        add_block("Rua Bolívar", -22.97810, -43.19030, 5)
        add_block("Rua Miguel Lemos", -22.97980, -43.19120, 6)
        add_block("Rua Xavier da Silveira", -22.97860, -43.19150, 6)
        add_block("Rua Aires Saldanha", -22.97770, -43.19060, 5)  # borda Sul/Meio

        # Zona Meio (~26 pacotes): inclui Domingos Ferreira 192 (~99 m do Meio, ~369 m do Norte)
        add_block("Rua Domingos Ferreira", -22.97400, -43.18800, 2)
        add_block("Rua Santa Clara", -22.97485, -43.18820, 8)   # ~97 m de Domingos Ferreira
        add_block("Rua Constante Ramos", -22.97560, -43.18880, 8)
        add_block("Rua Barata Ribeiro", -22.97620, -43.18920, 8)

        # Zona Norte (~27 pacotes): a ~370 m de Domingos Ferreira (-22.9740, -43.1880)
        add_block("Rua Siqueira Campos", -22.97070, -43.18750, 9)  # ~370 m ao Norte
        add_block("Rua Figueiredo de Magalhães", -22.97020, -43.18690, 9)
        add_block("Rua Tonelero", -22.96950, -43.18780, 9)

        self.assertEqual(len(pts), 94)

        divider = TerritoryDivider(base_lat, base_lng, mode="bike")
        clusters = divider.divide_into_clusters(pts, k=3, strategy="loop", balance_mode="equal")

        sizes = sorted(len(c.points) for c in clusters)
        self.assertEqual(sum(sizes), 94)
        self.assertEqual(len(clusters), 3)
        # Não deve piorar em relação ao cenário [41, 27, 26] (spread 15) nem terminar em [41, 29, 24]
        self.assertLessEqual(max(sizes) - min(sizes), 10, f"Spread excessivo: {sizes}")

        # Verifica que Djalma Ulrich e Almirante Gonçalves não foram partidas entre clusters
        for street_check in ("rua djalma ulrich", "rua almirante goncalves"):
            owners = {
                c.id
                for c in clusters
                for p in c.points
                if normalize_street_key(p.address, p.lat, p.lng) == street_check
            }
            self.assertEqual(len(owners), 1, f"{street_check} foi dividida entre clusters: {owners}")

        # Verifica que Domingos Ferreira (192) ficou junto de Santa Clara (~97 m), e não saltou 370 m pro Norte
        df_cluster = next(c.id for c in clusters if any("Domingos Ferreira" in p.address for p in c.points))
        sc_cluster = next(c.id for c in clusters if any("Santa Clara" in p.address for p in c.points))
        self.assertEqual(df_cluster, sc_cluster, "Domingos Ferreira saltou 370 m para o Norte em vez de ficar no Meio!")

    def test_balance_mode_lighter_far_makes_farthest_cluster_lighter(self):
        """No modo 'lighter_far', o laço mais distante da base deve ficar mais leve que o mais próximo."""
        base_lat, base_lng = -22.96647, -43.18888
        pts = []
        seq = 0
        # 18 micro-bolsões espaçados (5 pacotes cada = 90 pacotes) em linha Sul a partir da base
        for idx in range(18):
            lat = -22.9675 - idx * 0.00105  # ~117 m entre cada bloco
            lng = -43.1888
            for n in range(5):
                seq += 1
                pts.append(_make_pt(f"lf_{seq}", f"Rua Bloco {idx}, {10 + n}", lat, lng))

        divider = TerritoryDivider(base_lat, base_lng, mode="bike")
        clusters_far = divider.divide_into_clusters(pts, k=3, strategy="loop", balance_mode="lighter_far")
        self.assertEqual(sum(len(c.points) for c in clusters_far), 90)

        ordered = sorted(
            clusters_far,
            key=lambda c: haversine_meters(base_lat, base_lng, c.center_lat, c.center_lng),
        )
        nearest_count = len(ordered[0].points)
        farthest_count = len(ordered[-1].points)
        self.assertLessEqual(farthest_count, nearest_count, f"Esperado distante <= próximo, obtido {[len(c.points) for c in ordered]}")
        # Respeita teto máximo global (ceil(30 * 1.15) = 35)
        self.assertLessEqual(max(len(c.points) for c in clusters_far), 35)

    def test_legacy_enforce_disjoint_street_segments_removed(self):
        self.assertFalse(hasattr(TerritoryDivider, "enforce_disjoint_street_segments"))


class TestReturnToBasePersistenceAndOptimizer(unittest.TestCase):
    def test_route_return_to_base_persists_in_json_store(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            store = SessionStore(data_dir=tmpdir)
            store.using_database = False

            sess = DailySession(
                session_id="sess_rtb",
                session_name="Teste Laço",
                date="2026-12-18",
                period="manhã",
                created_at=datetime.now(),
                base_lat=-22.96647,
                base_lng=-43.18888,
                routes=[
                    Route(
                        id="sess_rtb_R1",
                        color="#10B981",
                        vehicle="car",
                        return_to_base=True,
                        optimized_order=[_make_pt("p1", "Rua Bolívar, 7", -22.9761, -43.1901)],
                    )
                ],
            )
            store.save_session(sess)
            loaded = store.load_session("sess_rtb")
            self.assertIsNotNone(loaded)
            self.assertEqual(len(loaded.routes), 1)
            self.assertTrue(loaded.routes[0].return_to_base)
            self.assertEqual(loaded.routes[0].vehicle, "car")

    def test_optimize_subroute_points_merges_normalized_stops_and_distinct_end_base(self):
        pts = [
            _make_pt("p1", "R Bolívar, 7", -22.97610, -43.19010),
            _make_pt("p2", "Rua Bolivar, 7", -22.97612, -43.19011),
            _make_pt("p3", "Rua Santa Clara, 100", -22.97480, -43.18820),
        ]

        fake_osrm = MagicMock()
        fake_osrm.get_distance_matrix_async = AsyncMock(
            return_value=MagicMock(fallback_used=True, distances_km=None, durations_min=None)
        )
        fake_osrm.get_route_geometry_async = AsyncMock(
            return_value=MagicMock(fallback_used=True, distance_km=0.0, duration_min=0.0, geometry=None)
        )

        with patch("bot_multidelivery.services.subroute_optimizer._get_osrm_client", return_value=fake_osrm):
            res = asyncio.run(
                optimize_subroute_points(
                    pts,
                    base_lat=-22.9755,
                    base_lng=-43.1890,
                    vehicle="bike",
                    return_to_base=True,
                    end_lat=-22.96647,
                    end_lng=-43.18888,
                )
            )
        # R Bolívar 7 + Rua Bolivar 7 devem virar 1 parada + Santa Clara = 2 paradas únicas
        self.assertEqual(res["unique_stops_count"], 2)
        self.assertEqual(len(res["ordered_points"]), 3)
        # Geometria consultada deve fechar na base real (-22.96647, -43.18888)
        called_path = fake_osrm.get_route_geometry_async.call_args[0][0]
        self.assertEqual(called_path[-1], (-22.96647, -43.18888))


class TestRealSessionDataSmoke(unittest.TestCase):
    def test_real_copacabana_session_72_packages(self):
        sample_path = ROOT / "data" / "sessions" / "6190ddc7.json"
        if not sample_path.exists():
            self.skipTest("Sessão real de exemplo não encontrada.")
        raw = json.loads(sample_path.read_text(encoding="utf-8"))
        pts = [
            _make_pt(p["package_id"], p["address"], float(p["lat"]), float(p["lng"]))
            for rom in raw.get("romaneios", [])
            for p in rom.get("points", [])
            if p.get("lat") and p.get("lng")
        ]
        divider = TerritoryDivider(raw["base_lat"], raw["base_lng"], mode="bike")
        clusters_eq = divider.divide_into_clusters(pts, k=3, strategy="loop", balance_mode="equal")
        clusters_lf = divider.divide_into_clusters(pts, k=3, strategy="loop", balance_mode="lighter_far")
        self.assertEqual(sum(len(c.points) for c in clusters_eq), len(pts))
        self.assertEqual(sum(len(c.points) for c in clusters_lf), len(pts))


class TestSeparationRebeepAndSessionIsolation(unittest.TestCase):
    def test_barcode_separator_allows_rebeep_after_100_percent_and_route_reset(self):
        from bot_multidelivery.services.barcode_separator import BarcodeSeparator

        sep = BarcodeSeparator()
        sess = DailySession(
            session_id="sess_sep",
            session_name="Separação Teste",
            date="2026-12-18",
            period="manhã",
            routes=[
                Route(
                    id="r_red",
                    color="#FF4444",
                    optimized_order=[
                        _make_pt("PKG1", "R Bolívar, 7", -22.9761, -43.1901),
                        _make_pt("PKG2", "Rua Bolivar, 7", -22.9761, -43.1901),
                    ],
                ),
                Route(
                    id="r_blue",
                    color="#4444FF",
                    optimized_order=[
                        _make_pt("PKG3", "Rua Santa Clara, 100", -22.9748, -43.1882),
                    ],
                ),
            ],
        )

        sep.start_separation_mode(sess)
        self.assertEqual(len(sep.assignments), 3)
        # R Bolívar 7 e Rua Bolivar 7 devem compartilhar parada #1 (2 pacotes na parada)
        self.assertEqual(sep.assignments["PKG1"].position, 1)
        self.assertEqual(sep.assignments["PKG2"].position, 1)
        self.assertEqual(sep.assignments["PKG1"].packages_in_stop, 2)

        # Rodada 1: bipa todos os 3 pacotes (100%)
        for code in ("PKG1", "PKG2", "PKG3"):
            sep.scanned.add(code)
        self.assertEqual(len(sep.scanned), 3)

        # Re-start com preserve_scanned=True NÃO deve limpar assignments nem bloquear rebipe
        sep.start_separation_mode(sess, preserve_scanned=True)
        self.assertTrue(sep.active)
        self.assertEqual(len(sep.assignments), 3)
        self.assertEqual(len(sep.scanned), 3)
        self.assertEqual(sep.assignments["PKG2"].position, 1)

        # Rodada 2: zerar apenas a rota vermelha mantém a azul bipada
        removed = sep.reset_scans(route_id="r_red")
        self.assertEqual(removed, 2)
        self.assertEqual(sep.get_route_progress("r_red"), (0, 2))
        self.assertEqual(sep.get_route_progress("r_blue"), (1, 1))

        # Zerar global limpa tudo mantendo o separador pronto para bipar
        sep.reset_scans()
        self.assertTrue(sep.active)
        self.assertEqual(len(sep.scanned), 0)
        self.assertEqual(len(sep.assignments), 3)

    def test_release_or_delete_clears_current_session_so_import_starts_clean(self):
        from bot_multidelivery.session import SessionManager

        mgr = SessionManager.__new__(SessionManager)
        mgr.active_sessions = {}
        mgr.current_session_id = None
        mgr.admin_state = {}
        mgr.temp_data = {}

        old = DailySession(
            session_id="old_sess",
            session_name="Antiga",
            date="2026-12-18",
            period="manhã",
            is_finalized=False,
        )
        mgr.active_sessions[old.session_id] = old
        mgr.current_session_id = old.session_id

        # Após liberar ou deletar, get_current_session() deve ser None (nunca ressuscitar a antiga)
        mgr.release_session_from_analysis("old_sess")
        self.assertIsNone(mgr.get_current_session())

        with patch("bot_multidelivery.session_persistence.session_store.delete_session", return_value=True):
            mgr.current_session_id = "old_sess"
            mgr.delete_session("old_sess", force=True)
        self.assertIsNone(mgr.get_current_session())
        self.assertNotIn("old_sess", mgr.active_sessions)


if __name__ == "__main__":
    unittest.main()
