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
from django.contrib.auth import get_user_model

DEFAULT_STATIONS = 7 if os.environ.get("LIGANDRY_POOL_SOCKET") else 5
MAX_STATIONS = int(os.environ.get("LIGANDRY_PILOT_MAX_STATIONS") or DEFAULT_STATIONS)
RESERVE_OPERATOR = os.environ.get("LIGANDRY_PILOT_OPERATOR_SLOT") == "1"
IDLE = 15 * 60
IDLE_WHEN_FULL = 5 * 60
RETENTION = 30 * 86400
MAX_BYTES = int(float(os.environ.get("LIGANDRY_PILOT_WORKSPACE_GIB") or 50) * (1 << 30))     # what one account's folder may hold before new writes wait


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
    return shutil.disk_usage(home).free < (20 << 30)


def threads() -> int:
    """Threads for the programs an account runs: what the operator set (`LIGANDRY_PILOT_THREADS`), else every processor but one."""
    try:
        wanted = int(os.environ.get("LIGANDRY_PILOT_THREADS") or 0)
    except ValueError:
        wanted = 0
    return wanted if wanted > 0 else max(1, len(os.sched_getaffinity(0)) - 1)


def cabs_environment() -> dict:
    """Where a confined process finds CABS-flex's engine builds, when CABS-flex is installed in the runtime. The supervisor builds engines there on
    request; the confined process may run them but not write them (station.py)."""
    prefix = Path(settings.PREFIX)
    compiler = prefix / "envs" / "cabs-flex-build" / "bin" / "gfortran"
    source = prefix / "components" / "cabs-flex" / "CABSflex_standalone" / "CABS" / "data" / "data0.dat"
    if not (compiler.is_file() and source.is_file()):
        return {}
    builds = settings.STATE / "cabs-builds"
    builds.mkdir(parents=True, exist_ok=True, mode=0o755)
    return {"LIGANDRY_CABS_BUILDS": str(builds), "LIGANDRY_CABS_FORTRAN": str(compiler), "LIGANDRY_CABS_SOURCE": str(source)}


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
                   LIGANDRY_DATA=str(home), LIGANDRY_HOSTED="1", OMP_NUM_THREADS=str(threads()), OPENBLAS_NUM_THREADS=str(threads()),
                   CUDA_VISIBLE_DEVICES="0", XDG_CACHE_HOME=str(tmp / "cache"))
        env.update(cabs_environment())
        for name in ("LIGANDRY_POOL_SOCKET", "LIGANDRY_GPU_WAIT_SECONDS", "LIGANDRY_GPU_RUN_SECONDS", "LIGANDRY_PILOT_MAX_FILE_GIB"):
            if os.environ.get(name):
                env[name] = os.environ[name]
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
            try:
                self.process.terminate()
                await asyncio.wait_for(self.process.wait(), 8)
            except TimeoutError:
                try:
                    self.process.kill()
                except ProcessLookupError:
                    pass
                await self.process.wait()
            except ProcessLookupError:
                await self.process.wait()


# A single ASGI gateway owns this pool. No system credentials or session IDs enter its children.
pool: dict[int, Station] = {}
# All three maps are owned by the gateway's event loop. Reserve the slot
# before yielding and share starts per account. No lock spans process startup,
# an idle probe, a client request or the removal of an expired workspace.
opening: dict[int, asyncio.Task] = {}
closing: dict[int, asyncio.Task] = {}
expiring: set[int] = set()


def occupied():
    return len(pool) + len(opening)


async def _start(account):
    try:
        pool[account] = await Station.start(account)
    finally:
        opening.pop(account, None)


async def _close(account, station):
    try:
        await station.close()
    finally:
        if pool.get(account) is station:
            pool.pop(account)
        closing.pop(account, None)


async def _retire(account, station, age):
    """Retire an idle process only after affirmative proof that it has no job."""
    if station.leases or account in closing or pool.get(account) is not station:
        return False
    last = station.last
    if station.process.returncode is None:
        if time.monotonic() - last < age:
            return False
        try:
            response = await station.client.get("/_busy", timeout=2)
            if response.status_code != 200 or response.json() is not False:
                return False
        except (httpx.HTTPError, ValueError):
            return False
        # A request can acquire and release the station during the probe.
        if station.leases or station.last != last or account in closing or pool.get(account) is not station:
            return False
    task = closing[account] = asyncio.create_task(_close(account, station))
    task.add_done_callback(_consume)
    await asyncio.shield(task)
    return True


def _consume(task):
    # A browser may disconnect before a shared start/close finishes.
    if not task.cancelled():
        task.exception()


async def _includes_superuser(accounts):
    return await get_user_model().objects.filter(pk__in=accounts, is_active=True, is_staff=True, is_superuser=True).aexists()


@asynccontextmanager
async def acquire(account):
    while True:
        if account in expiring:
            raise Unavailable
        if account in closing or account in opening:
            await asyncio.shield(closing.get(account) or opening[account])
            continue
        station = pool.get(account)
        if station:
            if station.process.returncode is None:
                station.leases += 1
                break
            if not await _retire(account, station, 0):
                raise Unavailable
            continue
        limit = MAX_STATIONS
        if RESERVE_OPERATOR and MAX_STATIONS > 1 and occupied() == MAX_STATIONS - 1:
            # Only query roles when assigning the last free slot. No identity
            # from a browser header or client-side session is authoritative.
            before = pool.keys() | opening.keys()
            if not await _includes_superuser(before | {account}):
                limit -= 1
            if before != pool.keys() | opening.keys() or account in expiring:
                continue
        if occupied() >= limit:
            # Prefer the least recently used workspace. Never evict a process
            # with a live request, job, unresponsive API or recent activity.
            for owner, item in sorted(pool.items(), key=lambda pair: pair[1].last):
                if await _retire(owner, item, IDLE_WHEN_FULL):
                    break
            else:
                if occupied() >= limit and account not in pool and account not in opening:
                    raise Unavailable
            continue
        task = opening[account] = asyncio.create_task(_start(account))
        task.add_done_callback(_consume)
        await asyncio.shield(task)
    try:
        yield station
    finally:
        station.leases -= 1
        station.last = time.monotonic()
        os.utime(station.home)


async def shutdown():
    # Finish outstanding starts even if their last waiter disconnected.
    await asyncio.gather(*opening.values(), *closing.values(), return_exceptions=True)
    await asyncio.gather(*(st.close() for st in pool.values()))
    pool.clear()


async def maintenance():
    while True:
        await asyncio.sleep(60)
        await asyncio.gather(*(_retire(account, station, IDLE) for account, station in list(pool.items())))
        for folder in (settings.STATE / "workspaces").glob("*"):
            if not folder.name.isdecimal() or folder.is_symlink():
                continue
            account = int(folder.name)
            if account in pool or account in opening or time.time() - folder.stat().st_mtime <= RETENTION:
                continue
            expiring.add(account)
            try:
                await asyncio.to_thread(shutil.rmtree, folder)
            finally:
                expiring.discard(account)
