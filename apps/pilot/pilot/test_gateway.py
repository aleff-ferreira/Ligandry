import fcntl
import socket
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import httpx
from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase, SimpleTestCase
from django.urls import reverse

from .gateway import account_id, application, payload
from starlette.exceptions import HTTPException
from starlette.requests import Request


class AccountTests(TestCase):
    def test_workbench_rechecks_session_and_signout_revokes_it(self):
        host = settings.BENCH_HOST
        path = reverse("workbench")
        self.assertEqual(self.client.get(path, secure=True, HTTP_HOST=host).status_code, 302)
        owner = get_user_model().objects.create_user("registered")
        self.client.force_login(owner)
        response = self.client.get(path, secure=True, HTTP_HOST=host)
        cookie = response.cookies[settings.BENCH_COOKIE]
        self.assertEqual(response["Location"], "/")
        self.assertEqual(cookie["path"], "/")
        self.assertTrue(cookie["secure"] and cookie["httponly"])
        self.assertEqual(account_id(cookie.value), owner.pk)
        response = self.client.post(reverse("logout"), "action=signout", content_type="application/x-www-form-urlencoded",
                         secure=True, HTTP_HOST=host)
        self.assertEqual(response.status_code, 302)
        self.assertIsNone(account_id(cookie.value))

    def test_parent_domain_never_receives_the_workbench_cookie(self):
        self.client.force_login(get_user_model().objects.create_user("parent"))
        response = self.client.get(reverse("workbench"), secure=True, HTTP_HOST="amazoniaworks.com")
        self.assertNotIn(settings.BENCH_COOKIE, response.cookies)
        self.assertEqual(response["Location"], "https://ligandry.amazoniaworks.com/ligandry/workbench/")


class BridgeTests(SimpleTestCase):
    async def test_authentication_and_origin_checks_are_before_process_start(self):
        origin = "https://" + settings.BENCH_HOST
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application), base_url=origin) as client:
            self.assertEqual((await client.get("/")).headers["location"], "/ligandry/workbench/")
            self.assertEqual((await client.get("/api/system")).status_code, 401)
            self.assertEqual((await client.post("/api/runs", json={})).status_code, 403)
            with patch("pilot.gateway.identity", return_value=9), patch("pilot.gateway.workspaces.acquire") as acquire:
                for path in ("/api/session/links", "/api/install", "/api/libraries/paths", "/api/network/test",
                             "/api/engines/autodock-gpu/selftest", "/api/storage/pick", "/api/export/script"):
                    self.assertEqual((await client.post(path, headers={"origin": origin})).status_code, 403)
                self.assertEqual((await client.get("/api/storage/browse")).status_code, 403)
                acquire.assert_not_called()

    async def test_body_limit_includes_chunked_requests_and_forbids_legacy_launch(self):
        async def check(path, data, status, content_type="application/json"):
            async def receive():
                return {"type": "http.request", "body": data, "more_body": False}
            request = Request({"type": "http", "method": "POST", "headers": [(b"content-type", content_type.encode())]}, receive)
            with self.assertRaises(HTTPException) as refused:
                await payload(request, path)
            self.assertEqual(refused.exception.status_code, status)
        await check("/api/drafts", b"x" * ((1 << 20) + 1), 413)
        await check("/api/runs", b'{"receptor":"/file"}', 422)
        await check("/api/settings", b'{"advanced":{"allow_server_paths":true}}', 403)
        await check("/api/libraries", b"", 403, "multipart/form-data; boundary=sample")
        await check("/api/receptors", b"{}", 403)


class BatchLockTests(SimpleTestCase):
    def test_waiter_cancels_without_taking_a_busy_slot(self):
        from compute import reserve

        with TemporaryDirectory() as temp, ThreadPoolExecutor() as queue:
            path = Path(temp) / "gpu.lock"
            with path.open("a") as example, path.open("rb") as batch:
                fcntl.flock(example, fcntl.LOCK_EX)
                a, b = socket.socketpair(type=socket.SOCK_SEQPACKET)
                with a, b:
                    b.send(b"queued command")
                    pending = queue.submit(reserve, batch, a)
                    with self.assertRaises(TimeoutError):
                        pending.result(timeout=.15)
                    b.close()
                    self.assertFalse(pending.result(timeout=2))
                    self.assertEqual(a.recv(64), b"queued command")

    def test_another_account_can_enter_between_batches(self):
        from compute import reserve

        with TemporaryDirectory() as temp:
            path = Path(temp) / "gpu.lock"
            path.touch()
            a, b = socket.socketpair(type=socket.SOCK_SEQPACKET)
            with a, b, path.open("rb") as other:
                with path.open("rb") as batch:
                    self.assertTrue(reserve(batch, a))
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)


class StationLimitTests(SimpleTestCase):
    def test_plan_limits_are_inclusive_and_preserve_the_reviewed_input(self):
        from copy import deepcopy

        from ligandry.api.errors import LigandryError
        from ligandry.api.runs import _hosted_limits

        engine = {"engine_id": "autodock-gpu", "workers": 2, "seeds": [9], "params": {"nrun": 50}}
        plan = {"box": {"size": [45, 20, 20]}, "engines": [engine]}
        original = deepcopy(plan)
        with patch("ligandry.api.runs.active", return_value=False):
            _hosted_limits(plan, 32)
            for change, count, code in (
                ({}, 33, "STATION_SIZE"),
                ({"box": {"size": [20, 20, 45.1]}}, 1, "STATION_SIZE"),
                ({"engines": []}, 1, "STATION_ENGINE"),
                ({"engines": [dict(engine, workers=3)]}, 1, "STATION_WORKERS"),
                ({"engines": [dict(engine, seeds=[9, 10])]}, 1, "STATION_WORKERS"),
                ({"engines": [dict(engine, params={"nrun": 51})]}, 1, "STATION_LIMIT"),
            ):
                with self.subTest(change=change, count=count), self.assertRaises(LigandryError) as ctx:
                    _hosted_limits({**plan, **change}, count)
                self.assertEqual(ctx.exception.error.code, code)
                self.assertEqual(ctx.exception.status, 422)
        with patch("ligandry.api.runs.active", return_value=True), self.assertRaises(LigandryError) as busy:
            _hosted_limits(plan, 1)
        self.assertEqual(busy.exception.error.code, "STATION_BUSY")
        self.assertEqual(busy.exception.status, 409)
        self.assertEqual(plan, original)


class HostedEngineTests(SimpleTestCase):
    def test_balanced_local_engines_and_bounds(self):
        from ligandry.api.errors import LigandryError
        from ligandry.api.runs import _hosted_limits
        from ligandry.engines.presets import preset
        from compute import MINIMUM

        with patch("ligandry.api.runs.active", return_value=False):
            all_six = [{"engine_id": key, "params": preset(key, "balanced").values} for key in MINIMUM]
            _hosted_limits({"engines": all_six}, 2)
            for key, params in [("boltz2", {"msa": "server"}), ("gnina", {"cpu": 16}),
                                ("dynamicbind", {"python": "/usr/bin/python3"}),
                                ("cellgemma", {"n_samples": 20}), ("vina-gpu", {"opencl_binary_path": "tmp"})]:
                with self.subTest(key=key), self.assertRaises(LigandryError):
                    _hosted_limits({"engines": [{"engine_id": key, "params": params}]}, 1)
            for engines, count in [(all_six, 3), (all_six[:1] * 2, 1)]:
                with self.assertRaises(LigandryError):
                    _hosted_limits({"engines": engines}, count)

    def test_vram_wait_is_cancellable_and_releases_slot(self):
        from compute import reserve
        import threading

        checked = threading.Event()
        with TemporaryDirectory() as temp, ThreadPoolExecutor() as pool:
            path = Path(temp) / "gpu.lock"
            a, b = socket.socketpair(type=socket.SOCK_SEQPACKET)
            with a, b, path.open("w") as batch, path.open("r") as other, patch("compute.available_mib", return_value=1):
                class Report:
                    def write(self, data):
                        checked.set()
                task = pool.submit(reserve, batch, a, 1024, Report())
                self.assertTrue(checked.wait(2))
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
                b.close()
                self.assertFalse(task.result(timeout=2))
