"""Use the pinned DynamicBind HTS inference steps in an isolated batch directory."""
from __future__ import annotations

import argparse
import csv
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def run_step(script, arguments, working, environment, *, esm=False):
    if environment.get("LIGANDRY_HOSTED") == "1" and (esm or script.name == "screening.py"):
        # CUDA must name its own threads in /proc/self/task. A subprocess
        # inherits its parent's Landlock grants, which refer to the wrong PID.
        # Keep both GPU steps in this disposable, already confined process.
        import contextlib
        import gc
        import runpy
        import torch

        print("Starting", script.name, flush=True)
        if not torch.cuda.is_available():
            raise RuntimeError("DynamicBind could not initialise the workstation GPU")
        original = (sys.argv, sys.path, Path.cwd())
        try:
            sys.path = environment["PYTHONPATH"].split(os.pathsep) + sys.path
            sys.argv = [str(script), *map(str, arguments)]
            os.chdir(working)
            with torch.serialization.safe_globals([argparse.Namespace]) if esm else contextlib.nullcontext():
                runpy.run_path(str(script), run_name="__main__")
        finally:
            sys.argv, sys.path, previous = original
            os.chdir(previous)
            gc.collect()
            torch.cuda.empty_cache()
        return
    if esm:
        # The publisher checkpoint holds an argparse Namespace as well as tensors.
        # Add only that class to the allowlist for this checkpoint loader.
        code = (
            "import argparse, runpy, sys, torch\n"
            "torch.serialization.add_safe_globals([argparse.Namespace])\n"
            "sys.argv=sys.argv[1:]\n"
            "runpy.run_path(sys.argv[0], run_name='__main__')"
        )
        command = [sys.executable, "-c", code, str(script)]
    else:
        command = [sys.executable, str(script)]
    print("Starting", script.name, flush=True)
    subprocess.run(command + [str(v) for v in arguments], cwd=working, env=environment, check=True)


def embedding_directory(esm: Path, fasta: Path) -> Path:
    regression = esm.with_name(esm.stem + "-contact-regression.pt")
    fingerprint = hashlib.sha256(fasta.read_bytes())
    for model in (esm, regression):
        stamp = model.stat()
        fingerprint.update(f"{model.name}:{stamp.st_size}:{stamp.st_mtime_ns}".encode())
    # Do not write a user's embeddings into the shared, read-only runtime.
    # Hosted caches are within the account retention boundary.
    base = Path(os.environ["LIGANDRY_DATA"]) / "cache" if os.environ.get("LIGANDRY_HOSTED") == "1" else esm.parent.parent
    return base / "embedding-cache" / fingerprint.hexdigest()


def embeddings_for(source: Path, esm: Path, fasta: Path, work: Path, env: dict[str, str]) -> Path:
    cache = embedding_directory(esm, fasta)
    if cache.is_dir():
        print(f"Reuse local ESM embeddings {cache.name}", flush=True)
        return cache
    cache.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="pending-", dir=cache.parent) as tmp:
        output = Path(tmp) / "embeddings"
        run_step(source / "esm/scripts/extract.py",
                 [esm, fasta, output, "--repr_layers", 33, "--include", "per_tok",
                  "--truncation_seq_length", 10000], work, env, esm=True)
        if not any(output.glob("*.pt")):
            raise RuntimeError("ESM did not save the expected protein embeddings")
        try:
            output.rename(cache)
        except OSError:
            if not cache.is_dir():
                raise
    return cache


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--receptor", type=Path, required=True)
    parser.add_argument("--ligands", type=Path, required=True, help="CSV with one ligand SMILES column")
    parser.add_argument("--workdir", type=Path, required=True)
    parser.add_argument("--esm", type=Path, required=True)
    parser.add_argument("--header", required=True)
    parser.add_argument("--device", type=int, default=0)
    parser.add_argument("--seed", type=int, default=173)
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--samples", type=int, default=5)
    parser.add_argument("--poses", type=int, default=3)
    parser.add_argument("--rigid-protein", action="store_true")
    args = parser.parse_args()

    source = args.source.resolve(strict=True)
    receptor = args.receptor.resolve(strict=True)
    ligands = args.ligands.resolve(strict=True)
    esm_file = args.esm.resolve(strict=True)
    work = args.workdir.resolve()
    work.mkdir(parents=True, exist_ok=True)
    model = source / "workdir/big_score_model_sanyueqi_with_time"
    checkpoint = "pro_ema_inference_epoch138_model.pt"
    if not (model/checkpoint).is_file():
        raise FileNotFoundError(f"The version 2 DynamicBind checkpoint is missing: {model/checkpoint}")
    if not esm_file.with_name(esm_file.stem+"-contact-regression.pt").is_file():
        raise FileNotFoundError("The ESM-2 contact-regression checkpoint is missing")

    env = os.environ.copy()
    if env.get("LIGANDRY_HOSTED") != "1" or not env.get("CUDA_VISIBLE_DEVICES", "").startswith("GPU-"):
        env["CUDA_VISIBLE_DEVICES"] = str(args.device)
    import_paths = [str(source), str(source/"esm")]
    if env.get("PYTHONPATH"):
        import_paths.append(env["PYTHONPATH"])
    env["PYTHONPATH"] = os.pathsep.join(import_paths)
    env.setdefault("OMP_NUM_THREADS", "3")

    if receptor.suffix.lower() not in (".pdb", ".cif"):
        raise ValueError("DynamicBind requires a PDB or CIF receptor structure.")
    clean = work/"protein_only.pdb"
    run_step(source/"clean_pdb.py", [receptor, clean, "--no_fix"], work, env)
    if not clean.is_file() or not clean.stat().st_size:
        raise ValueError("DynamicBind could not read the receptor structure.")
    with ligands.open(newline="") as handle:
        values = [row["ligand"] for row in csv.DictReader(handle)]
    if not values or any(not value.strip() for value in values):
        raise ValueError("Supply a SMILES string for every ligand")
    forms = work/"protein_ligand.csv"
    with forms.open("w",newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["ligand","protein_path"])
        writer.writerows((value, clean) for value in values)

    fasta = work/"protein.fasta"
    out = work / "results" / args.header
    run_step(source/"datasets/esm_embedding_preparation.py",
             ["--protein_ligand_csv", forms, "--out_file", fasta], work, env)
    embeddings = embeddings_for(source, esm_file, fasta, work, env)
    command = [
        "--seed", args.seed, "--ckpt", checkpoint, "--model_dir", model,
        "--protein_ligand_csv", forms, "--esm_embeddings_path", embeddings,
        "--out_dir", out, "--inference_steps", args.steps, "--actual_steps", args.steps,
        "--samples_per_complex", args.samples, "--savings_per_complex", args.poses,
        "--batch_size", 1, "--no_final_step_noise",
    ]
    if not args.rigid_protein:
        command.append("--protein_dynamic")
    run_step(source/"screening.py", command, work, env)
    for name in ("affinity_prediction.csv", "complete_affinity_prediction.csv"):
        if not (out/name).is_file():
            raise FileNotFoundError(f"DynamicBind produced no {name}")

if __name__ == "__main__":
    main()
