"""DynamicBind adapter, batch-oriented.

DynamicBind's `--hts` mode screens a whole CSV in one process, loading the ESM model once rather than
spawning one process per ligand.

Output semantics: `affinity` is a predicted pKd (higher = stronger binder) and `lddt` is a pose
confidence (higher = better). `affinity_prediction.csv` holds the official per-ligand affinity
(lddt-weighted mean over poses, capped at 15); `complete_affinity_prediction.csv` has one row per pose.

In `--hts` mode there is no relaxation step, so `no_relax` and `num_workers` do nothing (engine-params 3.5):
the schema hides them (managed, ignored) and the command no longer carries them, so the Record shows only values
that act. Never run on a Ligandry host: the card tags every claim unverified and shows no time; on a Blackwell GPU
the engine is blocked until verified (DB-BLACKWELL, owner decision OD5).
"""

from __future__ import annotations

import csv
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from .annotations import annotate
from .base import BatchEngine, BatchSpec, EngineStatus, JobSpec, Ligand, Result, register
from .evidence import ENGINE_DOCS, UNVERIFIED

_IDX = re.compile(r"idx_(\d+)")
SCRIPT = "run_single_protein_inference.py"


def _safe_header(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", text) or "run"


class DynamicBind(BatchEngine):
    id = "dynamicbind"
    name = "DynamicBind"
    short = "db"
    component = "dynamicbind"
    capabilities = frozenset({"flexible_protein", "returns_pose", "needs_smiles", "batch", "predicts_pkd"})
    uses_cuda = True
    device_param, device_index_base, device_kind = "device", 0, "index"
    HONOURS = {"free_bonds": "not_applicable", "opened_ring": "not_applicable", "frozen_bonds": "not_applicable",
               "rigid_body": "not_applicable", "protein": "not_applicable"}
    # ---- card facts (API_CONTRACT 4.16); every one of them unverified on a Ligandry computer ----
    runtime_model = "batch"
    needs_box = "none"                            # blind: the whole protein is searched
    protein_treatment = "moves"
    molecule_treatment = "generated"
    pose_format, pose_collected, pose_frame = "none", False, "prediction"    # DB-POSES-LOST

    def detect(self, prefix: Path) -> EngineStatus:
        script = prefix / "components" / self.component / "DynamicBind" / SCRIPT
        weights = script.parent / "workdir"
        if not script.exists():
            return EngineStatus(False, message="component not installed")
        msg = "" if weights.exists() else "model checkpoints (workdir/) missing"
        return EngineStatus(weights.exists(), executable=script, message=msg)

    def scores(self) -> List[Dict[str, Any]]:
        return [{"key": "score", "unit": "pK", "direction": "higher_better", "primary": True, "typical": None,
                 "uncertainty_note": "a pKd-like value, the opposite direction of docking energies (not verified on a Ligandry computer)"},
                {"key": "lddt", "unit": "", "direction": "higher_better", "primary": False, "typical": {"low": 0.0, "high": 1.0},
                 "uncertainty_note": "about 0.5 is usable and 0.7 high: a rule of thumb, not measured here"}]

    def constraints(self) -> List[Dict[str, Any]]:
        return [{"id": "box", "max": None, "source": "engine_docs", "evidence": ENGINE_DOCS,
                 "basis": "blind docking: the whole protein is searched and the box is not used (engine-params 3.5)"},
                {"id": "poses", "collected": False, "source": "adapter", "evidence": UNVERIFIED,
                 "basis": "the adapter returns scores but no pose files yet (DB-POSES-LOST)"}]

    def schema(self) -> Dict[str, Any]:
        return annotate(self.id, {"type": "object", "properties": {
            "savings_per_complex": {"type": "integer", "default": 3, "title": "Poses saved per complex"},
            "samples_per_complex": {"type": "integer", "default": 10},
            "inference_steps": {"type": "integer", "default": 20},
            "device": {"type": "integer", "default": 0, "title": "GPU index (0-based)"},
            "num_workers": {"type": "integer", "default": 4, "title": "Relaxation workers"},
            "no_relax": {"type": "boolean", "default": False},
            "rigid_protein": {"type": "boolean", "default": False},
            "seed": {"type": "integer", "default": 42},
            "python": {"type": "string", "title": "Inference env python (auto-detected)"},
            "relax_python": {"type": "string", "title": "Relax env python (auto-detected)"},
        }})

    # ---- batch API -----------------------------------------------------------------------------
    def prepare_batch(self, batch: BatchSpec) -> None:
        batch.workdir.mkdir(parents=True, exist_ok=True)
        missing = [l.name for l in batch.ligands if not l.smiles]
        if missing:
            raise ValueError(f"dynamicbind requires SMILES for every ligand; missing for: {missing[:5]}")
        with open(batch.workdir / "ligands.csv", "w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["ligand"])
            for lig in batch.ligands:
                w.writerow([lig.smiles])             # row order defines the idx_N in result names

    def _header(self, batch: BatchSpec) -> str:
        return _safe_header(batch.params.get("header", "ligandry"))

    def working_directory(self, job, executable: Path) -> Optional[Path]:
        return executable.parent                      # script uses cwd-relative data/ and workdir/

    def probe_command(self, executable: Path) -> List[str]:
        # `executable` is a script; what has to start is the inference env's interpreter.
        return [str(executable.parents[3] / "envs" / "dynamicbind" / "bin" / "python"), "--version"]

    def build_batch_command(self, batch: BatchSpec, executable: Path) -> List[str]:
        p = batch.params
        prefix = executable.parents[3]
        python = p.get("python") or str(prefix / "envs" / "dynamicbind" / "bin" / "python")
        relax = p.get("relax_python") or str(prefix / "envs" / "dynamicbind-relax" / "bin" / "python")
        cmd = [python, str(executable), str(batch.receptor), str((batch.workdir / "ligands.csv").resolve()),
               "--hts", "--header", self._header(batch), "--results", str((batch.workdir / "results").resolve()),
               "--savings_per_complex", str(p.get("savings_per_complex", 3)),
               "--samples_per_complex", str(p.get("samples_per_complex", 10)),
               "--inference_steps", str(p.get("inference_steps", 20)),
               "--device", str(p.get("device", 0)),
               "--seed", str(p.get("seed", 42)),
               "--python", python, "--relax_python", relax]
        if p.get("rigid_protein"):
            cmd.append("--rigid_protein")
        return cmd

    def parse_batch(self, batch: BatchSpec, stdout: str) -> List[Result]:
        import pandas as pd
        out_dir = batch.workdir / "results" / self._header(batch)
        official = out_dir / "affinity_prediction.csv"
        complete = out_dir / "complete_affinity_prediction.csv"
        if not official.exists() or not complete.exists():
            return [Result(l.name, self.id, error=f"missing DynamicBind output in {out_dir}") for l in batch.ligands]
        off = pd.read_csv(official)
        com = pd.read_csv(complete)
        for df in (off, com):
            df["_row"] = df["name"].astype(str).str.extract(_IDX)[0].astype("Int64")
        results: List[Result] = []
        for i, lig in enumerate(batch.ligands):
            o = off[off["_row"] == i]
            c = com[com["_row"] == i]
            if o.empty or c.empty:
                results.append(Result(lig.name, self.id, error="no prediction for this ligand"))
                continue
            best = c.loc[c["lddt"].idxmax()]
            lig_dir = out_dir / f"index{i}_idx_{i}"
            sdfs = sorted(lig_dir.glob("rank*_ligand*.sdf")) if lig_dir.is_dir() else []
            if not sdfs and lig_dir.is_dir():
                sdfs = sorted(lig_dir.glob("*.sdf"))
            pose_path = sdfs[0] if sdfs else None
            results.append(Result(
                lig.name, self.id, score=float(o["affinity"].iloc[0]), score_direction="higher_better",
                pose_path=pose_path,
                extras={"lddt": float(c["lddt"].max()), "lddt_mean": float(c["lddt"].mean()),
                        "affinity_best_pose": float(best["affinity"]), "n_poses": float(len(c))}))
        return results

    # ---- single-ligand API (satisfies Engine; a batch of one) ----------------------------------
    def _single(self, job: JobSpec) -> BatchSpec:
        return BatchSpec(job.receptor, [job.ligand], job.workdir, job.box,
                         {**job.params, "header": job.ligand.name})

    def prepare(self, job: JobSpec) -> None:
        self.prepare_batch(self._single(job))

    def build_command(self, job: JobSpec, executable: Path) -> List[str]:
        return self.build_batch_command(self._single(job), executable)

    def parse(self, job: JobSpec, stdout: str) -> Result:
        return self.parse_batch(self._single(job), stdout)[0]


register(DynamicBind())
