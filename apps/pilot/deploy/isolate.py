"""Fail closed on pooled installations, even where the user service manager
cannot implement its ProtectHome mount. Rules survive exec and every fork.
"""
import os
import stat
import sys
from pathlib import Path


def cabs_environment(prefix: Path, state: Path) -> dict:
    """Share the trusted build location between the gateway and the station."""
    compiler = prefix / "envs" / "cabs-flex-build" / "bin" / "gfortran"
    source = prefix / "components" / "cabs-flex" / "CABSflex_standalone" / "CABS" / "data" / "data0.dat"
    if not (compiler.is_file() and source.is_file()):
        return {}
    builds = state / "cabs-builds"
    builds.mkdir(exist_ok=True, mode=0o700)
    meta = builds.lstat()
    if not stat.S_ISDIR(meta.st_mode) or meta.st_uid != os.geteuid() or meta.st_mode & 0o022:
        raise ValueError("Invalid CABS-flex build directory")
    return {"LIGANDRY_CABS_BUILDS": str(builds), "LIGANDRY_CABS_FORTRAN": str(compiler), "LIGANDRY_CABS_SOURCE": str(source)}


def allow_builds(policy, prefix: Path, state: Path):
    # The station inherits the outer domain. Permit only the supervisor's
    # build tree, never the rest of state (in particular user workspaces).
    from landlock import FSAccess as FS

    config = cabs_environment(prefix, state)
    if config:
        policy.allow(config["LIGANDRY_CABS_BUILDS"], rules=FS.EXECUTE)


def must_be_hidden(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except (PermissionError, FileNotFoundError):
        return
    os.close(fd)
    raise RuntimeError("Service isolation self-check failed")


def launch(role, command):
    if role != "broker" and not os.environ.get("LIGANDRY_POOL_SOCKET"):
        os.execv(command[0], command)
    from landlock import FSAccess as FS, Ruleset, landlock_abi_version

    if landlock_abi_version() < 5:
        raise RuntimeError("The compute pool requires Landlock ABI 5 or later")
    pilot = Path(__file__).resolve().parents[1]
    keys = Path.home() / ".config/amazoniaworks-ligandry/compute"
    policy = Ruleset()
    read = FS.READ_FILE | FS.READ_DIR
    write = read | FS.WRITE_FILE | FS.TRUNCATE | FS.MAKE_DIR | FS.MAKE_REG | FS.REMOVE_DIR | FS.REMOVE_FILE | FS.REFER
    device = FS.READ_FILE | FS.WRITE_FILE | FS.IOCTL_DEV
    policy.allow("/usr", rules=read | FS.EXECUTE)
    policy.allow("/etc/alternatives", rules=read)
    policy.allow("/etc/ld.so.cache", "/etc/passwd", "/etc/group", "/etc/localtime",
                 "/etc/nsswitch.conf", "/etc/os-release", "/etc/hosts", rules=FS.READ_FILE)
    policy.allow("/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", rules=device)
    env = {"LANG": "C.UTF-8", "PATH": "/usr/bin:/bin", "PYTHONNOUSERSITE": "1", "PYTHONDONTWRITEBYTECODE": "1"}
    if role == "broker":
        if Path(command[command.index("--keys")+1]) != keys:
            raise ValueError("Unexpected identity directory")
        pool = Path(command[command.index("--socket")+1]).parent
        policy.allow(pilot, rules=FS.READ_DIR)
        policy.allow(pilot / "compute_pool", keys, rules=read)
        policy.allow(pool, rules=write | FS.MAKE_SOCK)
        policy.allow("/proc/self", rules=read)
        forbidden = pool.parent / "pilot.sqlite3"
    elif role in ("web", "worker"):
        env.update((key, os.environ[key]) for key in (
            "LIGANDRY_PILOT_KEY", "LIGANDRY_PILOT_STATE", "LIGANDRY_HOME", "LIGANDRY_DATA",
            "LIGANDRY_POOL_SOCKET", "LIGANDRY_WEB_DIR", "OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "PYTHONPATH",
            "LIGANDRY_PILOT_APPROVAL", "LIGANDRY_PILOT_MAX_STATIONS", "LIGANDRY_PILOT_OPERATOR_SLOT", "LIGANDRY_PILOT_THREADS",
            "LIGANDRY_GPU_WAIT_SECONDS", "LIGANDRY_GPU_RUN_SECONDS", "LIGANDRY_PILOT_MAX_FILE_GIB",
            "LIGANDRY_PILOT_WORKSPACE_GIB", "LIGANDRY_PILOT_MAX_UPLOAD_MIB", "LIGANDRY_COST_KWH",
            "LIGANDRY_COST_GPU_HOUR", "LIGANDRY_COST_CORE_HOUR", "LIGANDRY_COST_CORE_WATTS",
            "LIGANDRY_COST_GPU_WATTS", "LIGANDRY_COST_CURRENCY",
        ) if key in os.environ)
        state = Path(env["LIGANDRY_PILOT_STATE"])
        temp = state / ("." + role + "-tmp")
        temp.mkdir(mode=0o700, exist_ok=True)
        if temp.is_symlink() or state.resolve() != state or not state.is_absolute() or state == Path("/"):
            raise ValueError("Invalid service storage")
        env.update(HOME=str(temp), TMPDIR=str(temp))
        policy.allow(pilot.parents[1], rules=read)
        policy.allow(Path(command[0]).parents[1], env["LIGANDRY_HOME"], rules=read | FS.EXECUTE)
        policy.allow(state, rules=write | FS.MAKE_SOCK)
        # The local CUDA runtime names its own helper threads through procfs.
        # Every native account adds its own narrower PID and filesystem rules.
        policy.allow("/proc", rules=read | FS.WRITE_FILE | FS.TRUNCATE)
        policy.allow("/sys/devices", "/sys/bus/pci", "/etc/OpenCL/vendors", rules=read)
        policy.allow("/sys/module/nvidia/initstate", "/sys/module/nvidia_uvm/initstate", rules=FS.READ_FILE)
        policy.allow("/dev/nvidiactl", "/dev/nvidia0", "/dev/nvidia-uvm", "/dev/nvidia-uvm-tools", rules=device)
        if role == "web":
            policy.allow(env["LIGANDRY_WEB_DIR"], rules=read)
            allow_builds(policy, Path(env["LIGANDRY_HOME"]), state)
            if Path("/etc/mime.types").is_file():
                policy.allow("/etc/mime.types", rules=FS.READ_FILE)
        forbidden = keys / "nodes.json"
    else:
        raise ValueError("Unknown service")
    os.chdir(pilot)
    policy.apply()
    must_be_hidden(forbidden)
    if role != "broker":
        must_be_hidden(keys)
    print(f"Filesystem isolation verified for {role}", file=sys.stderr, flush=True)
    os.execve(command[0], command, env)


if __name__ == "__main__":
    launch(sys.argv[1], sys.argv[2:])
