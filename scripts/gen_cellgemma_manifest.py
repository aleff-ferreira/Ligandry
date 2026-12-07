#!/usr/bin/env python3
"""Generate the CellGemma component manifest from the pinned file table of the model repository.

    python scripts/gen_cellgemma_manifest.py            write ligandry/components/cellgemma.toml
    python scripts/gen_cellgemma_manifest.py --check    fail when the committed manifest is not what the table generates
    python scripts/gen_cellgemma_manifest.py --datasets all
                                                        also download the decoders of the genetic, cytokine and clinical datasets
                                                        (Ligandry only builds prompts for small molecules today)
    python scripts/gen_cellgemma_manifest.py --pin REVISION [--api-json FILE] [--cache DIR]
                                                        rebuild ligandry/reference/cellgemma_files.json for another commit of
                                                        google/cellgemma-e4b, then write the manifest

The table (`ligandry/reference/cellgemma_files.json`) holds, for every file of one immutable commit, the path, the size and the
SHA-256. Large files carry the SHA-256 the Hub publishes for its LFS objects; the small ones are downloaded once here and hashed,
and the Hub's git blob id is compared with what was received. Nothing else is downloaded: never the weights, never the
tokenizer, the example cells or the knowledge-graph sentences (their hashes come from the Hub's own listing).

The manifest is a build product: edit this script (the wording, the package pins, the estimates) and run it again.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from ligandry import cellgemma                                # noqa: E402  (stdlib only at import time)

TABLE = ROOT / "ligandry" / "reference" / "cellgemma_files.json"
MANIFEST = ROOT / "ligandry" / "components" / "cellgemma.toml"
HUB = "https://huggingface.co"
LARGE_FILES = {"controls_sample.json", "kg_sentences.json", "tokenizer.json"}          # never downloaded here (LFS: the Hub lists their SHA-256)
NOT_NEEDED = {"README.md", ".gitattributes"}

# ---- the environment -----------------------------------------------------------------------------------------------
# Pins were read from PyPI on 2026-12-05. torch 2.10.0 is the newest release whose default Linux wheel is a CUDA 12.8 build (it
# carries kernels for Blackwell, sm_120, and runs on a 570-series driver); 2.11 and later ship CUDA 13 wheels that need 580 or
# newer. transformers 5.5.0 is the first stable release that registers gemma4 (src/transformers/models/gemma4 exists from
# v5.5.0 and not in v5.4.0); the checkpoint was saved with 5.18.0.dev0, and 5.26.0 was the newest stable release when pinned.
# None of this was run: the component is marked `verified = false`.
PYTHON = "3.12"
PACKAGES = ["torch==2.10.0", "transformers==5.26.0", "accelerate==1.16.0", "safetensors==0.8.0", "huggingface_hub==2.6.0",
            "numpy==2.5.5", "bitsandbytes==0.50.2"]
ENV_DOWNLOAD_MB = 4300           # PyPI wheel sizes of torch 2.10.0, its CUDA 12.8 libraries, triton, bitsandbytes and the rest: 4,213 MB
ENV_DISK_MB = 8000               # the same wheels unpacked, with margin
GPU_MIN_CC = "7.5"
VRAM_MIN_MB = 8000
CUDA_MIN = "12.8"
HOSTS = ["pypi.org", "files.pythonhosted.org", "huggingface.co"]

MODEL_TITLES = {
    "model-00001-of-00003.safetensors": ("Download the model weights (1 of 3)", "The first third of the language model that writes the predicted gene list."),
    "model-00002-of-00003.safetensors": ("Download the model weights (2 of 3)", "The second third: mostly the per-layer embedding tables, which only need a lookup."),
    "model-00003-of-00003.safetensors": ("Download the model weights (3 of 3)", "The last third of the language model."),
    "model.safetensors.index.json": ("Download the weight index", "Says which weight file holds which part of the model."),
    "config.json": ("Download the model settings", "The layer sizes and options the model was built with."),
    "generation_config.json": ("Download the generation defaults", "The sampling defaults the model card relies on."),
    "tokenizer.json": ("Download the gene vocabulary", "Turns gene symbols into the tokens the model reads; about 20,000 human gene symbols are single tokens."),
    "tokenizer_config.json": ("Download the tokenizer settings", "The special tokens and the chat markers the prompt uses."),
    "controls_sample.json": ("Download the example control cells", "Baseline expression of untreated cells for each dataset: the starting point of every prediction."),
    "kg_sentences.json": ("Download the gene descriptions", "One sentence per gene, used to describe a gene knockdown or a cytokine in a prompt."),
}
MODEL_ORDER = ["config.json", "generation_config.json", "tokenizer_config.json", "model.safetensors.index.json", "tokenizer.json",
               "controls_sample.json", "kg_sentences.json", "model-00001-of-00003.safetensors", "model-00002-of-00003.safetensors",
               "model-00003-of-00003.safetensors"]
DATASET_TITLES = {"tahoe": "Tahoe-100M", "l1000": "LINCS L1000", "emeraldbay": "EmeraldBay", "sciplex": "SciPlex 3"}
DECODER_PARTS = {"config.json": ("settings", "The layer sizes of the decoder."),
                 "model.safetensors": ("weights", "The small network that turns the ranked gene list into expression values."),
                 "mean_delta_global.json": ("mean shift", "The average response of the dataset, which the model predicts the residual from.")}


# ---- the table -----------------------------------------------------------------------------------------------------
def _get(url: str, timeout: float = 120.0) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "ligandry-manifest-generator"})
    with urllib.request.urlopen(request, timeout=timeout) as response:            # noqa: S310  a fixed https URL of the Hub
        return response.read()


def _git_blob(data: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()               # noqa: S324  the Hub's blob ids are SHA-1


def _role(path: str) -> Dict[str, Any]:
    if path.startswith("decoders/"):
        _, dataset, _name = path.split("/", 2)
        return {"role": "decoder", "dataset": dataset}
    if path == "controls_sample.json":
        return {"role": "controls"}
    if path == "kg_sentences.json":
        return {"role": "kg"}
    return {"role": "model"}


def pin(revision: str, api_json: Optional[Path], cache: Optional[Path]) -> Dict[str, Any]:
    """The table of one commit: sizes and SHA-256 from the Hub's listing, plus the hashes of the files small enough to fetch here."""
    listing = json.loads(api_json.read_text(encoding="utf-8")) if api_json else json.loads(_get(f"{HUB}/api/models/{cellgemma.REPO}?blobs=true&revision={revision}"))
    if listing.get("sha") != revision:
        raise SystemExit(f"the Hub answered for {listing.get('sha')}, not for {revision}: pass the full commit id")
    files: List[Dict[str, Any]] = []
    for sibling in sorted(listing["siblings"], key=lambda s: s["rfilename"]):
        path, size, lfs = sibling["rfilename"], int(sibling["size"]), sibling.get("lfs")
        if path in NOT_NEEDED:
            continue
        if lfs:
            sha256 = lfs["sha256"]
        elif path in LARGE_FILES or size > 1_000_000:
            raise SystemExit(f"{path} is {size:,} bytes and has no LFS hash: refusing to download it")
        else:
            cached = (cache / path) if cache else None
            if cached is not None and cached.is_file() and cached.stat().st_size == size:
                data = cached.read_bytes()
            else:
                data = _get(f"{HUB}/{cellgemma.REPO}/resolve/{revision}/{path}")
                if cached is not None:
                    cached.parent.mkdir(parents=True, exist_ok=True)
                    cached.write_bytes(data)
            if len(data) != size or _git_blob(data) != sibling["blobId"]:
                raise SystemExit(f"{path} does not match the Hub's listing (size or git blob id)")
            sha256 = hashlib.sha256(data).hexdigest()
        files.append({"path": path, "size": size, "sha256": sha256, **_role(path)})
    return {"repo": cellgemma.REPO, "revision": revision, "licence": "apache-2.0", "model_card": cellgemma.MODEL_CARD_URL,
            "note": "Sizes and SHA-256 of every file of this commit that Ligandry may download. Built by scripts/gen_cellgemma_manifest.py --pin.",
            "files": files}


# ---- the manifest ---------------------------------------------------------------------------------------------------
def q(value: Any) -> str:
    """A TOML basic string (JSON escapes are valid TOML escapes)."""
    return json.dumps(value, ensure_ascii=False)


def _est(size: int, floor: int = 5) -> str:
    low = max(floor, math.ceil(size / 200e6))                # a fast line, 200 MB/s
    high = max(120, math.ceil(size / 2e6))                   # a slow one, 2 MB/s
    return f"[{low}, {high}]"


def _download(path: str, entry: Dict[str, Any], revision: str, repo: str, title: str, why: str, dest: str) -> List[str]:
    return ["[[install]]", 'type = "download"', f"title = {q(title)}", f"why = {q(why)}",
            f"url = {q(f'{HUB}/{repo}/resolve/{revision}/{path}')}", f"name = {q(path.rsplit('/', 1)[-1])}", f"size = {entry['size']}",
            f"sha256 = {q(entry['sha256'])}", f"dest = {q(dest)}", f"est_seconds = {_est(entry['size'])}", ""]


def render(table: Dict[str, Any], datasets: List[str]) -> str:
    revision, repo = table["revision"], table["repo"]
    wanted = cellgemma.expected_files(datasets, table)
    by_path = {f.path: f for f in wanted}
    model_bytes = sum(f.size for f in wanted)
    download_mb = math.ceil(model_bytes / 1e6) + ENV_DOWNLOAD_MB
    disk_mb = math.ceil(model_bytes / 1e6) + ENV_DISK_MB
    short = revision[:7]
    out = [
        "# Generated by scripts/gen_cellgemma_manifest.py from ligandry/reference/cellgemma_files.json. Do not edit by hand.",
        'id = "cellgemma"', 'name = "CellGemma"', 'title = "CellGemma"', 'group = "engine"',
        "description = " + q("Predicts how the gene expression of a human cell responds to a small molecule (Google DeepMind CellGemma, Gemma 4 E4B). "
                             "Setup includes the model weights, the expression decoders and the example control cells."),
        "why = " + q("Predicts the transcriptional response of cells to a molecule. It does not dock and it does not use the protein."),
        f'version = "e4b-{short}"', "verified = false",
        f"size_mb = {disk_mb}",
        f"download_mb = {download_mb}    # Model payload {model_bytes:,} bytes at commit {short}; the Python packages are about {ENV_DOWNLOAD_MB:,} MB.",
        f"disk_mb = {disk_mb}        # The same files and the unpacked packages.",
        f'gpu_min_cc = "{GPU_MIN_CC}"     # [I] Turing is the oldest generation expected to run it; never tried on any card.',
        f"vram_min_mb = {VRAM_MIN_MB}     # [I] advisory: 8 GB runs the 4-bit path, 18 GB or more the full bf16 model (docs/design/notes/cellgemma.md).",
        f'cuda_min = "{CUDA_MIN}"          # the default PyPI torch wheel of 2.10.0 is a CUDA 12.8 build',
        "relocatable = true",
        f"hosts = {json.dumps(HOSTS)}",
        'check = ["{env_dir}/bin/python", "-c", "import importlib.metadata as m, torch, transformers; print(\'CellGemma runtime: torch\', m.version(\'torch\'), \'transformers\', m.version(\'transformers\'))"]',
        'requires = ["core"]',
        "[platform]", 'os = ["linux"]', 'arch = ["x86_64"]', 'needs = ["gpu:nvidia"]',
        "[caveats]",
        '"gpu:nvidia" = "CellGemma needs a CUDA GPU: on a processor alone one molecule would take hours. Install here for orchestration and run it on a GPU computer."',
        "", "[[install]]", 'type = "venv"', 'title = "Install PyTorch and the CellGemma runtime"',
        'why = "Installs the Python packages that run the model: PyTorch with its CUDA libraries, transformers, accelerate and bitsandbytes."',
        f'python = "{PYTHON}"', f"packages = {json.dumps(PACKAGES)}", f"download_mb = {ENV_DOWNLOAD_MB}", "est_seconds = [300, 7200]", ""]
    for path in MODEL_ORDER:
        if path in by_path:
            title, why = MODEL_TITLES[path]
            out += _download(path, {"size": by_path[path].size, "sha256": by_path[path].sha256}, revision, repo, title, why, "{component_dir}/model")
    unplaced = [p for p, f in by_path.items() if f.role != "decoder" and p not in MODEL_ORDER]
    if unplaced:
        raise SystemExit(f"no title for {', '.join(unplaced)}: add it to MODEL_ORDER and MODEL_TITLES")
    for path in sorted(by_path):
        f = by_path[path]
        if f.role != "decoder":
            continue
        part, why = DECODER_PARTS[path.rsplit("/", 1)[-1]]
        dataset = f.dataset or ""
        label = DATASET_TITLES.get(dataset) or cellgemma.DATASETS[dataset].label
        out += _download(path, {"size": f.size, "sha256": f.sha256}, revision, repo, f"Download the {label} decoder ({part})", why,
                         "{component_dir}/model/decoders/" + dataset)
    out += ["[[install]]", 'type = "run"', 'title = "Check the downloaded files"',
            'why = "Confirms that every model file is present with the exact size it was published with."',
            'cmd = ["{python}", "-m", "ligandry.cellgemma", "verify", "{component_dir}/model"]', "est_seconds = [1, 30]", ""]
    return "\n".join(out)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="exit 1 when the committed manifest differs from the generated one")
    parser.add_argument("--datasets", default="small-molecule", help="small-molecule (default), all, or a comma list of dataset ids")
    parser.add_argument("--pin", metavar="REVISION", help="rebuild the file table for this full commit id first")
    parser.add_argument("--api-json", type=Path, help="with --pin: a saved answer of /api/models/<repo>?blobs=true")
    parser.add_argument("--cache", type=Path, help="with --pin: a folder that holds (or receives) the small files")
    args = parser.parse_args(argv)
    if args.pin:
        TABLE.write_text(json.dumps(pin(args.pin, args.api_json, args.cache), indent=1, sort_keys=False) + "\n", encoding="utf-8")
        print(f"wrote {TABLE.relative_to(ROOT)}")
    table = json.loads(TABLE.read_text(encoding="utf-8"))
    if args.datasets == "small-molecule":
        datasets = list(cellgemma.SMALL_MOLECULE_DATASETS)
    elif args.datasets == "all":
        datasets = list(cellgemma.DATASETS)
    else:
        datasets = [d.strip() for d in args.datasets.split(",") if d.strip()]
        unknown = [d for d in datasets if d not in cellgemma.DATASETS]
        if unknown:
            raise SystemExit(f"unknown datasets: {', '.join(unknown)}")
    text = render(table, datasets)
    if args.check:
        current = MANIFEST.read_text(encoding="utf-8") if MANIFEST.is_file() else ""
        if current != text:
            print(f"{MANIFEST.relative_to(ROOT)} is not what the table generates: run scripts/gen_cellgemma_manifest.py", file=sys.stderr)
            return 1
        print("the manifest matches the table")
        return 0
    MANIFEST.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {MANIFEST.relative_to(ROOT)} ({len(datasets)} datasets, {len(text.splitlines())} lines)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
