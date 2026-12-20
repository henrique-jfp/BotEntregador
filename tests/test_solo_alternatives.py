import math
import unittest

from bot_multidelivery.services.street_sequencer import (
    generate_alternative_sequences,
    sequence_stops_by_street,
)


class SoloAlternativesTests(unittest.TestCase):
    def test_generates_distinct_valid_alternatives(self):
        nodes = [
            {"address": "Base", "lat": -22.9500, "lng": -43.1865},
            {"address": "Rua A, 10", "lat": -22.9505, "lng": -43.1858},
            {"address": "Rua A, 20", "lat": -22.9506, "lng": -43.1852},
            {"address": "Rua B, 10", "lat": -22.9518, "lng": -43.1848},
            {"address": "Rua B, 20", "lat": -22.9520, "lng": -43.1842},
            {"address": "Rua C, 10", "lat": -22.9512, "lng": -43.1825},
        ]
        n = len(nodes)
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
                    dur_sec[i][j] = d / 5.0

        stop_nodes = list(range(1, n))
        base_order = sequence_stops_by_street(
            nodes, stop_nodes, dur_sec, dist_m, vehicle="car", start_node=0
        )
        alts = generate_alternative_sequences(
            nodes, stop_nodes, base_order, dur_sec, dist_m, vehicle="car", start_node=0, max_alternatives=2
        )

        self.assertGreaterEqual(len(alts), 1)
        self.assertLessEqual(len(alts), 2)
        for alt in alts:
            self.assertEqual(sorted(alt["order"]), stop_nodes)
            self.assertNotEqual(alt["order"], base_order)
            self.assertTrue(alt["first_streets"])


if __name__ == "__main__":
    unittest.main()
