import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from bot_multidelivery.services import google_routes_service as grs


class GoogleRoutesCacheAndRetryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_path = grs._MATRIX_CACHE_PATH
        grs._MATRIX_CACHE_PATH = Path(self._tmp.name) / "google_matrix_cache.json"
        grs._memory_matrix_cache = {}

    def tearDown(self):
        grs._MATRIX_CACHE_PATH = self._orig_path
        grs._memory_matrix_cache = None
        self._tmp.cleanup()

    async def test_429_retry_and_cache_reuse(self):
        coords = [(-22.9500, -43.1850), (-22.9510, -43.1840)]
        ok_payload = [
            {
                "originIndex": 0,
                "destinationIndex": 1,
                "condition": "ROUTE_EXISTS",
                "distanceMeters": 250,
                "duration": "45s",
            },
            {
                "originIndex": 1,
                "destinationIndex": 0,
                "condition": "ROUTE_EXISTS",
                "distanceMeters": 300,
                "duration": "55s",
            },
        ]

        resp_429 = MagicMock(status_code=429, text="Quota exceeded")
        resp_200 = MagicMock(status_code=200)
        resp_200.json.return_value = ok_payload

        fake_client = AsyncMock()
        fake_client.post = AsyncMock(side_effect=[resp_429, resp_200])
        fake_client.__aenter__ = AsyncMock(return_value=fake_client)
        fake_client.__aexit__ = AsyncMock(return_value=False)

        with patch.object(grs, "get_google_maps_api_key", return_value="fake-key"), \
             patch.object(grs.httpx, "AsyncClient", return_value=fake_client), \
             patch.object(grs.asyncio, "sleep", new=AsyncMock()):
            res1 = await grs.compute_google_matrix_async(coords, vehicle="car")
            self.assertIsNotNone(res1)
            dist_km, dur_min = res1
            self.assertAlmostEqual(dist_km[0][1], 0.25)
            self.assertAlmostEqual(dur_min[0][1], 0.75)
            self.assertEqual(fake_client.post.call_count, 2)

            # Segunda chamada deve ser 100% atendida pelo cache (nenhuma nova chamada HTTP)
            res2 = await grs.compute_google_matrix_async(coords, vehicle="car")
            self.assertIsNotNone(res2)
            self.assertEqual(fake_client.post.call_count, 2)


if __name__ == "__main__":
    unittest.main()
