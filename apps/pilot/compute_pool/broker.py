"""User service holding the restricted SSH identities, separate from the website.

The local supervisor sends just one engine byte over a private Unix socket.
The only descriptor returned is an already authenticated, one-shot stream to
the fixed worker command. No SSH identity enters an account or engine sandbox.
"""
import argparse
import concurrent.futures
import contextlib
import ipaddress
import itertools
import json
import logging
import os
import re
import socket
import socketserver
import stat
import struct
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from . import placement, wire
from .client import validate_lease
from .contract import MINIMUM

LOG = logging.getLogger("ligandry.pool")
TICKETS = tuple(MINIMUM)
HANDSHAKE = 7
STATUS_INTERVAL = 25
MAX_NODES = 8
MAX_CONNECTIONS = 20


@dataclass(frozen=True)
class Node:
    name: str
    address: str
    keys: Path
    engines: tuple
    runtime: str

    def command(self, engine=None, *, probe=None, target=""):
        wire.require(engine is None or engine in self.engines)
        request = "v1 status" if engine is None else "v1 run " + engine
        if target:
            pin = placement.parse(target)
            wire.require(engine is not None and pin.node == self.name)
            if pin.index is not None:
                request += f" {pin.index} {pin.tag}"
        if probe is not None:
            wire.require(engine is None and type(probe) is int and 0 <= probe < 100)
            request = f"v1 probe {probe}"
        return [
            "/usr/bin/ssh", "-T", "-F", "/dev/null", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
            "-o", "IdentityAgent=none", "-o", "ForwardAgent=no", "-o", "ClearAllForwardings=yes",
            "-o", "StrictHostKeyChecking=yes", "-o", "UpdateHostKeys=no", "-o", "GlobalKnownHostsFile=/dev/null",
            "-o", "UserKnownHostsFile=" + str(self.keys / "known_hosts"),
            "-o", "ConnectionAttempts=1", "-o", "ConnectTimeout=4", "-o", "ServerAliveInterval=12",
            "-o", "ServerAliveCountMax=3", "-i", str(self.keys / self.name),
            "ligandry-node@" + self.address, request,
        ]


def load_nodes(directory):
    config = json.loads((directory / "nodes.json").read_bytes())
    nodes = []
    for name, spec in config.items():
        wire.require(re.fullmatch(r"[a-z][a-z0-9-]{0,23}", name) and name not in {"auto", "coordinator"})
        address = str(ipaddress.ip_address(spec["address"]))
        engines = tuple(spec.get("engines", TICKETS))
        wire.require(engines and set(engines) <= set(TICKETS))
        key = (directory / name).lstat()
        wire.require(stat.S_ISREG(key.st_mode) and key.st_uid == os.getuid() and key.st_mode & 0o077 == 0)
        runtime = spec.get("runtime", "")
        wire.require(re.fullmatch(r"sha256:[0-9a-f]{64}", runtime), "Expected the installed worker fingerprint")
        nodes.append(Node(name, address, directory, engines, runtime))
    wire.require(0 < len(nodes) <= MAX_NODES and (directory / "known_hosts").is_file())
    return nodes


def validate_identity(node, header, engine=None):
    """A pinned SSH key identifies a host. Check its deployed release as well."""
    wire.require(header.get("node") == node.name and header.get("version") == wire.VERSION)
    wire.require(header.get("runtime") == node.runtime, "Unexpected worker release")
    if engine:
        validate_lease(header, engine)


@contextlib.contextmanager
def connection(node, engine=None, *, probe=None, target=""):
    """Keep ownership of ssh until its stream closes, even if the caller dies."""
    stream, child = socket.socketpair()
    with stream, child, subprocess.Popen(node.command(engine, probe=probe, target=target), stdin=child, stdout=child, stderr=subprocess.DEVNULL,
                                        env={"LANG": "C", "PATH": "/usr/bin:/bin"}, close_fds=True) as process:
        child.close()
        try:
            stream.setsockopt(socket.SOL_SOCKET, socket.SO_RCVTIMEO, struct.pack("ll", 125 if probe is not None else HANDSHAKE, 0))
            header = wire.get(stream.fileno())
            stream.setsockopt(socket.SOL_SOCKET, socket.SO_RCVTIMEO, struct.pack("ll", 0, 0))
            if header.get("ok") is True:
                validate_identity(node, header, engine)
            yield header, stream
            stream.close()
            # A run lasts as long as its engine: ssh ends when the worker finishes, or when the stream closes (cancellation: the worker
            # treats end of file as a stop). Nothing here ends it earlier; a status check or a refused lease is only waited for briefly.
            process.wait(timeout=None if engine and header.get("ok") else 5)
        finally:
            stream.close()
            if process.poll() is None:
                process.kill()


def inspect(node):
    try:
        with connection(node) as (status, _):
            wire.require(status.get("ok") is True and isinstance(status.get("gpus"), list))
            status["engines"] = [e for e in status["engines"] if e in node.engines]
            for card in status["gpus"]:
                card["eligible"] = [e for e in card["eligible"] if e in status["engines"]]
            return status
    except (OSError, EOFError, KeyError, ValueError, TypeError, subprocess.SubprocessError):
        return {"node": node.name, "ok": False}


class Broker(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    socket_type = socket.SOCK_SEQPACKET
    daemon_threads = True
    request_queue_size = MAX_CONNECTIONS

    def __init__(self, path, nodes):
        self.directory = path.parent
        self.nodes = nodes
        self.turn = itertools.count()
        self.slots = threading.BoundedSemaphore(MAX_CONNECTIONS)
        self.refresh = threading.Event()
        super().__init__(str(path), Handler)

    def ordered(self, engine, chosen=""):
        nodes = [node for node in self.nodes if engine in node.engines and (not chosen or node.name == chosen)]
        if chosen:
            return nodes
        if not nodes:
            return []
        start = next(self.turn) % len(nodes)
        return nodes[start:] + nodes[:start]

    def monitor(self):
        old = {}
        dest = self.directory / "status.json"
        tmp = self.directory / ".status.tmp"
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(self.nodes)) as pool:
            while True:
                self.refresh.clear()
                results = list(pool.map(inspect, self.nodes))
                for item in results:
                    if old.get(item["node"]) != item["ok"]:
                        LOG.info("%s %s", item["node"], "connected" if item["ok"] else "unavailable")
                        old[item["node"]] = item["ok"]
                try:
                    tmp.write_text(json.dumps({"checked": int(time.time()), "nodes": results}, allow_nan=False))
                    tmp.replace(dest)
                except OSError:
                    LOG.warning("Capacity snapshot could not be written")
                self.refresh.wait(STATUS_INTERVAL)
                time.sleep(2)  # coalesce bursts of short jobs


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        if not self.server.slots.acquire(blocking=False):
            return
        try:
            # No other uid may borrow a stream, even if the socket mode drifts.
            _, uid, _ = struct.unpack("3i", self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            if uid != os.getuid():
                return
            self.request.settimeout(2)
            ticket = self.request.recv(placement.MAX_PACKET + 1)
            if not ticket or len(ticket) > placement.MAX_PACKET or ticket[0] >= len(TICKETS):
                return
            try:
                pin = placement.parse(ticket[1:].decode("ascii"))
            except ValueError:
                return
            engine = TICKETS[ticket[0]]
            for node in self.server.ordered(engine, pin.node):
                handed_off = False
                try:
                    args = {"target": pin.token} if pin.node else {}
                    with connection(node, engine, **args) as (header, channel):
                        if header.get("ok") is not True:
                            continue
                        wire.require(pin.accepts(header["node"], header["gpu"]), "Wrong GPU offered")
                        packet = json.dumps(header, allow_nan=False).encode()
                        wire.require(len(packet) <= 2048)
                        socket.send_fds(self.request, [packet], [channel.fileno()])
                        handed_off = True
                        LOG.info("Assigned %s to %s device %d", engine, node.name, header["gpu"]["index"])
                        self.server.refresh.set()
                    return
                except (OSError, EOFError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
                    LOG.warning("Worker session unavailable on %s", node.name)
                    if handed_off:
                        return  # never retry after releasing the stream
                finally:
                    if handed_off:
                        self.server.refresh.set()
            self.request.send(b"{}")
        except OSError:
            pass
        finally:
            self.server.slots.release()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--keys", type=Path, required=True)
    parser.add_argument("--socket", type=Path, required=True)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    os.umask(0o077)
    nodes = load_nodes(args.keys)
    path = args.socket
    path.parent.mkdir(mode=0o700, exist_ok=True)
    if path.is_socket() and not path.is_symlink():
        with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as check:
            try:
                check.connect(str(path))
            except ConnectionRefusedError:
                path.unlink()
            else:
                raise RuntimeError("A pool broker is already running")
    with Broker(path, nodes) as broker:
        path.chmod(0o600)
        threading.Thread(target=broker.monitor, daemon=True).start()
        broker.serve_forever()


if __name__ == "__main__":
    main()
