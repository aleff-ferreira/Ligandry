"""A device choice must be honoured end to end, even when capacity changes."""
import asyncio
import io
import json
import socket
import tempfile
import threading
import uuid
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TransactionTestCase

import compute
from compute_pool import broker, client, inventory, placement, wire
from . import approvals, capacity, test_approvals as qa
from .models import Screen, Submission


def row():
    return {
        "node": "test", "ok": True, "checked": 123, "engines": ["autodock-gpu", "cellgemma"],
        "cpu_threads": 16, "ram_mib": 64000, "available_mib": 42000, "scratch_free_gib": 240,
        "address": "192.0.2.1", "gpus": [
            {"index": 0, "name": "device A", "uuid": "secret", "device_tag": "c" * 16, "state": "busy",
             "memory_mib": 24000, "free_mib": 20000, "load": 72, "temperature": 60, "pid": 4200},
            {"index": 1, "name": "device B", "device_tag": "d" * 16, "state": "ready",
             "memory_mib": 12000, "free_mib": 11000, "load": 0, "temperature": 26},
        ],
    }


class PlacementTests(SimpleTestCase):
    def test_only_physical_tickets_are_accepted_by_the_broker(self):
        for bad in ("auto", "coordinator:1." + "c" * 16, ".a", "gpu:01", "gpu:2", "node:0.", "a\n", " test", "gpu:1.x", "a:b", "test:1@device", b""):
            with self.subTest(bad=bad), self.assertRaises(wire.ProtocolError):
                placement.parse(bad)
        pin = placement.parse("test:1." + "d" * 16)
        self.assertEqual(pin.label, "test:1")
        self.assertTrue(pin.accepts("test", row()["gpus"][1]))
        self.assertFalse(pin.accepts("test", row()["gpus"][0]))
        self.assertFalse(pin.accepts("other", row()["gpus"][1]))
        self.assertFalse(pin.accepts("test", {"index": 1, "device_tag": "e" * 16}))

    def test_snapshot_is_safe_and_binds_the_ordinal_until_approval(self):
        source = row()
        with patch.object(capacity, "_devices", return_value=(123, [source])):
            fleet = capacity.fleet()
            reading = fleet["nodes"][0]["gpus"][1]
            self.assertEqual(reading["name"], "device B")
            text = json.dumps(fleet)
            for private in ("secret", "pid", "192.0.2.", "device_tag", "d" * 16):
                self.assertNotIn(private, text)
            selection = "test:1@" + reading["revision"]
            self.assertEqual(capacity.resolve(selection, ["autodock-gpu"]), "test:1." + "d" * 16)
            source["gpus"][1]["load"] = 2
            self.assertEqual(capacity.resolve(selection), "test:1." + "d" * 16)
            source["gpus"][1]["device_tag"] = "0" * 16
            with self.assertRaisesRegex(capacity.PlacementError, "changed"):
                capacity.resolve(selection)

    def test_memory_floor_capability_and_freshness_are_rechecked(self):
        source = row()
        with patch.object(capacity, "_devices", return_value=(123, [source])):
            self.assertEqual(capacity.resolve("auto"), "")
            self.assertEqual(capacity.resolve("test", ["cellgemma"]), "test")
            self.assertEqual(capacity.resolve("test:0", ["cellgemma"]), "test:0." + "c" * 16)
            for target, engines, now in [
                ("test:0", ["autodock-gpu"], True), ("test", ["cellgemma"], True),
                ("test:1", ["autodock-gpu", "cellgemma"], False), ("test", ["gnina"], False),
                ("test:3", [], False), ("test:01", [], False), ("test:1@0", [], False),
                ("test:0." + "a" * 16, [], False), ("test@" + "a" * 16, [], False),
                ("other", [], False), (False, [], False), (0, [], False), ("", [], False),
            ]:
                with self.subTest(target=target), self.assertRaises(capacity.PlacementError):
                    capacity.resolve(target, engines, ready_only=now)
            source["ok"] = False
            with self.assertRaisesRegex(capacity.PlacementError, "offline"):
                capacity.resolve("test")

    def test_namespaced_ordinal_is_a_single_physical_device(self):
        first = {"index": 1, "uuid": "first"}
        second = {"index": 1, "uuid": "second"}
        self.assertNotEqual(inventory.device_tag(first), inventory.device_tag(second))
        self.assertEqual(inventory.device_tag(first), inventory.device_tag({**first, "load": 22}))
        self.assertNotIn("uuid", inventory.public_gpu(first))

    def test_broker_refuses_wrong_card_before_passing_any_data(self):
        chosen = "test:1." + "d" * 16
        contacted = []
        offered = row()["gpus"][0]

        @contextmanager
        def connection(node, engine, target):
            contacted.append((node.name, target))
            with socket.socket() as channel:
                yield {"ok": True, "version": wire.VERSION, "node": node.name, "engine": engine, "runtime": node.runtime,
                       "verified_at": 123, "gpu": {**offered, "driver": "535", "capability": "8.9"}}, channel

        with tempfile.TemporaryDirectory() as tmp, patch.object(broker, "connection", connection):
            nodes = [broker.Node(n, "192.0.2.1", Path(tmp), ("autodock-gpu",), "sha256:" + "f" * 64) for n in ("other", "test")]
            self.assertEqual(nodes[1].command("autodock-gpu", target=chosen)[-1], "v1 run autodock-gpu 1 " + "d" * 16)
            with self.assertRaises(wire.ProtocolError):
                nodes[0].command("autodock-gpu", target=chosen)
            path = Path(tmp) / "pool.sock"
            with broker.Broker(path, nodes) as server:
                thread = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
                thread.start()
                try:
                    self.assertIsNone(client.lease(path, "autodock-gpu", chosen))
                    self.assertEqual(contacted, [("test", chosen)])
                    offered = row()["gpus"][1]
                    sock, header = client.lease(path, "autodock-gpu", chosen)
                    with sock:
                        self.assertEqual((header["node"], header["gpu"]["index"]), ("test", 1))
                    self.assertIsNone(client.lease(path, "autodock-gpu", "coordinator"))
                    self.assertEqual(contacted, [("test", chosen)] * 2)
                finally:
                    server.shutdown()
                    thread.join(1)

    def test_remote_timeout_never_borrows_the_coordinator(self):
        left, right = socket.socketpair()
        with left, right, tempfile.TemporaryFile() as lock, patch.object(compute.fcntl, "flock") as take:
            log = io.BytesIO()
            self.assertFalse(compute.reserve(lock, left, log=log, remote=lambda: None, wait=.01, remote_only=True))
            self.assertIn(b"No fallback", log.getvalue())
            take.assert_not_called()


class AssignmentTests(TransactionTestCase):
    call = qa.ApprovalTests.call
    as_user = qa.ApprovalTests.as_user
    submit = qa.ApprovalTests.submit

    def setUp(self):
        self.tester = get_user_model().objects.create_user("tester")
        self.staff = get_user_model().objects.create_user("staff", is_staff=True)
        self.admin = get_user_model().objects.create_user("admin", is_staff=True, is_superuser=True)
        self.station = qa.Station()
        self.addCleanup(self.station.home.rmdir)
        self.source = row()
        for stub in (patch("pilot.gateway.workspaces.acquire", qa.acquiring(self.station)),
                     patch("pilot.capacity._devices", return_value=(123, [self.source])),
                     patch("pilot.approvals.schedule")):
            stub.start()
            self.addCleanup(stub.stop)

    def test_worker_restart_never_repeats_a_running_example(self):
        from pilot.management.commands.work import recover_examples

        for status in ("running", "queued", "awaiting"):
            Screen.objects.create(owner=self.tester, seed=1, molecules=["biotin"], status=status)
        self.assertEqual(recover_examples(), 1)
        self.assertEqual(recover_examples(), 0)
        self.assertCountEqual(Screen.objects.values_list("status", flat=True), ["failed", "queued", "awaiting"])

    async def test_both_forms_of_placement_require_the_active_superuser(self):
        item = (await self.submit()).json()["submission"]["id"]
        for user in (self.tester, self.staff):
            self.assertNotIn("placement", (await self.call(user, "GET", "/api/hosted/session")).json())
            self.assertEqual((await self.call(user, "GET", "/api/operator/devices")).status_code, 403)
            self.assertEqual((await self.call(user, "POST", "/api/runs", headers={"x-ligandry-target": "test:1"}, json={})).status_code, 403)
            answer = await self.call(user, "POST", f"/api/operator/submissions/{item}/approve", json={"target": "test"})
            self.assertEqual(answer.status_code, 403)
        self.assertTrue((await self.call(self.admin, "GET", "/api/hosted/session")).json()["placement"])
        self.assertEqual((await self.call(self.admin, "GET", "/api/operator/devices")).status_code, 200)
        self.assertEqual((await Submission.objects.aget(pk=item)).state, "pending")

    async def test_forged_internal_header_is_dropped_and_direct_run_uses_validated_assignment(self):
        for choice, code, ticket in (("auto", 201, None), ("test:1", 201, "test:1." + "d" * 16), ("test:3", 409, None)):
            called = []

            def respond(req):
                called.append(req.headers.get("x-ligandry-assignment"))
                return httpx.Response(201, stream=httpx.ByteStream(b'{"id":"run"}'))

            with self.subTest(choice=choice):
                async with httpx.AsyncClient(transport=httpx.MockTransport(respond), base_url=qa.ORIGIN) as upstream:
                    upstream.post = AsyncMock(return_value=httpx.Response(200, json=qa.ESTIMATE))
                    with patch.object(self.station, "client", upstream):
                        response = await self.call(self.admin, "POST", "/api/runs",
                                                   headers={"x-ligandry-target": choice, "x-ligandry-assignment": "untrusted"}, json={"plan_id": "p"})
                self.assertEqual(response.status_code, code)
                self.assertEqual(called, [ticket] if code == 201 else [])

    async def test_approval_pins_once_and_completion_leaves_the_active_list(self):
        item = (await self.submit()).json()["submission"]["id"]
        path = f"/api/operator/submissions/{item}/approve"
        for doc in ({"target": "unknown"}, {"deadline_seconds": False}, {"deadline_seconds": 59}, {"deadline_seconds": 31536001}):
            self.assertIn((await self.call(self.admin, "POST", path, json=doc)).status_code, (409, 422))
        answer = await self.call(self.admin, "POST", path, json={"target": "test:1", "deadline_seconds": 3600})
        self.assertEqual(answer.json()["placement"], "test:1")
        self.assertNotIn("d" * 16, answer.text)
        with patch.object(self.station.client, "request", wraps=self.station.client.request) as request:
            await asyncio.gather(approvals.execute(uuid.UUID(item)), approvals.execute(uuid.UUID(item)))
            request.assert_awaited_once()
            self.assertEqual(request.await_args.kwargs["headers"]["x-ligandry-assignment"], "test:1." + "d" * 16)
        sub, = await approvals.running()
        self.station.client.get = AsyncMock(return_value=httpx.Response(200, json={"status": "done"}))
        await approvals.reconcile(sub)
        self.assertEqual(await approvals.running(), [])
        finished = await Submission.objects.aget(pk=item)
        self.assertEqual((finished.state, finished.result["outcome"]), ("finished", "done"))
        self.assertEqual((await self.call(self.admin, "POST", path, json={})).status_code, 409)

    async def test_example_assignment_is_atomic_and_requires_immediately_free_device(self):
        screen = await Screen.objects.acreate(owner=self.tester, seed=1, molecules=["biotin"], status="awaiting", submission=uuid.uuid4())
        sub = await Submission.objects.acreate(owner=self.tester, kind="example", title="x", path="/ligandry/", body_sha=uuid.uuid4().hex * 2, reference=screen.pk)
        path = f"/api/operator/submissions/{sub.pk}/approve"
        self.assertEqual((await self.call(self.admin, "POST", path, json={"target": "test:0"})).status_code, 409)
        await screen.arefresh_from_db()
        self.assertEqual(screen.status, "awaiting")
        self.assertEqual((await self.call(self.admin, "POST", path, json={"target": "test:1"})).status_code, 200)
        await sub.arefresh_from_db()
        await screen.arefresh_from_db()
        self.assertEqual((screen.status, screen.placement, sub.placement), ("queued", "test:1." + "d" * 16, "test:1." + "d" * 16))
        self.assertEqual(sub.result, {"screen_id": str(screen.pk)})
        await Screen.objects.filter(pk=screen.pk).aupdate(status="done")
        await approvals.reconcile(sub)
        await sub.arefresh_from_db()
        self.assertEqual(sub.state, "finished")

    async def test_lost_start_response_is_never_replayed(self):
        item = (await self.submit()).json()["submission"]["id"]
        await self.call(self.admin, "POST", f"/api/operator/submissions/{item}/approve", json={})
        self.station.client.request = AsyncMock(side_effect=httpx.ReadTimeout("after send"))
        await approvals.execute(uuid.UUID(item))
        await approvals.execute(uuid.UUID(item))
        self.station.client.request.assert_awaited_once()
        sub = await Submission.objects.aget(pk=item)
        self.assertEqual((sub.state, sub.error["code"]), ("failed", "DISPATCH_UNCONFIRMED"))
        await Submission.objects.filter(pk=item).aupdate(state="starting")
        await approvals.recover()
        await sub.arefresh_from_db()
        self.assertEqual((sub.state, sub.error["code"]), ("failed", "DISPATCH_UNCONFIRMED"))
