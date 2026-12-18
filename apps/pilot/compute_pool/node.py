"""OpenSSH forced command. One read-only status request or one isolated lease."""
import codecs
import contextlib
import hashlib
import json
import os
import re
import selectors
import shutil
import signal
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
if __name__ == "__main__":
    sys.path.insert(0, str(HERE))

from compute_pool import inventory, sandbox, wire
from compute_pool.contract import MINIMUM, PROGRAMS, input_ok, invocation, output_ok

MAX_LOG = 8 << 20
PROBE_SECONDS = 900      # a diagnostic that has not finished by then is hung; an engine run has no wall-clock limit
MIN_FREE_GIB = 10
MIN_AVAILABLE_MIB = 8192


def interrupted(*_):
    raise InterruptedError


def serve_process(proc, probe=False):
    """Only report events framed by this supervisor. SSH EOF is cancellation.

    An engine run ends when the engine does, or when the coordinator closes the stream (Stop, or the operator's time limit); no clock of this
    program ends it. A diagnostic (`probe`) is the exception: one that hangs would hold the card, so it has a deadline."""
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
    received = 0
    report = []
    try:
        with selectors.DefaultSelector() as poll:
            poll.register(proc.stdout, selectors.EVENT_READ)
            poll.register(0, selectors.EVENT_READ)
            deadline = time.monotonic() + PROBE_SECONDS if probe else None
            while True:
                if deadline is not None and time.monotonic() > deadline:
                    raise TimeoutError
                for key, _ in poll.select(1):
                    if key.fileobj == 0:
                        raise EOFError
                    chunk = os.read(proc.stdout.fileno(), 8192)
                    received += len(chunk)
                    wire.require(received <= MAX_LOG, "Worker log exceeded its limit")
                    text = decoder.decode(chunk, final=not chunk)
                    if text and probe:
                        report.append(text)
                    elif text:
                        wire.put(1, {"log": text})
                    if not chunk:
                        return proc.wait(timeout=10), "".join(report)
    finally:
        if proc.poll() is None:
            proc.kill()  # bwrap --die-with-parent tears down the PID namespace
            proc.wait(timeout=10)
        proc.stdout.close()


def outputs(engine, job):
    files = {}
    for base, dirs, names in os.walk(job, followlinks=False):
        parent = Path(base)
        for name in names:
            path = parent / name
            relative = str(path.relative_to(job))
            if (not path.is_symlink() and path.is_file() and not relative.startswith(".")
                    and output_ok(engine, relative)):
                files[relative] = path
    return files


def resources(state):
    return state["scratch_free_gib"] >= MIN_FREE_GIB and state["available_mib"] >= MIN_AVAILABLE_MIB


def status(config, jobs, cards, state, enabled):
    gpus = []
    for card in cards:
        gpu = inventory.public_gpu(card)
        lease = inventory.try_lock(jobs, card["uuid"])
        if lease:
            lease.close()
        if not lease:
            reason = "leased"
        elif card["occupied"]:
            reason = "busy"
        elif not inventory.idle(card):
            reason = "cooling" if card["temperature"] >= inventory.MAX_TEMP else "busy"
        elif not resources(state):
            reason = "capacity"
        else:
            reason = "ready"
        gpu["state"] = reason
        gpu["eligible"] = [e for e in enabled if reason == "ready" and inventory.eligible(card, e)]
        gpus.append(gpu)
    return {"ok": True, "version": wire.VERSION, "node": config["name"], "runtime": config["runtime_id"],
            **state, "gpus": gpus, "engines": enabled}


@contextlib.contextmanager
def workspace(jobs, card):
    # Only called after obtaining this device's lock. Reap abandoned work
    # following a machine crash without touching jobs on any other device.
    prefix = "task-" + card["uuid"] + "-"
    for old in jobs.glob(prefix + "*"):
        if old.is_dir() and not old.is_symlink():
            shutil.rmtree(old)
    with tempfile.TemporaryDirectory(prefix=prefix, dir=jobs) as work:
        yield Path(work)


def probe(runtime, job, card, model=None):
    argv = ["/usr/bin/python3", "-IB", "/code/probe.py"]
    if model:
        argv = ["/runtime/" + PROGRAMS[model], "-IB", "/code/probe.py", "torch"]
    proc = sandbox.launch(runtime, HERE / "code", job, card, model or "probe", "/job", argv)
    rc, report = serve_process(proc, probe=True)
    if rc:
        return None, report[-1200:]
    return json.loads(report.strip().splitlines()[-1]), ""


def verify_device(runtime, job, card, runtime_id):
    """Under the GPU lock, test a newly free device before exposing any inputs.

    A reboot, a changed driver/device mapping or a new runtime invalidates proof.
    Only the supervisor can reach this marker, outside the engine's mount.
    """
    cache = job.parent / (card["uuid"] + ".ready")
    identity = {"boot": Path("/proc/sys/kernel/random/boot_id").read_text().strip(),
                "driver": card["driver"], "minor": card["minor"], "runtime": runtime_id}
    now = int(time.time())
    try:
        previous = json.loads(cache.read_bytes())
        if previous["identity"] == identity and 0 <= now - previous["verified"] < 86400:
            return previous["verified"]
    except (OSError, KeyError, TypeError, ValueError):
        pass
    result, _ = probe(runtime, job, card)
    if not result or not all(result.get(k) for k in ("isolated", "cuda_uuid_matches", "opencl_uuid_matches",
                                                    "cuda_bytes_verified")):
        return None
    cache.write_text(json.dumps({"identity": identity, "verified": now}))
    return now


def main():
    os.umask(0o077)
    for sig in (signal.SIGALRM, signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, interrupted)
    signal.alarm(25)
    cmd = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    match = re.fullmatch(r"v1 (status|run ([a-z0-9-]+)(?: (0|[1-9][0-9]?) ([0-9a-f]{16}))?|probe ([0-9]{1,2})(?: (boltz2|dynamicbind|cellgemma))?)", cmd)
    wire.require(match)
    _, engine, pinned, tag, index, model = match.groups()
    wire.require(engine is None or engine in MINIMUM)
    config = json.loads((HERE / "config.json").read_bytes())
    base = Path(config["base"])
    runtime = base / config["runtime"]
    jobs = base / "jobs"
    state = inventory.capacity(jobs)
    cards = inventory.inventory()
    enabled = [e for e in MINIMUM if e in config["engines"] and os.access(runtime / PROGRAMS[e], os.X_OK)]
    if cmd == "v1 status":
        wire.put(1, status(config, jobs, cards, state, enabled))
        return
    if not resources(state) or (engine and engine not in enabled):
        wire.put(1, {"ok": False, "reason": "unavailable"})
        return
    if index is not None:
        cards = [card for card in cards if card["index"] == int(index)]
    if pinned is not None:
        cards = [card for card in cards if card["index"] == int(pinned) and inventory.device_tag(card) == tag]
    card, lease = inventory.reserve(jobs, cards, engine or "autodock-gpu")
    if lease is None:
        wire.put(1, {"ok": False, "reason": "busy"})
        return
    with lease, workspace(jobs, card) as job:
        placement = {"version": wire.VERSION, "node": config["name"], "gpu": inventory.public_gpu(card),
                     "runtime": config["runtime_id"]}
        if index is not None:
            signal.alarm(120)
            proof, detail = probe(runtime, job, card, model)
            if proof is None:
                wire.put(1, {"ok": False, "reason": "probe", "detail": detail})
            else:
                wire.put(1, {"ok": True, **placement, "probe": proof})
            return
        verified = verify_device(runtime, job, card, config["runtime_id"])
        if verified is None:
            wire.put(1, {"ok": False, "reason": "device self-check failed"})
            return
        placement["verified_at"] = verified
        if engine == "autodock-gpu":
            placement["executable_sha256"] = hashlib.sha256((runtime / PROGRAMS[engine]).read_bytes()).hexdigest()
        wire.put(1, {"ok": True, **placement, "engine": engine})
        signal.alarm(180)
        request = wire.get(0)
        wire.require(request.keys() == {"args"})
        inputs = wire.receive_files(0, job, lambda name: input_ok(engine, name))
        cwd, argv = invocation(engine, inputs, request["args"])
        signal.alarm(0)  # the run lasts as long as its engine; only the coordinator closing the stream ends it early (EOF in serve_process)
        proc = sandbox.launch(runtime, HERE / "code", job, card, engine, cwd, argv)
        rc, _ = serve_process(proc)
        signal.alarm(180)
        files = outputs(engine, job) if rc == 0 else {}
        wire.put(1, {"exit": rc if rc or files else 125})
        if files:
            wire.send_files(1, files)


if __name__ == "__main__":
    try:
        main()
    except (BrokenPipeError, EOFError, InterruptedError):
        sys.exit(124)
    except Exception:
        # Never copy a traceback, absolute host paths or input text into the stream.
        with contextlib.suppress(OSError):
            wire.put(1, {"ok": False, "reason": "worker error"})
        sys.exit(125)
