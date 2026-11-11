#!/bin/sh
# Ligandry bootstrap (UX_SPEC 3.3): one command, no root, no shell-profile edits.
#
#     curl -fsSL <INSTALL_URL> | sh
#     wget -qO- <INSTALL_URL> | sh
#     ./install.sh
#
# It looks at the computer, fetches a pinned uv and checks it against its published sha256, makes the launcher
# environment with the Ligandry wheel (server extra), links ~/.local/bin/ligandry and hands over to `ligandry setup`,
# which starts the detached server and opens the browser. POSIX sh: /bin/sh is dash, which cannot fail a pipeline on
# an inner command's status, so every download is checked by exit status and the first failure is named.
#
# Options: --no-browser --no-wait --port N (passed to setup), --prefix DIR, --allow-root, --allow-unsupported.
# Environment: LIGANDRY_HOME (prefix), LIGANDRY_WHEEL (a local wheel), LIGANDRY_WHEEL_URL, LIGANDRY_UV_VERSION,
# LIGANDRY_UV_BASE_URL, LIGANDRY_UV_SHA256, HTTPS_PROXY, NO_PROXY, SSL_CERT_FILE are honoured.
# Exit codes: 0 ready, 1 failed, 2 usage, 3 system package needed, 4 unsupported system, 5 network, 6 disk, 130 cancelled.
set -eu

# ---- pins: edit these for a release ------------------------------------------------------------------------------------
UV_VERSION="${LIGANDRY_UV_VERSION:-0.13.1}"
UV_BASE_URL="${LIGANDRY_UV_BASE_URL:-https://github.com/astral-sh/uv/releases/download/$UV_VERSION}"
UV_SHA256="${LIGANDRY_UV_SHA256:-}"          # optional extra pin; the published .sha256 file is always checked
LIGANDRY_VERSION="0.2.0"
WHEEL_FILE="ligandry-$LIGANDRY_VERSION-py3-none-any.whl"
WHEEL_URL="${LIGANDRY_WHEEL_URL:-https://github.com/aleff-ferreira/Ligandry/releases/download/v$LIGANDRY_VERSION/$WHEEL_FILE}"
NODE_VERSION="${LIGANDRY_NODE_VERSION:-22.22.3}"
NODE_BASE_URL="${LIGANDRY_NODE_BASE_URL:-https://nodejs.org/dist/v$NODE_VERSION}"
NODE_SHA256="${LIGANDRY_NODE_SHA256:-}"      # optional extra pin; SHASUMS256.txt is always checked
PYTHON_VERSION="3.12"
MIN_FREE_MB="${LIGANDRY_MIN_FREE_MB:-600}"   # uv, a managed Python and the launcher environment

PREFIX="${LIGANDRY_HOME:-$HOME/.ligandry}"
SRC="$(cd "$(dirname "$0")" 2>/dev/null && pwd || pwd)"
ALLOW_ROOT=""; ALLOW_UNSUPPORTED=""; SETUP_ARGS=""

usage() {
  echo "usage: install.sh [--no-browser] [--no-wait] [--port N] [--prefix DIR] [--allow-root] [--allow-unsupported]"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --allow-root) ALLOW_ROOT=1 ;;
    --allow-unsupported) ALLOW_UNSUPPORTED=1 ;;
    --no-browser|--no-wait) SETUP_ARGS="$SETUP_ARGS $1" ;;
    --port) [ $# -ge 2 ] || { usage >&2; exit 2; }; shift; SETUP_ARGS="$SETUP_ARGS --port $1" ;;
    --prefix) [ $# -ge 2 ] || { usage >&2; exit 2; }; shift; PREFIX="$1" ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install.sh: unknown option '$1'" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

# ---- the terminal face (3.4): ASCII marks, NO_COLOR, plain when not a terminal --------------------------------------------
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != "dumb" ]; then
  GREEN="$(printf '\033[32m')"; RED="$(printf '\033[31m')"; PLAIN="$(printf '\033[0m')"
else
  GREEN=""; RED=""; PLAIN=""
fi
ok()   { printf '  %s[ok]%s %-16s%s\n' "$GREEN" "$PLAIN" "$1" "$2"; }
bad()  { printf '  %s[!!]%s %-16s%s\n' "$RED" "$PLAIN" "$1" "$2"; }
line() { printf '       %s\n' "$1"; }
die()  { printf '  (exit %s)\n' "$1"; exit "$1"; }
pretty() { case "$1" in "$HOME"|"$HOME"/*) printf '~%s' "${1#"$HOME"}" ;; *) printf '%s' "$1" ;; esac; }
human() {   # megabytes -> "444 GB", "3.1 GB" or "512 MB"
  if [ "$1" -ge 10240 ]; then printf '%s GB' "$(($1 / 1024))"
  elif [ "$1" -ge 1024 ]; then printf '%s.%s GB' "$(($1 * 10 / 1024 / 10))" "$(($1 * 10 / 1024 % 10))"
  else printf '%s MB' "$1"; fi
}
trap 'printf "\n  Setup was cancelled.\n"; exit 130' INT TERM

printf '\nLigandry setup  -  everything goes into %s, no sudo needed\n\n' "$(pretty "$PREFIX")"

# ---- 1. Look -----------------------------------------------------------------------------------------------------------------
if [ "$(id -u)" = 0 ] && [ -z "$ALLOW_ROOT" ]; then
  bad "This computer" "Ligandry was started as the administrator"
  line "Run it as your normal user so the files belong to you. Installing as root puts files in /root."
  line "To continue anyway: add --allow-root"
  die 2
fi

OS_RELEASE="${LIGANDRY_OS_RELEASE:-/etc/os-release}"
osval() { sed -n "s/^$1=//p" "$OS_RELEASE" 2>/dev/null | head -n 1 | tr -d '"'; }
DISTRO="$(osval ID)"; LIKE="$(osval ID_LIKE)"; PRETTY="$(osval PRETTY_NAME)"
ARCH="$(uname -m)"
case " $DISTRO $LIKE " in *" ubuntu "*) SUPPORTED=1 ;; *) SUPPORTED="" ;; esac
if [ -z "$SUPPORTED" ] && [ -z "$ALLOW_UNSUPPORTED" ]; then
  bad "This computer" "${PRETTY:-unknown system}, $ARCH"
  line "Ligandry supports Ubuntu 20.04, 22.04 and 24.04 for now (also Ubuntu on WSL2)."
  line "Nothing was installed."
  die 4
fi
case "$ARCH" in
  x86_64|aarch64) ;;
  *) bad "This computer" "${PRETTY:-Linux}, $ARCH"; line "Ligandry runs on x86_64 and aarch64 computers."; line "Nothing was installed."; die 4 ;;
esac
WSL=""; WSLKIND=""
if grep -qi microsoft /proc/version 2>/dev/null; then
  WSL=1
  if grep -q -e WSL2 -e microsoft-standard /proc/version 2>/dev/null; then WSLKIND=" (WSL2)"; else WSLKIND=" (WSL1)"; fi
fi
THREADS="$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)"
MEM_KB="$(sed -n 's/^MemTotal: *\([0-9]*\).*/\1/p' /proc/meminfo 2>/dev/null || echo 0)"
ok "This computer" "${PRETTY:-Linux}$WSLKIND, $ARCH, $THREADS threads, $(( ${MEM_KB:-0} / 1048576 )) GB memory"
if [ "$DISTRO" != "ubuntu" ] && [ -n "$SUPPORTED" ]; then
  line "This is based on Ubuntu, so Ligandry will try. It has not been tested on $DISTRO."
fi

case "$PREFIX" in
  *" "*) bad "Install folder" "Folder names with spaces break some tools. Choose another folder: LIGANDRY_HOME=/path"; die 1 ;;
  /mnt/*) if [ -n "$WSL" ] && [ -z "$ALLOW_UNSUPPORTED" ]; then
            bad "Install folder" "$(pretty "$PREFIX") is on a Windows drive. Programs are slower and some will not run there."
            line "Choose a folder inside Linux, for example: LIGANDRY_HOME=\$HOME/.ligandry"; die 1
          fi ;;
esac

NEAREST="$PREFIX"
while [ ! -d "$NEAREST" ]; do NEAREST="$(dirname "$NEAREST")"; done
case ",$(findmnt -no OPTIONS -T "$NEAREST" 2>/dev/null)," in
  *,noexec,*) bad "Install folder" "$(pretty "$PREFIX") is on a filesystem mounted noexec: programs cannot run from it."
              line "Choose another folder: LIGANDRY_HOME=/path  (then run the same command again)"; die 1 ;;
esac
FREE_KB="$(df -Pk "$NEAREST" | sed -n '2p' | tr -s ' ' | cut -d' ' -f4)"
FREE_MB=$(( ${FREE_KB:-0} / 1024 ))
if [ "$FREE_MB" -lt "$MIN_FREE_MB" ]; then
  bad "Disk space" "$(human "$MIN_FREE_MB") are needed in $(pretty "$PREFIX") and $(human "$FREE_MB") are free"
  line "Choose a folder with more room:  LIGANDRY_HOME=/data/ligandry  (then run the same command again)"
  line "Nothing was installed."
  die 6
fi
ok "Disk space" "$(human "$FREE_MB") free"

# ---- 2. Existing installation (S01): read it, change nothing ------------------------------------------------------------------
LAUNCHER="$PREFIX/envs/launcher"
if [ -f "$PREFIX/state.json" ]; then
  PARTS="$(grep -o '"name"' "$PREFIX/state.json" | wc -l | tr -d ' ')"
  ok "Existing install" "Found an existing Ligandry in $(pretty "$PREFIX"): $PARTS parts. We will only read it unless you ask for changes."
  if [ -x "$LAUNCHER/bin/ligandry" ]; then
    line "Opening it. To add or repair parts, use the Engines page in the browser."
    # shellcheck disable=SC2086
    LIGANDRY_HOME="$PREFIX" exec "$LAUNCHER/bin/ligandry" open $SETUP_ARGS
  fi
  line "Its launcher is missing, so only the launcher is added now; no installed part is changed."
fi

# ---- a way to download (S03) ---------------------------------------------------------------------------------------------------
FETCHER=""
if command -v curl >/dev/null 2>&1; then FETCHER=curl
elif command -v wget >/dev/null 2>&1; then FETCHER=wget
elif command -v python3 >/dev/null 2>&1 && python3 -c 'import ssl, sys; sys.exit(0 if ssl.create_default_context().cert_store_stats()["x509"] else 1)' 2>/dev/null; then FETCHER=python3
fi
if [ -z "$FETCHER" ]; then
  bad "Downloads" "neither curl nor wget is installed, and Python could not reach the internet"
  echo
  line "Run this once, then run the same command again:"
  echo
  printf '         %s\n' "sudo apt-get update && sudo apt-get install -y --no-install-recommends ca-certificates curl"
  echo
  line "Why: Ligandry needs one program that can download files. Nothing else is needed yet."
  die 3
fi

mkdir -p "$PREFIX/bin" "$PREFIX/tmp" "$PREFIX/logs" "$PREFIX/cache" 2>/dev/null || { bad "Install folder" "Ligandry cannot write to $(pretty "$PREFIX")"; die 1; }
PYFETCH="$PREFIX/tmp/fetch.py"
cat > "$PYFETCH" <<'EOF'
import sys, urllib.error, urllib.request
try:
    urllib.request.urlretrieve(sys.argv[1], sys.argv[2])
except urllib.error.HTTPError:
    sys.exit(22)
except Exception:
    sys.exit(7)
EOF

CURL_CA=""; WGET_CA=""
if [ -n "${SSL_CERT_FILE:-}" ] && [ -f "$SSL_CERT_FILE" ]; then   # a company certificate store (3.3: SSL_CERT_FILE honoured)
  CURL_CA="--cacert $SSL_CERT_FILE"; WGET_CA="--ca-certificate=$SSL_CERT_FILE"
fi
fetch_once() {   # URL DEST -> 0 ok, 22 the host answered but has no such file, 7 unreachable
  case "$FETCHER" in
    # shellcheck disable=SC2086
    curl) curl -fsSL $CURL_CA --connect-timeout 15 --max-time 900 -o "$2" "$1" && return 0; rc=$? ;;
    # shellcheck disable=SC2086
    wget) wget -q $WGET_CA -T 15 -O "$2" "$1" && return 0; rc=$? ;;
    *) python3 "$PYFETCH" "$1" "$2" && return 0; rc=$? ;;
  esac
  rm -f "$2"
  case "$FETCHER:$rc" in curl:22|wget:8|python3:22) return 22 ;; *) return 7 ;; esac
}
fetch() {        # URL DEST: three attempts
  n=1
  while [ "$n" -le 3 ]; do
    fetch_once "$1" "$2" && return 0
    rc=$?
    [ "$rc" = 22 ] && return 22
    n=$((n + 1)); [ "$n" -le 3 ] && sleep 2
  done
  return 7
}
LAST_HOST=""
download() {     # URL DEST: exits 5 with the copy of 3.4.2 when it fails
  LAST_HOST="$(printf '%s' "$1" | sed -e 's|^[a-zA-Z]*://||' -e 's|[/:].*$||')"
  fetch "$1" "$2" && return 0
  rc=$?
  if [ "$rc" = 22 ]; then
    bad "Internet" "$LAST_HOST answered, but the file is not there: $1"
  else
    bad "Internet" "could not reach $LAST_HOST (no answer after 3 tries)"
    line "Check the connection, or set a proxy:  export HTTPS_PROXY=http://host:port"
  fi
  line "Nothing was installed."
  die 5
}
sha256_of() { sha256sum "$1" | cut -d' ' -f1; }
checksum_ok() {  # FILE SHA256FILE [EXTRA_PIN]
  want="$(cut -d' ' -f1 "$2" | head -n 1)"; have="$(sha256_of "$1")"
  [ -n "$want" ] && [ "$want" = "$have" ] && { [ -z "${3:-}" ] || [ "$3" = "$have" ]; }
}
shasum_for() {   # FILENAME SHASUMS_FILE -> prints matching sha256 or nothing
  while read -r sum file _; do
    case "$file" in "$1"|"./$1"|"*$1") printf '%s' "$sum"; return 0 ;; esac
  done < "$2"
}

# ---- 3. uv, pinned and checked (I-3) ------------------------------------------------------------------------------------------
UV="$PREFIX/bin/uv"
if [ -x "$UV" ] && "$UV" --version >/dev/null 2>&1; then
  ok "Package tool" "uv already in $(pretty "$PREFIX")/bin ($("$UV" --version 2>/dev/null | cut -d' ' -f2))"
else
  TRIPLE="$ARCH-unknown-linux-gnu"
  TARBALL="$PREFIX/tmp/uv-$TRIPLE.tar.gz"
  attempt=1
  while :; do
    download "$UV_BASE_URL/uv-$TRIPLE.tar.gz" "$TARBALL"
    download "$UV_BASE_URL/uv-$TRIPLE.tar.gz.sha256" "$TARBALL.sha256"
    if checksum_ok "$TARBALL" "$TARBALL.sha256" "$UV_SHA256"; then break; fi
    rm -f "$TARBALL" "$TARBALL.sha256"
    if [ "$attempt" -ge 2 ]; then
      bad "Package tool" "the downloaded uv does not match its published checksum (from $LAST_HOST)"
      line "The file was deleted, twice. Something between this computer and $LAST_HOST is altering downloads."
      line "Nothing was installed."
      die 1
    fi
    attempt=$((attempt + 1))
  done
  ok "Internet" "$LAST_HOST reachable"
  rm -rf "$PREFIX/tmp/uv"; mkdir -p "$PREFIX/tmp/uv"
  tar -xzf "$TARBALL" -C "$PREFIX/tmp/uv" || { bad "Package tool" "the uv archive could not be unpacked"; die 1; }
  UVBIN="$(find "$PREFIX/tmp/uv" -type f -name uv | head -n 1)"
  [ -n "$UVBIN" ] || { bad "Package tool" "the uv archive has no uv program inside"; die 1; }
  mv "$UVBIN" "$UV"; chmod 755 "$UV"
  SIZE_MB=$(( $(wc -c < "$UV") / 1048576 ))
  rm -rf "$PREFIX/tmp/uv" "$TARBALL" "$TARBALL.sha256"
  "$UV" --version >/dev/null 2>&1 || { bad "Package tool" "uv cannot start on this computer"; die 1; }
  ok "Package tool" "uv $UV_VERSION downloaded and checked ($SIZE_MB MB)"
fi

# ---- 4. The launcher: Python 3.12 and the Ligandry wheel with the server extra -------------------------------------------------
export UV_CACHE_DIR="$PREFIX/cache/uv" UV_PYTHON_INSTALL_DIR="$PREFIX/python" UV_NO_PROGRESS=1
LOG="$PREFIX/logs/bootstrap.log"; : > "$LOG"
fail_with_log() {
  bad "Ligandry $LIGANDRY_VERSION" "$1"
  line "The last lines of $(pretty "$LOG"):"
  tail -n 20 "$LOG" | sed 's/^/         /'
  die 1
}
rm -rf "$LAUNCHER"
"$UV" venv --quiet --python "$PYTHON_VERSION" "$LAUNCHER" >>"$LOG" 2>&1 || fail_with_log "could not create the launcher environment (Python $PYTHON_VERSION)"

if [ -n "${LIGANDRY_WHEEL:-}" ]; then
  WHEEL="$LIGANDRY_WHEEL"
  [ -f "$WHEEL" ] || { bad "Ligandry $LIGANDRY_VERSION" "LIGANDRY_WHEEL points to a file that does not exist: $WHEEL"; die 2; }
elif [ -f "$SRC/pyproject.toml" ] && grep -q '^name = "ligandry"' "$SRC/pyproject.toml"; then
  rm -rf "$PREFIX/tmp/src" "$PREFIX/tmp/wheel"
  mkdir -p "$PREFIX/tmp/src"
  cp "$SRC/pyproject.toml" "$SRC/README.md" "$PREFIX/tmp/src/"
  cp -R "$SRC/ligandry" "$PREFIX/tmp/src/ligandry"
  if grep -q 'name="ligandry-placeholder"' "$PREFIX/tmp/src/ligandry/web/index.html" 2>/dev/null && [ -f "$SRC/apps/web/package.json" ]; then
    NODE_BIN_DIR=""
    for cand in "$(command -v node 2>/dev/null || true)" "$PREFIX/tools/node/bin/node"; do
      if [ -n "$cand" ] && [ -x "$cand" ] && "$cand" -e 'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)' >/dev/null 2>&1; then
        cand_dir="$(dirname "$cand")"
        if [ -x "$cand_dir/npm" ] || command -v npm >/dev/null 2>&1; then
          NODE_BIN_DIR="$cand_dir"
          break
        fi
      fi
    done
    if [ -z "$NODE_BIN_DIR" ]; then
      case "$ARCH" in x86_64) NODE_ARCH="x64" ;; aarch64) NODE_ARCH="arm64" ;; esac
      NODE_DIST="node-v$NODE_VERSION-linux-$NODE_ARCH"
      NODE_TAR="$PREFIX/tmp/$NODE_DIST.tar.gz"
      NODE_SUMS="$PREFIX/tmp/$NODE_DIST.SHASUMS256.txt"
      download "$NODE_BASE_URL/$NODE_DIST.tar.gz" "$NODE_TAR"
      download "$NODE_BASE_URL/SHASUMS256.txt" "$NODE_SUMS"
      NODE_WANT="$(shasum_for "$NODE_DIST.tar.gz" "$NODE_SUMS")"
      NODE_HAVE="$(sha256_of "$NODE_TAR")"
      if [ -z "$NODE_WANT" ] || [ "$NODE_WANT" != "$NODE_HAVE" ] || { [ -n "$NODE_SHA256" ] && [ "$NODE_SHA256" != "$NODE_HAVE" ]; }; then
        rm -f "$NODE_TAR" "$NODE_SUMS" "$PREFIX/tmp/src"
        bad "Web build tool" "the downloaded Node.js does not match its published checksum (from $LAST_HOST)"
        line "The file was deleted. Nothing was installed."
        die 1
      fi
      rm -rf "$PREFIX/tmp/node-unpack" "$PREFIX/tools/node"
      mkdir -p "$PREFIX/tmp/node-unpack" "$PREFIX/tools"
      tar -xzf "$NODE_TAR" -C "$PREFIX/tmp/node-unpack" || { bad "Web build tool" "the Node.js archive could not be unpacked"; die 1; }
      [ -d "$PREFIX/tmp/node-unpack/$NODE_DIST" ] || { bad "Web build tool" "the Node.js archive layout was unexpected"; die 1; }
      mv "$PREFIX/tmp/node-unpack/$NODE_DIST" "$PREFIX/tools/node"
      rm -rf "$PREFIX/tmp/node-unpack" "$NODE_TAR" "$NODE_SUMS"
      NODE_BIN_DIR="$PREFIX/tools/node/bin"
      "$NODE_BIN_DIR/node" --version >/dev/null 2>&1 || { bad "Web build tool" "Node.js cannot start on this computer"; die 1; }
      ok "Web build tool" "Node.js $NODE_VERSION downloaded and checked"
    fi
    if [ ! -d "$SRC/apps/web/node_modules" ]; then
      (cd "$SRC/apps/web" && PATH="$NODE_BIN_DIR:$PATH" npm ci --no-audit --no-fund) >>"$LOG" 2>&1 \
        || fail_with_log "could not install web interface packages (npm ci)"
    fi
    (cd "$SRC/apps/web" && PATH="$NODE_BIN_DIR:$PATH" LIGANDRY_WEB_OUT="$PREFIX/tmp/src/ligandry/web" npm run build) >>"$LOG" 2>&1 \
      || fail_with_log "could not build the web interface from apps/web"
    ok "Web interface" "built from source"
  fi
  "$UV" build --quiet --wheel --out-dir "$PREFIX/tmp/wheel" "$PREFIX/tmp/src" >>"$LOG" 2>&1 || fail_with_log "could not build the Ligandry package from $SRC"
  rm -rf "$PREFIX/tmp/src"
  WHEEL="$(find "$PREFIX/tmp/wheel" -name 'ligandry-*.whl' | head -n 1)"
else
  WHEEL="$PREFIX/tmp/$WHEEL_FILE"
  download "$WHEEL_URL" "$WHEEL"
  download "$WHEEL_URL.sha256" "$WHEEL.sha256"
  checksum_ok "$WHEEL" "$WHEEL.sha256" || {
    rm -f "$WHEEL" "$WHEEL.sha256"
    bad "Ligandry $LIGANDRY_VERSION" "the downloaded Ligandry does not match its published checksum (from $LAST_HOST)"
    line "The file was deleted. Ligandry was not installed."; die 1; }
fi
"$UV" pip install --quiet --python "$LAUNCHER/bin/python" "ligandry[server] @ file://$WHEEL" >>"$LOG" 2>&1 || fail_with_log "could not install Ligandry into the launcher environment"

PYCHECK="$PREFIX/tmp/check.py"
cat > "$PYCHECK" <<'EOF'
import sys
from pathlib import Path
import ligandry, uvicorn  # noqa: F401  the launcher must be able to serve
index = Path(ligandry.__file__).parent / "web" / "index.html"
if not index.is_file():
    print("ligandry/web/index.html is missing from the package"); sys.exit(3)
if 'name="ligandry-placeholder"' in index.read_text(errors="replace")[:4096]:
    print("ligandry/web/index.html is the build placeholder"); sys.exit(3)
print("%d.%d" % sys.version_info[:2])
EOF
set +e
PYV="$("$LAUNCHER/bin/python" "$PYCHECK" 2>>"$LOG")"; rc=$?
set -e
case "$rc" in
  0) ;;
  3) bad "Ligandry $LIGANDRY_VERSION" "this Ligandry package has no web interface"
     line "$PYV"
     line "Use a release wheel (LIGANDRY_WHEEL_URL=...) or build the interface first (npm run build). Nothing was started."
     die 1 ;;
  *) fail_with_log "Ligandry cannot start in the launcher environment" ;;
esac
ok "Ligandry $LIGANDRY_VERSION" "ready (Python $PYV)"

# ---- 5. Link: ~/.local/bin/ligandry, no shell-profile edits -----------------------------------------------------------------------
if mkdir -p "$HOME/.local/bin" 2>/dev/null && ln -sfn "$LAUNCHER/bin/ligandry" "$HOME/.local/bin/ligandry" 2>/dev/null; then
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) line "ligandry is at $HOME/.local/bin/ligandry; the next login will find it on PATH." ;;
  esac
else
  line "Could not link $HOME/.local/bin/ligandry; use $LAUNCHER/bin/ligandry"
fi
rm -rf "$PREFIX/tmp/wheel" "$PREFIX/tmp/$WHEEL_FILE" "$PREFIX/tmp/$WHEEL_FILE.sha256" "$PYCHECK" "$PYFETCH"

# ---- 6. Hand over --------------------------------------------------------------------------------------------------------------
# shellcheck disable=SC2086
LIGANDRY_HOME="$PREFIX" LIGANDRY_BOOTSTRAP=1 exec "$LAUNCHER/bin/ligandry" setup $SETUP_ARGS
