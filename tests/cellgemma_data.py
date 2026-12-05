"""Small synthetic stand-ins for the CellGemma model folder, shared by the CellGemma tests (no weights, no network)."""

import json
import random
from pathlib import Path
from typing import Dict, List, Optional, Sequence

from ligandry import cellgemma as cg

DATASET = "tahoe"
INPUT_DIM = 12
HIDDEN = (32, 32, 32)


def gene_names(n: int = 40) -> List[str]:
    return [f"g{i:02d}" for i in range(n)]                 # lower case on purpose: the loaders upper-case them


def make_model_dir(root: Path, datasets: Sequence[str] = (DATASET,), n_genes: int = 40, n_cells: int = 3, seed: int = 1,
                   with_weights: bool = True) -> Path:
    """`root/model` holding controls_sample.json and, per dataset, the decoder's config, weights and mean response, with the
    layout the Hub repository has. Returns the folder."""
    rng = random.Random(seed)
    model = Path(root) / "model"
    controls: Dict[str, dict] = {}
    for dataset in datasets:
        genes = gene_names(n_genes)
        cells = [{"expression": [0.0 if rng.random() < 0.2 else round(rng.uniform(0.1, 5.0), 3) for _ in genes]} for _ in range(n_cells)]
        controls[dataset] = {"genes": genes, "cells": cells}
        folder = model / "decoders" / dataset
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "mean_delta_global.json").write_text(json.dumps({g.upper(): round(rng.uniform(-0.1, 0.1), 4) for g in genes}), encoding="utf-8")
        (folder / "config.json").write_text(json.dumps({"input_dim": INPUT_DIM, "hidden_dims": list(HIDDEN)}), encoding="utf-8")
        if with_weights:
            cg.write_safetensors(folder / "model.safetensors", cg.synthetic_decoder_state(INPUT_DIM, HIDDEN))
    (model / "controls_sample.json").write_text(json.dumps(controls), encoding="utf-8")
    return model


def write_request(workdir: Path, model_dir: Path, ligands: Sequence[dict], **settings) -> Path:
    """A request.json as the adapter writes it."""
    request = {"schema": 1, "model_dir": str(model_dir), "dataset": DATASET, "concentration": 0.5, "concentration_unit": "uM",
               "cell_index": 0, "baseline_file": None, "readout": "response_strength", "up_genes": [], "down_genes": [],
               "temperature": 0.7, "max_new_tokens": 8192, "n_samples": 1, "seed": 7, "precision": "auto", "max_gpu_memory_gb": None,
               "device": 0, "save_expression": True, "ligands": list(ligands), **settings}
    Path(workdir).mkdir(parents=True, exist_ok=True)
    path = Path(workdir) / cg.REQUEST_FILE
    path.write_text(json.dumps(request), encoding="utf-8")
    return path


def small_table(sizes: Optional[Dict[str, int]] = None) -> dict:
    """A file table of the same shape as the pinned one, with tiny files, for the tests of the file check."""
    sizes = sizes or {}
    files = [{"path": p, "size": sizes.get(p, 10), "sha256": "0" * 64, "role": "model"} for p in ("config.json", "tokenizer.json")]
    files.append({"path": "controls_sample.json", "size": sizes.get("controls_sample.json", 20), "sha256": "1" * 64, "role": "controls"})
    for d in ("tahoe", "k562"):
        files.append({"path": f"decoders/{d}/model.safetensors", "size": 5, "sha256": "2" * 64, "role": "decoder", "dataset": d})
    return {"repo": cg.REPO, "revision": cg.REVISION, "files": files}
