"""Regression tests for the pool without SSH, credentials or NVIDIA hardware."""
import ast
import contextlib
import itertools
import json
import os
import resource
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import httpx
from django.conf import settings
from django.test import SimpleTestCase

import compute
from compute_pool import broker, client, contract, doctor, inventory, node, sandbox, wire
from pilot import capacity
from pilot.gateway import application


def card(index=0, **changes):
    gpu = dict(index=index, uuid=f"GPU-00000000-0000-0000-0000-{index:012d}", name="Test card", minor=3-index,
               memory_mib=24576, free_mib=23900, load=0, temperature=50, driver="test", capability="8.9", occupied=False)
    return {**gpu, **changes}


class WorkingDirectory(SimpleTestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def file(self, name, data=b"example"):
        path = self.root / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_bytes(data)
        return path


class TransferTests(WorkingDirectory):
    def test_binary_frame_round_trip(self):
        payload = bytes(range(256)) * 2000
        source = self.file("source", payload)
        a, b = socket.socketpair()
        with a, b, ThreadPoolExecutor() as pool:
            write = pool.submit(wire.send_files, a.fileno(), {"r/0.cif": source})
            files = wire.receive_files(b.fileno(), self.root, lambda name: name == "r/0.cif")
            write.result(timeout=2)
        self.assertEqual(files["r/0.cif"].read_bytes(), payload)

    def test_paths_are_relative_bounded_and_unambiguous(self):
        for value in ("", "..", "a/../b", "/root", ".hidden", "a//b", "a\\b", "a\0b", "x/" * 9 + "z",
                      "a" * 241, None, "a\nb"):
            with self.subTest(name=value), self.assertRaises(wire.ProtocolError):
                wire.name_parts(value)

    def test_never_follow_file_or_directory_links(self):
        actual = self.file("real")
        symlink = self.root / "link"
        symlink.symlink_to(actual)
        with self.assertRaises(OSError):
            wire.send_files(1, {"ligand.sdf": symlink})
        (self.root / "fake").symlink_to(self.root)
        with self.assertRaises(wire.ProtocolError):
            wire.destination(self.root, "fake/output")

    def test_transfer_rejects_excessive_or_ambiguous_sizes(self):
        for size in (True, -1, wire.MAX_FILE+1, "42", 1.5):
            with self.subTest(size=size), tempfile.TemporaryFile() as stream:
                wire.put(stream.fileno(), {"size": size, "path": "x"})
                stream.seek(0)
                with self.assertRaises(wire.ProtocolError):
                    wire.receive_files(stream.fileno(), self.root, lambda _: True)
        with tempfile.TemporaryFile() as stream:
            stream.write(struct.pack("!I", wire.MAX_FRAME + 1))
            stream.seek(0)
            with self.assertRaises(wire.ProtocolError):
                wire.get(stream.fileno())

    def test_corrupt_output_cannot_replace_result(self):
        job = self.root / "job"
        result = self.file("job/result.sdf.gz", b"original")
        source = self.file("ligand")
        a, b = socket.socketpair()
        with a, b:
            wire.put(a.fileno(), {"exit": 0})
            wire.put(a.fileno(), {"path": result.name, "size": 2})
            a.sendall(b"XX" + bytes(32))
            with self.assertRaisesRegex(wire.ProtocolError, "checksum"):
                client.exchange(b, "gnina", job, [], {"input/ligand.sdf": source}, result, lambda _: None)
        self.assertEqual(result.read_bytes(), b"original")
        self.assertEqual(list(job.iterdir()), [result])

    def test_interrupted_frame_is_not_an_empty_success(self):
        a, b = socket.socketpair()
        with a, b:
            a.sendall(struct.pack("!I", 100) + b"{}")
            a.shutdown(socket.SHUT_WR)
            with self.assertRaises(EOFError):
                wire.get(b.fileno())


class AdmissionTests(WorkingDirectory):
    def test_ticket_order_is_identical_at_each_boundary(self):
        self.assertEqual(compute.MINIMUM, contract.MINIMUM)
        self.assertEqual(compute.TICKETS, client.TICKETS)
        self.assertEqual(client.TICKETS, broker.TICKETS)

    def test_reject_busy_hot_and_low_memory_cards(self):
        for flags in ({"occupied": True}, {"temperature": 82}, {"load": 26}, {"free_mib": 400}):
            with self.subTest(flags=flags):
                self.assertFalse(inventory.eligible(card(**flags), "autodock-gpu"))
        self.assertFalse(inventory.eligible(card(free_mib=16000), "cellgemma"))
        self.assertTrue(inventory.eligible(card(free_mib=16000), "boltz2"))

    def test_idle_dependency_stays_conservative_on_unknown_pid(self):
        gpu = card()
        row = [0, gpu["uuid"], "Test card", 24576, 22900, 0, 50, "test", "8.9"]
        for usage, event, occupied in (("0", ProcessLookupError, False), ("0", PermissionError, True),
                                       ("0", None, True), ("127", ProcessLookupError, True)):
            with self.subTest(usage=usage, error=event), \
                    patch.object(inventory, "smi", side_effect=[[row], [[gpu["uuid"], "20", usage, "[Not Found]"]]]), \
                    patch.object(inventory, "device_numbers", return_value={gpu["uuid"]: 3}), \
                    patch.object(Path, "is_char_device", return_value=True), patch.object(Path, "stat"), \
                    patch.object(os, "minor", return_value=3), patch.object(os, "access", return_value=True), \
                    patch.object(os, "kill", side_effect=event):
                found, = inventory.inventory()
                self.assertEqual(found["occupied"], occupied)
                self.assertEqual((found["index"], found["minor"]), (0, 3))

    def test_distinct_exclusive_leases_and_smallest_fit(self):
        gpus = [card(), card(1, memory_mib=12282, free_mib=11300)]
        first, a = inventory.reserve(self.root, gpus, "gnina")
        with a:
            self.assertEqual(first["index"], 1)
            second, b = inventory.reserve(self.root, gpus, "gnina")
            with b:
                self.assertEqual(second["index"], 0)
                self.assertEqual(inventory.reserve(self.root, gpus, "gnina"), (None, None))
        next_card, lease = inventory.reserve(self.root, gpus, "cellgemma")
        with lease:
            self.assertEqual(next_card["index"], 0)

    def test_cancelled_queue_never_asks_for_another_gpu(self):
        a, b = socket.socketpair(type=socket.SOCK_SEQPACKET)
        with a, self.file("lock").open("rb") as lock:
            b.close()
            def unexpected():
                self.fail("disconnected before admission")
            self.assertFalse(compute.reserve(lock, a, remote=unexpected))

    def test_per_card_cleanup_cannot_erase_another_task(self):
        a = card()
        b = card(1)
        old = self.file("task-" + a["uuid"] + "-old/file")
        other = self.file("task-" + b["uuid"] + "-active/file")
        with self.assertRaises(TimeoutError):
            with node.workspace(self.root, a) as work:
                self.assertFalse(old.exists())
                self.assertEqual(work.stat().st_mode & 0o777, 0o700)
                raise TimeoutError
        self.assertFalse(work.exists())
        self.assertTrue(other.exists())

    def test_first_lease_rechecks_on_runtime_driver_or_mapping_change(self):
        gpu = card()
        proof = dict(isolated=True, cuda_uuid_matches=True, opencl_uuid_matches=True, cuda_bytes_verified=1048576)
        with node.workspace(self.root, gpu) as job, patch.object(node, "probe", return_value=(proof, "")) as test:
            self.assertTrue(node.verify_device(self.root, job, gpu, "r1"))
            self.assertTrue(node.verify_device(self.root, job, gpu, "r1"))
            self.assertEqual(test.call_count, 1)
            self.assertTrue(node.verify_device(self.root, job, gpu, "r2"))
            self.assertTrue(node.verify_device(self.root, job, {**gpu, "driver": "next"}, "r2"))
            self.assertEqual(test.call_count, 3)
            test.return_value = None, "device unavailable"
            self.assertIsNone(node.verify_device(self.root, job, {**gpu, "minor": 8}, "r2"))
            self.assertEqual(list(job.iterdir()), [])

    def test_lease_mounts_the_minor_for_the_uuid_not_the_display_index(self):
        gpu = card(index=1, minor=2)
        args = sandbox.command(self.root, self.root, self.root, gpu, "gnina", "/job", ["test"], 8)
        for value in ("--unshare-all", "--cap-drop", "--clearenv", "--seccomp", "--die-with-parent"):
            self.assertIn(value, args)
        self.assertIn("/dev/nvidia2", args)
        self.assertNotIn("/dev/nvidia1", args)
        self.assertEqual(args[args.index("CUDA_VISIBLE_DEVICES")+1], gpu["uuid"])
        self.assertNotIn("SSH_AUTH_SOCK", args)


class WaitTests(WorkingDirectory):
    def test_a_machine_selection_waits_for_the_limit_the_operator_set_and_for_no_other(self):
        """A job pinned to one machine used to give up after 15 minutes whatever was configured. It now waits like any other job: `reserve` gets the
        configured wait (nothing when none is set) and nothing else."""
        tree = ast.parse(Path(compute.__file__).read_text())
        calls = [node for node in ast.walk(tree) if isinstance(node, ast.Call) and getattr(node.func, "id", "") == "reserve"]
        self.assertTrue(calls)
        self.assertEqual([ast.unparse(keyword.value) for call in calls for keyword in call.keywords if keyword.arg == "wait"], ["wait_limit"])

    def test_waiting_for_the_selected_machine_ends_only_when_the_person_cancels(self):
        reply, peer = socket.socketpair(type=socket.SOCK_SEQPACKET)
        with reply, peer, ThreadPoolExecutor() as pool:
            waiting = pool.submit(compute.reserve, None, reply, 512, None, lambda: None, wait=None, remote_only=True)
            time.sleep(1.2)                                                      # longer than the polling interval: it is still asking
            self.assertFalse(waiting.done())
            peer.close()
            self.assertFalse(waiting.result(timeout=3))


@contextlib.contextmanager
def stream_from_the_coordinator():
    """Descriptor 0 of a worker is the ssh stream: it becomes readable (end of file, or data) when the coordinator stops the run."""
    read, write = os.pipe()
    try:
        saved = os.dup(0)
    except OSError:
        saved = None
    os.dup2(read, 0)
    os.close(read)
    try:
        yield write
    finally:
        if saved is not None:
            os.dup2(saved, 0)
            os.close(saved)
        else:
            os.close(0)
        with contextlib.suppress(OSError):
            os.close(write)


def child(seconds):
    return subprocess.Popen([sys.executable, "-c", f"import time; time.sleep({seconds}); print('finished')"], stdout=subprocess.PIPE)


class WorkerRunTests(WorkingDirectory):
    """A worker no longer ends a run at 15 minutes of wall time or an hour of CPU: the engine, or the coordinator closing the stream, ends it."""

    def test_an_engine_run_has_no_wall_clock_limit(self):
        proc = child(0.4)
        with stream_from_the_coordinator(), patch.object(node.wire, "put"), patch.object(node, "time") as clock:
            clock.monotonic.side_effect = itertools.count(0, 10_000)             # every look at the clock is nearly three hours later
            rc, _ = node.serve_process(proc)
        self.assertEqual(rc, 0)

    def test_a_diagnostic_that_hangs_is_still_cut_off_and_the_card_released(self):
        proc = child(30)
        with stream_from_the_coordinator(), patch.object(node, "time") as clock:
            clock.monotonic.side_effect = itertools.count(0, 10_000)
            with self.assertRaises(TimeoutError):
                node.serve_process(proc, probe=True)
        self.assertIsNotNone(proc.poll())

    def test_the_coordinator_closing_the_stream_still_stops_a_run_that_has_no_deadline(self):
        proc = child(30)
        with stream_from_the_coordinator() as write, patch.object(node.wire, "put"):
            os.close(write)                                                         # Stop, or the operator's time limit, arrives as end of file
            with self.assertRaises(EOFError):
                node.serve_process(proc)
        self.assertIsNotNone(proc.poll())

    def test_the_run_is_not_armed_with_an_alarm(self):
        """The alarm that used to follow the 900-second limit is cancelled before the engine starts, and no constant of it is left."""
        source = Path(node.__file__).read_text()
        self.assertNotIn("WALL_SECONDS", source)
        main = next(item for item in ast.parse(source).body if isinstance(item, ast.FunctionDef) and item.name == "main")
        launches = 0
        for owner in ast.walk(main):
            body = getattr(owner, "body", None)
            if not isinstance(body, list):
                continue
            for i, statement in enumerate(body):
                if isinstance(statement, ast.Assign) and ast.unparse(statement.value).startswith("sandbox.launch(") and ast.unparse(statement.targets[0]) == "proc":
                    launches += 1
                    self.assertEqual(ast.unparse(body[i - 1]), "signal.alarm(0)")
        self.assertEqual(launches, 1)

    def test_the_sandbox_bounds_writes_processes_and_descriptors_but_not_cpu_time(self):
        applied = {}
        with patch.object(sandbox.resource, "setrlimit", lambda key, value: applied.__setitem__(key, value)):
            sandbox.limits()
        self.assertEqual(set(applied), {resource.RLIMIT_CORE, resource.RLIMIT_FSIZE, resource.RLIMIT_NPROC, resource.RLIMIT_NOFILE})
        self.assertEqual(applied[resource.RLIMIT_FSIZE], (wire.MAX_FILE, wire.MAX_FILE))


class ContractTests(WorkingDirectory):
    def test_only_explicit_commands_and_scalar_settings(self):
        for engine, suspect in (
            ("gnina", ["--config", "file"]), ("gnina", ["--device", "1"]),
            ("gnina", ["--cpu", "4", "--cpu", "1"]), ("gnina", ["--exhaustiveness", "17"]),
            ("vina-gpu", ["--opencl_binary_path", "path"]), ("vina-gpu", ["--size_y", "NaN"]),
            ("autodock-gpu", ["--devnum", "all"]), ("boltz2", ["--use_msa_server"]),
            ("boltz2", ["--sampling_steps", "1e999"]), ("dynamicbind", ["--header", "../../file"]),
            ("cellgemma", ["--request", "file"]), ("unknown-engine", []),
        ):
            with self.subTest(engine=engine, args=suspect), self.assertRaises(wire.ProtocolError):
                contract.validate_options(engine, suspect)

    def test_filelist_resolves_only_bundled_inputs(self):
        self.file("maps/input.maps.fld")
        self.file("ligands/item.pdbqt")
        filelist = self.file("filelist.txt", b"maps/input.maps.fld\nligands/item.pdbqt\nitem\n")
        inputs = contract.prepared_maps(self.root)
        args = ["--heuristics", "0", "--nev", "250000"]
        _, command = contract.invocation("autodock-gpu", inputs, args)
        self.assertEqual(command[1:3], ["--filelist", "filelist.txt"])
        filelist.write_text("maps/input.maps.fld\nligands/item.pdbqt\n../escape\n")
        with self.assertRaises(wire.ProtocolError):
            contract.invocation("autodock-gpu", inputs, args)

    def test_mapping_uses_only_files_inside_the_account(self):
        home = self.root / "account"
        job = home / "runs/id/gnina/unit"
        job.mkdir(parents=True)
        receptor = self.file("account/receptor.pdb")
        ligand = self.file("account/ligand.sdf")
        output = job / "example.sdf.gz"
        cmd = ["engine", "-r", str(receptor), "-l", str(ligand), "-o", str(output), "--device", "0"]
        args, inputs, target = contract.package("gnina", home, job, cmd)
        self.assertEqual(args, ["--device", "0"])
        self.assertEqual(target, output)
        self.assertEqual(set(inputs), {"input/receptor.pdb", "input/ligand.sdf"})
        cmd[4] = str(self.file("other-account/private.sdf"))
        with self.assertRaises(wire.ProtocolError):
            contract.package("gnina", home, job, cmd)

    def test_model_inputs_and_products_never_include_local_cache_or_scripts(self):
        self.assertFalse(contract.input_ok("boltz2", "inputs/weights.pt"))
        self.assertFalse(contract.output_ok("boltz2", "cache/untrusted.pkl"))
        self.assertFalse(contract.output_ok("dynamicbind", "results/data.py"))
        self.assertFalse(contract.output_ok("gnina", "input/ligand.sdf"))
        self.assertTrue(contract.output_ok("cellgemma", "item/response.json"))
        self.assertTrue(contract.output_ok("vina-gpu", "result.pdbqt"))

    def test_cellgemma_request_cannot_change_the_installation(self):
        for key in ("baseline_file", "model_dir", "stub"):
            req = self.file("request.json", json.dumps({key: "other", "ligands": [{}]}).encode())
            with self.assertRaises(wire.ProtocolError):
                contract.invocation("cellgemma", {"request.json": req}, [])


class BrokerTests(WorkingDirectory):
    runtime = "sha256:" + "a" * 64

    def test_runtime_and_device_proof_precede_any_input_transfer(self):
        node = broker.Node("worker", "192.0.2.1", self.root, ("gnina",), self.runtime)
        valid = {"ok": True, "engine": "gnina", "node": node.name, "version": wire.VERSION,
                 "runtime": node.runtime, "gpu": card(), "verified_at": int(time.time())}
        broker.validate_identity(node, valid, "gnina")
        for change in ({"runtime": "sha256:" + "b" * 64}, {"node": "other"}, {"engine": "vina-gpu"},
                       {"verified_at": None}, {"verified_at": True}, {"gpu": card(index=-1)},
                       {"gpu": card(memory_mib=1)}, {"gpu": card(name="untrusted\nmessage")}):
            with self.subTest(keys=list(change)), self.assertRaises(wire.ProtocolError):
                broker.validate_identity(node, {**valid, **change}, "gnina")
        with self.assertRaises(wire.ProtocolError):
            broker.validate_identity(node, {**valid, "runtime": None})

    def test_load_requires_a_release_pin_and_private_identity(self):
        self.file("known_hosts")
        key = self.file("worker")
        key.chmod(0o600)
        cfg = {"worker": {"address": "192.0.2.1"}}
        path = self.file("nodes.json", json.dumps(cfg).encode())
        with self.assertRaises(wire.ProtocolError):
            broker.load_nodes(self.root)
        cfg["worker"]["runtime"] = self.runtime
        path.write_text(json.dumps(cfg))
        self.assertEqual(broker.load_nodes(self.root)[0].runtime, self.runtime)
        key.chmod(0o644)
        with self.assertRaises(wire.ProtocolError):
            broker.load_nodes(self.root)

    def test_operator_check_skips_busy_cards_and_flags_missing_engines(self):
        worker = broker.Node("worker", "192.0.2.1", self.root, ("gnina", "vina-gpu"), self.runtime)
        status = {"ok": True, "engines": ["gnina"], "gpus": [card(state="busy"), card(1, state="ready")]}
        with patch.object(broker, "inspect", return_value=status), patch.object(doctor, "check_device", return_value="passed") as check:
            info = doctor.report(worker, True)
        check.assert_called_once_with(worker, 1)
        self.assertFalse(info["ok"])
        self.assertEqual(info["missing"], ["vina-gpu"])
        self.assertEqual([row["probe"] for row in info["gpus"]], ["skipped", "passed"])

    def test_ssh_uses_only_pinned_identities_and_commands(self):
        node = broker.Node("worker", "192.0.2.1", self.root, ("gnina",), self.runtime)
        cmd = node.command("gnina")
        for flag in ("BatchMode=yes", "IdentityAgent=none", "IdentitiesOnly=yes",
                     "StrictHostKeyChecking=yes", "ClearAllForwardings=yes"):
            self.assertIn(flag, cmd)
        self.assertEqual(cmd[-1], "v1 run gnina")
        self.assertEqual(node.command(probe=0)[-1], "v1 probe 0")
        for value in ("0", 100, -1, False, "0 other"):
            with self.assertRaises(wire.ProtocolError):
                node.command(probe=value)
        with self.assertRaises(wire.ProtocolError):
            node.command("gnina", probe=1)
        with self.assertRaises(wire.ProtocolError):
            node.command("other")

    def test_a_run_lasts_as_long_as_its_engine_and_a_status_check_is_waited_for_briefly(self):
        node = broker.Node("worker", "192.0.2.1", self.root, ("gnina",), self.runtime)
        lease = {"ok": True, "engine": "gnina", "node": node.name, "version": wire.VERSION, "runtime": node.runtime, "gpu": card(), "verified_at": int(time.time())}
        status = {"ok": True, "version": wire.VERSION, "node": node.name, "runtime": node.runtime, "gpus": [], "engines": ["gnina"]}
        waits = []

        class Ssh:
            def __init__(self, command, stdin=None, stdout=None, **_):
                wire.put(stdout.fileno(), lease if command[-1].startswith("v1 run") else status)

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def wait(self, timeout=None):
                waits.append(timeout)
                return 0

            def poll(self):
                return 0

            def kill(self):
                pass

        with patch.object(broker.subprocess, "Popen", Ssh):
            with broker.connection(node, "gnina") as (header, _):
                self.assertTrue(header["ok"])
            with broker.connection(node) as (header, _):
                self.assertTrue(header["ok"])
        self.assertEqual(waits, [None, 5])                                       # no limit on a run; five seconds for a status check

    def test_failover_and_one_shot_channel(self):
        nodes = [broker.Node(name, "192.0.2.1", self.root, ("gnina",), self.runtime) for name in ("offline", "available")]
        path = self.root / "pool.sock"
        entered = []
        a, b = socket.socketpair()
        @contextlib.contextmanager
        def fake(worker, engine):
            entered.append(worker.name)
            if worker.name == "offline":
                raise OSError
            yield {"ok": True, "engine": engine, "node": worker.name, "version": wire.VERSION,
                   "gpu": card(), "runtime": worker.runtime, "verified_at": int(time.time())}, a

        with a, b, broker.Broker(path, nodes) as server, patch.object(broker, "connection", fake):
            thread = threading.Thread(target=server.handle_request, daemon=True)
            thread.start()
            channel, header = client.lease(path, "gnina")
            with channel:
                self.assertEqual(header["node"], "available")
                channel.sendall(b"single stream")
                b.settimeout(2)
                self.assertEqual(b.recv(30), b"single stream")
            thread.join(timeout=2)
            self.assertEqual(entered, ["offline", "available"])
        self.assertIsNone(client.lease(path, "gnina"))

    def test_browser_snapshot_has_no_host_identifiers_and_expires(self):
        gpu = card(state="ready", eligible=["gnina"])
        data = {"checked": int(time.time()), "nodes": [{"node": "station", "ok": True, "cpu_threads": 12,
                  "ram_mib": 51200, "address": "private", "gpus": [gpu]}]}
        path = self.file("status.json", json.dumps(data).encode())
        with patch.dict(os.environ, LIGANDRY_POOL_SOCKET=str(self.root / "pool.sock")):
            public = capacity.snapshot()
            self.assertEqual((public["ready"], public["total"]), (1, 1))
            for value in ("uuid", "minor", "driver", "private", "temperature", "occupied"):
                self.assertNotIn(value, json.dumps(public))
            path.write_text(json.dumps({**data, "checked": data["checked"]-90}))
            self.assertEqual(capacity.snapshot()["nodes"], [])
            path.write_text("{")
            self.assertEqual(capacity.snapshot()["nodes"], [])

    async def test_capacity_needs_an_account_and_is_read_only(self):
        origin = "https://" + settings.BENCH_HOST
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application), base_url=origin) as http:
            self.assertEqual((await http.get("/api/compute-pool")).status_code, 401)
            with patch("pilot.gateway.identity", return_value=1), patch("pilot.gateway.workspaces.acquire") as acquire:
                response = await http.get("/api/compute-pool")
                self.assertEqual(response.status_code, 200)
                self.assertIn("no-store", response.headers["cache-control"])
                self.assertEqual((await http.post("/api/compute-pool", headers={"origin": origin})).status_code, 405)
                acquire.assert_not_called()
