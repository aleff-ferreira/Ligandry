"""AutoDock-Vina-GPU 2.1 adapter (OpenCL). Also drives the QuickVina2/QuickVina-W GPU variants.

Never run on a Ligandry host (this WSL2 machine has no OpenCL runtime), so every claim the card makes about it is
tagged unverified and no time is shown (UX_SPEC 0.3). The `variant` parameter is marked ignored: `build_command`
runs whichever variant `detect()` found, and the schema says so rather than promising a choice it does not honour.

What *has* been seen is the output format of plain AutoDock Vina 1.2.7 on the CPU (2026-11-21, `tests/data/vina_benznidazole_out.README.md`): the
`REMARK VINA RESULT` lines this adapter reads, the Meeko `REMARK` lines kept in every model and the atoms in the order of the file it was given.
Whether Vina-GPU 2.1 writes the same is not shown by that, so the pose conversion and the frozen-bond check are unverified for its poses.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from .annotations import annotate
from .base import Engine, EngineStatus, JobSpec, Result, register, unknown_limits
from .evidence import ENGINE_DOCS, UNVERIFIED

_VINA = re.compile(r"REMARK VINA RESULT:\s+(-?\d+\.\d+)")
VARIANTS = {
    "AutoDock-Vina-GPU-2.1": "AutoDock-Vina-GPU-2-1",
    "QuickVina2-GPU-2.1": "QuickVina2-GPU-2-1",
    "QuickVina-W-GPU-2.1": "QuickVina-W-GPU-2-1",
}
# Box ceilings per variant, from the upstream README (engine-params 3.3 [U]): a compile switch, unverified here.
BOX_LIMIT_A = {"AutoDock-Vina-GPU-2.1": 100.0, "QuickVina2-GPU-2.1": 70.0, "QuickVina-W-GPU-2.1": 70.0}
THREAD_DEFAULT = {"AutoDock-Vina-GPU-2.1": 8000, "QuickVina2-GPU-2.1": 5000, "QuickVina-W-GPU-2.1": 8000}
THREAD_MAX_ADVISED = 10000


class VinaGPU(Engine):
    id = "vina-gpu"
    name = "AutoDock-Vina-GPU 2.1"
    short = "vg"
    component = "vina-gpu"
    capabilities = frozenset({"needs_box", "needs_pdbqt", "returns_pose", "opencl"})
    ligand_formats = ("pdbqt",)
    receptor_format = "pdbqt"
    HONOURS = {"free_bonds": "honoured", "opened_ring": "changed", "frozen_bonds": "honoured", "rigid_body": "honoured",
               "protein": "honoured"}
    # ---- card facts (API_CONTRACT 4.16); every one of them unverified on a Ligandry computer ----
    runtime_model = "per_ligand"
    needs_box = "required"
    protein_treatment = "rigid"
    molecule_treatment = "free_bonds_from_file"
    pose_format, pose_collected, pose_frame = "pdbqt", True, "receptor"
    device_kind = "none"                          # the OpenCL runtime chooses the device

    def detect(self, prefix: Path) -> EngineStatus:
        base = prefix / "components" / self.component / "Vina-GPU-2.1"
        for folder, exe in VARIANTS.items():
            cand = base / folder / exe
            if cand.exists():
                return EngineStatus(True, executable=cand)
        return EngineStatus(False, message="component not installed")

    def scores(self) -> List[Dict[str, Any]]:
        return [{"key": "score", "unit": "kcal/mol", "direction": "lower_better", "primary": True, "typical": {"low": -12.0, "high": -3.0},
                 "uncertainty_note": "Vina scores are not on the AutoDock 4 scale (not verified on a Ligandry computer)"}]

    def limits(self, prefix: Path, data_dir: Optional[Path] = None) -> Dict[str, Any]:
        """Box ceilings per variant from the upstream README (a compile switch), unverified here; no torsion or atom limit is documented."""
        return {**unknown_limits(), "max_edge_A": dict(BOX_LIMIT_A), "source": "engine_docs", "evidence": UNVERIFIED}

    def constraints(self) -> List[Dict[str, Any]]:
        return [{"id": "box_edge_A", "max_by_variant": dict(BOX_LIMIT_A), "unit": "Å", "source": "engine_docs",
                 "evidence": UNVERIFIED, "basis": "upstream README; tied to a compile switch (engine-params 3.3)"},
                {"id": "thread", "max_advised": THREAD_MAX_ADVISED, "default_by_variant": dict(THREAD_DEFAULT),
                 "source": "engine_docs", "evidence": ENGINE_DOCS, "basis": "upstream README: preferably less than 10000"}]

    def schema(self) -> Dict[str, Any]:
        return annotate(self.id, {"type": "object", "properties": {
            "variant": {"type": "string", "enum": list(VARIANTS), "default": "AutoDock-Vina-GPU-2.1"},
            "thread": {"type": "integer", "default": 8000, "minimum": 1, "maximum": 10000,
                       "title": "Parallel GPU lanes"},
            "search_depth": {"type": "integer", "minimum": 1,
                             "title": "Search depth (blank = automatic heuristic)"},
            "num_modes": {"type": "integer", "default": 9},
            "opencl_binary_path": {"type": "string", "title": "Directory with the OpenCL kernel binaries"},
            "seed": {"type": "integer", "minimum": 0},
        }})

    def build_command(self, job: JobSpec, executable: Path) -> List[str]:
        if job.box is None:
            raise ValueError("vina-gpu requires a docking box")
        if job.ligand.path is None:
            raise ValueError("vina-gpu requires a prepared PDBQT ligand")
        p = job.params
        (cx, cy, cz), (sx, sy, sz) = job.box.center, job.box.size
        cmd = [str(executable), "--receptor", str(job.receptor), "--ligand", str(job.ligand.path),
               "--output_directory", str(job.workdir),
               "--center_x", str(cx), "--center_y", str(cy), "--center_z", str(cz),
               "--size_x", str(sx), "--size_y", str(sy), "--size_z", str(sz),
               "--thread", str(p.get("thread", 8000)), "--num_modes", str(p.get("num_modes", 9))]
        if p.get("search_depth"):
            cmd += ["--search_depth", str(p["search_depth"])]
        if p.get("opencl_binary_path"):
            cmd += ["--opencl_binary_path", str(p["opencl_binary_path"])]
        if p.get("seed") is not None:
            cmd += ["--seed", str(int(p["seed"]))]
        return cmd

    def parse(self, job: JobSpec, stdout: str) -> Result:
        out = job.workdir / f"{job.ligand.path.stem}_out.pdbqt"        # type: ignore[union-attr]
        if not out.exists():
            return Result(job.ligand.name, self.id, error=f"missing output {out.name}")
        energies = [float(v) for v in _VINA.findall(out.read_text(errors="ignore"))]
        if not energies:
            return Result(job.ligand.name, self.id, error="no VINA RESULT records in output")
        return Result(job.ligand.name, self.id, score=min(energies), pose_path=out,
                      extras={"n_poses": float(len(energies))})


register(VinaGPU())
