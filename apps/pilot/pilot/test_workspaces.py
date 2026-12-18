"""Single-process scheduling under concurrent requests and disconnected clients."""
import asyncio
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import httpx

from pilot import workspaces as ws


class WorkspacesTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(ws, "MAX_STATIONS", 2))
        self.enterContext(patch.object(ws, "RESERVE_OPERATOR", False))
        self.enterContext(patch.object(ws, "pool", {}))
        self.enterContext(patch.object(ws, "opening", {}))
        self.enterContext(patch.object(ws, "closing", {}))
        self.start = self.enterContext(patch.object(ws.Station, "start", side_effect=self.make_station))

    async def asyncTearDown(self):
        await ws.shutdown()

    def make_station(self, owner):
        home = self.root / str(owner)
        home.mkdir(exist_ok=True)
        return ws.Station(home, SimpleNamespace(returncode=None, terminate=lambda: None, wait=AsyncMock()), AsyncMock(), time.monotonic())

    async def visit(self, owner):
        async with ws.acquire(owner) as st:
            return st

    async def test_shared_cold_start_is_cancellable_without_blocking_other_accounts(self):
        started, resume = asyncio.Event(), asyncio.Event()

        async def slow(owner):
            if owner == 1:
                started.set()
                await resume.wait()
            return self.make_station(owner)

        self.start.side_effect = slow
        first = asyncio.create_task(self.visit(1))
        try:
            await asyncio.wait_for(started.wait(), 2)
            same = asyncio.create_task(self.visit(1))
            other = await asyncio.wait_for(self.visit(2), 2)
            self.assertEqual(other.home.name, "2")
            self.assertEqual(ws.occupied(), 2)
            with self.assertRaises(ws.Unavailable):
                await self.visit(3)
            first.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await first
        finally:
            resume.set()
        self.assertIs(await same, ws.pool[1])
        self.assertEqual(self.start.await_count, 2)
        self.assertEqual(ws.occupied(), 2)
        self.assertFalse(ws.opening)

    async def test_failed_start_releases_its_slot_and_can_retry(self):
        self.start.side_effect = ws.Unavailable()
        with self.assertRaises(ws.Unavailable):
            await self.visit(1)
        self.assertEqual(ws.occupied(), 0)
        self.start.side_effect = self.make_station
        self.assertIs(await self.visit(1), ws.pool[1])

    async def test_reclaim_only_a_confirmed_idle_station(self):
        busy, idle = await self.visit(1), await self.visit(2)
        busy.last -= ws.IDLE
        idle.last -= ws.IDLE_WHEN_FULL
        busy.client.get.return_value = httpx.Response(200, json=True)
        for response in (httpx.Response(503, json=False), httpx.Response(200, json=0), httpx.Response(200, text="no")):
            idle.client.get.return_value = response
            with self.assertRaises(ws.Unavailable):
                await self.visit(3)
        idle.client.get.return_value = httpx.Response(200, json=False)
        with patch.object(idle, "close", new_callable=AsyncMock) as close:
            await self.visit(3)
            close.assert_awaited_once()
        self.assertEqual(set(ws.pool), {1, 3})

    async def test_recheck_after_a_request_crosses_the_idle_probe(self):
        station = await self.visit(1)
        station.last -= ws.IDLE

        async def probe(*args, **kwargs):
            self.assertIs(await self.visit(1), station)
            return httpx.Response(200, json=False)

        station.client.get.side_effect = probe
        self.assertFalse(await ws._retire(1, station, ws.IDLE))
        async with ws.acquire(1):
            self.assertFalse(await ws._retire(1, station, 0))
        self.assertIs(ws.pool[1], station)

    async def test_guard_the_last_slot_without_wasting_it_if_operator_is_present(self):
        with patch.object(ws, "RESERVE_OPERATOR", True), patch.object(ws, "_includes_superuser", side_effect=lambda ids: 3 in ids):
            await self.visit(1)
            with self.assertRaises(ws.Unavailable):
                await self.visit(2)
            await self.visit(3)
            self.assertEqual(set(ws.pool), {1, 3})
            await ws.shutdown()
            await self.visit(3)
            await self.visit(1)
            self.assertEqual(set(ws.pool), {1, 3})

    async def test_dead_station_replaced_once_while_sharing_its_shutdown(self):
        item = await self.visit(1)
        item.process.returncode = 1
        a, b = await asyncio.gather(self.visit(1), self.visit(1))
        self.assertIs(a, b)
        self.assertIsNot(a, item)
        self.assertEqual(self.start.await_count, 2)
        item.client.aclose.assert_awaited_once()
