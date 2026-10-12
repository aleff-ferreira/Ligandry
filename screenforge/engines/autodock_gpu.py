"""AutoDock-GPU adapter (consumes PDBQT ligands and AutoGrid4 maps)."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, List

from .base import Engine, EngineStatus, JobSpec, Result, register

_DG = re.compile(r"Estimated Free Energy of Binding\s*=\s*(-?\d+\.\d+)\s*kcal/mol")
_RT_KCAL_298 = 0.592


class AutoDockGPU(Engine):
    id = "autodock-gpu"
    name = "AutoDock-GPU"
    component = "autodock-gpu"
    capabilities = frozenset({"needs_pdbqt", "needs_grid_maps", "returns_pose"})

    def detect(self, prefix: Path) -> EngineStatus:
        exe = prefix / "components" / self.component / "autodock_gpu"
        if not exe.exists():
            return EngineStatus(False, message="component not installed")
        return EngineStatus(True, executable=exe)

    def schema(self) -> Dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "nrun": {"type": "integer", "default": 20, "minimum": 1, "title": "LGA runs"},
                "heuristics": {"type": "boolean", "default": True, "title": "Dynamic heuristics"},
                "nev": {"type": "integer", "default": 2_500_000, "title": "Max score evaluations"},
                "ngen": {"type": "integer", "default": 42_000, "title": "Max generations"},
                "autostop": {"type": "boolean", "default": True},
                "device": {"type": "integer", "default": 1, "title": "GPU device (1-based)"},
            },
        }

    def build_command(self, job: JobSpec, executable: Path) -> List[str]:
        p = {**{"nrun": 20, "heuristics": True, "autostop": True, "device": 1}, **job.params}
        maps_fld = job.params.get("maps_fld")
        if not maps_fld:
            raise ValueError("autodock-gpu requires 'maps_fld' (AutoGrid4 .maps.fld) in params")
        if job.ligand.path is None:
            raise ValueError("autodock-gpu requires a prepared PDBQT ligand path")
        cmd = [str(executable), "--ffile", str(maps_fld), "--lfile", str(job.ligand.path),
               "--nrun", str(p["nrun"]), "--devnum", str(p["device"]),
               "--resnam", str(job.workdir / job.ligand.name),
               "--heuristics", "1" if p["heuristics"] else "0",
               "--autostop", "1" if p["autostop"] else "0"]
        if not p["heuristics"]:
            cmd += ["--nev", str(p.get("nev", 2_500_000)), "--ngen", str(p.get("ngen", 42_000))]
        return cmd

    def parse(self, job: JobSpec, stdout: str) -> Result:
        energies = [float(m) for m in _DG.findall(stdout)]
        dlg = job.workdir / f"{job.ligand.name}.dlg"
        if not energies and dlg.exists():
            energies = [float(m) for m in _DG.findall(dlg.read_text(errors="ignore"))]
        if not energies:
            return Result(job.ligand.name, self.id, error="no binding energies found in output")
        best = min(energies)
        import math
        ki_uM = math.exp(best / _RT_KCAL_298) * 1e6
        return Result(job.ligand.name, self.id, score=best, pose_path=dlg if dlg.exists() else None,
                      extras={"ki_uM": ki_uM, "n_poses": float(len(energies))})


register(AutoDockGPU())
