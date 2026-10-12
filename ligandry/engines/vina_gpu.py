"""AutoDock-Vina-GPU 2.1 adapter (OpenCL). Also drives the QuickVina2/QuickVina-W GPU variants."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, List

from .base import Engine, EngineStatus, JobSpec, Result, register

_VINA = re.compile(r"REMARK VINA RESULT:\s+(-?\d+\.\d+)")
VARIANTS = {
    "AutoDock-Vina-GPU-2.1": "AutoDock-Vina-GPU-2-1",
    "QuickVina2-GPU-2.1": "QuickVina2-GPU-2-1",
    "QuickVina-W-GPU-2.1": "QuickVina-W-GPU-2-1",
}


class VinaGPU(Engine):
    id = "vina-gpu"
    name = "AutoDock-Vina-GPU 2.1"
    component = "vina-gpu"
    capabilities = frozenset({"needs_box", "needs_pdbqt", "returns_pose", "opencl"})

    def detect(self, prefix: Path) -> EngineStatus:
        base = prefix / "components" / self.component / "Vina-GPU-2.1"
        for folder, exe in VARIANTS.items():
            cand = base / folder / exe
            if cand.exists():
                return EngineStatus(True, executable=cand)
        return EngineStatus(False, message="component not installed")

    def schema(self) -> Dict[str, Any]:
        return {"type": "object", "properties": {
            "variant": {"type": "string", "enum": list(VARIANTS), "default": "AutoDock-Vina-GPU-2.1"},
            "thread": {"type": "integer", "default": 8000, "minimum": 1, "maximum": 10000,
                       "title": "Parallel GPU lanes"},
            "search_depth": {"type": "integer", "minimum": 1,
                             "title": "Search depth (blank = automatic heuristic)"},
            "num_modes": {"type": "integer", "default": 9},
            "opencl_binary_path": {"type": "string", "title": "Directory with the OpenCL kernel binaries"},
        }}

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
