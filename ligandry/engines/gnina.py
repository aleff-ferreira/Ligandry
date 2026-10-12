"""GNINA adapter: Vina-style docking with CNN rescoring (CNNscore, CNNaffinity)."""

from __future__ import annotations

import gzip
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from .base import Engine, EngineStatus, JobSpec, Result, register

_TAG = re.compile(r">\s*<(minimizedAffinity|CNNscore|CNNaffinity|CNNvariance)>\s*\n\s*(-?[\d.eE+-]+)")
CNN_MODES = ("none", "rescore", "refinement", "metrics_rescore", "metrics_refinement", "all")


def _read(path: Path) -> str:
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", errors="ignore") as fh:        # type: ignore[call-overload]
        return fh.read()


class Gnina(Engine):
    id = "gnina"
    name = "GNINA"
    component = "gnina"
    capabilities = frozenset({"needs_box_or_reference", "returns_pose", "cnn_scoring", "flexible_residues"})

    def detect(self, prefix: Path) -> EngineStatus:
        exe = prefix / "components" / self.component / "gnina"
        return EngineStatus(exe.exists(), executable=exe if exe.exists() else None,
                            message="" if exe.exists() else "component not installed")

    def schema(self) -> Dict[str, Any]:
        return {"type": "object", "properties": {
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
            "device": {"type": "integer", "title": "GPU device index"},
            "seed": {"type": "integer"},
        }}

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
            cmd += ["--flexdist_ligand", str(p["flexdist_ligand"]), "--flexdist", str(p["flexdist"])]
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
        best = min(poses, key=lambda t: t["minimizedAffinity"])      # Vina score: lower is better
        extras = {"cnn_score": best.get("CNNscore"), "cnn_affinity": best.get("CNNaffinity"),
                  "cnn_variance": best.get("CNNvariance"), "n_poses": float(len(poses))}
        return Result(job.ligand.name, self.id, score=best["minimizedAffinity"], pose_path=out,
                      extras={k: v for k, v in extras.items() if v is not None})


register(Gnina())
