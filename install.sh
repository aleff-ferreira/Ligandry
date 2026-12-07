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
# Options: --no-browser --no-wait --port N (passed to setup), --prefix DIR, --allow-root, --allow-unsupported,
# --allow-downgrade (replace a newer launcher with this installer's older one; without it the newer one is kept and opened).
# Environment: LIGANDRY_HOME (prefix), LIGANDRY_WHEEL (a local wheel), LIGANDRY_WHEEL_URL, LIGANDRY_UV_VERSION,
# LIGANDRY_UV_BASE_URL, LIGANDRY_UV_SHA256, HTTPS_PROXY, NO_PROXY, SSL_CERT_FILE are honoured.
# Exit codes: 0 ready, 1 failed, 2 usage, 3 system package needed, 4 unsupported system, 5 network, 6 disk, 130 cancelled.
set -eu

# ---- pins: edit these for a release ------------------------------------------------------------------------------------
UV_VERSION="${LIGANDRY_UV_VERSION:-0.13.1}"
UV_BASE_URL="${LIGANDRY_UV_BASE_URL:-https://github.com/astral-sh/uv/releases/download/$UV_VERSION}"
UV_SHA256="${LIGANDRY_UV_SHA256:-}"          # optional extra pin; the published .sha256 file is always checked
LIGANDRY_VERSION="0.3.8"
LIGANDRY_REPO="${LIGANDRY_REPO:-aleff-ferreira/Ligandry}"
WHEEL_FILE="ligandry-$LIGANDRY_VERSION-py3-none-any.whl"
WHEEL_URL_EXPLICIT="${LIGANDRY_WHEEL_URL:-}"
WHEEL_URL="${LIGANDRY_WHEEL_URL:-https://github.com/$LIGANDRY_REPO/releases/download/v$LIGANDRY_VERSION/$WHEEL_FILE}"
NODE_VERSION="${LIGANDRY_NODE_VERSION:-22.22.3}"
NODE_BASE_URL="${LIGANDRY_NODE_BASE_URL:-https://nodejs.org/dist/v$NODE_VERSION}"
NODE_SHA256="${LIGANDRY_NODE_SHA256:-}"      # optional extra pin; SHASUMS256.txt is always checked
PYTHON_VERSION="3.12"
MIN_FREE_MB="${LIGANDRY_MIN_FREE_MB:-600}"   # uv, a managed Python and the launcher environment
EMBEDDED_WHEEL_SHA256=""
# __LIGANDRY_EMBEDDED_WHEEL_HOOK__

PREFIX="${LIGANDRY_HOME:-$HOME/.ligandry}"
SRC="$(cd "$(dirname "$0")" 2>/dev/null && pwd || pwd)"
ALLOW_ROOT=""; ALLOW_UNSUPPORTED="${LIGANDRY_ALLOW_UNSUPPORTED:-}"; ALLOW_DOWNGRADE="${LIGANDRY_ALLOW_DOWNGRADE:-}"; SETUP_ARGS=""
EXISTING_UPGRADE=""      # the version of an older launcher this run replaces; set by step 2

usage() {
  echo "usage: install.sh [--no-browser] [--no-wait] [--port N] [--prefix DIR] [--allow-root] [--allow-unsupported] [--allow-downgrade]"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --allow-root) ALLOW_ROOT=1 ;;
    --allow-unsupported) ALLOW_UNSUPPORTED=1 ;;
    --allow-downgrade) ALLOW_DOWNGRADE=1 ;;
    --no-browser|--no-wait) SETUP_ARGS="$SETUP_ARGS $1" ;;
    --port) [ $# -ge 2 ] || { usage >&2; exit 2; }; shift; SETUP_ARGS="$SETUP_ARGS --port $1" ;;
    --prefix) [ $# -ge 2 ] || { usage >&2; exit 2; }; shift; PREFIX="$1" ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install.sh: unknown option '$1'" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

# One absolute folder from here on: the link in ~/.local/bin, the shortcuts and the server (which starts in the data folder) all name it
# from other places, where a relative path, or a ~ the shell did not expand, leads somewhere else or nowhere (F120).
case "$PREFIX" in
  "~") PREFIX="$HOME" ;;
  "~/"*) PREFIX="$HOME/${PREFIX#"~/"}" ;;
  /*) ;;
  *) PREFIX="$(pwd)/$PREFIX" ;;
esac
while [ "${#PREFIX}" -gt 1 ] && [ "${PREFIX%/}" != "$PREFIX" ]; do PREFIX="${PREFIX%/}"; done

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
unchanged() {   # [TEXT]: the closing line of a run that stopped. An older launcher is only replaced once the new one works, so say what is true.
  if [ -n "$EXISTING_UPGRADE" ]; then line "Your existing Ligandry ($EXISTING_UPGRADE) was left as it was."; else line "${1:-Nothing was installed.}"; fi
}
pretty() { case "$1" in "$HOME"|"$HOME"/*) printf '~%s' "${1#"$HOME"}" ;; *) printf '%s' "$1" ;; esac; }
numeric_release() {   # "v0.4.0rc1" -> "0.4.0": the leading numbers of a version, without a v or a suffix; nothing when there are none
  printf '%s' "$1" | sed -n 's/^[vV]\{0,1\}\([0-9][0-9]*\(\.[0-9][0-9]*\)*\).*$/\1/p'
}
version_newer() {   # A B: success when release A is above release B, number by number (0.3.10 is above 0.3.9); a suffix such as rc1 is ignored
  a="$(numeric_release "$1")"; b="$(numeric_release "$2")"
  [ -n "$a" ] && [ -n "$b" ] || return 1
  a="$a.0.0.0"; b="$b.0.0.0"
  i=1
  while [ "$i" -le 4 ]; do
    x="$(printf '%s' "$a" | cut -d. -f"$i")"; y="$(printf '%s' "$b" | cut -d. -f"$i")"
    [ "$x" -gt "$y" ] && return 0
    [ "$x" -lt "$y" ] && return 1
    i=$((i + 1))
  done
  return 1
}
human() {   # megabytes -> "444 GB", "3.1 GB" or "512 MB"
  if [ "$1" -ge 10240 ]; then printf '%s GB' "$(($1 / 1024))"
  elif [ "$1" -ge 1024 ]; then printf '%s.%s GB' "$(($1 * 10 / 1024 / 10))" "$(($1 * 10 / 1024 % 10))"
  else printf '%s MB' "$1"; fi
}
register_shortcuts() {
  # Keep this in the bootstrap so it also works when reopening an older installation of the same version.
  shortcut_python="$LAUNCHER/bin/python"
  if [ ! -x "$shortcut_python" ]; then
    shortcut_python="$(command -v python3 || true)"
  fi
  [ -n "$shortcut_python" ] || return 0
  "$shortcut_python" - "$PREFIX" "$SRC" <<'PY' || line "Could not register the shortcuts. Open Ligandry with $LAUNCHER/bin/ligandry open."
import base64
import os
import pwd
import shutil
import subprocess
import sys
import sysconfig
import tempfile
from pathlib import Path

home = Path.home()
prefix = Path(sys.argv[1]).absolute()
package = Path(sysconfig.get_path("purelib")) / "ligandry"
source = Path(sys.argv[2]) / "ligandry"
command = ["/usr/bin/env"]
if data := os.environ.get("LIGANDRY_DATA"):
    command.append(f"LIGANDRY_DATA={Path(data).expanduser().absolute()}")
command.extend([str(prefix / "envs/launcher/bin/ligandry"), "open", "--no-wait", "--prefix", str(prefix)])


def desktop_value(text):
    return text.replace("\\", "\\\\").replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t")


def desktop_arg(text):
    escaped = "".join("\\" + char if char in '\\\"$\x60' else char for char in text.replace("%", "%%"))
    return f'"{escaped}"'


def write_entry(path, contents, mode):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False) as file:
        pending = Path(file.name)
        try:
            file.write(contents)
            file.close()
            pending.chmod(mode)
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)


def windows_shortcut(distro):
    powershell = (shutil.which("powershell.exe")
                  or "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe")
    user = pwd.getpwuid(os.getuid()).pw_name
    arguments = subprocess.list2cmdline(["--distribution", distro, "--user", user, "--exec", *command])
    icon = next((p for p in (package / "shortcut.ico", source / "shortcut.ico") if p.is_file()), None)
    image = base64.b64encode(icon.read_bytes()).decode("ascii") if icon else ""
    arguments = arguments.replace("'", "''")
    script = f"""
$ErrorActionPreference = 'Stop'
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
if (!$desktop) {{ throw 'The Windows Desktop folder is unavailable.' }}
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut((Join-Path $desktop 'Ligandry.lnk'))
$link.TargetPath = Join-Path ([Environment]::SystemDirectory) 'wsl.exe'
$link.Arguments = '{arguments}'
$link.WorkingDirectory = $env:USERPROFILE
$link.Description = 'Open Ligandry in your browser'
$link.WindowStyle = 7
$image = '{image}'
if ($image) {{
    $directory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Ligandry'
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
    $icon = Join-Path $directory 'ligandry.ico'
    [IO.File]::WriteAllBytes($icon, [Convert]::FromBase64String($image))
    $link.IconLocation = "$icon,0"
}}
$link.Save()
"""
    encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    subprocess.run([powershell, "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
                    "-EncodedCommand", encoded], cwd=Path(powershell).parent, stdin=subprocess.DEVNULL,
                   capture_output=True, check=True, timeout=15)


icon = package / "web/favicon.svg"
entry = (
    "[Desktop Entry]\nType=Application\nName=Ligandry\n"
    "Comment=Open Ligandry in your browser\n"
    f"Exec={desktop_value(' '.join(map(desktop_arg, command)))}\n"
    f"Icon={desktop_value(str(icon)) if icon.is_file() else 'applications-science'}\n"
    "Terminal=false\nCategories=Science;Chemistry;Biology;Education;\nStartupNotify=false\n"
)
share = Path(os.environ.get("XDG_DATA_HOME") or home / ".local/share")
try:
    write_entry(share / "applications/ligandry.desktop", entry, 0o644)
except OSError:
    print("       Could not add Ligandry to the applications menu.")

try:
    if distro := os.environ.get("WSL_DISTRO_NAME"):
        windows_shortcut(distro)
    else:
        desktop = home / "Desktop"
        if xdg_user_dir := shutil.which("xdg-user-dir"):
            result = subprocess.run([xdg_user_dir, "DESKTOP"], capture_output=True, text=True, timeout=5)
            if result.returncode == 0 and result.stdout.rstrip("\n"):
                desktop = Path(result.stdout.rstrip("\n"))
        if desktop == home or not (desktop.is_dir() or os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
            sys.exit(0)
        link = desktop / "Ligandry.desktop"
        write_entry(link, entry, 0o755)
        if gio := shutil.which("gio"):
            subprocess.run([gio, "set", str(link), "metadata::trusted", "true"], capture_output=True, timeout=5)
    print("  [ok] Desktop shortcut Ligandry")
except (OSError, subprocess.SubprocessError):
    print("       Could not add Ligandry to the desktop. You can open it from the applications menu or terminal.")
PY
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
case " $DISTRO $LIKE " in *" ubuntu "*|*" debian "*) SUPPORTED=1 ;; *) SUPPORTED="" ;; esac
if [ -z "$SUPPORTED" ] && [ -z "$ALLOW_UNSUPPORTED" ]; then
  bad "This computer" "${PRETTY:-unknown system}, $ARCH"
  line "Ligandry supports Ubuntu 20.04, 22.04 and 24.04 for now (also Ubuntu on WSL2)."
  line "To try anyway: add --allow-unsupported (or set LIGANDRY_ALLOW_UNSUPPORTED=1)"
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
  case " $LIKE " in
    *" ubuntu "*) line "This is based on Ubuntu, so Ligandry will try. It has not been tested on $DISTRO." ;;
    *) line "This is based on Debian, so Ligandry will try. It has not been tested on $DISTRO." ;;
  esac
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

# ---- 2. Existing installation (S01): read it, change nothing unless upgrading an older launcher ------------------------------
LAUNCHER="$PREFIX/envs/launcher"
LAUNCHER_NEW="$PREFIX/envs/launcher.new"      # the new launcher is built here, checked, and only then swapped in (step 4)
if [ -f "$PREFIX/state.json" ]; then
  PARTS="$(grep -o '"name"' "$PREFIX/state.json" | wc -l | tr -d ' ')"
  ok "Existing install" "Found an existing Ligandry in $(pretty "$PREFIX"): $PARTS parts. We will only read it unless you ask for changes."
  if [ -x "$LAUNCHER/bin/ligandry" ]; then
    EXISTING_VER=""
    if [ -x "$LAUNCHER/bin/python" ]; then
      EXISTING_VER="$("$LAUNCHER/bin/python" -c 'import ligandry; print(ligandry.__version__)' 2>/dev/null || true)"
    fi
    KEEP_EXISTING=""
    if [ -z "$EXISTING_VER" ] || [ "$EXISTING_VER" = "$LIGANDRY_VERSION" ]; then
      KEEP_EXISTING=1
    elif version_newer "$EXISTING_VER" "$LIGANDRY_VERSION" && [ -z "$ALLOW_DOWNGRADE" ]; then
      KEEP_EXISTING=1       # an older installer never replaces a newer launcher: parts written by the newer code would be read by the older (F119)
      line "Ligandry $EXISTING_VER is newer than this installer ($LIGANDRY_VERSION), so it is kept. To go back to $LIGANDRY_VERSION anyway: add --allow-downgrade"
    fi
    if [ -n "$KEEP_EXISTING" ]; then
      register_shortcuts
      line "Opening it. To add or repair parts, use the Engines page in the browser."
      # shellcheck disable=SC2086
      LIGANDRY_HOME="$PREFIX" exec "$LAUNCHER/bin/ligandry" open $SETUP_ARGS
    fi
    EXISTING_UPGRADE="$EXISTING_VER"
    if version_newer "$EXISTING_VER" "$LIGANDRY_VERSION"; then
      line "Replacing launcher $EXISTING_VER with the older $LIGANDRY_VERSION; installed parts are untouched."
    else
      line "Updating launcher from $EXISTING_VER to $LIGANDRY_VERSION; installed parts are untouched."
    fi
  else
    line "Its launcher is missing, so only the launcher is added now; no installed part is changed."
  fi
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
GH_AUTH_TOKEN="${LIGANDRY_GITHUB_TOKEN:-${GITHUB_TOKEN:-${GH_TOKEN:-}}}"
PYFETCH="$PREFIX/tmp/fetch.py"
cat > "$PYFETCH" <<'EOF'
import os, sys, urllib.error, urllib.parse, urllib.request
url, dest = sys.argv[1], sys.argv[2]
headers = {"User-Agent": "Ligandry-Bootstrap"}
tok = os.environ.get("LIGANDRY_GH_AUTH_INTERNAL", "")
if tok and url.startswith(("https://github.com/", "https://api.github.com/", "https://raw.githubusercontent.com/")):
    headers["Authorization"] = "Bearer " + tok
class StripAuth(urllib.request.HTTPRedirectHandler):   # a release asset redirects to a CDN: the token stays with the host it was meant for
    def redirect_request(self, req, fp, code, msg, hdrs, newurl):
        new = super().redirect_request(req, fp, code, msg, hdrs, newurl)
        if new is not None:
            old, target = urllib.parse.urlsplit(req.full_url), urllib.parse.urlsplit(newurl)
            if old.netloc.lower() != target.netloc.lower() or (old.scheme == "https" and target.scheme != "https"):
                new.remove_header("Authorization")
        return new
try:
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.build_opener(StripAuth()).open(req, timeout=60) as r, open(dest, "wb") as f:
        f.write(r.read())
except urllib.error.HTTPError as e:
    print(e.code)          # the shell decides what the status means: a refusal ends the download, a busy answer is tried again
    sys.exit(22)
except Exception:
    sys.exit(7)
EOF

CURL_CA=""; WGET_CA=""
if [ -n "${SSL_CERT_FILE:-}" ] && [ -f "$SSL_CERT_FILE" ]; then   # a company certificate store (3.3: SSL_CERT_FILE honoured)
  CURL_CA="--cacert $SSL_CERT_FILE"; WGET_CA="--ca-certificate=$SSL_CERT_FILE"
fi
HTTP_CODE=""     # the status the last download was answered with; empty when no complete answer came
fetch_once() {   # URL DEST -> 0 ok, 22 the host answered and refused (no such file, no access: another try changes nothing), 7 no answer or a busy one
  GH_HDR=""
  case "$1" in
    https://github.com/*|https://api.github.com/*|https://raw.githubusercontent.com/*)
      [ -n "$GH_AUTH_TOKEN" ] && GH_HDR="Authorization: Bearer $GH_AUTH_TOKEN" ;;
  esac
  HTTP_CODE=""; rc=0
  case "$FETCHER" in
    curl)   # no -f: with it every status of 400 and above was exit 22, a 503 as 'no such file'; now curl says what the host said (F118)
      if [ -n "$GH_HDR" ]; then
        # shellcheck disable=SC2086
        HTTP_CODE="$(curl -sSL $CURL_CA -H "$GH_HDR" --connect-timeout 15 --max-time 900 -o "$2" -w '%{http_code}' "$1")" || rc=$?
      else
        # shellcheck disable=SC2086
        HTTP_CODE="$(curl -sSL $CURL_CA --connect-timeout 15 --max-time 900 -o "$2" -w '%{http_code}' "$1")" || rc=$?
      fi
      if [ "$rc" != 0 ] || [ "$HTTP_CODE" = 000 ]; then HTTP_CODE=""; fi ;;
    wget)   # wget hands a custom header on to whatever host a redirect leads to (a release asset goes to a CDN), so it never carries the token (F121)
      # shellcheck disable=SC2086
      wget -nv -S $WGET_CA -T 15 -O "$2" "$1" 2>"$2.hdr" || rc=$?
      HTTP_CODE="$(sed -n 's|^ *HTTP/[0-9.]* \([0-9][0-9][0-9]\).*|\1|p' "$2.hdr" | tail -n 1)"
      rm -f "$2.hdr" ;;
    *) HTTP_CODE="$(LIGANDRY_GH_AUTH_INTERNAL="$GH_AUTH_TOKEN" python3 "$PYFETCH" "$1" "$2")" || rc=$? ;;
  esac
  case "$FETCHER:$rc:$HTTP_CODE" in
    curl:0:2??|wget:0:*|python3:0:*) return 0 ;;
  esac
  rm -f "$2"
  case "$HTTP_CODE" in
    408|425|429|5??) return 7 ;;      # busy, rate limited, a hiccup: worth another try
    4??) return 22 ;;                 # the host answered and said no
  esac
  [ "$FETCHER:$rc" = "wget:8" ] && return 22      # an error answer wget would not put a status to
  return 7                            # no complete answer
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
    case "$1" in
      https://github.com/*|https://raw.githubusercontent.com/*)
        line "If this GitHub repository is private, download ligandry-installer.sh in your browser from Releases and run:"
        line "  sh ligandry-installer.sh"
        line "Or authenticate GitHub CLI first:  gh auth login" ;;
    esac
  elif [ -n "$HTTP_CODE" ]; then
    bad "Internet" "$LAST_HOST answered with an error (HTTP $HTTP_CODE) on all 3 tries: $1"
    line "That is usually a busy moment on their side. Wait a few minutes, then run the same command again."
  else
    bad "Internet" "could not reach $LAST_HOST (no answer after 3 tries)"
    line "Check the connection, or set a proxy:  export HTTPS_PROXY=http://host:port"
  fi
  unchanged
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
      unchanged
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
# The working launcher is never touched until the new one exists and starts: the new one is built beside it
# ($PREFIX/envs/launcher.new, relocatable so that its scripts survive the rename), checked, and only then swapped in.
# Any failure on the way removes launcher.new and leaves what was there as it was (F117).
export UV_CACHE_DIR="$PREFIX/cache/uv" UV_PYTHON_INSTALL_DIR="$PREFIX/python" UV_NO_PROGRESS=1
LOG="$PREFIX/logs/bootstrap.log"; : > "$LOG"
fail_with_log() {
  bad "Ligandry $LIGANDRY_VERSION" "$1"
  line "The last lines of $(pretty "$LOG"):"
  tail -n 20 "$LOG" | sed 's/^/         /'
  unchanged
  die 1
}
trap 'rm -rf "$LAUNCHER_NEW"' EXIT          # whatever ends the run, a half-made launcher does not stay
rm -rf "$LAUNCHER_NEW"
"$UV" venv --quiet --relocatable --python "$PYTHON_VERSION" "$LAUNCHER_NEW" >>"$LOG" 2>&1 || fail_with_log "could not create the launcher environment (Python $PYTHON_VERSION)"

if [ -n "${LIGANDRY_WHEEL:-}" ]; then
  WHEEL="$LIGANDRY_WHEEL"
  [ -f "$WHEEL" ] || { bad "Ligandry $LIGANDRY_VERSION" "LIGANDRY_WHEEL points to a file that does not exist: $WHEEL"; unchanged; die 2; }
elif [ -n "$EMBEDDED_WHEEL_SHA256" ]; then
  WHEEL="$PREFIX/tmp/$WHEEL_FILE"
  write_embedded_wheel "$LAUNCHER_NEW/bin/python" "$WHEEL" >>"$LOG" 2>&1 || fail_with_log "could not unpack the embedded Ligandry wheel"
  printf '%s  %s\n' "$EMBEDDED_WHEEL_SHA256" "$WHEEL_FILE" > "$WHEEL.sha256"
  checksum_ok "$WHEEL" "$WHEEL.sha256" || {
    rm -f "$WHEEL" "$WHEEL.sha256"
    bad "Ligandry $LIGANDRY_VERSION" "the embedded Ligandry archive did not match its SHA-256 checksum"
    line "Download ligandry-installer.sh again from GitHub Releases."; unchanged; die 1; }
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
        line "The file was deleted."
        unchanged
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
  WHEEL=""
  if [ -z "$WHEEL_URL_EXPLICIT" ]; then
    for cand in "$SRC/$WHEEL_FILE" "./$WHEEL_FILE" "$HOME/Downloads/$WHEEL_FILE"; do
      if [ -f "$cand" ]; then
        if [ -f "$cand.sha256" ]; then
          checksum_ok "$cand" "$cand.sha256" || continue
        fi
        cp "$cand" "$PREFIX/tmp/$WHEEL_FILE"
        WHEEL="$PREFIX/tmp/$WHEEL_FILE"
        ok "Local package" "using $(pretty "$cand")"
        break
      fi
    done
    if [ -z "$WHEEL" ] && [ -n "$WSL" ]; then
      for cand in /mnt/c/Users/*/Downloads/"$WHEEL_FILE"; do
        if [ -f "$cand" ]; then
          if [ -f "$cand.sha256" ]; then
            checksum_ok "$cand" "$cand.sha256" || continue
          fi
          cp "$cand" "$PREFIX/tmp/$WHEEL_FILE"
          WHEEL="$PREFIX/tmp/$WHEEL_FILE"
          ok "Local package" "using $cand"
          break
        fi
      done
    fi
  fi
  if [ -z "$WHEEL" ]; then
    WHEEL="$PREFIX/tmp/$WHEEL_FILE"
    if [ -z "$WHEEL_URL_EXPLICIT" ]; then
      if ! fetch "$WHEEL_URL" "$WHEEL"; then
        if command -v gh >/dev/null 2>&1 && gh release download "v$LIGANDRY_VERSION" -R "$LIGANDRY_REPO" -p "$WHEEL_FILE" -p "$WHEEL_FILE.sha256" -D "$PREFIX/tmp" --clobber >/dev/null 2>&1; then
          ok "Release asset" "downloaded via authenticated gh CLI"
        else
          download "$WHEEL_URL" "$WHEEL"
        fi
      fi
    else
      download "$WHEEL_URL" "$WHEEL"
    fi
    if [ ! -f "$WHEEL.sha256" ]; then
      download "$WHEEL_URL.sha256" "$WHEEL.sha256"
    fi
    checksum_ok "$WHEEL" "$WHEEL.sha256" || {
      rm -f "$WHEEL" "$WHEEL.sha256"
      bad "Ligandry $LIGANDRY_VERSION" "the downloaded Ligandry does not match its published checksum (from $LAST_HOST)"
      line "The file was deleted."; unchanged "Ligandry was not installed."; die 1; }
  fi
fi
"$UV" pip install --quiet --python "$LAUNCHER_NEW/bin/python" "ligandry[server] @ file://$WHEEL" >>"$LOG" 2>&1 || fail_with_log "could not install Ligandry into the launcher environment"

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
PYV="$("$LAUNCHER_NEW/bin/python" "$PYCHECK" 2>>"$LOG")"; rc=$?
set -e
case "$rc" in
  0) ;;
  3) bad "Ligandry $LIGANDRY_VERSION" "this Ligandry package has no web interface"
     line "$PYV"
     line "Use a release wheel (LIGANDRY_WHEEL_URL=...) or build the interface first (npm run build)."
     unchanged "Nothing was started."
     die 1 ;;
  *) fail_with_log "Ligandry cannot start in the launcher environment" ;;
esac

# The new launcher works: only now does the old one stop and give way. Both renames are in one folder, so each is atomic,
# and a rename that fails puts the old launcher back.
if [ -n "$EXISTING_UPGRADE" ]; then
  LIGANDRY_HOME="$PREFIX" "$LAUNCHER/bin/ligandry" stop >/dev/null 2>&1 || true
fi
rm -rf "$LAUNCHER.old"
if [ -e "$LAUNCHER" ] || [ -L "$LAUNCHER" ]; then
  mv "$LAUNCHER" "$LAUNCHER.old" || { bad "Ligandry $LIGANDRY_VERSION" "the old launcher could not be moved aside in $(pretty "$PREFIX")/envs"; unchanged; die 1; }
fi
if ! mv "$LAUNCHER_NEW" "$LAUNCHER"; then
  [ ! -e "$LAUNCHER.old" ] || mv "$LAUNCHER.old" "$LAUNCHER"
  bad "Ligandry $LIGANDRY_VERSION" "the new launcher could not be put in place in $(pretty "$PREFIX")/envs"
  unchanged
  die 1
fi
rm -rf "$LAUNCHER.old"
ok "Ligandry $LIGANDRY_VERSION" "ready (Python $PYV)"

# ---- 5. Link: ~/.local/bin/ligandry + desktop and applications menu shortcuts --------------------------------------------------
if mkdir -p "$HOME/.local/bin" 2>/dev/null && ln -sfn "$LAUNCHER/bin/ligandry" "$HOME/.local/bin/ligandry" 2>/dev/null; then
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) line "ligandry is at $HOME/.local/bin/ligandry; the next login will find it on PATH (until then: ~/.local/bin/ligandry)." ;;
  esac
else
  line "Could not link $HOME/.local/bin/ligandry; use $LAUNCHER/bin/ligandry"
fi
register_shortcuts
rm -rf "$PREFIX/tmp/wheel" "$PREFIX/tmp/$WHEEL_FILE" "$PREFIX/tmp/$WHEEL_FILE.sha256" "$PYCHECK" "$PYFETCH"

# ---- 6. Hand over --------------------------------------------------------------------------------------------------------------
HANDOFF_CMD="setup"
[ -n "$EXISTING_UPGRADE" ] && HANDOFF_CMD="open"
# shellcheck disable=SC2086
LIGANDRY_HOME="$PREFIX" LIGANDRY_BOOTSTRAP=1 exec "$LAUNCHER/bin/ligandry" "$HANDOFF_CMD" $SETUP_ARGS
