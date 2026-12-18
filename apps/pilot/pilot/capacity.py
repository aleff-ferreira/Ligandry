"""Read a small local capacity snapshot. Browser traffic never starts SSH."""
import fcntl
import json
import subprocess
import threading
import os
import re
import time
from pathlib import Path

from django.conf import settings
from django.utils.crypto import constant_time_compare, salted_hmac
from compute_pool import inventory, placement
from compute_pool.contract import MINIMUM


def _read():
    empty = {"checked": None, "nodes": []}
    socket_path = os.environ.get("LIGANDRY_POOL_SOCKET")
    if not socket_path:
        return empty
    try:
        path = Path(socket_path).with_name("status.json")
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 65536:
            return empty
        data = json.loads(path.read_bytes())
        checked = int(data["checked"])
        if not 0 <= time.time() - checked < 75:
            return empty
        return data
    except (OSError, KeyError, TypeError, ValueError, OverflowError):
        return empty


def snapshot():
    """Expose capacity only, never host addresses, processes or identifiers."""
    empty = {"checked": None, "nodes": [], "ready": 0, "total": 0}
    try:
        data = _read()
        checked = data["checked"]
        nodes = []
        total = ready = 0
        for row in data["nodes"]:
            name = row["node"]
            if not re.fullmatch(r"[a-z][a-z0-9-]{0,23}", name):
                continue
            node = {"name": name.capitalize(), "online": row["ok"] is True, "gpus": []}
            if node["online"]:
                node.update(cpu_threads=int(row["cpu_threads"]), ram_mib=int(row["ram_mib"]))
                for entry in row["gpus"]:
                    available = entry["state"] == "ready" and bool(entry["eligible"])
                    node["gpus"].append({"index": int(entry["index"]), "name": entry["name"][:64],
                                         "memory_mib": int(entry["memory_mib"]), "ready": available})
                    total += 1
                    ready += int(available)
            nodes.append(node)
        return {"checked": checked, "nodes": nodes, "ready": ready, "total": total}
    except (OSError, KeyError, TypeError, ValueError, OverflowError):
        return empty


class PlacementError(ValueError):
    """A requested assignment is malformed, unavailable or cannot run the job."""


_cache_lock = threading.Lock()
_last_local = (0, None)


def _coordinator():
    """Coalesce operator polls. Launchers independently recheck the card under lock."""
    global _last_local
    with _cache_lock:
        if time.monotonic() - _last_local[0] < 3:
            return _last_local[1]
        try:
            device = inventory.coordinator_card()
            if device is None:
                return None
            state = "ready"
            if device["occupied"] or device["load"] > inventory.MAX_LOAD:
                state = "busy"
            if device["temperature"] >= inventory.MAX_TEMP:
                state = "cooling"
            try:
                with (settings.STATE / "gpu.lock").open("rb") as lock:
                    fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                state = "leased"
            except FileNotFoundError:
                pass
            card = inventory.public_gpu(device)
            card["state"] = state
            resources = inventory.capacity(settings.STATE)
            row = {"node": "coordinator", "ok": True, "engines": list(MINIMUM), "gpus": [card],
                   **resources, "checked": int(time.time())}
        except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
            row = None
        _last_local = (time.monotonic(), row)
        return row


def _devices():
    data = _read()
    nodes = [n for n in data.get("nodes", []) if isinstance(n, dict) and isinstance(n.get("node"), str)
             and re.fullmatch("[a-z][a-z0-9-]{0,23}", n["node"]) and n["node"] not in {"auto", "coordinator"}]
    nodes.append(_coordinator() or {"node": "coordinator", "ok": False})
    return data.get("checked"), nodes


def _revision(node, gpu):
    """A UI selection survives load changes, but expires if a slot changes hands."""
    tag = gpu.get("device_tag", "")
    if not re.fullmatch("[0-9a-f]{16}", tag):
        return None
    slot = f'{node}:{gpu["index"]}:{tag}'
    return salted_hmac("placement-slot", slot, algorithm="sha256").hexdigest()[:16]


def fleet():
    """Operator telemetry has no SSH addresses, PID data, UUIDs or private paths."""
    checked, rows = _devices()
    result = []
    for row in rows:
        node = {"id": row["node"], "online": row.get("ok") is True, "gpus": [],
                "checked": row.get("checked", checked), "engines": []}
        result.append(node)
        if not node["online"]:
            continue
        node["engines"] = [e for e in MINIMUM if e in row["engines"]]
        for key in ("cpu_threads", "ram_mib", "available_mib", "scratch_free_gib"):
            node[key] = int(row[key])
        for gpu in row["gpus"]:
            reading = {key: gpu[key] for key in (
                "index", "name", "memory_mib", "free_mib", "load", "temperature", "state")}
            reading["revision"] = _revision(row["node"], gpu)
            node["gpus"].append(reading)
    return {"nodes": result, "minimum_mib": MINIMUM, "as_of": int(time.time())}


def engines_for(estimate):
    return [stage["id"] for stage in (estimate or {}).get("stages", []) if stage.get("id") in MINIMUM]


def resolve(value, engines=(), *, ready_only=False):
    """Validate a browser choice against trusted inventory and bind its ordinal."""
    if value == "auto":
        return ""
    label, separator, revision = value.partition("@") if isinstance(value, str) else ("", "", "")
    match = placement.REQUEST.fullmatch(label)
    if not match or (separator and (match[2] is None or not re.fullmatch("[0-9a-f]{16}", revision))):
        raise PlacementError("Choose a workstation or GPU from the current inventory.")
    name, number = match.groups()
    _, rows = _devices()
    node = next((n for n in rows if n.get("ok") and n["node"] == name), None)
    if not node:
        raise PlacementError("This workstation is offline or its status has expired. Refresh the inventory.")
    if not set(engines).issubset(node["engines"]):
        raise PlacementError("This workstation does not have every requested engine.")
    minimum = max((MINIMUM[e] for e in engines), default=0)
    devices = [g for g in node["gpus"] if number is None or g["index"] == int(number)]
    if not devices:
        raise PlacementError("That GPU is no longer in the inventory.")
    if not any(g["memory_mib"] >= minimum for g in devices):
        raise PlacementError("That selection has insufficient GPU memory for the requested engines.")
    if ready_only and not any(g["state"] == "ready" and g["free_mib"] >= minimum for g in devices):
        raise PlacementError("That device is currently unavailable. Choose another or wait until it is ready.")
    if number is None:
        return name
    tag = devices[0].get("device_tag", "")
    if not re.fullmatch("[0-9a-f]{16}", tag):
        raise PlacementError("The worker has not confirmed the identity of that GPU. Refresh the inventory.")
    if revision and not constant_time_compare(_revision(name, devices[0]), revision):
        raise PlacementError("The GPU in this slot changed. Refresh the inventory and choose it again.")
    return placement.Placement(name, int(number), tag).token


def for_submission(target, submission):
    if submission.kind not in ("example", "screen"):
        raise PlacementError("This job does not use the GPU pool.")
    example = submission.kind == "example"
    engines = ["autodock-gpu"] if example else engines_for(submission.estimate)
    return resolve(target, engines, ready_only=example)
