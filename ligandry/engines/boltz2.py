"""Boltz-2 adapter: co-folding plus small-molecule binding-affinity prediction.

Affinity outputs (per the Boltz docs):
  * affinity_probability_binary  in [0, 1], binder-vs-decoy likelihood; meant for hit discovery.
  * affinity_pred_value          log10(IC50 in uM); lower = stronger; meant for ranking *active*
                                 molecules (hit-to-lead), not for separating actives from inactives.
Screening defaults to the binder probability as the primary score; choose with `primary_score`.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..seq import sequence_from_pdb
from .base import Engine, EngineStatus, JobSpec, Result, register

MAX_AFFINITY_LIGAND_ATOMS = 128          # hard limit in Boltz-2; training limit is 56


def _q(value: str) -> str:
    """JSON string literal: always valid YAML, avoids quoting bugs in SMILES (#, :, [ ] etc)."""
    return json.dumps(value)


class Boltz2(Engine):
    id = "boltz2"
    name = "Boltz-2"
    component = "boltz2"
    capabilities = frozenset({"co_folds", "returns_pose", "predicts_affinity", "needs_smiles", "constraints"})

    def detect(self, prefix: Path) -> EngineStatus:
        exe = prefix / "envs" / self.component / "bin" / "boltz"
        return EngineStatus(exe.exists(), executable=exe if exe.exists() else None,
                            message="" if exe.exists() else "component not installed")

    def schema(self) -> Dict[str, Any]:
        return {"type": "object", "properties": {
            "protein_chain": {"type": "string", "title": "Receptor chain (blank = first chain)"},
            "protein_sequence": {"type": "string", "title": "Override sequence (else read from receptor PDB)"},
            "predict_affinity": {"type": "boolean", "default": True},
            "primary_score": {"type": "string", "enum": ["binder_probability", "affinity_value"],
                              "default": "binder_probability"},
            "msa": {"type": "string", "default": "server",
                    "title": "MSA: 'server' (ColabFold), 'empty', or path to an .a3m/.csv"},
            "pocket_residues": {"type": "array", "items": {"type": "integer"},
                                "title": "Pocket constraint: receptor residue indices (1-based)"},
            "pocket_max_distance": {"type": "number", "default": 6, "minimum": 4, "maximum": 20},
            "pocket_force": {"type": "boolean", "default": False},
            "diffusion_samples": {"type": "integer", "default": 1},
            "recycling_steps": {"type": "integer", "default": 3},
            "sampling_steps": {"type": "integer", "default": 200},
            "diffusion_samples_affinity": {"type": "integer", "default": 5},
            "sampling_steps_affinity": {"type": "integer", "default": 200},
            "affinity_mw_correction": {"type": "boolean", "default": False},
            "use_potentials": {"type": "boolean", "default": False, "title": "Steering potentials"},
            "devices": {"type": "integer", "default": 1},
            "accelerator": {"type": "string", "enum": ["gpu", "cpu"], "default": "gpu"},
            "no_kernels": {"type": "boolean", "default": False,
                           "title": "Disable custom CUDA kernels (needed on some new GPU architectures)"},
            "output_format": {"type": "string", "enum": ["pdb", "mmcif"], "default": "pdb"},
            "seed": {"type": "integer"},
        }}

    # ---- input ---------------------------------------------------------------------------------
    def _input_path(self, job: JobSpec) -> Path:
        return job.workdir / f"{job.ligand.name}.yaml"

    def render_yaml(self, job: JobSpec) -> str:
        p = job.params
        if not job.ligand.smiles:
            raise ValueError("boltz2 requires the ligand SMILES")
        seq = p.get("protein_sequence") or sequence_from_pdb(job.receptor, p.get("protein_chain"))
        msa = p.get("msa", "server")
        lines = ["version: 1", "sequences:", "  - protein:", "      id: A", f"      sequence: {_q(seq)}"]
        if msa == "empty":
            lines.append("      msa: empty")
        elif msa != "server":
            lines.append(f"      msa: {_q(str(msa))}")
        lines += ["  - ligand:", "      id: B", f"      smiles: {_q(job.ligand.smiles)}"]
        if p.get("pocket_residues"):
            contacts = ", ".join(f"[A, {int(r)}]" for r in p["pocket_residues"])
            lines += ["constraints:", "  - pocket:", "      binder: B", f"      contacts: [{contacts}]",
                      f"      max_distance: {p.get('pocket_max_distance', 6)}",
                      f"      force: {str(bool(p.get('pocket_force', False))).lower()}"]
        if p.get("predict_affinity", True):
            lines += ["properties:", "  - affinity:", "      binder: B"]
        return "\n".join(lines) + "\n"

    def prepare(self, job: JobSpec) -> None:
        job.workdir.mkdir(parents=True, exist_ok=True)
        self._input_path(job).write_text(self.render_yaml(job))

    def build_command(self, job: JobSpec, executable: Path) -> List[str]:
        p = job.params
        cmd = [str(executable), "predict", str(self._input_path(job)), "--out_dir", str(job.workdir),
               "--accelerator", p.get("accelerator", "gpu"), "--devices", str(p.get("devices", 1)),
               "--diffusion_samples", str(p.get("diffusion_samples", 1)),
               "--recycling_steps", str(p.get("recycling_steps", 3)),
               "--sampling_steps", str(p.get("sampling_steps", 200)),
               "--output_format", p.get("output_format", "pdb"), "--override"]
        if p.get("msa", "server") == "server":
            cmd.append("--use_msa_server")
        if p.get("predict_affinity", True):
            cmd += ["--diffusion_samples_affinity", str(p.get("diffusion_samples_affinity", 5)),
                    "--sampling_steps_affinity", str(p.get("sampling_steps_affinity", 200))]
            if p.get("affinity_mw_correction"):
                cmd.append("--affinity_mw_correction")
        for flag in ("use_potentials", "no_kernels"):
            if p.get(flag):
                cmd.append(f"--{flag}")
        if p.get("seed") is not None:
            cmd += ["--seed", str(p["seed"])]
        return cmd

    # ---- output --------------------------------------------------------------------------------
    @staticmethod
    def _first_json(workdir: Path, pattern: str) -> Optional[dict]:
        for path in sorted(workdir.rglob(pattern)):
            return json.loads(path.read_text())
        return None

    def parse(self, job: JobSpec, stdout: str) -> Result:
        name = job.ligand.name
        aff = self._first_json(job.workdir, "affinity_*.json")
        conf = self._first_json(job.workdir, "confidence_*_model_0.json")
        pose = next(iter(sorted(job.workdir.rglob("*_model_0.pdb")) +
                         sorted(job.workdir.rglob("*_model_0.cif"))), None)
        if not job.params.get("predict_affinity", True):
            if not conf:
                return Result(name, self.id, error="no confidence output found")
            return Result(name, self.id, score=conf.get("confidence_score"), score_direction="higher_better",
                          pose_path=pose, extras={k: v for k, v in conf.items() if isinstance(v, (int, float))})
        if not aff:
            return Result(name, self.id, error="no affinity output found (is the ligand over 128 atoms?)",
                          pose_path=pose)
        extras: Dict[str, float] = {k: float(v) for k, v in aff.items() if isinstance(v, (int, float))}
        extras["binder_probability"] = extras.get("affinity_probability_binary", float("nan"))
        extras["affinity_value"] = extras.get("affinity_pred_value", float("nan"))
        if conf:
            extras.update({k: float(v) for k, v in conf.items() if isinstance(v, (int, float))})
        if job.params.get("primary_score", "binder_probability") == "affinity_value":
            score, direction = extras["affinity_value"], "lower_better"
        else:
            score, direction = extras["binder_probability"], "higher_better"
        return Result(name, self.id, score=score, score_direction=direction, pose_path=pose, extras=extras)


register(Boltz2())
