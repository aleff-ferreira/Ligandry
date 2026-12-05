"""The CellGemma component manifest and the script that generates it from the pinned file table."""

import hashlib
import importlib.util
import json
import math
import re
import sys
from pathlib import Path

import pytest

from ligandry import cellgemma as cg
from ligandry.components import MANIFEST_DIR, Catalog, validate_component

if sys.version_info >= (3, 11):
    import tomllib
else:  # pragma: no cover      the package declares Python 3.10 and CI tests it: `tomli` is its dependency there (pyproject.toml), as in ligandry/components.py
    import tomli as tomllib

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "gen_cellgemma_manifest.py"
MANIFEST = MANIFEST_DIR / "cellgemma.toml"


@pytest.fixture(scope="module")
def generator():
    spec = importlib.util.spec_from_file_location("gen_cellgemma_manifest", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def raw():
    return tomllib.loads(MANIFEST.read_text(encoding="utf-8"))


def test_the_manifest_is_well_formed_and_asks_for_what_the_engine_needs():
    catalog = Catalog.load()
    comp = catalog.get("cellgemma")
    assert validate_component(comp, catalog.components) == []
    assert (comp.group, comp.requires, comp.verified, comp.gpu_min_cc, comp.vram_min_mb) == ("engine", ["core"], False, "7.5", 8000)
    assert comp.needs == ["gpu:nvidia"] and "gpu:nvidia" in comp.caveats and comp.os == ["linux"] and comp.arch == ["x86_64"]
    assert comp.hosts == ["pypi.org", "files.pythonhosted.org", "huggingface.co"] and comp.cuda_min == "12.8" and comp.relocatable
    assert comp.check[0] == "{env_dir}/bin/python" and "torch" in comp.check[-1] and "transformers" in comp.check[-1]
    assert "does not dock" in comp.why and comp.title == "CellGemma" and comp.version == f"e4b-{cg.REVISION[:7]}"
    assert [s["type"] for s in comp.install] == ["venv"] + ["download"] * 21 + ["run"]


def test_the_environment_pins_a_blackwell_ready_torch_and_a_transformers_that_knows_gemma4(raw):
    venv = raw["install"][0]
    pins = dict(p.split("==") for p in venv["packages"])
    assert venv["python"] == "3.12" and all("==" in p for p in venv["packages"])
    assert set(pins) == {"torch", "transformers", "accelerate", "safetensors", "huggingface_hub", "numpy", "bitsandbytes"}
    version = lambda v: tuple(int(n) for n in v.split("."))             # noqa: E731
    assert version(pins["torch"]) >= (2, 7), "Blackwell (sm_120) needs PyTorch 2.7 with CUDA 12.8"
    assert version(pins["transformers"]) >= (5, 5), "5.5.0 is the first stable release with the gemma4 model"
    assert venv["download_mb"] > 3000 and venv["est_seconds"][0] < venv["est_seconds"][1]


def test_every_download_is_pinned_to_the_commit_and_matches_the_table(raw):
    table = cg.load_table()
    by_path = {f["path"]: f for f in table["files"]}
    downloads = [s for s in raw["install"] if s["type"] == "download"]
    seen = set()
    for step in downloads:
        match = re.fullmatch(rf"https://huggingface\.co/google/cellgemma-e4b/resolve/{cg.REVISION}/(.+)", step["url"])
        assert match, step["url"]
        path = match.group(1)
        assert step["sha256"] == by_path[path]["sha256"] and step["size"] == by_path[path]["size"] and re.fullmatch(r"[0-9a-f]{64}", step["sha256"])
        assert step["name"] == path.rsplit("/", 1)[-1] and step["title"] and step["why"] and step["est_seconds"][0] <= step["est_seconds"][1]
        expected_dest = "{component_dir}/model" + ("/decoders/" + by_path[path]["dataset"] if by_path[path]["role"] == "decoder" else "")
        assert step["dest"] == expected_dest
        seen.add((step["dest"], step["name"]))
    assert len(seen) == len(downloads)                                   # no file is placed twice
    assert {p for p, f in by_path.items() if f["role"] == "decoder" and f["dataset"] in cg.SMALL_MOLECULE_DATASETS} <= {
        s["url"].split(cg.REVISION + "/")[1] for s in downloads}
    assert not any("kg_sentences" in s["url"] or "README" in s["url"] for s in downloads)


def test_the_sizes_add_up_and_the_closing_step_verifies_the_files(raw):
    payload = sum(s["size"] for s in raw["install"] if s["type"] == "download")
    assert payload == sum(f.size for f in cg.expected_files()) == 15_569_445_125
    assert raw["download_mb"] == math.ceil(payload / 1e6) + raw["install"][0]["download_mb"]
    assert raw["disk_mb"] >= raw["download_mb"] and raw["size_mb"] == raw["disk_mb"]
    closing = raw["install"][-1]
    assert closing["type"] == "run" and closing["cmd"] == ["{python}", "-m", "ligandry.cellgemma", "verify", "{component_dir}/model"]


def test_the_committed_manifest_is_what_the_script_generates_from_the_table(generator):
    assert MANIFEST.read_text(encoding="utf-8") == generator.render(cg.load_table(), list(cg.SMALL_MOLECULE_DATASETS))
    assert generator.main(["--check"]) == 0


def test_asking_for_every_dataset_adds_the_other_decoders_and_the_gene_sentences(generator, raw):
    text = generator.render(cg.load_table(), list(cg.DATASETS))
    wide = tomllib.loads(text)
    downloads = [s for s in wide["install"] if s["type"] == "download"]
    assert len(downloads) == 49 and any("kg_sentences.json" in s["url"] for s in downloads)
    assert all(len(s["sha256"]) == 64 for s in downloads) and wide["download_mb"] > raw["download_mb"]


def _listing(revision, files):
    siblings = []
    for path, data, lfs in files:
        entry = {"rfilename": path, "size": len(data), "blobId": hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()}
        if lfs:
            entry["lfs"] = {"sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
        siblings.append(entry)
    return {"sha": revision, "siblings": siblings}


def test_pinning_builds_the_table_from_the_hubs_listing_and_the_small_files_it_hashes_itself(generator, tmp_path):
    revision = "a" * 40
    small = b'{"input_dim": 12}'
    files = [("config.json", small, False), ("decoders/tahoe/model.safetensors", b"w" * 12, True), ("README.md", b"# card", False),
             ("controls_sample.json", b"c" * 5000, True)]
    api = tmp_path / "api.json"
    api.write_text(json.dumps(_listing(revision, files)))
    cache = tmp_path / "cache"
    (cache).mkdir()
    (cache / "config.json").write_bytes(small)                                          # already downloaded: nothing is fetched
    table = generator.pin(revision, api, cache)
    assert table["revision"] == revision and table["repo"] == cg.REPO
    by_path = {f["path"]: f for f in table["files"]}
    assert set(by_path) == {"config.json", "decoders/tahoe/model.safetensors", "controls_sample.json"}            # README.md is not needed
    assert by_path["config.json"] == {"path": "config.json", "size": len(small), "sha256": hashlib.sha256(small).hexdigest(), "role": "model"}
    assert by_path["decoders/tahoe/model.safetensors"]["role"] == "decoder" and by_path["decoders/tahoe/model.safetensors"]["dataset"] == "tahoe"
    assert by_path["controls_sample.json"]["sha256"] == hashlib.sha256(b"c" * 5000).hexdigest()                   # from the Hub's own LFS hash
    cache.joinpath("config.json").write_bytes(b'{"input_dim": 13}')                                                  # same size, other content: the blob id disagrees
    with pytest.raises(SystemExit, match="does not match"):
        generator.pin(revision, api, cache)
    api.write_text(json.dumps(_listing("b" * 40, files)))
    with pytest.raises(SystemExit, match="not for"):
        generator.pin(revision, api, cache)
    big = _listing(revision, [("config.json", b"x" * 2_000_000, False)])
    api.write_text(json.dumps(big))
    with pytest.raises(SystemExit, match="refusing to download"):
        generator.pin(revision, api, cache)
