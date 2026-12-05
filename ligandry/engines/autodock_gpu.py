"""AutoDock-GPU adapter: one process docks a whole batch of PDBQT ligands against AutoGrid4 maps.

Batch mode (`--filelist`) loads the maps once and keeps the GPU saturated;
a process per ligand would pay the start-up and map-load cost every time. Each batch gets a self-contained
work directory (maps, ligands, file list), so it can also be synced to another host unchanged:

    <workdir>/maps/<receptor>.maps.fld, *.map      staged from `maps_fld`
    <workdir>/ligands/<name>.pdbqt                  staged from Ligand.path
    <workdir>/filelist.txt                          fld line, then `ligand` and `result name` per ligand
    <workdir>/<name>.dlg, <name>.xml                written by AutoDock-GPU (result name = ligand name)

Flags follow AutoDock-GPU v1.6 (`autodock_gpu -h`).

The engine's stdout is the only place some facts appear (verified on v1.6, fixture tests/data/adg_batch_stdout.log):
a ligand over the build's limits is refused with an `Error:` line and the process still exits 0; the search
budget warning ("The set number of evals is X% ...") is printed per job; and `Job #N took X sec` is the per-molecule
progress of a batch. `BatchLog` reads those lines as they arrive.
"""

from __future__ import annotations

import os
import re
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..dlg import DlgResult, estimate_ki, extract_pose, is_dlg_complete, parse_dlg
from ..runtime import cuda_environment
from .annotations import annotate
from . import adg_log
from .base import BatchEngine, BatchSpec, EngineStatus, JobSpec, Result, register, unknown_limits
from .evidence import ESTIMATE, NOTES_HOST

_FLD_FILE = re.compile(r"\bfile=(\S+)")
LS_METHODS = ("ad", "sw", "sd", "fire")          # ADADELTA (default), Solis-Wets, steepest descent, FIRE
TORSIONAL_TERM_KCAL = 0.2983                     # added to the score per written torsion (flexibility.md 4.8: 11.63/39, 4.18/14)
MAX_GRID_POINTS_PER_AXIS = 255                   # "Each dimension of the grid must be below 256" (engine-params 2.2.1)
MAX_SPACING_A = 1.0                              # "Grid spacing is larger than 1 A" is refused (engine-params A.2)
WARN_SPACING_A = 0.5                             # coarser maps lose accuracy (engine-params 2.2)
BIG_BOX_EDGE_A = 60.0                            # maps take minutes and hundreds of MB above this (engine-params 2.2.1)

_RUNNING = re.compile(r"^Running Job #(\d+):")
_SETUP_ERROR = re.compile(r"^Error in setup of Job #(\d+):")
_LIGAND_FILE = re.compile(r"^\(?\s*Ligand file:\s+(\S+)\s*\)?$")
_TOOK = re.compile(rf"^Job #(\d+) took ({adg_log.SECONDS}) sec")
_BUDGET = re.compile(r"Warning: The set number of evals is ([\d.]+)% of the uncapped heuristics estimate of (\d+) evals")
_EVALS_SET = re.compile(r"number of evaluations set to (\d+)")
_UNSUCCESSFUL = re.compile(r"^\s*Job \d+: (\S+)\s*$")


def stage(src: Path, dst: Path) -> None:
    """Make `src` visible at `dst`: a hard link when possible (maps are big), a copy otherwise."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        dst.unlink()
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def fld_map_files(fld: Path) -> List[str]:
    """File names an AutoGrid `.maps.fld` descriptor refers to (maps and the coordinate file)."""
    seen: List[str] = []
    for line in fld.read_text(errors="ignore").splitlines():
        if line.startswith(("variable", "coord")):
            m = _FLD_FILE.search(line)
            if m and m.group(1) not in seen:
                seen.append(m.group(1))
    return seen


def count_branches(pdbqt: Path) -> int:
    """Free bonds the engine will move: the `BRANCH` lines of the prepared file (FX-3), never `TORSDOF`."""
    return sum(1 for line in Path(pdbqt).read_text(errors="ignore").splitlines() if line.startswith("BRANCH"))


@dataclass
class LogEvent:
    kind: str                                    # started | finished | notice | error
    ligand: Optional[str] = None
    seconds: Optional[float] = None
    notice: Optional[Dict[str, Any]] = None
    text: Optional[str] = None


@dataclass
class BatchLog:
    """Incremental reader of AutoDock-GPU batch stdout: which ligand each job is, when it finished, what it warned.

    Jobs are set up by several threads, so an `Error:` line can land inside another job's block; the error is
    assigned when the engine names the failed job (`Error in setup of Job #N:` followed by its `Ligand file:` line).
    Ligands are identified by file name, because the closing summary numbers jobs from 0 and the setup lines from 1.
    """
    jobs: Dict[int, str] = field(default_factory=dict)          # job number -> ligand name
    finished: Dict[str, float] = field(default_factory=dict)    # ligand -> seconds the engine reported
    errors: Dict[str, List[str]] = field(default_factory=dict)  # ligand -> the engine's own lines, verbatim
    notices: Dict[str, List[Dict[str, Any]]] = field(default_factory=dict)
    evals_set: Dict[str, int] = field(default_factory=dict)
    unsuccessful: List[str] = field(default_factory=list)       # ligands the closing summary listed
    _current: Optional[int] = None
    _error_job: Optional[int] = None
    _pending_errors: List[str] = field(default_factory=list)
    _open_notice: Optional[Dict[str, Any]] = None
    _in_summary: bool = False

    @staticmethod
    def _name(ligand_file: str) -> str:
        return Path(ligand_file).stem

    def feed(self, line: str) -> List[LogEvent]:
        events: List[LogEvent] = []
        stripped = line.strip()
        m = _RUNNING.match(line)
        if m:
            self._current, self._error_job, self._open_notice = int(m.group(1)), None, None
            return events
        m = _SETUP_ERROR.match(line)
        if m:
            self._error_job, self._open_notice = int(m.group(1)), None
            return events
        if self._error_job is not None:
            if stripped.startswith("("):                         # the failed job's own description lines
                m = _LIGAND_FILE.match(stripped)
                if m:
                    name = self._name(m.group(1))
                    self.jobs[self._error_job] = name
                    self.errors.setdefault(name, []).extend(self._pending_errors)
                    self._pending_errors = []
                    events.append(LogEvent("error", name, text="\n".join(self.errors[name])))
                return events
            self._error_job = None                                # back to the running job's block
        if stripped.startswith("Error"):
            self._pending_errors.append(stripped)
            return events
        if stripped.startswith("Warning: The following jobs were not successful"):
            self._in_summary = True
            return events
        if self._in_summary:
            m = _UNSUCCESSFUL.match(line)
            if m:
                name = self._name(m.group(1))
                self.unsuccessful.append(name)
                if name not in self.errors:                       # refused without a reason line: still a failure
                    self.errors[name] = ["Warning: The following jobs were not successful: " + stripped]
                    events.append(LogEvent("error", name, text=self.errors[name][0]))
            return events
        current = self.jobs.get(self._current) if self._current is not None else None
        m = _LIGAND_FILE.match(stripped)
        if m and self._current is not None:
            name = self._name(m.group(1))
            self.jobs[self._current] = name
            events.append(LogEvent("started", name))
            return events
        m = _TOOK.match(line)
        if m:
            name = self.jobs.get(int(m.group(1)))
            if name is not None:
                self.finished[name] = float(m.group(2))
                events.append(LogEvent("finished", name, seconds=float(m.group(2))))
            self._open_notice = None
            return events
        m = _EVALS_SET.search(line)
        if m and current:
            self.evals_set[current] = int(m.group(1))
        m = _BUDGET.search(line)
        if m and current:
            notice = {"id": "ADG-BUDGET-CAP", "severity": "heads_up", "subject": {"kind": "ligand", "id": current},
                      "title": f"search budget capped at {m.group(1)}% of what this molecule needs",
                      "cause": stripped, "raw": stripped, "percent": float(m.group(1)),
                      "uncapped_estimate": int(m.group(2)), "fixes": [], "persistent": True}
            self.notices.setdefault(current, []).append(notice)
            self._open_notice = notice
            events.append(LogEvent("notice", current, notice=notice))
            return events
        if self._open_notice is not None and current and line.startswith("    ") and stripped:
            if stripped.startswith("Local-search"):
                self._open_notice = None
            else:                                                 # continuation lines of the same warning
                self._open_notice["raw"] += "\n" + stripped
                if stripped.startswith("AutoStop will not stop"):
                    self._open_notice["autostop"] = stripped
        return events


class AutoDockGPU(BatchEngine):
    id = "autodock-gpu"
    name = "AutoDock-GPU"
    short = "adg"
    component = "autodock-gpu"
    capabilities = frozenset({"needs_pdbqt", "needs_grid_maps", "returns_pose", "batch", "multi_gpu",
                              "flexible_residues"})
    ligand_formats = ("pdbqt",)
    stop_keeps_partial = True                     # a stopped batch keeps the ligands whose DLG is complete
    uses_cuda = True                              # the health check initialises CUDA through the runtime library
    device_param = "device"
    device_index_base = 1                         # `--devnum` counts GPUs from 1 (GNINA and DynamicBind from 0)
    device_kind = "index"
    HONOURS = {"free_bonds": "honoured", "opened_ring": "honoured", "frozen_bonds": "honoured", "rigid_body": "honoured",
               "protein": "honoured"}
    # ---- card facts (API_CONTRACT 4.16) ----
    runtime_model = "batch"                       # one process docks a whole batch
    needs_box = "required"
    protein_treatment = "rigid"
    metal_treatment = "plain_ion"                 # AutoDock4 scores a kept zinc as a charged sphere unless the receptor has AutoDock4Zn TZ atoms and maps
    molecule_treatment = "free_bonds_from_file"   # the BRANCH records of the prepared PDBQT are exactly what it moves
    pose_format, pose_collected, pose_frame = "pdbqt", True, "receptor"
    torsional_term_kcal_per_bond = TORSIONAL_TERM_KCAL
    QUALITY_CAUTION_FREE_BONDS = 15               # the engine README advises raising the budget from here (engine-params 3.1)
    QUALITY_UNRELIABLE_FREE_BONDS = 25            # seeds moved 1 to 2.3 kcal/mol for 16 to 26 free bonds (engine-params 3.1.3)

    def detect(self, prefix: Path) -> EngineStatus:
        exe = prefix / "components" / self.component / "autodock_gpu"
        if not exe.exists():
            return EngineStatus(False, message="component not installed")
        return EngineStatus(True, executable=exe)

    def environment(self, prefix: Path) -> Dict[str, str]:
        return cuda_environment(prefix)           # a no-op for the OpenCL build

    def parse_version(self, first_line: Optional[str]) -> Optional[str]:
        return adg_log.version(first_line or "")

    # ---- card facts (UX_SPEC 4.4) -------------------------------------------------------------------
    def scores(self) -> List[Dict[str, Any]]:
        return [{"key": "score", "unit": "kcal/mol", "direction": "lower_better", "primary": True, "typical": {"low": -12.0, "high": 0.0},
                 "uncertainty_note": f"AutoDock scores carry about 2 kcal/mol of uncertainty; between seeds the best energy of a "
                                     f"drug-like molecule moved 0.11 kcal/mol on average at 50 runs and 0.25 at 10 ({NOTES_HOST})"},
                {"key": "ki_uM", "unit": "µM", "direction": "lower_better", "primary": False, "typical": None,
                 "uncertainty_note": "derived from the score: about 2 kcal/mol of uncertainty is a roughly 30-fold range on Ki"},
                {"key": "top_cluster_size", "unit": "poses", "direction": "higher_better", "primary": False, "typical": None,
                 "uncertainty_note": None}]

    def constraints(self) -> List[Dict[str, Any]]:
        refused = f"refused by the engine with its own message ({NOTES_HOST})"
        return [{"id": "grid_points_per_axis", "max": MAX_GRID_POINTS_PER_AXIS, "unit": "points", "source": "engine_message",
                 "evidence": ESTIMATE, "basis": "a 96 Å edge at 0.375 Å: 'Each dimension of the grid must be below 256'; " + refused},
                {"id": "grid_spacing_A", "max": MAX_SPACING_A, "warn_above": WARN_SPACING_A, "unit": "Å", "source": "engine_message",
                 "evidence": ESTIMATE, "basis": "spacing 1.5: 'Grid spacing is larger than 1 A'; " + refused},
                {"id": "box_edge_A", "warn_above": BIG_BOX_EDGE_A, "unit": "Å", "source": "measurement", "evidence": ESTIMATE,
                 "basis": f"a 90 Å box took 203 s and 711 MB of maps on the TR protein ({NOTES_HOST})"},
                {"id": "torsional_term_kcal_per_free_bond", "value": TORSIONAL_TERM_KCAL, "unit": "kcal/mol", "source": "dlg",
                 "evidence": ESTIMATE, "basis": "DLG torsional free energies: 11.63/39, 4.18/14, 7.46/25, 3.58/12 (flexibility.md 4.8)"}]

    def limits(self, prefix: Path, data_dir: Optional[Path] = None) -> Dict[str, Any]:
        """The probed limits stored with the engine (`plan.limits`); else its headers or the build table, tagged as such."""
        return self._limits_document(prefix, data_dir) or unknown_limits()

    def quality_bands(self) -> Optional[Dict[str, Any]]:
        return {"caution_torsions": self.QUALITY_CAUTION_FREE_BONDS, "unreliable_torsions": self.QUALITY_UNRELIABLE_FREE_BONDS,
                "source": f"the engine README advises raising the budget from about 15 free bonds; seeds moved 1 to 2.3 kcal/mol "
                          f"for 16 to 26 free bonds at 20 runs ({NOTES_HOST})", "evidence": ESTIMATE}

    def timing(self, selftest: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        return self._notes_timing(0.3, 2.0, f"drug-like molecules at 20 runs; 20 to 100 s for 23 to 39 free bonds ({NOTES_HOST})")

    def schema(self) -> Dict[str, Any]:
        # `maps_fld` is not required: a run builds the maps from the protein and box unless maps are supplied.
        # The ranges are the ones the engine enforces (`host/src/getparameters.cpp`, `common/defines.h`, v1.6): outside them it prints its
        # own "Error: Value of --x must be ..." and stops before it docks anything. `--seed` is read with sscanf `%u` (an unsigned 32-bit number).
        return annotate(self.id, {"type": "object", "properties": {
            "maps_fld": {"type": "string", "title": "AutoGrid4 maps (.maps.fld)"},
            "flexres": {"type": "string", "title": "Flexible residues (PDBQT, applied to every ligand)"},
            "nrun": {"type": "integer", "default": 20, "minimum": 1, "maximum": 8192, "title": "LGA runs"},
            "lsmet": {"type": "string", "enum": list(LS_METHODS), "default": "ad",
                      "title": "Local search (ad = ADADELTA, sw = Solis-Wets, sd = steepest descent, fire)"},
            "heuristics": {"type": "boolean", "default": True, "title": "Ligand-based evaluation budget"},
            "heurmax": {"type": "integer", "default": 12_000_000, "minimum": 1, "maximum": 1_625_000_000, "title": "Heuristics: evaluation limit"},
            "nev": {"type": "integer", "minimum": 1, "maximum": 2_147_483_646, "title": "Max score evaluations per run (hard cap with heuristics)"},
            "ngen": {"type": "integer", "minimum": 1, "maximum": 16_249_999, "title": "Max generations per run"},
            "autostop": {"type": "boolean", "default": True},
            "asfreq": {"type": "integer", "default": 5, "minimum": 1, "maximum": 100, "title": "Autostop test frequency (generations)"},
            "stopstd": {"type": "number", "default": 0.15, "minimum": 0.01, "exclusiveMaximum": 2.0, "title": "Autostop tolerance (kcal/mol)"},
            "psize": {"type": "integer", "default": 150, "minimum": 2, "maximum": 2048, "title": "Population size"},
            "lsit": {"type": "integer", "default": 300, "minimum": 1, "maximum": 262_143, "title": "Local-search iterations"},
            "rmstol": {"type": "number", "default": 2.0, "title": "Clustering RMSD tolerance (Å)"},
            "gbest": {"type": "boolean", "default": True, "title": "Write the best pose as <name>-best.pdbqt"},
            "xmloutput": {"type": "boolean", "default": True},
            "device": {"type": "integer", "default": 1, "minimum": 1, "title": "GPU (1-based)"},
            "all_devices": {"type": "boolean", "default": False, "title": "Spread each batch over every GPU"},
            "seed": {"type": "integer", "minimum": 0, "maximum": 4_294_967_295},
        }})

    # ---- batch API -----------------------------------------------------------------------------
    def prepare_batch(self, batch: BatchSpec) -> None:
        fld_param = batch.params.get("maps_fld")
        if not fld_param:
            raise ValueError("autodock-gpu requires 'maps_fld' (the AutoGrid4 .maps.fld) in params")
        fld = Path(fld_param)
        if not fld.is_file():
            raise ValueError(f"maps file not found: {fld}")
        missing = [l.name for l in batch.ligands if l.path is None or not Path(l.path).is_file()]
        if missing:
            raise ValueError(f"autodock-gpu needs a prepared PDBQT file for every ligand; missing for: {missing[:5]}")
        wd = batch.workdir
        (wd / "ligands").mkdir(parents=True, exist_ok=True)
        # Keep the exact field used by this batch available for an audit of the finished screen.
        maps = wd / "maps"
        maps.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(fld, maps / fld.name)
        for name in fld_map_files(maps / fld.name):
            member = fld.parent / name
            if Path(name).name != name or member.resolve().parent != fld.parent.resolve() or not member.is_file():
                raise ValueError(f"{fld.name} refers to {name}, which is not a file next to it")
            shutil.copyfile(member, maps / name)
        lines = [f"maps/{fld.name}"]
        for lig in batch.ligands:
            stage(Path(lig.path), wd / "ligands" / f"{lig.name}.pdbqt")      # type: ignore[arg-type]
            lines += [f"ligands/{lig.name}.pdbqt", lig.name]
        (wd / "filelist.txt").write_text("\n".join(lines) + "\n")

    def working_directory(self, job: JobSpec, executable: Path) -> Optional[Path]:
        return job.workdir                         # the file list and every output name are relative to it

    def build_batch_command(self, batch: BatchSpec, executable: Path) -> List[str]:
        p = batch.params
        lsmet = p.get("lsmet", "ad")
        if lsmet not in LS_METHODS:
            raise ValueError(f"lsmet must be one of {LS_METHODS}")
        cmd = [str(executable), "--filelist", "filelist.txt", "--nrun", str(p.get("nrun", 20)), "--lsmet", lsmet,
               "--devnum", "all" if p.get("all_devices") else str(p.get("device", 1)),
               "--heuristics", "1" if p.get("heuristics", True) else "0",
               "--autostop", "1" if p.get("autostop", True) else "0",
               "--gbest", "1" if p.get("gbest", True) else "0",
               "--xmloutput", "1" if p.get("xmloutput", True) else "0"]
        if p.get("flexres"):
            cmd += ["--flexres", str(p["flexres"])]
        for flag in ("heurmax", "nev", "ngen", "asfreq", "stopstd", "psize", "lsit", "rmstol", "seed"):
            if flag == "heurmax" and not p.get("heuristics", True):
                continue                                      # the limit of the automatic budget: with the heuristics off there is none, and the Record names the command line
            if p.get(flag) is not None:
                cmd += [f"--{flag}", str(p[flag])]
        if not p.get("heuristics", True) and p.get("nev") is None:
            cmd += ["--nev", "2500000"]            # without heuristics AutoDock-GPU needs an explicit budget
        return cmd

    def log_reader(self) -> BatchLog:
        """A fresh stdout reader for one batch; the runner feeds it line by line (per-molecule progress and notices)."""
        return BatchLog()

    def parse_batch(self, batch: BatchSpec, stdout: str, log: Optional[BatchLog] = None) -> List[Result]:
        """One Result per ligand. `log` carries the engine's own error and warning lines when the runner read them;
        without it the stdout text is read once here, so a refused ligand still gets the engine's message."""
        if log is None:
            log = BatchLog()
            for line in stdout.splitlines():
                log.feed(line)
        return [self._result(batch.workdir, lig.name, log) for lig in batch.ligands]

    def parse_partial(self, batch: BatchSpec, log: Optional[BatchLog] = None) -> List[Result]:
        """After a stop: the ligands of this batch whose DLG the engine finished writing. The rest stay pending."""
        out = []
        for lig in batch.ligands:
            dlg = batch.workdir / f"{lig.name}.dlg"
            if dlg.is_file() and is_dlg_complete(dlg):
                out.append(self._result(batch.workdir, lig.name, log))
        return out

    @staticmethod
    def _result(workdir: Path, name: str, log: Optional[BatchLog] = None) -> Result:
        dlg = workdir / f"{name}.dlg"
        details: Dict[str, Any] = {}
        if log is not None and name in log.notices:
            details["notices"] = log.notices[name]
        if not dlg.is_file():
            quoted = log.errors.get(name) if log is not None else None
            if quoted:                                     # the engine's own refusal, verbatim (L7)
                return Result(name, AutoDockGPU.id, error="\n".join(quoted), extras={"_details": {**details, "code": "ADG-REFUSED"}})
            return Result(name, AutoDockGPU.id, error=f"no DLG produced for {name}", extras={"_details": details})
        parsed = parse_dlg(dlg)
        if parsed is None:
            return Result(name, AutoDockGPU.id, error="no docking result in the DLG", extras={"_details": details})
        if not parsed.complete:
            return Result(name, AutoDockGPU.id, error="the DLG is incomplete: the engine did not finish this molecule",
                          extras={"_details": {**details, "code": "ADG-DLG-TRUNCATED"}})
        best = workdir / f"{name}-best.pdbqt"
        extras: Dict[str, Any] = {
            "ki_uM": (estimate_ki(parsed.best_energy) or 0.0) * 1e6, "n_poses": float(parsed.n_runs),
            "n_clusters": float(len(parsed.clusters)), "top_cluster_size": float(parsed.top_cluster_size)}
        if parsed.clusters:
            extras["mean_energy"] = parsed.clusters[0].mean_energy
        if parsed.rotatable_bonds is not None:
            extras["rotatable_bonds"] = float(parsed.rotatable_bonds)
        if parsed.ligand_torsions is not None:
            extras["ligand_rotatable_bonds"] = float(parsed.ligand_torsions)
        if "torsional" in parsed.breakdown:
            extras["torsional_term_kcal"] = parsed.breakdown["torsional"]
            extras["score_without_torsional_term"] = round(parsed.best_energy - parsed.breakdown["torsional"], 2)
        if parsed.evals_performed is not None:
            extras["evals_performed"] = float(parsed.evals_performed)
        if parsed.evals_set is not None:
            extras["evals_set"] = float(parsed.evals_set)
        run_energies = [parsed.energies[r] for r in sorted(parsed.energies)]
        if run_energies:
            extras["run_energy_min"], extras["run_energy_max"] = min(run_energies), max(run_energies)
        extras["_details"] = {**details, **_dlg_details(parsed)}
        return Result(name, AutoDockGPU.id, score=parsed.best_energy, pose_path=best if best.is_file() else dlg,
                      extras=extras)

    # ---- single-ligand API (satisfies Engine; a batch of one) ----------------------------------
    def _single(self, job: JobSpec) -> BatchSpec:
        return BatchSpec(job.receptor, [job.ligand], job.workdir, job.box, dict(job.params))

    def prepare(self, job: JobSpec) -> None:
        self.prepare_batch(self._single(job))

    def build_command(self, job: JobSpec, executable: Path) -> List[str]:
        return self.build_batch_command(self._single(job), executable)

    def parse(self, job: JobSpec, stdout: str) -> Result:
        return self.parse_batch(self._single(job), stdout)[0]


def _dlg_details(parsed: DlgResult) -> Dict[str, Any]:
    """Facts for the record and the per-molecule page that are not numeric columns."""
    return {"engine_version": parsed.version, "seeds": parsed.seeds, "stop": parsed.stop_reason(),
            "flexres_rotatable_bonds": parsed.flexres_rotatable_bonds, "n_atoms": parsed.n_atoms,
            "n_atom_types": parsed.n_atom_types, "grid_center": parsed.grid_center, "grid_size": parsed.grid_size,
            "run_time_s": parsed.run_time_s, "best_run": parsed.best_run}


def best_pose_pdbqt(dlg: Path) -> Optional[str]:
    """PDBQT text of the best pose recorded in a DLG (for viewers and exports)."""
    parsed = parse_dlg(dlg)
    return extract_pose(dlg, parsed.best_run) if parsed else None


register(AutoDockGPU())
