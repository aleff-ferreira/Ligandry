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

    def test_only_known_pocket_actions_are_forwarded(self):
        from .gateway import WRITE

        root = "/api/receptors/target-id/pockets"
        for action in ("", "/p2rank", "/save"):
            self.assertIsNotNone(WRITE["POST"].fullmatch(root + action))
        for action in ("/p2rank/debug", "/install", "/tools"):
            self.assertIsNone(WRITE["POST"].fullmatch(root + action))

    async def test_protonation_actions_stay_with_the_signed_in_account(self):
        from .gateway import WRITE

        root = "/api/protonation/analyses"
        doc = root + "/" + "a" * 24
        origin = "https://" + settings.BENCH_HOST
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application), base_url=origin) as client:
            for path in (root, doc + "/sdf", doc + "/libraries"):
                self.assertIsNotNone(WRITE["POST"].fullmatch(path))
                self.assertEqual((await client.post(path, headers={"origin": origin}, json={})).status_code, 401)
            with patch("pilot.gateway.identity", return_value=9), patch("pilot.gateway.workspaces.acquire") as acquire:
                self.assertEqual((await client.post(root, json={})).status_code, 403)
                for path in (doc, doc + "/delete", root + "/unknown/sdf", root + "/files", doc + "/libraries/extra"):
                    self.assertEqual((await client.post(path, headers={"origin": origin}, json={})).status_code, 403)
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


class StationRestrictionTests(SimpleTestCase):
    """The workstation no longer limits how big a job is (a person approves each one with its cost in front of them); it still refuses a plan that
    would read a file of the server, use the network or choose a device it does not have."""

    def test_size_and_effort_are_not_limited_but_the_security_restrictions_hold(self):
        from copy import deepcopy

        from ligandry.api.errors import LigandryError
        from ligandry.api.runs import _hosted_restrictions

        engine = {"engine_id": "autodock-gpu", "workers": 8, "seeds": [9, 10, 11], "params": {"nrun": 5000, "heuristics": False, "nev": 2_000_000_000}}
        plan = {"box": {"size": [90, 80, 70]}, "engines": [engine]}
        original = deepcopy(plan)
        _hosted_restrictions(plan)                                   # a larger box, more workers and seeds, an enormous search: all allowed
        self.assertEqual(plan, original)                             # and the reviewed plan is never rewritten
        for change in ({"engines": []}, {"engines": [{"engine_id": "not-an-engine"}]},
                       {"engines": [engine, dict(engine)]},
                       {"engines": [dict(engine, params={"flexres": "/etc/passwd"})]},
                       {"engines": [{"engine_id": "boltz2", "params": {"msa": "server"}}]},
                       {"engines": [{"engine_id": "dynamicbind", "params": {"python": "/usr/bin/python3"}}]},
                       {"engines": [{"engine_id": "gnina", "params": {"device": 3}}]}):
            with self.subTest(change=change), self.assertRaises(LigandryError) as ctx:
                _hosted_restrictions({**plan, **change})
            self.assertEqual(ctx.exception.status, 422)
        for code, change in (("STATION_ENGINE", {"engines": []}), ("STATION_LIMIT", {"engines": [{"engine_id": "boltz2", "params": {"msa": "server"}}]})):
            with self.assertRaises(LigandryError) as ctx:
                _hosted_restrictions({**plan, **change})
            self.assertEqual(ctx.exception.error.code, code)


class HostedEngineTests(SimpleTestCase):
    def test_every_engine_may_run_with_its_own_settings_and_two_molecule_limits_are_gone(self):
        from ligandry.api.runs import _hosted_restrictions
        from ligandry.engines.presets import preset
        from compute import MINIMUM

        everything = [{"engine_id": key, "params": preset(key, "balanced").values} for key in MINIMUM]
        _hosted_restrictions({"engines": everything})
        _hosted_restrictions({"engines": everything[:1]})

    def test_the_gpu_wait_and_run_have_no_deadline_unless_the_operator_sets_one(self):
        from compute import seconds

        with patch.dict("os.environ", {}, clear=False):
            self.assertIsNone(seconds("LIGANDRY_TEST_NO_SUCH_LIMIT"))
        with patch.dict("os.environ", {"LIGANDRY_GPU_RUN_SECONDS": "3600"}):
            self.assertEqual(seconds("LIGANDRY_GPU_RUN_SECONDS"), 3600.0)
        with patch.dict("os.environ", {"LIGANDRY_GPU_RUN_SECONDS": "banana"}):
            self.assertIsNone(seconds("LIGANDRY_GPU_RUN_SECONDS"))

    def test_the_supervisor_builds_an_engine_only_where_cabs_flex_is_installed(self):
        from compute import build_configuration

        with TemporaryDirectory() as temp:
            compiler, source, builds = Path(temp) / "gfortran", Path(temp) / "data0.dat", Path(temp) / "builds"
            compiler.write_text("#!/bin/sh\ncat > /dev/null\n")
            compiler.chmod(0o755)
            source.write_text("      PARAMETER(NDIM=1)\n")
            names = {"LIGANDRY_CABS_BUILDS": str(builds), "LIGANDRY_CABS_FORTRAN": str(compiler), "LIGANDRY_CABS_SOURCE": str(source)}
            with patch.dict("os.environ", names):
                self.assertEqual(build_configuration(), {"builds": builds, "compiler": compiler, "data0": source})
            with patch.dict("os.environ", {**names, "LIGANDRY_CABS_FORTRAN": str(Path(temp) / "missing")}):
                self.assertIsNone(build_configuration())                                    # a compiler that is not there: no service, no socket
            with patch.dict("os.environ", {**names, "LIGANDRY_CABS_BUILDS": ""}):
                self.assertIsNone(build_configuration())

    def test_the_confined_process_gets_the_path_of_an_engine_built_for_its_sizes_and_nothing_else(self):
        import threading

        from compute import serve_builds
        from ligandry import cabs_build

        with TemporaryDirectory() as temp:
            compiler, source, builds = Path(temp) / "gfortran", Path(temp) / "data0.dat", Path(temp) / "builds"
            compiler.write_text("#!/bin/sh\nout=\"\"\nwhile [ $# -gt 0 ]; do if [ \"$1\" = \"-o\" ]; then out=\"$2\"; fi; shift; done\ncat > /dev/null\nprintf '#!/bin/sh\\n' > \"$out\"\nchmod +x \"$out\"\n")
            compiler.chmod(0o755)
            source.write_text("      PARAMETER(NDIM=500)\n      PARAMETER(NREPS=10)\n      PARAMETER(NMOLS=10)\n      PARAMETER(MAXRES=500)\n      PARAMETER(ESCAPEDISTANCE=50)\n")
            supervisor, confined = socket.socketpair(type=socket.SOCK_SEQPACKET)
            names = {"LIGANDRY_CABS_BUILDS": str(builds), "LIGANDRY_CABS_FORTRAN": str(compiler), "LIGANDRY_CABS_SOURCE": str(source)}
            with patch.dict("os.environ", names), confined:
                serve_builds(supervisor)
                engine = cabs_build.request([60, 1, 1, 12, 50], ["-O2"], descriptor=confined.fileno())
                self.assertTrue(engine.is_file() and engine.parent.parent == builds)
                with self.assertRaises(cabs_build.BuildError):
                    cabs_build.request([60, 1, 1, 12, 50], ["-o", "/etc/passwd"], descriptor=confined.fileno())     # a flag that is not on the list
                with self.assertRaises(cabs_build.BuildError):
                    cabs_build.request([60, 1, 1, "x", 50], ["-O2"], descriptor=confined.fileno())                 # a size that is not a number
            self.assertEqual(len(list(builds.iterdir())), 1)                                                         # only the one engine was built

    def test_without_cabs_flex_the_supervisor_closes_the_build_socket(self):
        from compute import serve_builds

        supervisor, confined = socket.socketpair(type=socket.SOCK_SEQPACKET)
        with patch.dict("os.environ", {"LIGANDRY_CABS_BUILDS": "", "LIGANDRY_CABS_FORTRAN": "", "LIGANDRY_CABS_SOURCE": ""}), confined:
            serve_builds(supervisor)
            self.assertEqual(confined.recv(16), b"")                                                                # the other end sees it closed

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
