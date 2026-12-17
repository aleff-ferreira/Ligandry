"""Bounded pool of network-isolated, single-account Ligandry processes."""
import asyncio
import os
import shutil
import sys
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path

import httpx
from django.conf import settings

MAX_STATIONS = 7 if os.environ.get("LIGANDRY_POOL_SOCKET") else 5
IDLE = 15 * 60
RETENTION = 30 * 86400
MAX_BYTES = 2 << 30


class Unavailable(Exception):
    pass


def prepare(home: Path, ipc: Path):
    home.mkdir(parents=True, exist_ok=True, mode=0o700)
    ipc.mkdir(parents=True, exist_ok=True, mode=0o700)
    (ipc / "api.sock").unlink(missing_ok=True)
    (settings.STATE / "gpu.lock").touch(exist_ok=True, mode=0o600)
    for engine_id in ("autodock-gpu", "gnina", "vina-gpu", "boltz2", "dynamicbind", "cellgemma"):
        engine = Path("engines") / engine_id
        dest = home / engine
        if any(path.is_symlink() for path in (home, ipc, dest.parent, dest)):
            raise Unavailable
        dest.mkdir(parents=True, exist_ok=True)
        for filename in ("health.json", "limits.json", "selftest.json"):
            source = settings.STATE / "engine" / engine / filename
            if source.is_file():
                # Atomic replacement. Do not follow a link created in a previous sandbox.
                temp = dest / (filename + ".tmp")
                temp.unlink(missing_ok=True)
                with temp.open("xb") as f:
                    f.write(source.read_bytes())
                temp.replace(dest / filename)
    os.utime(home)


def full(home: Path):
    used = 0
    for entry in home.rglob("*"):
        try:
            used += entry.lstat().st_size
        except FileNotFoundError:
            continue
        if used >= MAX_BYTES:
            return True
    return shutil.disk_usage(home).free < (5 << 30)


def command(ipc: Path):
    return [sys.executable, "-B", str(settings.BASE.parent / "station.py"), str(ipc)]


@dataclass
class Station:
    home: Path
    process: asyncio.subprocess.Process
    client: httpx.AsyncClient
    last: float
    leases: int = 0
    uploads: int = 0

    @classmethod
    async def start(cls, account):
        home = settings.STATE / "workspaces" / str(account)
        ipc = settings.STATE / "sockets" / str(account)
        await asyncio.to_thread(prepare, home, ipc)
        tmp = home / ".tmp"
        tmp.mkdir(exist_ok=True, mode=0o700)
        if tmp.is_symlink():
            raise Unavailable
        env = dict(PATH="/usr/bin:/bin", PYTHONNOUSERSITE="1", HOME=str(tmp), TMPDIR=str(tmp), LANG="C.UTF-8",
                   PYTHONPATH=str(settings.BASE.parents[2]), LIGANDRY_HOME=str(settings.PREFIX),
                   LIGANDRY_GPU_LOCK=str(settings.STATE / "gpu.lock"),
                   LIGANDRY_DATA=str(home), LIGANDRY_HOSTED="1", OMP_NUM_THREADS="2", OPENBLAS_NUM_THREADS="1",
                   CUDA_VISIBLE_DEVICES="0", XDG_CACHE_HOME=str(tmp / "cache"))
        if os.environ.get("LIGANDRY_POOL_SOCKET"):
            env["LIGANDRY_POOL_SOCKET"] = os.environ["LIGANDRY_POOL_SOCKET"]
        proc = await asyncio.create_subprocess_exec(*command(ipc), env=env, cwd=home, stdin=asyncio.subprocess.DEVNULL)
        socket = ipc / "api.sock"
        client = httpx.AsyncClient(base_url="http://127.0.0.1:8000", timeout=100, trust_env=False,
                                   transport=httpx.AsyncHTTPTransport(uds=str(socket)))
        station = cls(home, proc, client, time.monotonic())
        try:
            for _ in range(250):
                if proc.returncode is not None:
                    break
                if socket.is_socket():
                    try:
                        if (await client.get("/_busy", timeout=2)).status_code == 200:
                            return station
                    except httpx.HTTPError:
                        pass
                await asyncio.sleep(.08)
            raise Unavailable
        except BaseException:
            await station.close()
            raise

    async def close(self):
        await self.client.aclose()
        if self.process.returncode is None:
            self.process.terminate()
            try:
                await asyncio.wait_for(self.process.wait(), 8)
            except TimeoutError:
                self.process.kill()
                await self.process.wait()


# A single ASGI gateway owns this pool. No system credentials or session IDs enter its children.
pool: dict[int, Station] = {}
lock = asyncio.Lock()


@asynccontextmanager
async def acquire(account):
    async with lock:
        station = pool.get(account)
        if station and station.process.returncode is not None:
            await pool.pop(account).close()
            station = None
        if not station:
            if len(pool) >= MAX_STATIONS:
                raise Unavailable
            station = pool[account] = await Station.start(account)
        station.leases += 1
    try:
        yield station
    finally:
        station.leases -= 1
        station.last = time.monotonic()
        os.utime(station.home)


async def maintenance():
    while True:
        await asyncio.sleep(60)
        async with lock:
            for account, station in list(pool.items()):
                if station.leases or time.monotonic() - station.last < IDLE:
                    continue
                if station.process.returncode is None:
                    try:
                        if (await station.client.get("/_busy", timeout=2)).json():
                            continue
                    except (httpx.HTTPError, ValueError):
                        continue
                await pool.pop(account).close()
            for folder in (settings.STATE / "workspaces").glob("*"):
                if (folder.name.isdecimal() and int(folder.name) not in pool and not folder.is_symlink()
                        and time.time() - folder.stat().st_mtime > RETENTION):
                    await asyncio.to_thread(shutil.rmtree, folder)
