"""Read-only capacity inventory and admission to an individual GPU."""
import fcntl
import hashlib
import os
import re
import shutil
import subprocess
from pathlib import Path

from .contract import MINIMUM
from .wire import require

# A CUDA process may have little memory resident while fully occupying an SM.
MAX_LOAD = 25
MAX_TEMP = 82
GIB = 1 << 30
UUID = re.compile(r"GPU-[a-fA-F0-9-]{36}")


def smi(query):
    result = subprocess.run(["/usr/bin/nvidia-smi", query, "--format=csv,noheader,nounits"],
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=5, check=True,
                            env={"PATH": "/usr/bin:/bin", "LANG": "C"}, text=True)
    return [[v.strip() for v in line.split(",")] for line in result.stdout.splitlines() if line.strip()]


def device_numbers():
    """NVML indices and /dev/nvidia* minor numbers can be in opposite order."""
    devices = {}
    for file in Path("/proc/driver/nvidia/gpus").glob("*/information"):
        fields = dict(line.split(":", 1) for line in file.read_text().splitlines() if ":" in line)
        if "GPU UUID" in fields and "Device Minor" in fields:
            devices[fields["GPU UUID"].strip()] = int(fields["Device Minor"])
    return devices


def inventory():
    rows = smi("--query-gpu=index,uuid,name,memory.total,memory.free,utilization.gpu,temperature.gpu,driver_version,compute_cap")
    active = set()
    for uuid, pid, memory, *name in smi("--query-compute-apps=gpu_uuid,pid,used_gpu_memory,process_name"):
        require(UUID.fullmatch(uuid) and pid.isdecimal(), "Unavailable compute process list")
        # NoMachine registers a zero-byte graphics helper on the console GPU.
        # Still enforce load, temperature, VRAM and all other process checks.
        if memory == "0" and len(name) == 1:
            if Path(name[0]).name == "nxnode.bin":
                continue
            if name[0] == "[Not Found]" and int(pid) > 0:
                # NVML may keep a zero-byte slot after the desktop helper
                # exits. Only ignore it if the kernel confirms no such PID.
                try:
                    os.kill(int(pid), 0)
                except ProcessLookupError:
                    continue
                except PermissionError:
                    pass
        active.add(uuid)
    minors = device_numbers()
    gpus = []
    for index, uuid, name, total, free, load, temp, driver, capability in rows:
        if uuid not in minors or not UUID.fullmatch(uuid):
            continue
        number = minors[uuid]
        file = Path("/dev/nvidia" + str(number))
        if not file.is_char_device() or os.minor(file.stat().st_rdev) != number or not os.access(file, os.R_OK | os.W_OK):
            continue
        gpus.append({"index": int(index), "uuid": uuid, "minor": number, "name": name,
                     "memory_mib": int(total), "free_mib": int(free), "load": int(load),
                     "temperature": int(temp), "driver": driver, "capability": capability, "occupied": uuid in active})
    return gpus


def capacity(scratch):
    info = {}
    for line in Path("/proc/meminfo").read_text().splitlines():
        name, value = line.split(":", 1)
        if name in ("MemTotal", "MemAvailable"):
            info[name] = int(value.split()[0]) // 1024
    return {"cpu_threads": len(os.sched_getaffinity(0)), "ram_mib": info["MemTotal"],
            "available_mib": info["MemAvailable"], "scratch_free_gib": shutil.disk_usage(scratch).free // GIB}


def idle(gpu):
    return not gpu["occupied"] and gpu["load"] <= MAX_LOAD and gpu["temperature"] < MAX_TEMP


def eligible(gpu, engine):
    return idle(gpu) and gpu["free_mib"] >= MINIMUM[engine]


def try_lock(locks, uuid):
    require(UUID.fullmatch(uuid))
    lease = (locks / (uuid + ".lock")).open("a+b")
    try:
        fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lease.close()
        return None
    return lease


def reserve(locks, cards, engine):
    # Leave the larger cards available for workloads with larger memory requirements.
    for gpu in sorted(cards, key=lambda g: (g["memory_mib"], g["load"], -g["free_mib"])):
        if eligible(gpu, engine):
            lease = try_lock(locks, gpu["uuid"])
            if lease:
                return gpu, lease
    return None, None


def device_tag(gpu):
    """Bind an internal ticket to the device even if the driver changes its ordinal."""
    return hashlib.sha256(gpu["uuid"].encode("ascii")).hexdigest()[:16]


def public_gpu(gpu):
    result = {k: v for k, v in gpu.items() if k not in {"uuid", "minor", "occupied"}}
    result["device_tag"] = device_tag(gpu)
    return result


def coordinator_card():
    """This installation exposes one local device, shared with the example queue."""
    cards = inventory()
    return next((card for card in cards if card["index"] == 0 and card["minor"] == 0), None)
