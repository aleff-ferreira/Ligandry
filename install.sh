#!/usr/bin/env sh
# ScreenForge bootstrap: works on a machine with no usable Python, no root, no python3-venv.
# Usage: ./install.sh [screenforge install args]   e.g. ./install.sh --profile docking
#        ./install.sh            (interactive component picker)
set -eu

PREFIX="${SCREENFORGE_HOME:-$HOME/.screenforge}"
SRC="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$PREFIX/bin"

UV="$(command -v uv || true)"
if [ -z "$UV" ] && [ -x "$PREFIX/bin/uv" ]; then UV="$PREFIX/bin/uv"; fi
if [ -z "$UV" ]; then
  echo "Fetching uv (standalone Python/package manager) into $PREFIX/bin ..."
  if command -v curl >/dev/null 2>&1; then
    curl -LsSf https://astral.sh/uv/install.sh | UV_INSTALL_DIR="$PREFIX/bin" UV_NO_MODIFY_PATH=1 sh
  else
    wget -qO- https://astral.sh/uv/install.sh | UV_INSTALL_DIR="$PREFIX/bin" UV_NO_MODIFY_PATH=1 sh
  fi
  UV="$PREFIX/bin/uv"
fi

LAUNCHER="$PREFIX/envs/launcher"
"$UV" venv --allow-existing --python 3.12 "$LAUNCHER" >/dev/null
"$UV" pip install --quiet --python "$LAUNCHER/bin/python" "$SRC"
ln -sf "$LAUNCHER/bin/screenforge" "$PREFIX/bin/screenforge"

echo "Launcher ready: $PREFIX/bin/screenforge  (add $PREFIX/bin to PATH)"
exec "$PREFIX/bin/screenforge" --prefix "$PREFIX" install "$@"
