import math
import unittest

from bot_multidelivery.clustering import TerritoryDivider
from bot_multidelivery.models import DeliveryPoint
from bot_multidelivery.services.street_sequencer import (
    build_street_segments,
    sequence_stops_by_street,
)


class StreetSequencerTests(unittest.TestCase):
    def test_both_sides_of_street_stay_together_in_monotonic_order(self):
        # Simula uma rua com números pares e ímpares misturados e leve ruído de GPS entre os lados
        nodes = [
            {"address": "Base", "lat": -22.9490, "lng": -43.1865},
            {"address": "Rua Voluntários da Pátria, 127", "lat": -22.95186, "lng": -43.18562},
            {"address": "Rua Voluntários da Pátria, 45", "lat": -22.95113, "lng": -43.18336},
            {"address": "Rua Voluntários da Pátria, 114", "lat": -22.95170, "lng": -43.18570},
            {"address": "Rua Voluntários da Pátria, 128", "lat": -22.95193, "lng": -43.18613},
            {"address": "Rua Voluntários da Pátria, 30", "lat": -22.95048, "lng": -43.18262},
            {"address": "Rua General Polidoro, 15", "lat": -22.95248, "lng": -43.18264},
            {"address": "Rua General Polidoro, 20", "lat": -22.95226, "lng": -43.18279},
        ]
        n = len(nodes)
        # Matriz simétrica baseada em distância euclidiana (bike / livre)
        dist_m = [[0.0] * n for _ in range(n)]
        dur_sec = [[0.0] * n for _ in range(n)]
        for i in range(n):
            for j in range(n):
                if i != j:
                    d = math.hypot(
                        (nodes[i]["lat"] - nodes[j]["lat"]) * 111320,
                        (nodes[i]["lng"] - nodes[j]["lng"]) * 102000,
                    )
                    dist_m[i][j] = d
                    dur_sec[i][j] = d / 3.3

        order = sequence_stops_by_street(
            nodes, list(range(1, n)), dur_sec, dist_m, vehicle="bike", start_node=0
        )

        # Todas as paradas da Voluntários devem vir juntas, em ordem monotônica (128..30)
        vol_indices = [nodes[i]["address"] for i in order[:5]]
        self.assertEqual(
            vol_indices,
            [
                "Rua Voluntários da Pátria, 128",
                "Rua Voluntários da Pátria, 127",
                "Rua Voluntários da Pátria, 114",
                "Rua Voluntários da Pátria, 45",
                "Rua Voluntários da Pátria, 30",
            ],
        )
        # E General Polidoro deve vir logo em seguida (sem misturar ruas)
        self.assertTrue(all("General Polidoro" in nodes[i]["address"] for i in order[5:]))

    def test_car_respects_one_way_direction_of_street(self):
        # Rua de mão única: 10 -> 50 -> 100 é a favor da mão; 100 -> 10 exige volta no quarteirão (1200 m)
        nodes = [
            {"address": "Base", "lat": -22.9500, "lng": -43.1860},
            {"address": "Rua Teste, 100", "lat": -22.9505, "lng": -43.1840},
            {"address": "Rua Teste, 10", "lat": -22.9505, "lng": -43.1858},
            {"address": "Rua Teste, 50", "lat": -22.9505, "lng": -43.1849},
        ]
        n = len(nodes)
        dist_m = [[0.0] * n for _ in range(n)]
        dur_sec = [[0.0] * n for _ in range(n)]
        for i in range(n):
            for j in range(n):
                if i == j:
                    continue
                # Se for contra a mão (lng menor = oeste, exceto saindo da base para qualquer ponto)
                if i > 0 and j > 0 and nodes[j]["lng"] < nodes[i]["lng"]:
                    d = 1200.0
                else:
                    d = abs(nodes[j]["lng"] - nodes[i]["lng"]) * 102000 + 20.0
                dist_m[i][j] = d
                dur_sec[i][j] = d / 6.0

        order = sequence_stops_by_street(
            nodes, [1, 2, 3], dur_sec, dist_m, vehicle="car", start_node=0
        )
        self.assertEqual([nodes[i]["address"] for i in order], [
            "Rua Teste, 10",
            "Rua Teste, 50",
            "Rua Teste, 100",
        ])

    def test_long_avenue_splits_when_gap_exceeds_limit(self):
        nodes = [
            {"address": "Praia Botafogo, 472", "lat": -22.9497, "lng": -43.1822},
            {"address": "Praia Botafogo, 528", "lat": -22.9520, "lng": -43.1814},
        ]
        segs = build_street_segments(nodes, [0, 1], split_gap_m=200.0)
        self.assertEqual(len(segs), 2)

    def test_balanced_strategy_routes_to_loop_without_error(self):
        pts = [
            DeliveryPoint("Rua A, 10", -22.951, -43.185, "r1", "p1"),
            DeliveryPoint("Rua A, 20", -22.9512, -43.1848, "r1", "p2"),
            DeliveryPoint("Rua B, 10", -22.953, -43.181, "r1", "p3"),
            DeliveryPoint("Rua B, 20", -22.9532, -43.1808, "r1", "p4"),
        ]
        div = TerritoryDivider(-22.8938, -43.2229, mode="car")
        clusters = div.divide_into_clusters(pts, k=2, strategy="balanced")
        self.assertEqual(len(clusters), 2)
        self.assertEqual(sum(len(c.points) for c in clusters), 4)


if __name__ == "__main__":
    unittest.main()
