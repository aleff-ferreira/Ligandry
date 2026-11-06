"""Writes the host fixtures HF01 to HF14 (and their variants) of UX_SPEC 3.12 into `fixtures/hosts/`.

Run: `python -m ligandry._testing.make_fixtures`. Each fixture is a `SystemInfo` as `to_dict()` writes it, the
answers of the slow probes, and what the install folder contains before setup starts. Values that were measured
on the research host (HF02) come from install-map.md; the others are the configurations the matrix describes.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any, Dict, List

OUT = Path(__file__).parent / "fixtures" / "hosts"
TOOLS = ["conda", "mamba", "micromamba", "docker", "podman", "apptainer", "singularity", "git", "make", "gcc", "g++", "nvcc",
         "sbatch", "ssh", "rsync", "clinfo", "node", "npm", "curl", "wget", "python3", "uv", "nvidia-smi", "sudo"]
LIBS = {"libgomp.so.1": "/lib/x86_64-linux-gnu/libgomp.so.1", "libX11.so.6": "/lib/x86_64-linux-gnu/libX11.so.6",
        "libXext.so.6": "/lib/x86_64-linux-gnu/libXext.so.6", "libXrender.so.1": "/lib/x86_64-linux-gnu/libXrender.so.1",
        "libOpenCL.so.1": None, "libcuda.so.1": "/lib/x86_64-linux-gnu/libcuda.so.1"}
HOSTS_OK = {h: {"ok": True, "ms": ms} for h, ms in (("github.com", 120), ("release-assets.githubusercontent.com", 140), ("pypi.org", 90),
                                                  ("files.pythonhosted.org", 95), ("conda.anaconda.org", 210), ("archives.boost.io", 400),
                                                  ("zenodo.org", 900), ("huggingface.co", 300))}


def gpu(name: str, memory_mb: int, driver: str, cc: str, index: int = 0, free_mb: int = None) -> dict:
    return {"name": name, "memory_mb": memory_mb, "driver": driver, "compute_cap": cc, "index": index,
            "memory_free_mb": free_mb if free_mb is not None else int(memory_mb * 0.9)}


def mount(path: str, free_mb: int, fstype: str = "ext4", noexec: bool = False, total_mb: int = 1_000_000) -> dict:
    return {"path": path, "exists": True, "fstype": fstype, "options": "rw,relatime" + (",noexec" if noexec else ""), "target": "/",
            "free_mb": free_mb, "total_mb": total_mb, "noexec": noexec,
            "network_or_windows": fstype in ("9p", "drvfs", "ntfs", "nfs", "cifs", "exfat") or path.startswith("/mnt/")}


def base(**over: Any) -> dict:
    """Native Ubuntu 24.04, x86_64, one Ampere GPU with a current driver, build tools present, no conda."""
    tools = {t: None for t in TOOLS}
    tools.update({"git": "/usr/bin/git", "make": "/usr/bin/make", "gcc": "/usr/bin/gcc", "g++": "/usr/bin/g++", "ssh": "/usr/bin/ssh",
                  "rsync": "/usr/bin/rsync", "curl": "/usr/bin/curl", "wget": "/usr/bin/wget", "python3": "/usr/bin/python3",
                  "nvidia-smi": "/usr/bin/nvidia-smi", "sudo": "/usr/bin/sudo"})
    system = {
        "os": "linux", "distro": "ubuntu", "arch": "x86_64", "wsl": False, "python": "3.12.3", "cpu_count": 16, "cpu_affinity": 16,
        "gpus": [gpu("NVIDIA GeForce RTX 3080", 10240, "550.54.14", "8.6")], "tools": tools, "distro_version": "24.04", "distro_like": "debian",
        "wsl_kind": "none", "kernel": "6.8.0-45-generic", "glibc": "2.39", "ram_mb": 32768, "ram_available_mb": 28000,
        "cgroup_cpu_limit": None, "cgroup_memory_limit_mb": None,
        "nvidia_smi": {"present": True, "ok": True, "returncode": 0, "stderr": "", "cuda_version": "12.4", "driver": "550.54.14"},
        "libs": dict(LIBS), "opencl": {"loader": None, "icds": [], "platforms": []}, "proxy": {}, "leaky_env": [],
        "mounts": {"prefix": mount("~/.ligandry", 500_000), "tmp": mount("/tmp", 500_000)},
        "root_user": False, "container": False, "jetson": False, "sources": {},
    }
    system.update(over)
    return system


def probes(**over: Any) -> dict:
    p = {"network": dict(HOSTS_OK), "network_default": {"ok": True, "ms": 150}, "speed_bytes_per_s": 8.4e6, "sudo": "password",
         "cudart": {"driver_cuda": "12.4", "runtime_cuda": "12.9", "devices": [{"index": 0, "compute_cap": "8.6", "free_mb": 9200, "total_mb": 10240}]},
         "writable": True, "rate_limit": {"limit": 60, "remaining": 55, "reset": 1800000000, "reset_in_s": 1800}, "localhost_proxied": False}
    p.update(over)
    return p


def fixture(id: str, title: str, states: List[str], system: dict, probes_: dict = None, prefix: dict = None, time_scale: float = 0.01) -> dict:
    return {"id": id, "title": title, "states": states, "system": system, "probes": probes_ or probes(), "prefix": prefix or {},
            "time_scale": time_scale}


def existing_state(prefix_path: str = "/home/ana/.ligandry") -> Dict[str, dict]:
    host = {"glibc": "2.39", "arch": "x86_64", "gpu_ccs": ["8.6"], "gpu_names": ["NVIDIA GeForce RTX 3080"], "driver": "550.54.14", "prefix": prefix_path}
    entry = lambda name, group: {"name": name, "group": group, "title": name, "installed_at": "2026-09-01T10:00:00Z", "host": host,
                                 "health": {"state": "verified", "kind": "check_command"}, "relocatable": True, "rebuild_on": []}
    return {"core": entry("Ligandry Core", "core"), "rdkit-meeko": entry("RDKit + Meeko", "prep"), "autogrid4": entry("AutoGrid4", "prep"),
            "autodock-gpu": {**entry("AutoDock-GPU", "engine"), "relocatable": False, "rebuild_on": ["gpu", "prefix_moved", "glibc"]},
            "cuda-core": entry("CUDA core runtime", "runtime"), "cuda-dnn": entry("CUDA deep-learning libraries", "runtime"),
            "gnina": entry("GNINA", "engine")}


def build() -> List[dict]:
    out: List[dict] = []
    out.append(fixture("HF01", "Native Ubuntu 24.04, RTX 3080 (Ampere), current driver, prebuilt engines", ["S00"], base()))
    out.append(fixture("HF01a", "HF01 with an existing installation", ["S01"], base(), prefix={"state": existing_state()}))
    out.append(fixture("HF01b", "HF01 on Ubuntu 26.04", ["S40"], base(distro_version="26.04", python="3.14.0", kernel="7.1.0-10-generic")))
    out.append(fixture("HF01c", "HF01 whose prefix also holds libraries/ and runs/", ["S39"], base(), prefix={"state": existing_state(), "data_dirs": ["libraries", "runs"]}))

    wsl_tools = {**base()["tools"], "conda": "/home/aleff/anaconda3/condabin/conda", "nvidia-smi": "/usr/lib/wsl/lib/nvidia-smi"}
    hf02 = base(wsl=True, wsl_kind="2", kernel="6.6.114.1-microsoft-standard-WSL2", cpu_count=24, cpu_affinity=24, ram_mb=21006, ram_available_mb=18048,
                gpus=[gpu("NVIDIA GeForce RTX 5070 Laptop GPU", 8151, "592.02", "12.0", free_mb=7320)], tools=wsl_tools,
                nvidia_smi={"present": True, "ok": True, "returncode": 0, "stderr": "", "cuda_version": "13.1", "driver": "592.02"},
                libs={**LIBS, "libcuda.so.1": "/usr/lib/wsl/lib/libcuda.so.1"}, mounts={"prefix": mount("~/.ligandry", 442_000), "tmp": mount("/tmp", 442_000)})
    hf02_probes = probes(cudart={"driver_cuda": "13.1", "runtime_cuda": "12.9", "devices": [{"index": 0, "compute_cap": "12.0", "free_mb": 6999, "total_mb": 8150}]})
    out.append(fixture("HF02", "This host: WSL2, RTX 5070 Laptop (Blackwell sm_120), 24 threads, 21 GB, source-build path", ["S11", "S25"], hf02, hf02_probes))

    slim_libs = {**LIBS, "libgomp.so.1": None, "libX11.so.6": None, "libXext.so.6": None, "libXrender.so.1": None}
    hf03 = base(distro_version="22.04", glibc="2.35", python="3.10.12", kernel="5.15.0-122-generic", gpus=[gpu("NVIDIA GeForce RTX 4090", 24564, "535.183", "8.9")],
                nvidia_smi={"present": True, "ok": True, "returncode": 0, "stderr": "", "cuda_version": "12.2", "driver": "535.183"}, libs=slim_libs)
    out.append(fixture("HF03", "Ubuntu 22.04 slim image: libgomp1 and the X11 client libraries are missing", ["S02"], hf03, probes(cudart={"driver_cuda": "12.2", "runtime_cuda": "12.9", "devices": [{"index": 0, "compute_cap": "8.9", "free_mb": 23000, "total_mb": 24564}]})))
    out.append(fixture("HF03a", "Fedora 40", ["S04"], base(distro="fedora", distro_version="40", distro_like="", kernel="6.10.3-200.fc40.x86_64")))
    out.append(fixture("HF03b", "WSL1", ["S06"], base(wsl=True, wsl_kind="1", kernel="4.4.0-19041-Microsoft", gpus=[], nvidia_smi={"present": False, "ok": False, "returncode": None, "stderr": "", "cuda_version": "", "driver": ""}, tools={**base()["tools"], "nvidia-smi": None}), probes(cudart=None)))
    out.append(fixture("HF03c", "Running as root in a container", ["S37"], base(root_user=True, container=True, mounts={"prefix": mount("/root/.ligandry", 100_000), "tmp": mount("/tmp", 100_000)})))
    blackwell = dict(gpus=[gpu("NVIDIA GeForce RTX 5090", 32607, "580.65", "12.0")], nvidia_smi={"present": True, "ok": True, "returncode": 0, "stderr": "", "cuda_version": "13.0", "driver": "580.65"})
    bw_probes = probes(cudart={"driver_cuda": "13.0", "runtime_cuda": "12.9", "devices": [{"index": 0, "compute_cap": "12.0", "free_mb": 31000, "total_mb": 32607}]})
    out.append(fixture("HF03d", "Blackwell host without git", ["S26"], base(tools={**base()["tools"], "git": None}, **blackwell), bw_probes))
    out.append(fixture("HF03e", "Blackwell host without make or a compiler", ["S27"], base(tools={**base()["tools"], "make": None, "gcc": None, "g++": None}, **blackwell), bw_probes))
    out.append(fixture("HF03f", "No curl, no wget, no python3", ["S03"], base(tools={**base()["tools"], "curl": None, "wget": None, "python3": None})))
    out.append(fixture("HF03g", "NVIDIA Jetson (L4T), aarch64, no nvidia-smi", ["S41"], base(arch="aarch64", jetson=True, gpus=[], tools={**base()["tools"], "nvidia-smi": None}, nvidia_smi={"present": False, "ok": False, "returncode": None, "stderr": "", "cuda_version": "", "driver": ""}), probes(cudart=None)))

    no_gpu = dict(gpus=[], tools={**base()["tools"], "nvidia-smi": None}, nvidia_smi={"present": False, "ok": False, "returncode": None, "stderr": "", "cuda_version": "", "driver": ""}, libs={**LIBS, "libcuda.so.1": None})
    out.append(fixture("HF04", "Ubuntu 22.04, no NVIDIA GPU, processor only", ["S08"], base(distro_version="22.04", glibc="2.35", python="3.10.12", **no_gpu), probes(cudart=None)))
    out.append(fixture("HF04a", "WSL2 without GPU passthrough", ["S07"], base(wsl=True, wsl_kind="2", kernel="6.6.87.2-microsoft-standard-WSL2", **no_gpu), probes(cudart=None)))

    smi_fail = {"present": True, "ok": False, "returncode": 12, "stderr": "Failed to initialize NVML: Driver/library version mismatch\nNVML library version: 550.120", "cuda_version": "", "driver": ""}
    out.append(fixture("HF05", "nvidia-smi present but failing: Driver/library version mismatch", ["S09"], base(gpus=[], nvidia_smi=smi_fail), probes(cudart=None)))
    out.append(fixture("HF05a", "A driver change that needs a restart", ["S36"], base(gpus=[], nvidia_smi=smi_fail), probes(cudart=None, pending_restart=True)))

    out.append(fixture("HF06", "Turing T4 with driver 470 (CUDA 11.4)", ["S10", "S35"],
                       base(gpus=[gpu("Tesla T4", 15360, "470.82.01", "7.5")], nvidia_smi={"present": True, "ok": True, "returncode": 0, "stderr": "", "cuda_version": "11.4", "driver": "470.82.01"}),
                       probes(cudart={"driver_cuda": "11.4", "runtime_cuda": "12.9", "devices": [{"index": 0, "compute_cap": "7.5", "free_mb": 14000, "total_mb": 15360}]})))
    out.append(fixture("HF07", "RTX 3090 and RTX 5090 in one machine", ["S13", "S11"],
                       base(gpus=[gpu("NVIDIA GeForce RTX 3090", 24576, "580.65", "8.6", 0), gpu("NVIDIA GeForce RTX 5090", 32607, "580.65", "12.0", 1)],
                            nvidia_smi={"present": True, "ok": True, "returncode": 0, "stderr": "", "cuda_version": "13.0", "driver": "580.65"}),
                       probes(cudart={"driver_cuda": "13.0", "runtime_cuda": "12.9", "devices": [{"index": 0, "compute_cap": "8.6", "free_mb": 23000, "total_mb": 24576}, {"index": 1, "compute_cap": "12.0", "free_mb": 31000, "total_mb": 32607}]})))
    out.append(fixture("HF08", "Ubuntu 20.04, glibc 2.31, RTX 2080", ["S05", "S35"],
                       base(distro_version="20.04", glibc="2.31", python="3.8.10", kernel="5.4.0-200-generic", gpus=[gpu("NVIDIA GeForce RTX 2080", 8192, "535.183", "7.5")],
                            nvidia_smi={"present": True, "ok": True, "returncode": 0, "stderr": "", "cuda_version": "12.2", "driver": "535.183"}),
                       probes(cudart={"driver_cuda": "12.2", "runtime_cuda": "12.9", "devices": [{"index": 0, "compute_cap": "7.5", "free_mb": 7500, "total_mb": 8192}]})))
    out.append(fixture("HF09", "Offline", ["S19"], base(), probes(network={}, network_default={"ok": False, "ms": 3000, "error": "dns", "detail": "Temporary failure in name resolution"}, speed_bytes_per_s=None)))
    proxied = base(proxy={"HTTPS_PROXY": "http://user:***@proxy.corp.example:3128", "NO_PROXY": ""})
    out.append(fixture("HF10", "Corporate proxy with TLS inspection: conda and PyPI files fail the certificate check", ["S20"], proxied,
                       probes(network={**HOSTS_OK, "conda.anaconda.org": {"ok": False, "ms": 410, "error": "tls", "detail": "certificate verify failed: self-signed certificate in certificate chain"},
                                       "files.pythonhosted.org": {"ok": False, "ms": 380, "error": "tls", "detail": "certificate verify failed"}}, localhost_proxied=True)))
    out.append(fixture("HF10a", "GitHub rate limit exhausted", ["S21"], proxied, probes(rate_limit={"limit": 60, "remaining": 0, "reset": 1800000000, "reset_in_s": 2400}, localhost_proxied=True)))
    out.append(fixture("HF11", "GTX 780 (Kepler, compute capability 3.5)", ["S12"], base(gpus=[gpu("NVIDIA GeForce GTX 780", 3072, "470.82.01", "3.5")], nvidia_smi={"present": True, "ok": True, "returncode": 0, "stderr": "", "cuda_version": "11.4", "driver": "470.82.01"}), probes(cudart=None)))
    out.append(fixture("HF11a", "GTX 1080 (Pascal, 6.1)", ["S43"], base(gpus=[gpu("NVIDIA GeForce GTX 1080", 8192, "550.54.14", "6.1")]), probes(cudart={"driver_cuda": "12.4", "runtime_cuda": "12.9", "devices": [{"index": 0, "compute_cap": "6.1", "free_mb": 7600, "total_mb": 8192}]})))
    out.append(fixture("HF11b", "GTX 1650 with 4 GB", ["S44"], base(gpus=[gpu("NVIDIA GeForce GTX 1650", 4096, "550.54.14", "7.5")]), probes(cudart={"driver_cuda": "12.4", "runtime_cuda": "12.9", "devices": [{"index": 0, "compute_cap": "7.5", "free_mb": 3800, "total_mb": 4096}]})))
    out.append(fixture("HF12", "Small disk (1 GB free) and noexec /tmp", ["S16", "S45"], base(mounts={"prefix": mount("~/.ligandry", 1000, total_mb=20000), "tmp": mount("/tmp", 1000, noexec=True, total_mb=20000)})))
    out.append(fixture("HF12a", "Low memory (4 GB) on a Blackwell host that must build", ["S15"], base(ram_mb=4096, ram_available_mb=3000, **blackwell), bw_probes))
    out.append(fixture("HF12b", "Prefix on the Windows drive (/mnt/c, 9p)", ["S17"], base(wsl=True, wsl_kind="2", kernel="6.6.114.1-microsoft-standard-WSL2", mounts={"prefix": mount("/mnt/c/ligandry", 300_000, fstype="9p"), "tmp": mount("/tmp", 300_000)})))
    out.append(fixture("HF12c", "Prefix path with spaces", ["S18"], base(mounts={"prefix": mount("/home/ana/my ligandry", 300_000), "tmp": mount("/tmp", 300_000)})))
    out.append(fixture("HF12d", "Prefix not writable", ["S46"], base(), probes(writable=False)))
    out.append(fixture("HF13", "Fault-injection host (HF02 plus LIGANDRY_FAULT=...)", ["S22", "S23", "S28", "S29", "S30", "S31", "S32", "S33", "S34", "S38", "S42", "S47"], hf02, hf02_probes, time_scale=0.002))
    out.append(fixture("HF13g", "The GPU changed since AutoDock-GPU was built (RTX 3090 then, RTX 5070 now)", ["S42"], hf02, hf02_probes,
                       prefix={"state": {"core": {"name": "Ligandry Core", "group": "core"},
                                         "autodock-gpu": {"name": "AutoDock-GPU", "group": "engine", "title": "AutoDock-GPU", "version": "1.6", "installed_at": "2026-09-01T10:00:00Z",
                                                          "relocatable": False, "rebuild_on": ["gpu", "prefix_moved", "glibc"], "health": {"state": "verified", "kind": "check_command"},
                                                          "host": {"glibc": "2.39", "arch": "x86_64", "gpu_ccs": ["8.6"], "gpu_names": ["NVIDIA GeForce RTX 3090"], "driver": "550.54.14", "prefix": "SAME"}}}}))
    arm_tools = {**base()["tools"], "nvidia-smi": None, "clinfo": "/usr/bin/clinfo"}
    out.append(fixture("HF14", "aarch64 (Ubuntu 24.04) with an OpenCL device", ["S14"],
                       base(arch="aarch64", gpus=[], tools=arm_tools, nvidia_smi={"present": False, "ok": False, "returncode": None, "stderr": "", "cuda_version": "", "driver": ""},
                            libs={"libgomp.so.1": "/lib/aarch64-linux-gnu/libgomp.so.1", "libX11.so.6": "/lib/aarch64-linux-gnu/libX11.so.6", "libXext.so.6": "/lib/aarch64-linux-gnu/libXext.so.6",
                                  "libXrender.so.1": "/lib/aarch64-linux-gnu/libXrender.so.1", "libOpenCL.so.1": "/lib/aarch64-linux-gnu/libOpenCL.so.1", "libcuda.so.1": None},
                            opencl={"loader": "/lib/aarch64-linux-gnu/libOpenCL.so.1", "icds": [{"file": "mesa.icd", "library": "libMesaOpenCL.so.1", "resolves": True}], "platforms": ["Clover"]}),
                       probes(cudart=None)))
    return out


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for fx in build():
        (OUT / f"{fx['id']}.json").write_text(json.dumps(copy.deepcopy(fx), indent=1, sort_keys=True) + "\n")
    print(f"wrote {len(build())} fixtures to {OUT}")


if __name__ == "__main__":
    main()
