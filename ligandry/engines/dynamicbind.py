"""DynamicBind adapter, batch-oriented.

DynamicBind's `--hts` mode screens a whole CSV in one process, loading the ESM model once rather than
spawning one process per ligand.

Output semantics: `affinity` is a predicted pKd (higher = stronger binder) and `lddt` is a pose
confidence (higher = better). `affinity_prediction.csv` holds the official per-ligand affinity
(lddt-weighted mean over poses, capped at 15); `complete_affinity_prediction.csv` has one row per pose.

In `--hts` mode there is no relaxation step, so `no_relax` and `num_workers` do nothing (engine-params 3.5):
the schema hides them. Recent installs use isolated batches and a local ESM checkpoint. The older launcher
remains available for existing installations.
"""

from __future__ import annotations

import csv
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from .annotations import annotate
from .base import BatchEngine, BatchSpec, EngineStatus, JobSpec, Ligand, Result, register
from .evidence import ENGINE_DOCS

_IDX = re.compile(r"idx_(\d+)")
SCRIPT = "run_single_protein_inference.py"


def _safe_header(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", text) or "run"


def checked_out_commit(source: Path) -> Optional[str]:
    """The first 12 characters of the commit the DynamicBind source folder is at (the installer pins it), read from its
    `.git` without running git; None when the folder is not a checkout. DynamicBind has no release number to report."""
    try:
        head = (Path(source) / ".git" / "HEAD").read_text().strip()
    except OSError:
        return None
    return head[:12] if re.fullmatch(r"[0-9a-f]{40}", head) else None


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
    pose_format, pose_collected, pose_frame = "sdf", True, "prediction"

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
                {"id": "poses", "collected": True, "source": "adapter", "evidence": ENGINE_DOCS,
                 "basis": "saved ligand conformations and their paired predicted receptors"}]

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
        # `executable` is a script; what has to start is the inference env's interpreter. Its answer is the engine's version line
        # (the commit the source folder is at), never the interpreter's own `Python 3.x` banner, which says nothing about DynamicBind.
        commit = checked_out_commit(executable.parent)
        return [str(executable.parents[3] / "envs" / "dynamicbind" / "bin" / "python"), "-c",
                "import sys; print(' '.join(['DynamicBind'] + sys.argv[1:]))", *([commit] if commit else [])]

    def parse_version(self, first_line: Optional[str]) -> Optional[str]:
        if not first_line or not first_line.startswith("DynamicBind "):
            return None
        return first_line.removeprefix("DynamicBind ").strip() or None

    def build_batch_command(self, batch: BatchSpec, executable: Path) -> List[str]:
        p = batch.params
        prefix = executable.parents[3]
        python = p.get("python") or str(prefix / "envs" / "dynamicbind" / "bin" / "python")
        esm = executable.parent.parent / "models" / "esm2_t33_650M_UR50D.pt"
        if esm.is_file():
            cmd = [python, str(Path(__file__).with_name("dynamicbind_worker.py")), "--source", str(executable.parent),
                   "--receptor", str(batch.receptor), "--ligands", str((batch.workdir / "ligands.csv").resolve()),
                   "--workdir", str(batch.workdir.resolve()), "--esm", str(esm), "--header", self._header(batch),
                   "--poses", str(p.get("savings_per_complex", 3)), "--samples", str(p.get("samples_per_complex", 10)),
                   "--steps", str(p.get("inference_steps", 20)), "--device", str(p.get("device", 0)),
                   "--seed", str(p.get("seed", 42))]
            if p.get("rigid_protein"):
                cmd.append("--rigid-protein")
            return cmd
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
        out_dir = batch.workdir / "results" / self._header(batch)
        official = out_dir / "affinity_prediction.csv"
        complete = out_dir / "complete_affinity_prediction.csv"
        if not official.exists() or not complete.exists():
            return [Result(l.name, self.id, error=f"missing DynamicBind output in {out_dir}") for l in batch.ligands]
        def by_ligand(path: Path) -> Dict[int, List[Dict[str, str]]]:
            indexed: Dict[int, List[Dict[str, str]]] = {}
            with path.open(newline="") as handle:
                for row in csv.DictReader(handle):
                    match = _IDX.search(row["name"])
                    if match:
                        indexed.setdefault(int(match[1]), []).append(row)
            return indexed

        from ..poses import engine_receptor_provenance
        rec_text = batch.receptor.read_text(errors="ignore") if batch.receptor and batch.receptor.is_file() else None
        rec_prov = engine_receptor_provenance(self.id, receptor_text=rec_text)
        off, com = by_ligand(official), by_ligand(complete)
        results: List[Result] = []
        for i, lig in enumerate(batch.ligands):
            o, c = off.get(i), com.get(i)
            if not o or not c:
                results.append(Result(lig.name, self.id, error="no prediction for this ligand",
                                      extras={"_details": dict(rec_prov)}))
                continue
            best = max(c, key=lambda row: float(row["lddt"]))
            lig_dir = out_dir / f"index{i}_idx_{i}"
            sdfs = sorted(lig_dir.glob("rank*_ligand*.sdf")) if lig_dir.is_dir() else []
            if not sdfs and lig_dir.is_dir():
                sdfs = sorted(lig_dir.glob("*.sdf"))
            pose_path = sdfs[0] if sdfs else None
            results.append(Result(
                lig.name, self.id, score=float(o[0]["affinity"]), score_direction="higher_better",
                pose_path=pose_path,
                extras={"lddt": float(best["lddt"]), "lddt_mean": sum(float(row["lddt"]) for row in c) / len(c),
                        "affinity_best_pose": float(best["affinity"]), "n_poses": float(len(c)),
                        "_details": dict(rec_prov)}))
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
