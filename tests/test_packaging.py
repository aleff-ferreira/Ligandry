"""Packaging (UX_SPEC 3.2, 10.9, SEC-9) and the bootstrap (3.3, 3.4).

The wheel is built from a copy of the checkout (never the shared checkout itself) and must carry the interface and
the manifests and nothing from `ligandry/_testing`. `install.sh` runs against a local HTTP server that publishes a
stand-in uv (a shell script whose `venv` and `pip install` put the real wheel on this test's interpreter) and the
wheel, so the bootstrap's own logic is exercised end to end: fetch, checksum, launcher, link and the hand-over to
`ligandry setup`, which starts a real detached server.
"""

import hashlib
import http.server
import importlib.util
import json
import os
import platform
import re
import shlex
import shutil
import socket
import subprocess
import sys
import tarfile
import threading
import types
import urllib.request
import zipfile
from functools import partial
from pathlib import Path

import pytest

from ligandry import __version__

ROOT = Path(__file__).resolve().parent.parent
INSTALL_SH = ROOT / "install.sh"
TRIPLE = f"{platform.machine()}-unknown-linux-gnu"
WHEEL_NAME = f"ligandry-{__version__}-py3-none-any.whl"
BUILT_PAGE = "<!doctype html><html><head><title>Ligandry</title></head><body>built</body></html>\n"
PLACEHOLDER_PAGE = (ROOT / "apps" / "web" / "placeholder" / "index.html").read_text()     # the committed placeholder (W9)
STUB_UV = """#!/bin/sh
# Stand-in for uv in the bootstrap tests. It records every call; `venv` makes a launcher whose python is this test's
# interpreter with a private site directory on PYTHONPATH; `pip install` unpacks the wheel there and writes the
# `ligandry` entry point. Nothing is downloaded and no real environment is made. The launcher is built beside the
# working one and renamed into place (F117), so `venv` must be asked for a relocatable environment, and its two
# scripts find their own folder at run time (what `uv venv --relocatable` makes of a real one).
printf '%s\\n' "$*" >> "$UV_STUB_LOG"
last() { for a; do :; done; printf '%s' "$a"; }
case "$1" in
  --version) echo "uv 9.9.9 (stub)" ;;
  venv) case " $* " in *" --relocatable "*) ;; *) echo "stub uv: the launcher is renamed after it is built: venv needs --relocatable" >&2; exit 1 ;; esac
        DIR="$(last "$@")"; mkdir -p "$DIR/bin" "$DIR/site"
        printf '#!/bin/sh\\nD="$(cd "$(dirname "$(realpath "$0")")/.." && pwd)"\\nexport PYTHONPATH="$D/site${PYTHONPATH:+:$PYTHONPATH}"\\nexec "%s" "$@"\\n' "$REAL_PYTHON" > "$DIR/bin/python"
        chmod 755 "$DIR/bin/python" ;;
  pip) SPEC="$(last "$@")"; WHEEL="${SPEC#*file://}"
       PY=""; while [ $# -gt 0 ]; do [ "$1" = "--python" ] && PY="$2"; shift; done
       DIR="$(dirname "$(dirname "$PY")")"
       "$REAL_PYTHON" -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$WHEEL" "$DIR/site"
       printf '#!/bin/sh\\nD="$(cd "$(dirname "$(realpath "$0")")/.." && pwd)"\\nexec "$D/bin/python" -m ligandry.cli "$@"\\n' > "$DIR/bin/ligandry"
       chmod 755 "$DIR/bin/ligandry" ;;
  build) SRC_DIR="$(last "$@")"; OUT=""
       while [ $# -gt 0 ]; do [ "$1" = "--out-dir" ] && OUT="$2"; shift; done
       mkdir -p "$OUT"
       UV_CACHE_DIR="$REAL_UV_CACHE" "$REAL_UV_BUILDER" build --quiet --wheel --out-dir "$OUT" "$SRC_DIR" ;;
  *) echo "stub uv: unsupported: $*" >&2; exit 1 ;;
esac
"""


# ---- the wheel -------------------------------------------------------------------------------------------------------------------
def find_uv():
    candidates = [shutil.which("uv")]
    if os.environ.get("LIGANDRY_HOME"):
        candidates.append(Path(os.environ["LIGANDRY_HOME"]) / "bin" / "uv")
    candidates.append(Path.home() / ".ligandry" / "bin" / "uv")
    for cand in candidates:
        if cand and Path(cand).is_file() and os.access(cand, os.X_OK):
            return str(cand)
    return None


def build_wheel(src: Path, out: Path) -> Path:
    """With whatever builder this machine has: uv (what the bootstrap uses), `python -m build`, or pip."""
    uv = find_uv()
    if uv:
        cmd = [uv, "build", "--quiet", "--wheel", "--out-dir", str(out), str(src)]
    elif importlib.util.find_spec("build"):
        cmd = [sys.executable, "-m", "build", "--wheel", "--outdir", str(out), str(src)]
    elif importlib.util.find_spec("pip"):
        cmd = [sys.executable, "-m", "pip", "wheel", "--quiet", "--no-deps", "-w", str(out), str(src)]
    else:
        pytest.skip("no wheel builder (uv, build or pip) on this machine")
    subprocess.run(cmd, check=True, capture_output=True, text=True, timeout=600)
    return next(out.glob("ligandry-*.whl"))


def source_copy(dest: Path, *, built: bool) -> Path:
    """A copy of the checkout to build from: with a `_testing` module that must not ship, a nested asset that `web/**`
    must carry, and either the committed placeholder or a built page."""
    dest.mkdir(parents=True)
    for name in ("pyproject.toml", "README.md"):
        shutil.copy(ROOT / name, dest / name)
    if (ROOT / "setup.py").is_file():
        shutil.copy(ROOT / "setup.py", dest / "setup.py")
    shutil.copytree(ROOT / "ligandry", dest / "ligandry", ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    testing = dest / "ligandry" / "_testing"                  # the real package (simulate.py, make_fixtures.py) plus a marker
    testing.mkdir(exist_ok=True)
    (testing / "__init__.py").write_text((testing / "__init__.py").read_text() if (testing / "__init__.py").exists() else "FAULTS = {}\n")
    (testing / "must_not_ship.py").write_text("SHIPPED = False\n")
    web = dest / "ligandry" / "web"                            # the checkout's web dir may hold a real build: replace it
    shutil.rmtree(web, ignore_errors=True)
    (web / "assets").mkdir(parents=True)
    (web / "assets" / "app-abc123.js").write_text("console.log(1)\n")
    (web / "index.html").write_text(BUILT_PAGE if built else PLACEHOLDER_PAGE)
    return dest


@pytest.fixture(scope="module")
def wheels(tmp_path_factory):
    base = tmp_path_factory.mktemp("wheels")
    return {"placeholder": build_wheel(source_copy(base / "src_placeholder", built=False), base / "out_placeholder"),
            "built": build_wheel(source_copy(base / "src_built", built=True), base / "out_built")}


def test_the_wheel_carries_the_interface_the_manifests_and_no_test_hooks(wheels):
    with zipfile.ZipFile(wheels["placeholder"]) as whl:
        names = whl.namelist()
        meta = whl.read(f"ligandry-{__version__}.dist-info/METADATA").decode()
        entry_points = whl.read(f"ligandry-{__version__}.dist-info/entry_points.txt").decode()
        index = whl.read("ligandry/web/index.html").decode()
    assert wheels["placeholder"].name == WHEEL_NAME and f"Version: {__version__}" in meta
    assert "ligandry/web/assets/app-abc123.js" in names and 'name="ligandry-placeholder"' in index
    manifests = {n for n in names if n.startswith("ligandry/components/") and n.endswith(".toml")}
    assert manifests == {f"ligandry/components/{p.name}" for p in (ROOT / "ligandry" / "components").glob("*.toml")}
    patches = {n for n in names if n.startswith("ligandry/components/patches/")}
    assert patches == {f"ligandry/components/patches/{p.name}" for p in (ROOT / "ligandry" / "components" / "patches").glob("*.patch")}
    assert "ligandry/components/patches/dynamicbind-save-poses.patch" in patches
    assert "ligandry/engines/dynamicbind_worker.py" in names
    assert {"ligandry/engines/cellgemma_worker.py", "ligandry/cellgemma.py", "ligandry/reference/cellgemma_files.json",
            "ligandry/components/cellgemma.toml"} <= set(names)                                   # the worker runs from the wheel's own file, the table checks the model
    assert "ligandry/shortcut.ico" in names
    assert not [n for n in names if "_testing" in n]                                       # SEC-9
    assert "Provides-Extra: server" in meta
    assert re.search(r'Requires-Dist: uvicorn\[standard\][^\n]*extra == "server"', meta)
    assert re.search(r'Requires-Dist: fastapi[^\n]*extra == "server"', meta)
    assert "ligandry = ligandry.cli:main" in entry_points
    with zipfile.ZipFile(wheels["built"]) as whl:
        assert whl.read("ligandry/web/index.html").decode() == BUILT_PAGE


def test_the_bootstrap_script_is_posix_and_never_sudo():
    text = INSTALL_SH.read_text()
    assert text.startswith("#!/bin/sh\n") and "set -eu" in text and "pipefail" not in text
    subprocess.run(["sh", "-n", str(INSTALL_SH)], check=True)
    assert not re.search(r"^\s*sudo ", text, re.M)                       # L10: never runs sudo (it only prints it)
    assert "astral.sh/uv/install.sh" not in text and "| sh" not in text.replace("| sh\n#", "")  # no piped installers
    assert 'UV_VERSION="${LIGANDRY_UV_VERSION:-' in text and ".sha256" in text
    for word in (".bashrc", ".profile"):
        assert word not in text


# ---- the bootstrap against a local release server ---------------------------------------------------------------------------------
def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Quiet(http.server.SimpleHTTPRequestHandler):
    seen: list = []

    def log_message(self, *args):
        pass

    def do_GET(self):
        Quiet.seen.append(self.path)
        super().do_GET()


@pytest.fixture
def release(tmp_path, wheels):
    """A release layout: the stub uv as `uv-<triple>.tar.gz` plus `.sha256`, and both wheels plus `.sha256`."""
    root = tmp_path / "release"
    (root / "uv").mkdir(parents=True)
    stub = tmp_path / "uv-stub"
    stub.write_text(STUB_UV)
    stub.chmod(0o755)
    tar = root / "uv" / f"uv-{TRIPLE}.tar.gz"
    with tarfile.open(tar, "w:gz") as tf:
        tf.add(stub, arcname=f"uv-{TRIPLE}/uv")
    (root / "uv" / f"uv-{TRIPLE}.tar.gz.sha256").write_text(f"{sha256(tar)}  uv-{TRIPLE}.tar.gz\n")
    for kind, whl in wheels.items():
        (root / "wheel" / kind).mkdir(parents=True)
        shutil.copy(whl, root / "wheel" / kind / WHEEL_NAME)
        (root / "wheel" / kind / f"{WHEEL_NAME}.sha256").write_text(f"{sha256(whl)}  {WHEEL_NAME}\n")
    Quiet.seen = []
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(root)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield types.SimpleNamespace(url=f"http://127.0.0.1:{server.server_address[1]}", root=root, seen=Quiet.seen)
    server.shutdown()


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def environment(tmp_path, release, wheel="built", path=None, **extra):
    default_os_release = tmp_path / "default-os-release"
    if not default_os_release.exists():
        default_os_release.write_text('ID=ubuntu\nVERSION_ID="24.04"\nPRETTY_NAME="Ubuntu 24.04 LTS"\n')
    env = {"HOME": str(tmp_path / "home"), "PATH": path or os.environ["PATH"], "TERM": "dumb", "NO_COLOR": "1",
           "LIGANDRY_HOME": str(tmp_path / "prefix"), "LIGANDRY_DATA": str(tmp_path / "data"),
           "LIGANDRY_OS_RELEASE": str(default_os_release),
           "LIGANDRY_UV_BASE_URL": f"{release.url}/uv", "LIGANDRY_WHEEL_URL": f"{release.url}/wheel/{wheel}/{WHEEL_NAME}",
           "UV_STUB_LOG": str(tmp_path / "uv.log"), "REAL_PYTHON": sys.executable,
           "REAL_UV_CACHE": os.environ.get("UV_CACHE_DIR", str(Path.home() / ".cache" / "uv")),
           "NO_PROXY": "127.0.0.1,localhost", "no_proxy": "127.0.0.1,localhost"}
    env.update(extra)
    return env


def bootstrap(tmp_path, env, *args, timeout=180):
    """Run a copy of install.sh outside the checkout (so it downloads the wheel instead of building one)."""
    (tmp_path / "home").mkdir(exist_ok=True)
    script = tmp_path / "install.sh"
    shutil.copy(INSTALL_SH, script)
    sh = shutil.which("sh") or "/bin/sh"                   # found on this process's PATH: `env` may carry a bare one
    return subprocess.run([sh, str(script), *args], cwd=str(tmp_path), env=env, capture_output=True, text=True,
                          timeout=timeout)


def kill_leftover(tmp_path):
    registration = tmp_path / "data" / "server.json"
    if registration.exists():
        try:
            os.kill(json.loads(registration.read_text())["pid"], 9)
        except (OSError, ValueError, KeyError):
            pass


def coreutils_only(tmp_path, *extra_scripts):
    """A PATH with the tools the bootstrap needs before it looks for a fetcher, and no curl, wget or python3."""
    binaries = tmp_path / "bin"
    binaries.mkdir(exist_ok=True)
    for name, body in extra_scripts:                           # stand-ins first, so the real tool is not linked over them
        (binaries / name).write_text(body)
        (binaries / name).chmod(0o755)
    for tool in ("id", "uname", "sed", "head", "tr", "grep", "nproc", "getconf", "df", "cut", "dirname", "wc"):
        real = shutil.which(tool)
        if real and not (binaries / tool).exists():
            (binaries / tool).symlink_to(real)
    return str(binaries)


@pytest.mark.parametrize("via", ["url", "local_wheel"])
def test_the_bootstrap_installs_links_and_hands_over_to_setup(tmp_path, release, via):
    port = free_port()
    env = environment(tmp_path, release)
    if via == "local_wheel":
        env["LIGANDRY_WHEEL"] = str(release.root / "wheel" / "built" / WHEEL_NAME)
        env["LIGANDRY_WHEEL_URL"] = f"{release.url}/wheel/nowhere/{WHEEL_NAME}"
    try:
        proc = bootstrap(tmp_path, env, "--no-browser", "--no-wait", "--port", str(port))
        assert proc.returncode == 0, proc.stdout + proc.stderr
        out = proc.stdout
        for line in ("[ok] This computer", "[ok] Disk space", "[ok] Internet        127.0.0.1 reachable",
                     "[ok] Package tool    uv 0.13.1 downloaded and checked", f"[ok] Ligandry {__version__}  ready (Python",
                     "[ok] Started         Ligandry is running on this computer only", "Finish setup in your browser",
                     "stop it with: ligandry stop"):
            assert line in out, (line, out)
        assert out.count("Ligandry setup  -  everything goes into") == 1 and "\033[" not in out
        assert re.search(r"http://127\.0\.0\.1:%d/#t=[0-9a-f]{32}" % port, out)
        home = tmp_path / "home"
        link = home / ".local" / "bin" / "ligandry"
        launcher = tmp_path / "prefix" / "envs" / "launcher"
        assert link.is_symlink() and link.resolve() == (launcher / "bin" / "ligandry").resolve()
        assert sorted(p.name for p in home.iterdir()) == [".local"]        # no .bashrc, no .profile
        assert (tmp_path / "prefix" / "bin" / "uv").exists() and (launcher / "site" / "ligandry" / "web" / "index.html").exists()
        calls = (tmp_path / "uv.log").read_text()
        assert "venv --quiet --relocatable --python 3.12" in calls and "ligandry[server] @ file://" in calls
        assert ("/wheel/built/" in "".join(release.seen)) == (via == "url")
        health = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=5).read())
        assert {k: health[k] for k in ("status", "version", "web")} == {"status": "ok", "version": __version__, "web": "built"}
        stop = subprocess.run([str(link), "stop"], env=env, capture_output=True, text=True, timeout=60)
        assert stop.returncode == 0 and "no longer running" in stop.stdout, stop.stdout + stop.stderr
        assert not (tmp_path / "data" / "server.json").exists()
    finally:
        kill_leftover(tmp_path)


def test_a_placeholder_wheel_is_refused_before_anything_starts(tmp_path, release):
    proc = bootstrap(tmp_path, environment(tmp_path, release, wheel="placeholder"), "--no-browser", "--no-wait")
    assert proc.returncode == 1 and "has no web interface" in proc.stdout and "Nothing was started" in proc.stdout
    assert not (tmp_path / "data" / "server.json").exists() and "(exit 1)" in proc.stdout


def test_without_a_fetcher_the_apt_command_is_named(tmp_path, release):
    proc = bootstrap(tmp_path, environment(tmp_path, release, path=coreutils_only(tmp_path)))
    assert proc.returncode == 3, proc.stdout + proc.stderr
    assert "[!!] Downloads       neither curl nor wget is installed" in proc.stdout
    assert "sudo apt-get update && sudo apt-get install -y --no-install-recommends ca-certificates curl" in proc.stdout
    assert "Why: Ligandry needs one program that can download files." in proc.stdout and "(exit 3)" in proc.stdout


def test_an_unsupported_system_is_refused_with_the_reason(tmp_path, release):
    os_release = tmp_path / "os-release"
    os_release.write_text('ID=fedora\nVERSION_ID="40"\nPRETTY_NAME="Fedora Linux 40"\n')
    proc = bootstrap(tmp_path, environment(tmp_path, release, LIGANDRY_OS_RELEASE=str(os_release)))
    assert proc.returncode == 4 and "[!!] This computer   Fedora Linux 40, " in proc.stdout
    assert "Ligandry supports Ubuntu 20.04, 22.04 and 24.04 for now" in proc.stdout and "Nothing was installed." in proc.stdout
    dead = f"http://127.0.0.1:{free_port()}/uv"
    proc = bootstrap(tmp_path, environment(tmp_path, release, LIGANDRY_OS_RELEASE=str(os_release), LIGANDRY_UV_BASE_URL=dead),
                     "--allow-unsupported")
    assert proc.returncode == 5                                           # past the gate; fails later for another reason
    arch = coreutils_only(tmp_path, ("uname", "#!/bin/sh\necho riscv64\n"))
    proc = bootstrap(tmp_path, environment(tmp_path, release, path=arch + os.pathsep + os.environ["PATH"]))
    assert proc.returncode == 4 and "riscv64" in proc.stdout
    derivative = tmp_path / "mint"
    derivative.write_text('ID=linuxmint\nID_LIKE="ubuntu debian"\nPRETTY_NAME="Linux Mint 22"\n')
    proc = bootstrap(tmp_path, environment(tmp_path, release, LIGANDRY_OS_RELEASE=str(derivative), LIGANDRY_UV_BASE_URL=dead))
    assert "This is based on Ubuntu, so Ligandry will try." in proc.stdout and proc.returncode == 5


def test_network_failures_name_the_host_and_the_exit_code(tmp_path, release):
    closed = free_port()
    proc = bootstrap(tmp_path, environment(tmp_path, release, LIGANDRY_UV_BASE_URL=f"http://127.0.0.1:{closed}/uv"))
    assert proc.returncode == 5, proc.stdout + proc.stderr
    assert "[!!] Internet        could not reach 127.0.0.1 (no answer after 3 tries)" in proc.stdout
    assert "export HTTPS_PROXY=http://host:port" in proc.stdout and "Nothing was installed." in proc.stdout
    proc = bootstrap(tmp_path, environment(tmp_path, release, LIGANDRY_UV_BASE_URL=f"{release.url}/nowhere"))
    assert proc.returncode == 5 and "127.0.0.1 answered, but the file is not there" in proc.stdout
    assert not (tmp_path / "prefix" / "bin" / "uv").exists()


def test_a_checksum_mismatch_deletes_the_file_and_fails(tmp_path, release):
    (release.root / "uv" / f"uv-{TRIPLE}.tar.gz.sha256").write_text(f"{'0' * 64}  uv-{TRIPLE}.tar.gz\n")
    proc = bootstrap(tmp_path, environment(tmp_path, release))
    assert proc.returncode == 1 and "does not match its published checksum" in proc.stdout
    assert not (tmp_path / "prefix" / "bin" / "uv").exists() and not list((tmp_path / "prefix" / "tmp").glob("*.tar.gz"))
    assert release.seen.count(f"/uv/uv-{TRIPLE}.tar.gz") == 2             # downloaded again once, then given up


def test_root_is_refused_without_the_flag(tmp_path, release):
    fake_id = coreutils_only(tmp_path, ("id", "#!/bin/sh\necho 0\n"))
    env = environment(tmp_path, release, path=fake_id + os.pathsep + os.environ["PATH"])
    proc = bootstrap(tmp_path, env)
    assert proc.returncode == 2 and "Ligandry was started as the administrator" in proc.stdout
    assert "--allow-root" in proc.stdout and "Installing as root puts files in /root." in proc.stdout
    env["LIGANDRY_UV_BASE_URL"] = f"http://127.0.0.1:{free_port()}/uv"
    assert bootstrap(tmp_path, env, "--allow-root").returncode == 5     # past the gate


def test_an_existing_installation_is_only_read_and_opened(tmp_path, release):
    prefix = tmp_path / "prefix"
    (prefix / "envs" / "launcher" / "bin").mkdir(parents=True)
    (prefix / "state.json").write_text(json.dumps({"core": {"name": "Core"}, "gnina": {"name": "GNINA"}}))
    launcher = prefix / "envs" / "launcher" / "bin" / "ligandry"
    launcher.write_text(f"#!/bin/sh\necho \"launcher: $*\" > '{tmp_path}/launcher.log'\n")
    launcher.chmod(0o755)
    desktop = tmp_path / "home" / "Desktop"
    desktop.mkdir(parents=True)
    env = environment(tmp_path, release)
    proc = bootstrap(tmp_path, env, "--no-browser", "--port", "8123")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "Found an existing Ligandry in" in proc.stdout and "2 parts" in proc.stdout
    assert "We will only read it unless you ask for changes." in proc.stdout
    assert (tmp_path / "launcher.log").read_text().strip() == "launcher: open --no-browser --port 8123"
    assert release.seen == [] and not (tmp_path / "uv.log").exists()      # nothing fetched, nothing run
    assert json.loads((prefix / "state.json").read_text())["gnina"] == {"name": "GNINA"}
    shortcut = desktop / "Ligandry.desktop"
    assert shortcut.stat().st_mode & 0o100
    exec_line = next(line.removeprefix("Exec=") for line in shortcut.read_text().splitlines() if line.startswith("Exec="))
    assert shlex.split(exec_line) == ["/usr/bin/env", f"LIGANDRY_DATA={env['LIGANDRY_DATA']}",
                                      str(launcher), "open", "--no-wait", "--prefix", str(prefix)]


def test_an_existing_installation_without_a_launcher_gets_only_the_launcher(tmp_path, release):
    prefix = tmp_path / "prefix"
    prefix.mkdir()
    state = json.dumps({"core": {"name": "Core"}})
    (prefix / "state.json").write_text(state)
    port = free_port()
    try:
        proc = bootstrap(tmp_path, environment(tmp_path, release), "--no-browser", "--no-wait", "--port", str(port))
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert "Its launcher is missing, so only the launcher is added now" in proc.stdout
        assert (prefix / "state.json").read_text() == state and (prefix / "envs" / "launcher").is_dir()
    finally:
        kill_leftover(tmp_path)


def test_existing_installation_with_older_launcher_is_upgraded_in_place(tmp_path, release):
    prefix = tmp_path / "prefix"
    (prefix / "envs" / "launcher" / "bin").mkdir(parents=True)
    state = json.dumps({"core": {"name": "Core"}, "gnina": {"name": "GNINA"}})
    (prefix / "state.json").write_text(state)
    old_launcher = prefix / "envs" / "launcher" / "bin" / "ligandry"
    old_launcher.write_text("#!/bin/sh\nexit 0\n")
    old_launcher.chmod(0o755)
    old_py = prefix / "envs" / "launcher" / "bin" / "python"
    old_py.write_text("#!/bin/sh\necho 0.0.1\n")
    old_py.chmod(0o755)
    port = free_port()
    try:
        proc = bootstrap(tmp_path, environment(tmp_path, release), "--no-browser", "--no-wait", "--port", str(port))
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert f"Updating launcher from 0.0.1 to {__version__}; installed parts are untouched." in proc.stdout
        assert (prefix / "state.json").read_text() == state
        health = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=5).read())
        assert health["version"] == __version__
    finally:
        kill_leftover(tmp_path)


def seed_old_launcher(tmp_path, version="0.0.1"):
    """An installed older launcher that records what it is asked to do, with the `~/.local/bin/ligandry` link a real install made."""
    prefix = tmp_path / "prefix"
    launcher = prefix / "envs" / "launcher"
    (launcher / "bin").mkdir(parents=True)
    (prefix / "state.json").write_text(json.dumps({"core": {"name": "Core"}, "gnina": {"name": "GNINA"}}))
    calls = tmp_path / "old-launcher.log"
    new_ready = launcher.parent / "launcher.new" / "site" / "ligandry" / "web" / "index.html"
    old = launcher / "bin" / "ligandry"
    old.write_text(f"#!/bin/sh\necho \"$1 new_ready=$([ -f '{new_ready}' ] && echo yes || echo no)\" >> '{calls}'\nexit 0\n")
    old.chmod(0o755)
    py = launcher / "bin" / "python"
    py.write_text(f"#!/bin/sh\necho {version}\n")
    py.chmod(0o755)
    link = tmp_path / "home" / ".local" / "bin" / "ligandry"
    link.parent.mkdir(parents=True)
    link.symlink_to(old)
    return types.SimpleNamespace(prefix=prefix, launcher=launcher, old=old, calls=calls, link=link, state=(prefix / "state.json").read_text())


def assert_old_launcher_untouched(tmp_path, seeded, proc):
    """F117: whatever stops an upgrade, the working launcher, its link, the server it runs and the record are exactly as they were."""
    assert seeded.old.is_file() and os.access(seeded.old, os.X_OK), proc.stdout
    assert subprocess.run([str(seeded.link)], capture_output=True).returncode == 0       # runnable through the link
    assert seeded.link.exists() and seeded.link.resolve() == seeded.old.resolve()        # not dangling
    assert not seeded.calls.exists() or "stop" not in seeded.calls.read_text()           # the running server was left running
    assert not (seeded.prefix / "envs" / "launcher.new").exists() and not (seeded.prefix / "envs" / "launcher.old").exists()
    assert (seeded.prefix / "state.json").read_text() == seeded.state
    assert "Nothing was installed." not in proc.stdout, proc.stdout                      # it is not true: an installation is there
    assert "Your existing Ligandry (0.0.1) was left as it was." in proc.stdout, proc.stdout


@pytest.mark.parametrize("installed", ["9.9.9", "99", "9.0.0rc1"])
def test_an_older_installer_does_not_replace_a_newer_launcher(tmp_path, release, installed):
    """F119: only an equal version opened the existing install; a newer one was stopped and replaced by the older pinned wheel."""
    seeded = seed_old_launcher(tmp_path, installed)
    proc = bootstrap(tmp_path, environment(tmp_path, release), "--no-browser", "--no-wait")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert f"Ligandry {installed} is newer than this installer ({__version__}), so it is kept." in proc.stdout
    assert "--allow-downgrade" in proc.stdout and "Updating launcher" not in proc.stdout
    assert [line.split()[0] for line in seeded.calls.read_text().splitlines()] == ["open"]       # it was opened, not stopped or replaced
    assert seeded.old.is_file() and release.seen == [] and not (tmp_path / "uv.log").exists()      # nothing fetched, nothing built
    assert (seeded.prefix / "state.json").read_text() == seeded.state


def test_a_forced_downgrade_replaces_the_newer_launcher_and_says_so(tmp_path, release):
    seeded = seed_old_launcher(tmp_path, "9.9.9")
    port = free_port()
    try:
        proc = bootstrap(tmp_path, environment(tmp_path, release), "--no-browser", "--no-wait", "--port", str(port), "--allow-downgrade")
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert f"Replacing launcher 9.9.9 with the older {__version__}; installed parts are untouched." in proc.stdout
        assert "is newer than this installer" not in proc.stdout and "ligandry.cli" in seeded.old.read_text()
    finally:
        kill_leftover(tmp_path)


def test_a_newer_installer_replaces_an_older_launcher_of_a_higher_text_but_lower_number(tmp_path, release):
    seeded = seed_old_launcher(tmp_path, "0.1.99")
    port = free_port()
    try:
        proc = bootstrap(tmp_path, environment(tmp_path, release), "--no-browser", "--no-wait", "--port", str(port))
        assert proc.returncode == 0 and f"Updating launcher from 0.1.99 to {__version__}" in proc.stdout, proc.stdout + proc.stderr
        assert "ligandry.cli" in seeded.old.read_text()
    finally:
        kill_leftover(tmp_path)


@pytest.mark.parametrize("a, b, newer", [("0.3.10", "0.3.9", True), ("0.3.9", "0.3.10", False), ("1.0.0", "0.99.99", True), ("0.3.7", "0.3.7", False),
                                         ("v0.4.0", "0.3.7", True), ("0.4.0rc1", "0.4.0", False), ("0.4.0.post1", "0.4.0", False), ("1", "0.9.9", True),
                                         ("0.3", "0.3.0", False), ("unknown", "0.3.7", False), ("0.3.7", "", False)])
def test_versions_are_compared_number_by_number(a, b, newer):
    """The comparison install.sh uses for F119, run by itself: 0.3.10 is above 0.3.9 (as text it is below)."""
    text = INSTALL_SH.read_text()
    functions = re.search(r"^numeric_release\(\) \{.*?^version_newer\(\) \{.*?^\}\n", text, re.S | re.M).group(0)
    proc = subprocess.run(["sh", "-c", functions + '\nif version_newer "$1" "$2"; then echo yes; else echo no; fi', "sh", a, b],
                          capture_output=True, text=True, timeout=30)
    assert proc.stdout.strip() == ("yes" if newer else "no"), proc.stderr


@pytest.mark.parametrize("how", ["env", "option", "tilde"])
def test_a_relative_or_tilde_prefix_is_made_absolute_so_the_link_and_the_server_find_it(tmp_path, release, how):
    """F120: PREFIX stayed relative, so ~/.local/bin/ligandry was a symlink to 'relprefix/envs/launcher/bin/ligandry' (relative to ~/.local/bin:
    dangling) and the hand-over exported a relative LIGANDRY_HOME to a server that starts in the data folder."""
    port = free_port()
    want = {"env": tmp_path / "relprefix", "option": tmp_path / "relprefix", "tilde": tmp_path / "home" / "elsewhere"}[how]
    extra = {"env": {"LIGANDRY_HOME": "relprefix"}, "option": {}, "tilde": {"LIGANDRY_HOME": "~/elsewhere"}}[how]
    flags = ("--prefix", "relprefix") if how == "option" else ()
    env = environment(tmp_path, release, **extra)
    if how == "option":
        env.pop("LIGANDRY_HOME")
    try:
        proc = bootstrap(tmp_path, env, "--no-browser", "--no-wait", "--port", str(port), *flags)
        assert proc.returncode == 0, proc.stdout + proc.stderr
        link = tmp_path / "home" / ".local" / "bin" / "ligandry"
        assert os.path.isabs(os.readlink(link)) and os.readlink(link) == str(want / "envs" / "launcher" / "bin" / "ligandry")
        assert link.exists()                                                           # not dangling
        assert (want / "bin" / "uv").exists() and not (tmp_path / "home" / ".local" / "bin" / "relprefix").exists()
        stop = subprocess.run([str(link), "stop"], env=env, capture_output=True, text=True, timeout=60)
        assert stop.returncode == 0, stop.stdout + stop.stderr
    finally:
        kill_leftover(tmp_path)


def test_an_upgrade_whose_download_fails_keeps_the_working_launcher(tmp_path, release):
    seeded = seed_old_launcher(tmp_path)
    env = environment(tmp_path, release, LIGANDRY_WHEEL_URL=f"{release.url}/wheel/nowhere/{WHEEL_NAME}")
    proc = bootstrap(tmp_path, env, "--no-browser", "--no-wait")
    assert proc.returncode == 5 and "answered, but the file is not there" in proc.stdout, proc.stdout + proc.stderr
    assert_old_launcher_untouched(tmp_path, seeded, proc)


def test_an_upgrade_whose_wheel_fails_its_checksum_keeps_the_working_launcher(tmp_path, release):
    seeded = seed_old_launcher(tmp_path)
    bad = release.root / "wheel" / "corrupt"
    bad.mkdir()
    shutil.copy(release.root / "wheel" / "built" / WHEEL_NAME, bad / WHEEL_NAME)
    (bad / f"{WHEEL_NAME}.sha256").write_text(f"{'0' * 64}  {WHEEL_NAME}\n")
    proc = bootstrap(tmp_path, environment(tmp_path, release, wheel="corrupt"), "--no-browser", "--no-wait")
    assert proc.returncode == 1 and "does not match its published checksum" in proc.stdout, proc.stdout + proc.stderr
    assert_old_launcher_untouched(tmp_path, seeded, proc)


def test_an_upgrade_whose_package_has_no_interface_keeps_the_working_launcher(tmp_path, release):
    seeded = seed_old_launcher(tmp_path)
    proc = bootstrap(tmp_path, environment(tmp_path, release, wheel="placeholder"), "--no-browser", "--no-wait")
    assert proc.returncode == 1 and "has no web interface" in proc.stdout, proc.stdout + proc.stderr
    assert_old_launcher_untouched(tmp_path, seeded, proc)


def test_a_successful_upgrade_checks_the_new_launcher_before_it_stops_the_server_and_leaves_no_scraps(tmp_path, release):
    seeded = seed_old_launcher(tmp_path)
    port = free_port()
    try:
        proc = bootstrap(tmp_path, environment(tmp_path, release), "--no-browser", "--no-wait", "--port", str(port))
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert seeded.calls.read_text().splitlines() == ["stop new_ready=yes"]            # stopped once, after the new one was complete
        envs = seeded.prefix / "envs"
        assert sorted(p.name for p in envs.iterdir()) == ["launcher"]                    # no launcher.new, no launcher.old
        assert (seeded.launcher / "site" / "ligandry" / "web" / "index.html").is_file() and "ligandry.cli" in (seeded.launcher / "bin" / "ligandry").read_text()
        assert seeded.link.exists() and seeded.link.resolve() == (seeded.launcher / "bin" / "ligandry").resolve()
        health = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=5).read())
        assert health["version"] == __version__
        stop = subprocess.run([str(seeded.link), "stop"], env=environment(tmp_path, release), capture_output=True, text=True, timeout=60)
        assert stop.returncode == 0 and "no longer running" in stop.stdout, stop.stdout + stop.stderr    # the moved launcher still runs
    finally:
        kill_leftover(tmp_path)


def test_the_python_fetcher_does_not_pass_the_github_token_on_to_another_host(tmp_path):
    """F121: the fetcher of last resort (no curl, no wget) used urlopen, which re-sends the Authorization header to the host a
    redirect points to (a release asset always redirects to a CDN). Its own source is run here against two loopback origins."""
    script = re.search(r"cat > \"\$PYFETCH\" <<'EOF'\n(.*?)\nEOF\n", INSTALL_SH.read_text(), re.S).group(1)
    github_only = 'url.startswith(("https://github.com/", "https://api.github.com/", "https://raw.githubusercontent.com/"))'
    assert github_only in script
    (tmp_path / "fetch.py").write_text(script.replace(github_only, "True"))                # the token is sent to loopback in this test
    seen = {"a": [], "b": []}
    ports = {}

    def origin(key, redirect):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                seen[key].append(self.headers.get("Authorization"))
                self.send_response(302 if redirect else 200)
                if redirect:
                    self.send_header("Location", f"http://localhost:{ports['b']}/blob")
                self.send_header("Content-Length", "3")
                self.end_headers()
                self.wfile.write(b"cdn")

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        ports[key] = server.server_address[1]
        return server

    servers = [origin("b", False), origin("a", True)]
    try:
        env = {"PATH": os.environ["PATH"], "LIGANDRY_GH_AUTH_INTERNAL": "ghp_TOKEN_FOR_THE_TEST", "NO_PROXY": "127.0.0.1,localhost", "no_proxy": "127.0.0.1,localhost"}
        proc = subprocess.run([sys.executable, str(tmp_path / "fetch.py"), f"http://127.0.0.1:{ports['a']}/asset", str(tmp_path / "out")],
                              env=env, capture_output=True, text=True, timeout=60)
        assert proc.returncode == 0 and (tmp_path / "out").read_bytes() == b"cdn", proc.stderr
        assert seen == {"a": ["Bearer ghp_TOKEN_FOR_THE_TEST"], "b": [None]}
    finally:
        for server in servers:
            server.shutdown()


@pytest.mark.parametrize("fetcher, carries_token", [("curl", True), ("wget", False)])
def test_only_the_fetchers_that_drop_the_token_on_a_redirect_carry_it(tmp_path, release, fetcher, carries_token):
    """curl drops a custom Authorization header when a redirect leaves the host; wget (1.21 measured) passes it on, so it never gets the token."""
    calls = tmp_path / "fetcher-calls.log"
    binaries = tmp_path / "fetcher-bin"
    binaries.mkdir()
    for directory in os.environ["PATH"].split(os.pathsep):                            # every tool of this machine except the real fetchers
        for item in Path(directory).iterdir() if directory and Path(directory).is_dir() else ():
            if item.name not in ("curl", "wget") and not (binaries / item.name).exists():
                (binaries / item.name).symlink_to(item)
    answer = "printf 404" if fetcher == "curl" else "exit 8"                          # curl -w prints the status and exits 0; wget exits 8 on an error answer
    (binaries / fetcher).write_text(f"#!/bin/sh\nprintf '%s\\n' \"$*\" >> '{calls}'\n{answer}\n")
    (binaries / fetcher).chmod(0o755)
    env = environment(tmp_path, release, path=str(binaries), GITHUB_TOKEN="ghp_TOKEN_FOR_THE_TEST",
                      LIGANDRY_UV_BASE_URL="https://github.com/astral-sh/uv/releases/download/0.0.0")
    proc = bootstrap(tmp_path, env)
    assert proc.returncode == 5 and "answered, but the file is not there" in proc.stdout, proc.stdout + proc.stderr
    assert ("Authorization: Bearer ghp_TOKEN_FOR_THE_TEST" in calls.read_text()) is carries_token, calls.read_text()


def path_without(tmp_path, *names):
    """A PATH with every tool of this machine except `names`: the way to make the bootstrap pick another fetcher."""
    binaries = tmp_path / "path-without"
    binaries.mkdir(exist_ok=True)
    for directory in os.environ["PATH"].split(os.pathsep):
        for item in Path(directory).iterdir() if directory and Path(directory).is_dir() else ():
            if item.name not in names and not (binaries / item.name).exists():
                (binaries / item.name).symlink_to(item)
    return str(binaries)


class Status(http.server.SimpleHTTPRequestHandler):
    """Answers `fail_first` requests (all of them when None) with `status`, then serves the release directory."""
    status = 503
    fail_first = None
    hits = 0

    def log_message(self, *args):
        pass

    def do_GET(self):
        type(self).hits += 1
        if type(self).fail_first is None or type(self).hits <= type(self).fail_first:
            self.send_response(type(self).status)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        super().do_GET()


@pytest.fixture
def statuses(release):
    """`serve(status, fail_first)` -> the base URL of a server that answers with that status, `hits()` counts its requests."""
    servers = []

    def serve(status, fail_first=None):
        handler = type("H", (Status,), {"status": status, "fail_first": fail_first, "hits": 0})
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), partial(handler, directory=str(release.root)))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return types.SimpleNamespace(url=f"http://127.0.0.1:{server.server_address[1]}", handler=handler)

    yield serve
    for server in servers:
        server.shutdown()


FETCHERS = ["curl", "wget", "python3"]


def without_other_fetchers(tmp_path, fetcher):
    others = {"curl": ("wget",), "wget": ("curl",), "python3": ("curl", "wget")}[fetcher]
    return path_without(tmp_path, *others)


@pytest.mark.parametrize("fetcher", FETCHERS)
@pytest.mark.parametrize("status", [503, 502, 429])
def test_a_busy_server_is_tried_again_and_not_called_missing(tmp_path, release, statuses, fetcher, status):
    """F118: curl -f made every HTTP error exit 22 ('the file is not there'), so a GitHub 503 ended the install on the first try with the
    private-repository hint. A busy answer is tried three times, and the message says what the host said."""
    if shutil.which(fetcher) is None:
        pytest.skip(f"no {fetcher} on this machine")
    server = statuses(status)
    env = environment(tmp_path, release, path=without_other_fetchers(tmp_path, fetcher), LIGANDRY_UV_BASE_URL=f"{server.url}/uv")
    proc = bootstrap(tmp_path, env)
    assert proc.returncode == 5, proc.stdout + proc.stderr
    assert server.handler.hits == 3, proc.stdout                                      # the three attempts of fetch()
    assert f"answered with an error (HTTP {status})" in proc.stdout and "answered, but the file is not there" not in proc.stdout
    assert "private" not in proc.stdout and "Nothing was installed." in proc.stdout


@pytest.mark.parametrize("fetcher", FETCHERS)
@pytest.mark.parametrize("status", [404, 403, 410])
def test_a_refusal_is_reported_at_once_as_a_missing_file(tmp_path, release, statuses, fetcher, status):
    if shutil.which(fetcher) is None:
        pytest.skip(f"no {fetcher} on this machine")
    server = statuses(status)
    env = environment(tmp_path, release, path=without_other_fetchers(tmp_path, fetcher), LIGANDRY_UV_BASE_URL=f"{server.url}/uv")
    proc = bootstrap(tmp_path, env)
    assert proc.returncode == 5 and "127.0.0.1 answered, but the file is not there" in proc.stdout, proc.stdout + proc.stderr
    assert server.handler.hits == 1                                                  # nothing to retry


@pytest.mark.parametrize("fetcher", FETCHERS)
def test_a_server_that_recovers_within_the_tries_gets_the_download(tmp_path, release, statuses, fetcher):
    if shutil.which(fetcher) is None:
        pytest.skip(f"no {fetcher} on this machine")
    server = statuses(503, fail_first=2)
    env = environment(tmp_path, release, path=without_other_fetchers(tmp_path, fetcher), LIGANDRY_UV_BASE_URL=f"{server.url}/uv",
                      LIGANDRY_WHEEL_URL=f"{server.url}/wheel/built/{WHEEL_NAME}")
    port = free_port()
    try:
        proc = bootstrap(tmp_path, env, "--no-browser", "--no-wait", "--port", str(port))
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert "[ok] Package tool    uv 0.13.1 downloaded and checked" in proc.stdout
    finally:
        kill_leftover(tmp_path)


def test_not_enough_disk_names_the_numbers_and_the_way_out(tmp_path, release):
    proc = bootstrap(tmp_path, environment(tmp_path, release, LIGANDRY_MIN_FREE_MB="999999999"))
    assert proc.returncode == 6 and "[!!] Disk space" in proc.stdout and "are needed in" in proc.stdout
    assert "LIGANDRY_HOME=/data/ligandry" in proc.stdout and "Nothing was installed." in proc.stdout


def test_usage_errors_and_help(tmp_path, release):
    assert bootstrap(tmp_path, environment(tmp_path, release), "--bogus").returncode == 2
    helped = bootstrap(tmp_path, environment(tmp_path, release), "--help")
    assert helped.returncode == 0 and "usage: install.sh" in helped.stdout


def test_source_checkout_builds_placeholder_web_automatically(tmp_path, release):
    real_uv = find_uv()
    if not real_uv:
        pytest.skip("uv not present on test host")
    node_arch = "x64" if platform.machine() == "x86_64" else "arm64"
    node_dist = f"node-v22.22.3-linux-{node_arch}"
    node_tree = tmp_path / "node_pkg" / node_dist / "bin"
    node_tree.mkdir(parents=True)
    (node_tree / "node").write_text("#!/bin/sh\n[ \"$1\" = \"--version\" ] && { echo v22.22.3; exit 0; }\nexit 0\n")
    (node_tree / "node").chmod(0o755)
    (node_tree / "npm").write_text(
        "#!/bin/sh\n"
        "if [ \"$1\" = \"ci\" ]; then mkdir -p node_modules; exit 0; fi\n"
        "if [ \"$1\" = \"run\" ] && [ \"$2\" = \"build\" ]; then\n"
        "  mkdir -p \"$LIGANDRY_WEB_OUT\"\n"
        f"  printf '%s' '{BUILT_PAGE.strip()}' > \"$LIGANDRY_WEB_OUT/index.html\"\n"
        "  exit 0\n"
        "fi\n"
        "exit 0\n"
    )
    (node_tree / "npm").chmod(0o755)
    (release.root / "node").mkdir(parents=True, exist_ok=True)
    node_tar = release.root / "node" / f"{node_dist}.tar.gz"
    with tarfile.open(node_tar, "w:gz") as tf:
        tf.add(tmp_path / "node_pkg" / node_dist, arcname=node_dist)
    (release.root / "node" / "SHASUMS256.txt").write_text(f"{sha256(node_tar)}  {node_dist}.tar.gz\n")

    checkout = source_copy(tmp_path / "checkout", built=False)
    (checkout / "apps" / "web").mkdir(parents=True)
    (checkout / "apps" / "web" / "package.json").write_text('{"name":"ligandry-web"}\n')
    shutil.copy(INSTALL_SH, checkout / "install.sh")

    no_node_bin = tmp_path / "sysbin"
    no_node_bin.mkdir()
    for d in os.environ["PATH"].split(os.pathsep):
        if not d or not Path(d).is_dir():
            continue
        for item in Path(d).iterdir():
            if item.name in ("node", "npm", "npx"):
                continue
            dest = no_node_bin / item.name
            if not dest.exists():
                dest.symlink_to(item)

    port = free_port()
    env = environment(tmp_path, release, path=str(no_node_bin), REAL_UV_BUILDER=real_uv,
                      LIGANDRY_NODE_BASE_URL=f"{release.url}/node")
    (tmp_path / "home").mkdir(exist_ok=True)
    sh = shutil.which("sh") or "/bin/sh"
    try:
        proc = subprocess.run([sh, str(checkout / "install.sh"), "--no-browser", "--no-wait", "--port", str(port)],
                              cwd=str(checkout), env=env, capture_output=True, text=True, timeout=180)
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert "[ok] Web build tool  Node.js 22.22.3 downloaded and checked" in proc.stdout
        assert "[ok] Web interface   built from source" in proc.stdout
        assert (checkout / "ligandry" / "web" / "index.html").read_text() == PLACEHOLDER_PAGE
        health = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=5).read())
        assert health["web"] == "built"
    finally:
        kill_leftover(tmp_path)


@pytest.mark.parametrize("mode", ["file", "pipe"])
def test_self_contained_installer_unpacks_embedded_wheel_without_release_url(tmp_path, release, mode):
    spec = importlib.util.spec_from_file_location("build_installer", ROOT / "scripts" / "build_installer.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    installer_sh = tmp_path / "ligandry-installer.sh"
    built_wheel = release.root / "wheel" / "built" / WHEEL_NAME
    digest = mod.build_self_contained_installer(INSTALL_SH, built_wheel, installer_sh)
    assert (tmp_path / "ligandry-installer.sh.sha256").read_text().split()[0] == digest

    port = free_port()
    # Point LIGANDRY_WHEEL_URL at a non-existent path to prove zero network wheel download occurs.
    env = environment(tmp_path, release, LIGANDRY_WHEEL_URL=f"{release.url}/wheel/missing/{WHEEL_NAME}")
    (tmp_path / "home").mkdir(exist_ok=True)
    if mode == "file":
        (tmp_path / "home" / "Work Desktop").mkdir()
        xdg_tool = tmp_path / "xdg-user-dir"
        xdg_tool.write_text('#!/bin/sh\nprintf "%s\\n" "$HOME/Work Desktop"\n')
        xdg_tool.chmod(0o755)
        env["PATH"] = str(tmp_path) + os.pathsep + env["PATH"]
    sh = shutil.which("sh") or "/bin/sh"
    try:
        if mode == "file":
            proc = subprocess.run(
                [sh, str(installer_sh), "--no-browser", "--no-wait", "--port", str(port)],
                cwd=str(tmp_path), env=env, capture_output=True, text=True, timeout=180,
            )
        else:
            proc = subprocess.run(
                [sh, "-s", "--", "--no-browser", "--no-wait", "--port", str(port)],
                input=installer_sh.read_text(encoding="utf-8"),
                cwd=str(tmp_path), env=env, capture_output=True, text=True, timeout=180,
            )
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert f"[ok] Ligandry {__version__}  ready" in proc.stdout
        assert not any("/wheel/" in s for s in release.seen)
        desktop = tmp_path / "home" / ".local" / "share" / "applications" / "ligandry.desktop"
        assert desktop.is_file() and "Name=Ligandry" in desktop.read_text()
        if mode == "file":
            link = tmp_path / "home" / "Work Desktop" / "Ligandry.desktop"
            assert link.read_text() == desktop.read_text() and link.stat().st_mode & 0o100
        else:
            assert sorted(p.name for p in (tmp_path / "home").iterdir()) == [".local"]
    finally:
        kill_leftover(tmp_path)


def test_local_downloads_wheel_and_debian_distro_are_supported(tmp_path, release):
    debian_os = tmp_path / "debian-os-release"
    debian_os.write_text('ID=debian\nVERSION_ID="12"\nPRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\n')
    home_dl = tmp_path / "home" / "Downloads"
    home_dl.mkdir(parents=True)
    shutil.copy(release.root / "wheel" / "built" / WHEEL_NAME, home_dl / WHEEL_NAME)
    shutil.copy(release.root / "wheel" / "built" / f"{WHEEL_NAME}.sha256", home_dl / f"{WHEEL_NAME}.sha256")

    port = free_port()
    env = environment(tmp_path, release, LIGANDRY_OS_RELEASE=str(debian_os))
    env.pop("LIGANDRY_WHEEL_URL", None)
    try:
        proc = bootstrap(tmp_path, env, "--no-browser", "--no-wait", "--port", str(port))
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert "This is based on Debian, so Ligandry will try." in proc.stdout
        assert "[ok] Local package   using ~/Downloads/" in proc.stdout
    finally:
        kill_leftover(tmp_path)
