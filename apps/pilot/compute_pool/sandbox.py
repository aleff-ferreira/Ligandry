"""Construct a narrow, offline namespace for a single leased GPU and job."""
import ctypes
import errno
import os
import resource
import subprocess
import tempfile
from pathlib import Path

from .contract import VINA
from .wire import MAX_FILE, require


def load_filter(file):
    """Export classic BPF to bubblewrap. Refuse execution on missing policy."""
    lib = ctypes.CDLL("libseccomp.so.2")
    lib.seccomp_init.restype = ctypes.c_void_p
    ctx = ctypes.c_void_p(lib.seccomp_init(0x7fff0000))  # SCMP_ACT_ALLOW
    require(ctx.value, "seccomp unavailable")
    try:
        for name in ("connect", "ptrace", "process_vm_readv", "process_vm_writev", "pidfd_getfd", "io_uring_setup",
                     "mount", "umount2", "unshare", "setns", "bpf", "keyctl", "perf_event_open", "kexec_load",
                     "fsopen", "open_tree", "move_mount", "mount_setattr", "pivot_root", "userfaultfd",
                     "add_key", "request_key", "reboot", "sethostname"):
            nr = lib.seccomp_syscall_resolve_name(name.encode())
            require(nr >= 0 and lib.seccomp_rule_add(ctx, 0x50000 | errno.EPERM, nr, 0) == 0,
                    "seccomp rule failed")
        require(lib.seccomp_export_bpf(ctx, file.fileno()) == 0, "seccomp export failed")
        file.seek(0)
    finally:
        lib.seccomp_release(ctx)


def environment(runtime, gpu, engine):
    env = {
        "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "HOME": "/tmp", "TMPDIR": "/tmp",
        "USER": "ligandry", "LOGNAME": "ligandry", "LIGANDRY_HOSTED": "1", "LIGANDRY_DATA": "/tmp/ligandry",
        "LIGANDRY_HOME": "/runtime", "CUDA_VISIBLE_DEVICES": gpu["uuid"], "CUDA_DEVICE_ORDER": "PCI_BUS_ID",
        "NVIDIA_TF32_OVERRIDE": "0", "OCL_ICD_VENDORS": "/etc/OpenCL/vendors",
        "OMP_NUM_THREADS": "2", "MKL_NUM_THREADS": "2", "OPENBLAS_NUM_THREADS": "1",
        "PYTHONSAFEPATH": "1", "PYTHONDONTWRITEBYTECODE": "1", "PYTHONNOUSERSITE": "1",
        "HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1", "TRANSFORMERS_OFFLINE": "1",
        "TOKENIZERS_PARALLELISM": "false", "TORCHINDUCTOR_CACHE_DIR": "/tmp/inductor",
        "TRITON_CACHE_DIR": "/tmp/triton", "PYTHONUNBUFFERED": "1",
    }
    libs = []
    if engine in ("gnina", "autodock-gpu"):
        for name in ("cuda-dnn", "cuda-core"):
            for path in sorted((runtime / "envs" / name).glob("lib/python*/site-packages/nvidia/*/lib")):
                libs.append("/runtime/" + str(path.relative_to(runtime)))
    if engine == "vina-gpu":
        libs.append("/runtime/components/vina-gpu/boost_1_84_0/stage/lib")
    # Also supply the qualified C++ runtime on older OS images.
    libs.append("/runtime/envs/vina-gpu/lib")
    env["LD_LIBRARY_PATH"] = ":".join(libs)
    return env


def command(runtime, code, job, gpu, engine, cwd, argv, filter_fd):
    cmd = ["/usr/bin/bwrap", "--die-with-parent", "--unshare-all", "--new-session", "--cap-drop", "ALL",
           "--clearenv", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/dev/shm"]
    for path in ("/usr/bin", "/usr/lib", "/usr/lib64", "/usr/share/zoneinfo", "/usr/share/locale",
                 "/etc/ld.so.cache", "/etc/alternatives", "/etc/OpenCL/vendors/nvidia.icd",
                 "/sys/devices", "/sys/bus/pci", "/sys/module/nvidia/initstate", "/sys/module/nvidia_uvm/initstate"):
        cmd += ["--ro-bind", path, path]
    for name in ("lib", "bin", "lib64"):
        cmd += ["--symlink", "usr/" + name, "/" + name]
    for name in ("nvidiactl", "nvidia-uvm", "nvidia-uvm-tools", "nvidia" + str(gpu["minor"])):
        cmd += ["--dev-bind", "/dev/" + name, "/dev/" + name]
    cmd += ["--ro-bind", str(runtime), "/runtime", "--ro-bind", str(code), "/code",
            "--bind", str(job), "/job"]
    if engine == "vina-gpu":
        cmd += ["--ro-bind", str(runtime / VINA / "OpenCL"), "/job/OpenCL"]
    for key, value in environment(runtime, gpu, engine).items():
        cmd += ["--setenv", key, value]
    return cmd + ["--seccomp", str(filter_fd), "--chdir", cwd, "--", *argv]


def limits():
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_FILE, MAX_FILE))
    # No CPU-time limit: a run is as long as its engine. Writes, processes and descriptors stay bounded; the coordinator ends a run by closing the stream.
    for key, value in ((resource.RLIMIT_NPROC, 1536), (resource.RLIMIT_NOFILE, 2048)):
        _, hard = resource.getrlimit(key)
        limit = min(value, hard) if hard != resource.RLIM_INFINITY else value
        resource.setrlimit(key, (limit, limit))


def launch(runtime: Path, code: Path, job: Path, gpu, engine, cwd, argv):
    with tempfile.TemporaryFile() as policy:
        load_filter(policy)
        cmd = command(runtime, code, job, gpu, engine, cwd, argv, policy.fileno())
        return subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                env={"PATH": "/usr/bin:/bin", "LANG": "C"}, pass_fds=(policy.fileno(),),
                                close_fds=True, start_new_session=True, preexec_fn=limits)
