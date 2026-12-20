# -*- coding: utf-8 -*-
import asyncio
import unittest
from datetime import datetime
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from bot_multidelivery.models import DeliveryPoint
from bot_multidelivery.routers.logistic import (
    _resolve_and_persist_base,
    optimize_routes,
    save_creative_routes,
)
from bot_multidelivery.routers.session import set_session_base
from bot_multidelivery.schemas_models import (
    CreativeRouteInput,
    OptimizeInput,
    SaveCreativeRoutesInput,
    SetBaseInput,
)
from bot_multidelivery.session import DailySession, Romaneio, session_manager


def _make_copacabana_session(session_id: str = "test_base_sess") -> DailySession:
    pts = [
        DeliveryPoint(
            package_id="p1",
            romaneio_id="rom1",
            address="Rua Bolívar, 100",
            lat=-22.9765,
            lng=-43.1905,
        ),
        DeliveryPoint(
            package_id="p2",
            romaneio_id="rom1",
            address="Rua Barata Ribeiro, 540",
            lat=-22.9712,
            lng=-43.1881,
        ),
        DeliveryPoint(
            package_id="p3",
            romaneio_id="rom1",
            address="Rua Figueiredo de Magalhães, 300",
            lat=-22.9685,
            lng=-43.1862,
        ),
    ]
    sess = DailySession(
        session_id=session_id,
        session_name="Teste Base Copacabana",
        date="2026-12-19",
        period="manhã",
        base_lat=0.0,
        base_lng=0.0,
        romaneios=[Romaneio(id="rom1", uploaded_at=datetime.now(), points=pts, filename="copa.xlsx")],
    )
    return sess


class TestBaseLocationRouting(unittest.TestCase):
    def setUp(self):
        self.sess = _make_copacabana_session()
        session_manager.active_sessions[self.sess.session_id] = self.sess
        session_manager.current_session_id = self.sess.session_id

    def tearDown(self):
        session_manager.active_sessions.pop(self.sess.session_id, None)
        if session_manager.current_session_id == self.sess.session_id:
            session_manager.current_session_id = None

    def test_optimize_routes_uses_and_persists_requested_base(self):
        copa_lat, copa_lng = -22.96647, -43.18888
        captured_divider_base = []
        captured_opt_bases = []

        orig_init = None
        from bot_multidelivery.clustering import TerritoryDivider

        orig_init = TerritoryDivider.__init__

        def spy_init(self_div, base_lat, base_lng, *args, **kwargs):
            captured_divider_base.append((base_lat, base_lng))
            return orig_init(self_div, base_lat, base_lng, *args, **kwargs)

        async def fake_optimize(points, b_lat, b_lng, vehicle="bike", return_to_base=False, **kwargs):
            captured_opt_bases.append((b_lat, b_lng))
            return {
                "ordered_points": list(points),
                "vehicle": vehicle,
                "distance_km": 1.2,
                "estimated_duration_min": 8.0,
                "unique_stops_count": len(points),
                "geometry": None,
            }

        payload = OptimizeInput(
            session_id=self.sess.session_id,
            num_deliverers=2,
            vehicle="bike",
            strategy="loop",
            balance_mode="equal",
            base_lat=copa_lat,
            base_lng=copa_lng,
            base_address="Base Copacabana",
        )

        with patch.object(session_manager, "_auto_save"), \
             patch.object(TerritoryDivider, "__init__", spy_init), \
             patch("bot_multidelivery.routers.logistic.optimize_subroute_points", side_effect=fake_optimize):
            res = asyncio.run(optimize_routes(payload))

        self.assertEqual(res["status"], "success")
        self.assertAlmostEqual(res["base_lat"], copa_lat, places=5)
        self.assertAlmostEqual(res["base_lng"], copa_lng, places=5)
        self.assertAlmostEqual(self.sess.base_lat, copa_lat, places=5)
        self.assertAlmostEqual(self.sess.base_lng, copa_lng, places=5)
        self.assertEqual(self.sess.base_address, "Base Copacabana")
        self.assertEqual(captured_divider_base, [(copa_lat, copa_lng)])
        self.assertTrue(len(captured_opt_bases) >= 1)
        for b_lat, b_lng in captured_opt_bases:
            self.assertAlmostEqual(b_lat, copa_lat, places=5)
            self.assertAlmostEqual(b_lng, copa_lng, places=5)

    def test_set_session_base_endpoint_and_validation(self):
        with patch.object(session_manager, "_auto_save"):
            res = asyncio.run(
                set_session_base(
                    SetBaseInput(
                        session_id=self.sess.session_id,
                        base_lat=-22.9711,
                        base_lng=-43.1822,
                        base_address="GPS Atual",
                    )
                )
            )
        self.assertEqual(res["status"], "success")
        self.assertAlmostEqual(self.sess.base_lat, -22.9711, places=4)
        self.assertAlmostEqual(self.sess.base_lng, -43.1822, places=4)
        self.assertEqual(self.sess.base_address, "GPS Atual")

        with self.assertRaises(HTTPException) as ctx:
            asyncio.run(
                set_session_base(
                    SetBaseInput(
                        session_id=self.sess.session_id,
                        base_lat=0.0,
                        base_lng=0.0,
                    )
                )
            )
        self.assertEqual(ctx.exception.status_code, 400)

    def test_creative_save_uses_requested_base(self):
        copa_lat, copa_lng = -22.96647, -43.18888
        captured_opt_bases = []

        async def fake_optimize(points, b_lat, b_lng, vehicle="bike", return_to_base=False, **kwargs):
            captured_opt_bases.append((b_lat, b_lng))
            return {
                "ordered_points": list(points),
                "vehicle": vehicle,
                "distance_km": 1.0,
                "estimated_duration_min": 6.0,
                "unique_stops_count": len(points),
                "geometry": None,
            }

        payload = SaveCreativeRoutesInput(
            session_id=self.sess.session_id,
            vehicle="bike",
            return_to_base=True,
            base_lat=copa_lat,
            base_lng=copa_lng,
            base_address="Base Manual",
            routes=[CreativeRouteInput(id="CREATIVE_1", color="#10B981", package_ids=["p1", "p2"])],
        )

        with patch.object(session_manager, "_auto_save"), \
             patch("bot_multidelivery.routers.logistic.optimize_subroute_points", side_effect=fake_optimize):
            res = asyncio.run(save_creative_routes(payload))

        self.assertEqual(res["status"], "success")
        self.assertEqual(captured_opt_bases, [(copa_lat, copa_lng)])
        self.assertAlmostEqual(self.sess.base_lat, copa_lat, places=5)
        self.assertAlmostEqual(self.sess.base_lng, copa_lng, places=5)

    def test_resolve_base_falls_back_to_points_centroid_not_centro(self):
        pts = self.sess.romaneios[0].points
        lat, lng = _resolve_and_persist_base(self.sess, points=pts)
        # Centroide de Copacabana (~-22.972, -43.188), nunca Centro (-22.9068, -43.1729)
        self.assertLess(lat, -22.96)
        self.assertLess(lng, -43.18)


if __name__ == "__main__":
    unittest.main()
