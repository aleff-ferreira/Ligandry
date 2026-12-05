"""Boltz-2 adapter: co-folding plus small-molecule binding-affinity prediction.

Affinity outputs (per the Boltz docs):
  * affinity_probability_binary  in [0, 1], binder-vs-decoy likelihood; meant for hit discovery.
  * affinity_pred_value          log10(IC50 in uM); lower = stronger; meant for ranking *active*
                                 molecules (hit-to-lead), not for separating actives from inactives.
Screening defaults to the binder probability as the primary score; choose with `primary_score`.

Batches share one prediction process and load each model once. Alignments can be reused
for the same protein sequence via the optional managed `msa_cache` directory.

The alignment server (ColabFold, api.colabfold.com) receives the protein's sequence, so it is contacted only when `msa` says `server`: the person's
answer to the alignment Decision (the Plan turns it into this parameter, `plan.presets.msa_of_answer`) or an explicit setting. A screen that never said
so, whatever door it came through, runs on the sequence alone (`NO_SERVER`) and sends nothing.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..seq import sequence_from_pdb
from .annotations import annotate
from .base import BatchEngine, BatchSpec, EngineStatus, JobSpec, Result, register, unknown_limits
from .evidence import ENGINE_DOCS, UNVERIFIED

MAX_AFFINITY_LIGAND_ATOMS = 128          # hard limit in Boltz-2, in heavy atoms (it removes the hydrogens first); training limit is 56
AFFINITY_TRAINED_ATOMS = 56
MSA_SUFFIXES = (".a3m", ".csv")
SERVER = "server"                        # `msa` value: build the alignment on the ColabFold server (the protein's sequence is sent to api.colabfold.com)
NO_SERVER = "empty"                      # `msa` value: no alignment, Boltz works from the sequence alone and nothing leaves this computer


def _q(value: str) -> str:
    """JSON string literal: always valid YAML, avoids quoting bugs in SMILES (#, :, [ ] etc)."""
    return json.dumps(value)


def sequence_key(sequence: str) -> str:
    return hashlib.sha256(sequence.encode()).hexdigest()[:24]


def cached_alignment(cache: Optional[Path], sequence: str) -> Optional[Path]:
    """The alignment file already fetched for this protein sequence, if the cache holds one."""
    if cache is None:
        return None
    for suffix in MSA_SUFFIXES:
        candidate = Path(cache) / f"{sequence_key(sequence)}{suffix}"
        if candidate.is_file() and candidate.stat().st_size > 0:
            return candidate
    return None


def harvest_alignment(workdir: Path, cache: Path, sequence: str) -> Optional[Path]:
    """Copy the alignment Boltz fetched into the cache (first `boltz_results_*/msa/*.a3m|.csv`); None if absent."""
    for pattern in ("boltz_results_*/msa/*.a3m", "boltz_results_*/msa/*.csv"):
        for found in sorted(Path(workdir).glob(pattern)):
            if found.stat().st_size > 0:
                Path(cache).mkdir(parents=True, exist_ok=True)
                target = Path(cache) / f"{sequence_key(sequence)}{found.suffix}"
                shutil.copy2(found, target)
                return target
    return None


class Boltz2(BatchEngine):
    id = "boltz2"
    name = "Boltz-2"
    short = "b2"
    component = "boltz2"
    capabilities = frozenset({"co_folds", "returns_pose", "predicts_affinity", "needs_smiles", "constraints", "batch"})
    uses_cuda = True
    device_param, device_index_base, device_kind = "devices", None, "count"     # `--devices` is how many cards, not which
    HONOURS = {"free_bonds": "not_applicable", "opened_ring": "not_applicable", "frozen_bonds": "not_applicable",
               "rigid_body": "not_applicable", "protein": "not_applicable"}
    # ---- card facts (API_CONTRACT 4.16); every one of them unverified on a Ligandry computer ----
    needs_box = "optional_hint"                   # pocket residues steer the prediction; there is no search box
    protein_treatment = "predicted"
    molecule_treatment = "generated"
    pose_format, pose_collected, pose_frame = "pdb", True, "prediction"

    def detect(self, prefix: Path) -> EngineStatus:
        exe = prefix / "envs" / self.component / "bin" / "boltz"
        return EngineStatus(exe.exists(), executable=exe if exe.exists() else None,
                            message="" if exe.exists() else "component not installed")

    def environment(self, prefix: Path) -> Dict[str, str]:
        return {key: os.environ.get(key, "4") for key in ("OMP_NUM_THREADS", "MKL_NUM_THREADS")}

    def probe_command(self, executable: Path) -> List[str]:
        return [str(executable.with_name("python")), "-c",
                "from importlib.metadata import version; print('Boltz', version('boltz'))"]

    def parse_version(self, first_line: Optional[str]) -> Optional[str]:
        return first_line.removeprefix("Boltz ") if first_line and first_line.startswith("Boltz ") else None

    def scores(self) -> List[Dict[str, Any]]:
        return [{"key": "binder_probability", "unit": "", "direction": "higher_better", "primary": True, "typical": {"low": 0.0, "high": 1.0},
                 "uncertainty_note": "not verified on a Ligandry computer"},
                {"key": "affinity_value", "unit": "log10 µM", "direction": "lower_better", "primary": False, "typical": {"low": -3.0, "high": 2.0},
                 "uncertainty_note": "the authors: -3 is a strong binder, 0 moderate, 2 a weak binder or decoy (not verified here)"},
                {"key": "confidence_score", "unit": "", "direction": "higher_better", "primary": False, "typical": {"low": 0.0, "high": 1.0},
                 "uncertainty_note": None}]

    def limits(self, prefix: Path, data_dir: Optional[Path] = None) -> Dict[str, Any]:
        """The affinity head's documented ceiling; no torsion limit applies (the model generates the molecule)."""
        return {**unknown_limits(), "max_atoms": MAX_AFFINITY_LIGAND_ATOMS, "source": "engine_docs", "evidence": ENGINE_DOCS}

    def constraints(self) -> List[Dict[str, Any]]:
        return [{"id": "affinity_ligand_atoms", "max": MAX_AFFINITY_LIGAND_ATOMS, "trained_up_to": AFFINITY_TRAINED_ATOMS,
                 "unit": "heavy atoms", "source": "engine_docs", "evidence": ENGINE_DOCS,
                 "basis": "Boltz docs: at most 128 atoms, counted without hydrogens (heavy atoms); not trained far above 56 (engine-params 3.4)"},
                {"id": "chains", "max": 1, "source": "adapter", "evidence": UNVERIFIED,
                 "basis": "the adapter folds one chain of the receptor (engine-params 3.4.3 B2-CHAINS)"}]

    def schema(self) -> Dict[str, Any]:
        return annotate(self.id, {"type": "object", "properties": {
            "protein_chain": {"type": "string", "title": "Receptor chain (blank = first chain)"},
            "protein_sequence": {"type": "string", "title": "Override sequence (else read from receptor PDB)"},
            "predict_affinity": {"type": "boolean", "default": True},
            "primary_score": {"type": "string", "enum": ["binder_probability", "affinity_value"],
                              "default": "binder_probability"},
            "msa": {"type": "string", "default": NO_SERVER,
                    "title": "MSA: 'server' (ColabFold: your protein's sequence is sent to api.colabfold.com), 'empty' (no alignment: nothing is sent), "
                             "or the path of an .a3m/.csv file"},
            "msa_cache": {"type": "string", "title": "Directory holding alignments already fetched, one per protein"},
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
            "seed": {"type": "integer", "minimum": 0, "maximum": 4_294_967_295},      # outside it, `seed_everything` runs seed 0 (and warns)
        }})

    # ---- input ---------------------------------------------------------------------------------
    def _input_path(self, job: JobSpec) -> Path:
        return job.workdir / f"{job.ligand.name}.yaml"

    def _sequence(self, job: JobSpec) -> str:
        p = job.params
        return p.get("protein_sequence") or sequence_from_pdb(job.receptor, p.get("protein_chain"))

    def _cache_dir(self, job: JobSpec) -> Optional[Path]:
        cache = job.params.get("msa_cache")
        return Path(cache) if cache else None

    def effective_msa(self, job: JobSpec) -> str:
        """`server`, `empty` or a file path: the server choice becomes the cached file once one exists. Without an `msa` setting it is `empty`: the
        sequence goes to the server only when the setting says `server` (the person's answer or an explicit setting), never by default."""
        msa = job.params.get("msa") or NO_SERVER
        if msa == SERVER:
            cache = self._cache_dir(job)
            cached = cached_alignment(cache, self._sequence(job)) if cache is not None else None       # the protein is read only when there is a cache to look in
            return str(cached) if cached else SERVER
        return msa

    def render_yaml(self, job: JobSpec) -> str:
        p = job.params
        if not job.ligand.smiles:
            raise ValueError("boltz2 requires the ligand SMILES")
        seq = self._sequence(job)
        msa = self.effective_msa(job)
        lines = ["version: 1", "sequences:", "  - protein:", "      id: A", f"      sequence: {_q(seq)}"]
        if msa == NO_SERVER:
            lines.append(f"      msa: {NO_SERVER}")
        elif msa != SERVER:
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
        return self._predict_command(job, executable, self._input_path(job))

    def _predict_command(self, job: JobSpec, executable: Path, inputs: Path) -> List[str]:
        p = job.params
        cmd = [str(executable), "predict", str(inputs), "--out_dir", str(job.workdir),
               "--accelerator", p.get("accelerator", "gpu"), "--devices", str(p.get("devices", 1)),
               "--diffusion_samples", str(p.get("diffusion_samples", 1)),
               "--recycling_steps", str(p.get("recycling_steps", 3)),
               "--sampling_steps", str(p.get("sampling_steps", 200)),
               "--output_format", p.get("output_format", "pdb"), "--override"]
        if len(executable.parents) > 3:
            cache = executable.parents[3] / "components" / self.component / "models"
            if (cache / "mols").is_dir():
                cmd += ["--cache", str(cache)]
        if self.effective_msa(job) == SERVER:                         # the only place the server is asked for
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

    def prepare_batch(self, batch: BatchSpec) -> None:
        for ligand in batch.ligands:
            self.prepare(JobSpec(batch.receptor, ligand, batch.workdir / "inputs", batch.box, batch.params))

    def build_batch_command(self, batch: BatchSpec, executable: Path) -> List[str]:
        example = JobSpec(batch.receptor, batch.ligands[0], batch.workdir, batch.box, batch.params)
        return self._predict_command(example, executable, batch.workdir / "inputs") + ["--num_workers", "0"]

    def parse_batch(self, batch: BatchSpec, stdout: str) -> List[Result]:
        cache = batch.params.get("msa_cache")
        if cache and batch.params.get("msa") == SERVER:
            example = JobSpec(batch.receptor, batch.ligands[0], batch.workdir, batch.box, batch.params)
            try:
                harvest_alignment(batch.workdir, Path(cache), self._sequence(example))
            except (OSError, ValueError):
                pass
        outputs = batch.workdir / "boltz_results_inputs" / "predictions"
        params = {k: v for k, v in batch.params.items() if k != "msa_cache"}
        return [self.parse(JobSpec(batch.receptor, ligand, outputs / ligand.name, batch.box, params), stdout)
                for ligand in batch.ligands]

    # ---- output --------------------------------------------------------------------------------
    @staticmethod
    def _first_json(workdir: Path, pattern: str) -> Optional[dict]:
        for path in sorted(workdir.rglob(pattern)):
            return json.loads(path.read_text())
        return None

    def parse(self, job: JobSpec, stdout: str) -> Result:
        name = job.ligand.name
        cache = self._cache_dir(job)
        if cache is not None and job.params.get("msa") == SERVER:
            try:
                harvest_alignment(job.workdir, cache, self._sequence(job))     # once per protein, for the next ligand
            except (OSError, ValueError):
                pass                                                          # a missed harvest only costs a re-fetch
        aff = self._first_json(job.workdir, "affinity_*.json")
        conf = self._first_json(job.workdir, "confidence_*_model_0.json")
        pose = next(iter(sorted(job.workdir.rglob("*_model_0.pdb")) +
                         sorted(job.workdir.rglob("*_model_0.cif"))), None)
        from ..poses import engine_receptor_provenance
        rec_text = job.receptor.read_text(errors="ignore") if job.receptor and job.receptor.is_file() else None
        rec_prov = engine_receptor_provenance(self.id, receptor_text=rec_text)
        if not job.params.get("predict_affinity", True):
            if not conf:
                return Result(name, self.id, error="no confidence output found", extras={"_details": dict(rec_prov)})
            conf_extras: Dict[str, Any] = {k: v for k, v in conf.items() if isinstance(v, (int, float))}
            conf_extras["_details"] = dict(rec_prov)
            return Result(name, self.id, score=conf.get("confidence_score"), score_direction="higher_better",
                          pose_path=pose, extras=conf_extras)
        if not aff:
            return Result(name, self.id, error="no affinity output found (is the ligand over 128 heavy atoms?)",
                          pose_path=pose, extras={"_details": dict(rec_prov)})
        extras: Dict[str, Any] = {k: float(v) for k, v in aff.items() if isinstance(v, (int, float))}
        extras["binder_probability"] = extras.get("affinity_probability_binary", float("nan"))
        extras["affinity_value"] = extras.get("affinity_pred_value", float("nan"))
        if conf:
            extras.update({k: float(v) for k, v in conf.items() if isinstance(v, (int, float))})
        extras["_details"] = dict(rec_prov)
        if job.params.get("primary_score", "binder_probability") == "affinity_value":
            score, direction = extras["affinity_value"], "lower_better"
        else:
            score, direction = extras["binder_probability"], "higher_better"
        return Result(name, self.id, score=score, score_direction=direction, pose_path=pose, extras=extras)


register(Boltz2())
