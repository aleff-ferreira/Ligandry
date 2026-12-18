"""Station half of the pool. Split admission from access to account files."""
import json
import os
import re
import socket
import tempfile
from pathlib import Path

from . import contract, placement, wire

TICKETS = tuple(contract.MINIMUM)
RECEIPT = ".ligandry-placement.json"


def validate_lease(header, engine):
    """Reject a partial or incompatible assignment before sending any inputs."""
    wire.require(isinstance(header, dict))
    wire.require(header.get("version") == wire.VERSION and header.get("ok") is True and header.get("engine") == engine)
    wire.require(re.fullmatch(r"[a-z][a-z0-9-]{0,23}", header.get("node", "")))
    wire.require(re.fullmatch(r"sha256:[0-9a-f]{64}", header.get("runtime", "")))
    verified = header.get("verified_at")
    wire.require(type(verified) is int and verified > 0)
    gpu = header.get("gpu")
    wire.require(isinstance(gpu, dict) and type(gpu.get("index")) is int and gpu["index"] >= 0)
    wire.require(type(gpu.get("memory_mib")) is int and gpu["memory_mib"] >= contract.MINIMUM[engine])
    for key in ("name", "driver", "capability"):
        wire.require(isinstance(gpu.get(key), str) and gpu[key].isprintable() and 0 < len(gpu[key]) <= 96)


def lease(path, engine, target=""):
    """Called by a privileged supervisor. Never accept a host or command from a client."""
    pin = placement.parse(target)
    if pin.node == "coordinator":
        return None
    fds = []
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as broker:
            broker.settimeout(17)
            broker.connect(str(path))
            broker.sendall(bytes([TICKETS.index(engine)]) + pin.token.encode("ascii"))
            data, fds, flags, _ = socket.recv_fds(broker, 2048, 1)
            if not fds:
                return None
            wire.require(len(fds) == 1 and not flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC))
            header = json.loads(data)
            validate_lease(header, engine)
            wire.require(pin.accepts(header["node"], header["gpu"]))
            channel = socket.socket(fileno=fds[0])
            fds.clear()
            channel.set_inheritable(False)
            return channel, header
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None
    finally:
        for fd in fds:
            os.close(fd)


def receipt(job, facts):
    with tempfile.NamedTemporaryFile("w", dir=job, delete=False) as tmp:
        json.dump(facts, tmp, allow_nan=False)
    os.replace(tmp.name, job / RECEIPT)


def eligible(engine, folder, argv):
    """Unsupported local-only command shapes stay on the original workstation."""
    try:
        contract.package(engine, Path(os.environ["LIGANDRY_DATA"]), folder, argv)
    except (KeyError, IndexError, ValueError, TypeError, OSError):
        return False
    return True


def execute(remote, engine, folder, argv, requested="auto"):
    """Only called after the account's Landlock and seccomp rules are active."""
    channel, header = remote
    account = Path(os.environ["LIGANDRY_DATA"])
    job = Path(folder).resolve(strict=True)
    args, inputs, result = contract.package(engine, account, job, argv)
    gpu = header["gpu"]
    cwd, program = contract.invocation(engine, inputs, args)
    facts = {"requested": requested, "node": header["node"], "engine": engine, "runtime": header["runtime"],
             "gpu": {k: gpu[k] for k in ("index", "name", "memory_mib", "driver", "capability")},
             "cwd": cwd, "command": program, "state": "assigned", "gpu_checked_at": header["verified_at"]}
    receipt(job, facts)
    label = f"{header['node']} · {gpu['name']} · GPU {gpu['index']}"
    wire.write_all(1, f"Processing on {label}\n".encode())
    code = exchange(channel, engine, job, args, inputs, result, lambda text: wire.write_all(1, text.encode()))
    receipt(job, {**facts, "state": "returned", "exit": code})
    return code if 0 <= code <= 255 else 125


def exchange(channel, engine, job, args, inputs, result, log):
    """Exchange a prepared batch. The caller owns the channel and its deadline."""
    fd = channel.fileno()
    wire.put(fd, {"args": args})
    wire.send_files(fd, inputs)
    while True:
        event = wire.get(fd)
        if "log" in event:
            log(event["log"])
            continue
        code = event.get("exit")
        wire.require(type(code) is int)
        if code == 0:
            # Never let a truncated, misnamed or corrupt transfer reach a parser.
            with tempfile.TemporaryDirectory(dir=job, prefix=".pending-") as tmp:
                outputs = wire.receive_files(fd, Path(tmp), lambda name: contract.output_ok(engine, name))
                if result is not None:
                    wire.require(len(outputs) == 1)
                for name, source in outputs.items():
                    target = result if result is not None else wire.destination(job, name)
                    os.replace(source, target)
        return code
