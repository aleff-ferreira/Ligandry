"""GNINA adapter: Vina-style docking with CNN rescoring (CNNscore, CNNaffinity).

Which file GNINA reads is part of the flexibility contract (UX_SPEC 5.8): given an SDF it perceives its own
rotatable bonds and prints no count, so the audited count is an estimate; given the prepared PDBQT it honours the
torsion tree (rigid body, frozen bonds, released amides all measured, flexibility.md 4.9). `input_file_for` hands it
the PDBQT whenever the effective settings differ from plain defaults, or when the person asks for it.
"""

from __future__ import annotations

import gzip
import re
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional

from ..messages import load as _catalogue
from ..runtime import cuda_environment
from .annotations import annotate
from .base import Engine, EngineStatus, JobSpec, Result, register, unknown_limits
from .evidence import ESTIMATE, NOTES_HOST, UNVERIFIED

# Tags GNINA writes on every pose. CNN_VS = CNNscore * CNNaffinity, the metric GNINA recommends for screening.
_TAG = re.compile(r">\s*<(minimizedAffinity|CNNscore|CNNaffinity|CNN_VS|CNNaffinity_variance)>\s*\n\s*(-?[\d.eE+-]+)")
# The names gnina 1.3.3 accepts for --cnn_scoring (`metrics_rescore` / `metrics_refinement` were never valid, GN-CNN-INVALID).
CNN_MODES = ("none", "rescore", "refinement", "metrorescore", "metrorefine", "all")
CNN_SLOW_MODES = ("refinement", "metrorescore", "metrorefine", "all")
CNN_CUBE_A = 24.0                                   # the network sees a cube of about 24 Å (engine-params 3.2.4 [I])
READS_FILE_SETTING = "reads_file"                   # params key: "pdbqt" | "sdf" to force the input file
_RE_VERSION = re.compile(r"gnina (v?[\d.]+)")


def _read(path: Path) -> str:
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", errors="ignore") as fh:        # type: ignore[call-overload]
        return fh.read()


def _differs_from_defaults(audit: Mapping[str, Any]) -> Optional[str]:
    """The reason the audited molecule is not a plain-default preparation, or None."""
    options = audit.get("options") or {}
    counts = audit.get("counts") or {}
    requested = audit.get("requested") or {}
    if audit.get("mode") == "rigid":
        return "rigid body (your choice)"
    if options.get("flexible_amides"):
        return "amides released"
    if options.get("rigidify_bonds_smarts") or requested.get("freeze_applied") or counts.get("user_frozen"):
        return "bonds frozen by you"
    if audit.get("mode") == "custom":
        return "custom flexibility"
    return None


class Gnina(Engine):
    id = "gnina"
    name = "GNINA"
    short = "gn"
    component = "gnina"
    capabilities = frozenset({"needs_box_or_reference", "returns_pose", "cnn_scoring", "flexible_residues"})
    ligand_formats = ("sdf", "mol2", "pdbqt", "pdb")
    uses_cuda = True
    device_param, device_index_base, device_kind = "device", 0, "index"
    HONOURS = {"free_bonds": "honoured", "opened_ring": "changed", "frozen_bonds": "honoured", "rigid_body": "honoured",
               "protein": "honoured"}
    # ---- card facts (API_CONTRACT 4.16) ----
    runtime_model = "per_ligand"
    needs_box = "box_or_reference"
    protein_treatment = "rigid_unless_flexres"
    molecule_treatment = "own_perception_or_file"   # its own rotatable bonds from an SDF; the audited ones from the PDBQT
    pose_format, pose_collected, pose_frame = "sdf", True, "receptor"

    def detect(self, prefix: Path) -> EngineStatus:
        exe = prefix / "components" / self.component / "gnina"
        return EngineStatus(exe.exists(), executable=exe if exe.exists() else None,
                            message="" if exe.exists() else "component not installed")

    def environment(self, prefix: Path) -> Dict[str, str]:
        # The release binary is not fully static: it loads cuDNN/cuBLAS/... from the cuda-runtime env.
        return cuda_environment(prefix)

    def parse_version(self, first_line: Optional[str]) -> Optional[str]:
        m = _RE_VERSION.search(first_line or "")
        return m.group(1) if m else None

    # ---- card facts ------------------------------------------------------------------------------
    def scores(self) -> List[Dict[str, Any]]:
        return [{"key": "score", "unit": "kcal/mol", "direction": "lower_better", "primary": True, "typical": {"low": -12.0, "high": -3.0},
                 "uncertainty_note": f"exhaustiveness 8 against 64 moved the best Vina energy by 0.5 to 0.9 kcal/mol for 2 of 3 molecules ({NOTES_HOST})"},
                {"key": "cnn_score", "unit": "", "direction": "higher_better", "primary": False, "typical": {"low": 0.0, "high": 1.0}, "uncertainty_note": None},
                {"key": "cnn_affinity", "unit": "pK", "direction": "higher_better", "primary": False, "typical": {"low": 3.8, "high": 5.4},
                 "uncertainty_note": f"3.8 to 5.4 for the molecules tried ({NOTES_HOST}); the ensemble's disagreement is CNNaffinity_variance"},
                {"key": "cnn_vs", "unit": "", "direction": "higher_better", "primary": False, "typical": None, "uncertainty_note": None},
                {"key": "cnn_variance", "unit": "", "direction": "lower_better", "primary": False, "typical": None, "uncertainty_note": None}]

    def limits(self, prefix: Path, data_dir: Optional[Path] = None) -> Dict[str, Any]:
        """No ceiling was reached (a 39-free-bond peptide docked, boxes to 60 Å): nothing is known, nothing is guessed."""
        return unknown_limits()

    def constraints(self) -> List[Dict[str, Any]]:
        return [{"id": "box_edge_A", "max": None, "unit": "Å", "source": "measurement", "evidence": ESTIMATE,
                 "basis": f"no ceiling found up to 60 Å ({NOTES_HOST})"},
                {"id": "free_bonds", "max": None, "source": "measurement", "evidence": ESTIMATE,
                 "basis": f"no ceiling reached: a 39-free-bond peptide docked ({NOTES_HOST})"},
                {"id": "cnn_cube_A", "value": CNN_CUBE_A, "unit": "Å", "source": "inference", "evidence": UNVERIFIED,
                 "basis": "very long molecules are scored on the part inside the network's cube (engine-params 3.2.4)"}]

    def timing(self, selftest: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        return self._notes_timing(4.0, 15.0, f"one process per molecule, rescore mode; 9.8 s on average (6.7 to 14.8) on the TR protein, "
                                             f"3.6 to 5.7 s on an 81-atom fragment ({NOTES_HOST})")

    def honours(self, kind: str, **detail: Any) -> Dict[str, Any]:
        reads = detail.pop("reads_file", "sdf")
        out = super().honours(kind, **detail)
        cat = _catalogue()
        if kind == "free_bonds":
            key = "free_bonds_pdbqt" if reads == "pdbqt" else "free_bonds_sdf"
            out["text"], out["basis"] = cat.text(f"engines.gn.honours.{key}", **detail), "engine" if reads == "pdbqt" else "estimated"
        elif kind in ("frozen_bonds", "rigid_body"):
            out["basis"] = "engine"                    # the PDBQT is handed over for these (input_file_for)
        return out

    def input_file_for(self, audit: Optional[Mapping[str, Any]], settings: Mapping[str, Any]) -> Dict[str, Any]:
        cat = _catalogue()
        chosen = settings.get(READS_FILE_SETTING)
        cut = int(((audit or {}).get("counts") or {}).get("cut") or 0)
        if cut and chosen != "sdf":
            # The opened-ring PDBQT carries glue atoms GNINA rejects ("CG0 is not a valid AutoDock type"): read the SDF.
            return {"format": "sdf", "basis": "estimated", "reason": cat.text("engines.gn.reads_file.ring_opened")}
        if chosen in ("pdbqt", "sdf"):
            basis = "engine" if chosen == "pdbqt" else "estimated"
            return {"format": chosen, "basis": basis, "reason": cat.text(f"engines.gn.reads_file.chosen_{chosen}")}
        reason = _differs_from_defaults(audit) if audit else None
        if reason:
            return {"format": "pdbqt", "basis": "engine", "reason": cat.text("engines.gn.reads_file.differs", reason=reason)}
        return {"format": "sdf", "basis": "estimated", "reason": cat.text("engines.gn.card.reads_file")}

    def schema(self) -> Dict[str, Any]:
        return annotate(self.id, {"type": "object", "properties": {
            "exhaustiveness": {"type": "integer", "default": 8, "minimum": 1},
            "num_modes": {"type": "integer", "default": 9, "minimum": 1},
            "cnn_scoring": {"type": "string", "enum": list(CNN_MODES), "default": "rescore"},
            "autobox_ligand": {"type": "string", "title": "Reference ligand file (defines the box)"},
            "autobox_add": {"type": "number", "default": 4.0, "title": "Box padding (Å)"},
            "flexdist_ligand": {"type": "string", "title": "Reference ligand for flexible residues"},
            "flexdist": {"type": "number", "title": "Flexible residue distance (Å)"},
            "minimize": {"type": "boolean", "default": False},
            "score_only": {"type": "boolean", "default": False},
            "cpu": {"type": "integer", "title": "CPU threads"},
            "device": {"type": "integer", "title": "GPU device index (0-based)"},
            "seed": {"type": "integer"},
        }})

    def build_command(self, job: JobSpec, executable: Path) -> List[str]:
        p = job.params
        if job.ligand.path is None:
            raise ValueError("gnina requires a ligand file (sdf/mol2/pdb/pdbqt)")
        out = job.workdir / f"{job.ligand.name}.sdf.gz"
        cmd = [str(executable), "-r", str(job.receptor), "-l", str(job.ligand.path), "-o", str(out)]
        if p.get("autobox_ligand"):
            cmd += ["--autobox_ligand", str(p["autobox_ligand"]), "--autobox_add", str(p.get("autobox_add", 4.0))]
        elif job.box:
            (cx, cy, cz), (sx, sy, sz) = job.box.center, job.box.size
            cmd += ["--center_x", str(cx), "--center_y", str(cy), "--center_z", str(cz),
                    "--size_x", str(sx), "--size_y", str(sy), "--size_z", str(sz)]
        elif not (p.get("minimize") or p.get("score_only")):
            raise ValueError("gnina needs a docking box, 'autobox_ligand', or minimize/score_only mode")
        cnn = p.get("cnn_scoring", "rescore")
        if cnn not in CNN_MODES:
            raise ValueError(f"cnn_scoring must be one of {CNN_MODES}")
        cmd += ["--cnn_scoring", cnn,
                "--exhaustiveness", str(p.get("exhaustiveness", 8)),
                "--num_modes", str(p.get("num_modes", 9))]
        if p.get("flexdist_ligand") and p.get("flexdist") is not None:
            # Without --out_flex the moved side chains are discarded, so nobody can see what the protein did.
            cmd += ["--flexdist_ligand", str(p["flexdist_ligand"]), "--flexdist", str(p["flexdist"]),
                    "--out_flex", str(job.workdir / f"{job.ligand.name}_flex.pdb")]
        for flag in ("minimize", "score_only"):
            if p.get(flag):
                cmd.append(f"--{flag}")
        for key in ("cpu", "device", "seed"):
            if p.get(key) is not None:
                cmd += [f"--{key}", str(p[key])]
        return cmd

    def parse(self, job: JobSpec, stdout: str) -> Result:
        out = job.workdir / f"{job.ligand.name}.sdf.gz"
        if not out.exists():
            return Result(job.ligand.name, self.id, error="no output file produced")
        poses: List[Dict[str, float]] = []
        for record in _read(out).split("$$$$"):
            tags = {k: float(v) for k, v in _TAG.findall(record)}
            if "minimizedAffinity" in tags:
                poses.append(tags)
        if not poses:
            return Result(job.ligand.name, self.id, error="no scored poses in output")
        best_index = min(range(len(poses)), key=lambda i: poses[i]["minimizedAffinity"])      # Vina score: lower is better (the first of equals)
        best = poses[best_index]
        extras = {"cnn_score": best.get("CNNscore"), "cnn_affinity": best.get("CNNaffinity"),
                  "cnn_vs": best.get("CNN_VS"), "cnn_variance": best.get("CNNaffinity_variance"),
                  "n_poses": float(len(poses))}
        # The score and the CNN extras are those of the best-Vina pose, which GNINA's own order (by CNN score) need not put first: the result says
        # which pose it is, so that the table, the CSV and the molecule page all name the same one (best_run, as AutoDock-GPU's adapter writes it).
        details = {"best_run": best_index + 1}
        return Result(job.ligand.name, self.id, score=best["minimizedAffinity"], pose_path=out,
                      extras={**{k: v for k, v in extras.items() if v is not None}, "_details": details})


register(Gnina())
