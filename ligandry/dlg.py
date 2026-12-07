"""AutoDock-GPU DLG parsing: best energy, Ki, clusters, energy terms, the RMSD table, seeds, budgets and docked poses.

Line-based parser parameterised for arbitrary controls and ranking cutoffs. Formats verified against
real AutoDock-GPU v1.5.3 and v1.6 output (see tests/data/dlg and the budget-capped fixture).

Nothing here rewrites what the engine said: the stop reason is derived from the engine's own counters and
carries them, and a DLG without its closing `Run time` line is reported as incomplete, never as a result.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple, Union

R_KCAL = 1.98719e-3          # kcal/(mol K)
T_KELVIN = 298.15
SCORE_UNCERTAINTY_KCAL = 2.0  # the usual statement for AutoDock scores; drives the Ki range
NOT_CONVERGED_REASONS = ("evaluation_cap", "generation_cap")   # `stop_reason()` values: a limit, not the engine's own convergence test, ended the search


def ended_at_limit(stop: Any) -> Optional[bool]:
    """From a stored `stop_reason()` document: True if a limit ended the search, False if the engine's own convergence test did,
    None if the engine did not say (so a screen of engines that say nothing is never called converged or unconverged)."""
    reason = stop.get("reason") if isinstance(stop, dict) else None
    if reason in (None, "unknown"):
        return None
    return reason in NOT_CONVERGED_REASONS

_ENERGY = re.compile(r"Estimated Free Energy of Binding\s*=\s*([+-]?\d+\.\d+)\s*kcal/mol")
_RUN = re.compile(r"DOCKED:\s*USER\s+Run\s*=\s*(\d+)")
_MODEL = re.compile(r"DOCKED:\s*MODEL\s+(\d+)")
_INT = {
    "n_atoms": re.compile(r"^Number of atoms:\s+(\d+)"),
    "rotatable_bonds": re.compile(r"^Number of rotatable bonds:\s+(\d+)"),
    "ligand_rotatable_bonds": re.compile(r"^Number of ligand rotatable bonds:\s+(\d+)"),
    "flexres_rotatable_bonds": re.compile(r"^Number of flexres rotatable bonds:\s+(\d+)"),
    "n_atom_types": re.compile(r"^Number of atom types:\s+(\d+)"),
    "n_runs": re.compile(r"^Number of runs:\s+(\d+)"),
    "evals_set": re.compile(r"^Number of energy evaluations:\s+(\d+)"),
    "generations_max": re.compile(r"^Number of generations:\s+(\d+)"),
    "evals_performed": re.compile(r"^Number of energy evaluations performed:\s+(\d+)"),
    "generations_used": re.compile(r"^Number of generations used:\s+(\d+)"),
}
# The closing line of a DLG. AutoDock-GPU times a job with the wall clock (`gettimeofday`). On a WSL2 host that clock is stepped
# back by 1 to 2 s about every 30 s (measured on Ligandry's own log stamps, which go backwards: 116 steps in 84 of 216 runs,
# a median of 30.5 s apart), so a job that a step lands in comes out shorter than it was and, when the step is the larger,
# negative: the engine itself writes `Run time -0.034 sec`. The line is the engine's closing mark whatever its number says:
# completeness is the line, and `run_time_s` is the number as written (wrong for the one job in seventeen a step landed in).
_SECONDS = r"[+-]?(?:\d+\.?\d*|\.\d+)"
_RUN_TIME = re.compile(rf"^Run time\s+({_SECONDS})\s*sec")
_VERSION = re.compile(r"^AutoDock-GPU version:\s+(\S+)")
_SEED = re.compile(r"^Random seed:\s+(.+?)\s*$")
_VEC = r"([+-]?[\d.]+),\s*([+-]?[\d.]+),\s*([+-]?[\d.]+)"
_GRID_CENTER = re.compile(rf"^Grid center \(x, y, z\):\s+{_VEC}")
_GRID_SIZE = re.compile(rf"^Grid size \(x, y, z\):\s+{_VEC}")
_LIGAND_NAME = re.compile(r"^Ligand name:\s+(.+?)\s*$")
_NUM = r"([+-]?\d+\.\d+)"
_CLUSTER_ROW = re.compile(rf"^\s*(\d+)\s*\|\s*{_NUM}\s*\|\s*(\d+)\s*\|\s*{_NUM}\s*\|\s*(\d+)\s*\|")
_RMSD_ROW = re.compile(rf"^\s*(\d+)\s+(\d+)\s+(\d+)\s+{_NUM}\s+{_NUM}\s+{_NUM}\s+RANKING")
_BREAKDOWN = {
    "intermolecular": re.compile(r"Final Intermolecular Energy\s*=\s*([+-]?\d+\.\d+)"),
    "vdw_hbond_desolv": re.compile(r"vdW \+ Hbond \+ desolv Energy\s*=\s*([+-]?\d+\.\d+)"),
    "electrostatic": re.compile(r"Electrostatic Energy\s*=\s*([+-]?\d+\.\d+)"),
    "internal": re.compile(r"Final Total Internal Energy\s*=\s*([+-]?\d+\.\d+)"),
    "torsional": re.compile(r"Torsional Free Energy\s*=\s*([+-]?\d+\.\d+)"),
    "unbound": re.compile(r"Unbound System's Energy\s*=\s*([+-]?\d+\.\d+)"),
}


def estimate_ki(delta_g_kcal: Optional[float]) -> Optional[float]:
    """Ki in mol/L from a binding free energy: exp(dG / RT). None when dG is missing or not finite.

    AutoDock scores carry roughly +/- 2 kcal/mol of error: exp(2 / RT) = 29, so Ki is uncertain by about 30-fold either way
    (exp(4 / RT) = 855, about 860-fold, from the low end of the range to the high end).
    """
    if delta_g_kcal is None or not math.isfinite(delta_g_kcal):
        return None
    try:
        return math.exp(delta_g_kcal / (R_KCAL * T_KELVIN))
    except OverflowError:
        return math.inf


def ki_range(delta_g_kcal: Optional[float], uncertainty: float = SCORE_UNCERTAINTY_KCAL) -> Optional[Tuple[float, float, float]]:
    """(low, value, high) Ki in mol/L for dG +/- `uncertainty`; None when there is no finite value."""
    centre = estimate_ki(delta_g_kcal)
    if centre is None or delta_g_kcal is None:
        return None
    return (estimate_ki(delta_g_kcal - uncertainty) or 0.0, centre, estimate_ki(delta_g_kcal + uncertainty) or math.inf)


_KI_UNITS = ((1e-9, 1e12, "pM"), (1e-6, 1e9, "nM"), (1e-3, 1e6, "µM"), (1.0, 1e3, "mM"))


def format_ki(ki_molar: Optional[float]) -> str:
    """A Ki with two significant digits and the unit its rounded number needs (`700 nM`, `1 µM`).

    A docking score is good to about 2 kcal/mol, thirty-fold either way on Ki (UX_SPEC 8.11): a third digit, or the
    `696.22 nM` this printed before, claims a precision the number does not have. The rounded number picks the unit,
    so 999.6 nM reads `1 µM`, never `1000 nM`.
    """
    if ki_molar is None:
        return "N/A"
    for i, (limit, scale, unit) in enumerate(_KI_UNITS):
        if ki_molar < limit:
            value = float(f"{ki_molar * scale:.2g}")
            if value >= 1000 and i + 1 < len(_KI_UNITS):
                value, unit = float(f"{ki_molar * _KI_UNITS[i + 1][1]:.2g}"), _KI_UNITS[i + 1][2]
            return f"{value:g} {unit}"
    return "> 1 M (non-binder)"


@dataclass
class Cluster:
    rank: int
    lowest_energy: float
    run: int
    mean_energy: float
    size: int


@dataclass
class RmsdRow:
    rank: int
    sub_rank: int
    run: int
    energy: float
    cluster_rmsd: float          # angstrom, to the cluster's lowest-energy pose
    reference_rmsd: float        # angstrom, to the input ligand position (meaningful only after a redock)


@dataclass
class DlgResult:
    name: str
    best_energy: float                           # kcal/mol, lowest estimated free energy of binding
    best_run: int
    n_runs: int
    energies: Dict[int, float] = field(default_factory=dict)    # run -> estimated free energy
    clusters: List[Cluster] = field(default_factory=list)
    breakdown: Dict[str, float] = field(default_factory=dict)   # energy terms of the best run
    breakdowns: Dict[int, Dict[str, float]] = field(default_factory=dict)   # energy terms of every run
    rmsd_table: List[RmsdRow] = field(default_factory=list)
    model_order: List[int] = field(default_factory=list)        # run numbers in the order their DOCKED blocks appear
    n_atoms: Optional[int] = None
    rotatable_bonds: Optional[int] = None        # the total the engine moved (ligand + flexible residues)
    ligand_rotatable_bonds: Optional[int] = None  # printed only when flexible residues are present
    flexres_rotatable_bonds: Optional[int] = None
    n_atom_types: Optional[int] = None
    run_time_s: Optional[float] = None
    grid_center: Optional[Tuple[float, float, float]] = None
    grid_size: Optional[Tuple[float, float, float]] = None      # angstrom
    version: Optional[str] = None
    seeds: List[int] = field(default_factory=list)
    evals_set: Optional[int] = None              # the budget the engine announced for this ligand
    generations_max: Optional[int] = None
    evals_performed: Optional[int] = None
    generations_used: Optional[int] = None
    complete: bool = True                        # the closing `Run time` line was present

    @property
    def ki_molar(self) -> Optional[float]:
        return estimate_ki(self.best_energy)

    @property
    def top_cluster_size(self) -> int:
        return self.clusters[0].size if self.clusters else 1

    @property
    def ligand_torsions(self) -> Optional[int]:
        """Free bonds of the ligand itself (I2): the engine's ligand line when flexible residues share the budget."""
        if self.ligand_rotatable_bonds is not None:
            return self.ligand_rotatable_bonds
        return self.rotatable_bonds

    def stop_reason(self) -> Dict[str, object]:
        """Why the search ended, derived from the engine's own counters and labelled as such.

        AutoDock-GPU prints the same closing line whether AutoStop ended the search or the evaluation budget did,
        so `reason` is a derivation; `basis` says so and the counters it used travel with it (L7).
        """
        counters = {"evals_performed": self.evals_performed, "evals_set": self.evals_set,
                    "generations_used": self.generations_used, "generations_max": self.generations_max}
        if self.evals_performed is None or self.evals_set is None:
            return {"reason": "unknown", "text": "the DLG has no evaluation counters", **counters,
                    "basis": "derived from the DLG counters"}
        if self.evals_performed >= self.evals_set:
            reason, text = "evaluation_cap", "evaluation limit reached, not converged"
        elif self.generations_max is not None and (self.generations_used or 0) >= self.generations_max:
            reason, text = "generation_cap", "generation limit reached, not converged"
        else:
            reason, text = "autostop", "stopped by AutoStop (the engine's own convergence test)"
        return {"reason": reason, "text": text, **counters, "basis": "derived from the DLG counters"}


def _read(source: Union[str, Path]) -> Tuple[str, str]:
    """(text, default name). A path is read; a string containing a newline is treated as DLG text."""
    if isinstance(source, str) and "\n" in source:
        return source, "ligand"
    path = Path(source)
    return path.read_text(encoding="utf-8", errors="ignore"), path.stem


def is_dlg_complete(source: Union[str, Path]) -> bool:
    """A DLG counts as finished only when the engine wrote its closing timing line (a truncated file is not a result)."""
    text, _ = _read(source)
    tail = text[-4000:]
    return any(_RUN_TIME.match(line) for line in tail.splitlines())


def parse_dlg(source: Union[str, Path]) -> Optional[DlgResult]:
    """Parse one DLG (a path or the file's text). Returns None when it holds no docking result."""
    text, default_name = _read(source)
    header: Dict[str, object] = {}
    energies: Dict[int, float] = {}
    clusters: List[Cluster] = []
    rmsd_rows: List[RmsdRow] = []
    breakdowns: Dict[int, Dict[str, float]] = {}
    model_order: List[int] = []
    current_run: Optional[int] = None
    name = default_name
    section = ""

    for line in text.splitlines():
        if line.startswith("DOCKED:"):
            m = _RUN.match(line)
            if m:
                current_run = int(m.group(1))
                model_order.append(current_run)
                continue
            if current_run is None or "USER" not in line[:14]:
                continue
            m = _ENERGY.search(line)
            if m:
                energies[current_run] = float(m.group(1))
                continue
            for key, pat in _BREAKDOWN.items():
                m = pat.search(line)
                if m:
                    breakdowns.setdefault(current_run, {})[key] = float(m.group(1))
                    break
            continue
        if "CLUSTERING HISTOGRAM" in line:
            section = "histogram"
            continue
        if "RMSD TABLE" in line:
            section = "rmsd"
            continue
        if section == "histogram":
            m = _CLUSTER_ROW.match(line)
            if m:
                clusters.append(Cluster(int(m.group(1)), float(m.group(2)), int(m.group(3)),
                                        float(m.group(4)), int(m.group(5))))
            continue
        if section == "rmsd":
            m = _RMSD_ROW.match(line)
            if m:
                rmsd_rows.append(RmsdRow(int(m.group(1)), int(m.group(2)), int(m.group(3)), float(m.group(4)),
                                         float(m.group(5)), float(m.group(6))))
                continue
            m = _RUN_TIME.match(line)
            if m:
                header["run_time_s"] = float(m.group(1))
                header["complete"] = True
            continue
        for key, pat in _INT.items():
            m = pat.match(line)
            if m and key not in header:
                header[key] = int(m.group(1))
        m = _RUN_TIME.match(line)
        if m:
            header["run_time_s"] = float(m.group(1))
            header["complete"] = True
        m = _VERSION.match(line)
        if m:
            header["version"] = m.group(1)
        m = _SEED.match(line)
        if m:
            header["seeds"] = [int(s) for s in re.findall(r"-?\d+", m.group(1))]
        m = _GRID_CENTER.match(line)
        if m:
            header["grid_center"] = tuple(float(v) for v in m.groups())
        m = _GRID_SIZE.match(line)
        if m:
            header["grid_size"] = tuple(float(v) for v in m.groups())
        m = _LIGAND_NAME.match(line)
        if m:
            name = Path(m.group(1)).name

    if clusters:                      # the histogram is AutoDock's own summary: cluster 1 holds the lowest energy
        best_energy, best_run = clusters[0].lowest_energy, clusters[0].run
    elif energies:
        best_run = min(energies, key=energies.get)
        best_energy = energies[best_run]
    else:
        return None
    ints = {k: header.get(k) for k in _INT}
    return DlgResult(
        name=name, best_energy=best_energy, best_run=best_run,
        n_runs=int(ints["n_runs"] or len(energies) or 1), energies=energies, clusters=clusters,
        breakdown=breakdowns.get(best_run, {}), breakdowns=breakdowns, rmsd_table=rmsd_rows, model_order=model_order,
        n_atoms=ints["n_atoms"], rotatable_bonds=ints["rotatable_bonds"],                     # type: ignore[arg-type]
        ligand_rotatable_bonds=ints["ligand_rotatable_bonds"],                               # type: ignore[arg-type]
        flexres_rotatable_bonds=ints["flexres_rotatable_bonds"], n_atom_types=ints["n_atom_types"],  # type: ignore[arg-type]
        run_time_s=header.get("run_time_s"), grid_center=header.get("grid_center"),         # type: ignore[arg-type]
        grid_size=header.get("grid_size"), version=header.get("version"),                   # type: ignore[arg-type]
        seeds=list(header.get("seeds", [])), evals_set=ints["evals_set"],                    # type: ignore[arg-type]
        generations_max=ints["generations_max"], evals_performed=ints["evals_performed"],    # type: ignore[arg-type]
        generations_used=ints["generations_used"], complete=bool(header.get("complete", False)))  # type: ignore[arg-type]


def extract_pose(source: Union[str, Path], run: int) -> Optional[str]:
    """PDBQT text of one run's docked pose (the `DOCKED:` block without its USER comment lines).

    Meeko's `REMARK SMILES` and index-map lines are kept, so the pose can be rebuilt with bond orders later.
    """
    text, _ = _read(source)
    lines: List[str] = []
    active = False
    for line in text.splitlines():
        m = _MODEL.match(line)
        if m:
            active = int(m.group(1)) == run
        if not active or not line.startswith("DOCKED:") or line.startswith("DOCKED: USER"):
            continue
        lines.append(line[8:] if line.startswith("DOCKED: ") else line[7:])
        if line.startswith("DOCKED: ENDMDL"):
            break
    return "\n".join(lines) + "\n" if lines else None


def benchmark(results: Iterable[DlgResult], control: Optional[float] = None) -> List[dict]:
    """Rank by best energy and compare with a control energy (kcal/mol), if given.

    `delta_delta_g` is the ligand's energy minus the control's, so negative means better than the control.
    """
    ranked = sorted(results, key=lambda r: r.best_energy)
    out = []
    for i, r in enumerate(ranked, 1):
        row = {"rank": i, "name": r.name, "best_energy": r.best_energy, "ki": format_ki(r.ki_molar),
               "rotatable_bonds": r.rotatable_bonds, "top_cluster_size": r.top_cluster_size}
        if control is not None:
            row["delta_delta_g"] = round(r.best_energy - control, 2)
            row["beats_control"] = r.best_energy < control
        out.append(row)
    return out


def scan_directory(directory: Union[str, Path], control: Optional[str] = None) -> dict:
    """Parse every *.dlg in a directory and benchmark against the DLG named `control` (file stem), if any."""
    parsed = [r for r in (parse_dlg(p) for p in sorted(Path(directory).glob("*.dlg"))) if r is not None]
    control_result = next((r for r in parsed if control and r.name == control), None)
    hits = [r for r in parsed if r is not control_result]
    rows = benchmark(hits, control_result.best_energy if control_result else None)
    return {"total": len(hits), "control": control_result, "results": rows,
            "hits_beating_control": sum(1 for r in rows if r.get("beats_control"))}
