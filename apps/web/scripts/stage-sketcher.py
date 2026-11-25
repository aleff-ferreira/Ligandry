"""Stage the pinned standalone editor for local use. A built Ligandry wheel needs no network."""
import hashlib
import json
import os
import shutil
import tempfile
import urllib.request
import zipfile
from pathlib import Path

WEB = Path(__file__).resolve().parents[1]
release = json.loads((WEB / "sketcher-release.json").read_text())
version = release["version"]
filename = f"ketcher-standalone-{version}.zip"
cache = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "ligandry-sketcher"
archive = Path(os.environ.get("LIGANDRY_KETCHER_ARCHIVE", cache / filename))


def verify(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != release["sha256"]:
        raise SystemExit(f"Ketcher archive failed its SHA-256 check: {path}")


if not archive.is_file():
    if "LIGANDRY_KETCHER_ARCHIVE" in os.environ:
        raise SystemExit(f"Local Ketcher archive is missing: {archive}")
    cache.mkdir(parents=True, exist_ok=True)
    url = f"https://github.com/epam/ketcher/releases/download/v{version}/{filename}"
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        downloaded = Path(tmp) / filename
        with urllib.request.urlopen(url, timeout=90) as response, downloaded.open("wb") as output:
            shutil.copyfileobj(response, output)
        verify(downloaded)
        downloaded.replace(archive)
else:
    verify(archive)

target = WEB / "public" / "vendor" / "ketcher" / version
target.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(archive) as bundle:
    for item in bundle.infolist():
        name = item.filename
        path = Path(name)
        # The distribution also includes three separate demo applications.
        runtime = name in {"index.html", "favicon.ico", "manifest.json", "logo.svg"} or (
            len(path.parts) == 1 and name.endswith(".png")
        ) or (name.startswith("static/") and not path.name.startswith(("closable.", "popup.", "duo.")))
        if runtime and not item.is_dir() and not path.is_absolute() and ".." not in path.parts:
            bundle.extract(item, target)

# Indigo compiles its embedded WASM locally. Embedded artwork and styles are
# shipped with the editor. All external network destinations remain excluded.
index = target / "index.html"
policy = ("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; "
          "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; "
          "worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'")
index.write_text(index.read_text().replace("<head>", f'<head><meta http-equiv="Content-Security-Policy" content="{policy}">')
                 .replace("</head>", '<link rel="stylesheet" href="/sketch-surface.css"></head>'))
for name in ("LICENSE", "NOTICE"):
    shutil.copyfile(WEB / "scripts" / f"KETCHER-{name}.txt", target / f"{name}.txt")
print(f"Local structure editor ready: Ketcher {version}")
