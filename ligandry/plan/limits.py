"""Engine limits (free bonds, atoms, atom types): probed on the installed build, else read from its headers, else a table.

The interface never contains a limit (UX_SPEC L2, FX-5): it prints what this module returns, with its source and date.
Sources in order of trust (flexibility.md 6.6): a probe that runs the real binary on hand-built PDBQT files with N and N+1
torsions and N and N+1 atoms (about a second per batch), the engine's own source headers when the source tree is in the
component directory, and a table keyed by engine version that is marked unverified. The result is stored with the engine
under `<data dir>/engines/<engine id>/limits.json` so a plan does not re-probe.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

TABLE = {                                        # unverified unless the probe or the headers confirm it
    "autodock-gpu": {"v1.6": {"max_torsions": 57, "max_atoms": 256, "max_atom_types": 32, "max_grid_points": 256},
                     "v1.5": {"max_torsions": 32, "max_atoms": 256, "max_atom_types": 32, "max_grid_points": 256}},
    "boltz2": {"*": {"max_atoms": 128}},         # affinity head, from api-map.md (not re-checked)
}
QUALITY_BANDS = {                                # docking gets less reliable above these free-bond counts (engine README, owner's measurement)
    "autodock-gpu": {"caution": 15, "unreliable": 25, "evidence": "engine_docs"},
    "gnina": {"caution": 15, "unreliable": 25, "evidence": "estimate"},
    "vina-gpu": {"caution": 15, "unreliable": 25, "evidence": "unverified"},
}
MAX_SPACING = {"autodock-gpu": {"warn": 0.5, "max": 1.0}}   # AutoDock-GPU refuses spacing above 1.0 A (engine-params.md 5.6)
_HEADER = {"max_torsions": "MAX_NUM_OF_ROTBONDS", "max_atoms": "MAX_NUM_OF_ATOMS", "max_atom_types": "MAX_NUM_OF_ATYPES",
           "max_grid_points": "MAX_NUM_GRIDPOINTS"}
_TOO_MANY_TORSIONS = re.compile(r"too many rotatable bonds \(more than (\d+)\)")
_TOO_MANY_ATOMS = re.compile(r"Maximum number of atoms is (\d+)")
_VERSION = re.compile(r"AutoDock-GPU version:\s*(\S+)")
PROBE_START = {"torsions": 200, "atoms": 400}    # first probe, far above any build so the engine names its own limit
MAX_PROBE_LIMIT = 2000


@dataclass
class Limits:
    max_torsions: int
    max_atoms: int
    max_atom_types: int
    source: str                                  # "probe" | "headers" | "table"
    engine_version: str
    checked_at: str
    verified: bool = False
    max_grid_points: Optional[int] = None
    atom_types_source: Optional[str] = None      # the probe does not test atom types: where that number came from
    notes: List[str] = None                      # type: ignore[assignment]

    def __post_init__(self) -> None:
        if self.notes is None:
            self.notes = []

    def to_dict(self) -> dict:
        return asdict(self)


class ProbeFailed(RuntimeError):
    """The engine did not say what its limit is; the caller falls back to the headers or the table."""


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def limits_file(data_dir: Path, engine_id: str) -> Path:
    return Path(data_dir) / "engines" / engine_id / "limits.json"


def load_limits(data_dir: Path, engine_id: str) -> Optional[Limits]:
    path = limits_file(data_dir, engine_id)
    if not path.is_file():
        return None
    try:
        return Limits(**json.loads(path.read_text()))
    except (ValueError, TypeError):
        return None


def save_limits(data_dir: Path, engine_id: str, limits: Limits) -> Path:
    path = limits_file(data_dir, engine_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(limits.to_dict(), indent=1))
    return path


def engine_version(executable: Path, env: Optional[Dict[str, str]] = None) -> str:
    try:
        proc = subprocess.run([str(executable), "--version"], capture_output=True, text=True, timeout=60,
                              env={**os.environ, **(env or {})}, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return "unknown"
    m = _VERSION.search(proc.stdout + proc.stderr)
    return m.group(1) if m else (proc.stdout.strip().splitlines() or ["unknown"])[0]


# ---- headers --------------------------------------------------------------------------------------------------------
def headers_limits(source_tree: Path, version: str) -> Optional[Limits]:
    """Limits read from AutoDock-GPU's `common/defines.h` when the installer kept the source tree (a source build)."""
    defines = Path(source_tree) / "common" / "defines.h"
    if not defines.is_file():
        return None
    text = defines.read_text(errors="ignore")
    found = {}
    for key, macro in _HEADER.items():
        m = re.search(rf"#define\s+{macro}\s+(\d+)", text)
        if m:
            found[key] = int(m.group(1))
    if not {"max_torsions", "max_atoms", "max_atom_types"} <= set(found):
        return None
    return Limits(found["max_torsions"], found["max_atoms"], found["max_atom_types"], "headers", version, now(),
                  verified=True, max_grid_points=found.get("max_grid_points"), atom_types_source="headers",
                  notes=[f"read from {defines}"])


# ---- table ----------------------------------------------------------------------------------------------------------
def table_limits(engine_id: str, version: str) -> Optional[Limits]:
    rows = TABLE.get(engine_id)
    if not rows:
        return None
    row = next((r for key, r in rows.items() if key != "*" and version.startswith(key)), None) or rows.get("*")
    if row is None or "max_torsions" not in row:
        return None
    return Limits(row["max_torsions"], row["max_atoms"], row.get("max_atom_types", 0), "table", version, now(),
                  verified=False, max_grid_points=row.get("max_grid_points"), atom_types_source="table",
                  notes=["from a table keyed by engine version, not checked on this build"])


# ---- the probe (AutoDock-GPU) ---------------------------------------------------------------------------------------
def _lattice(n: int, step: float = 1.5, side: int = 8) -> List[Tuple[float, float, float]]:
    """`n` points on a serpentine walk through a cubic lattice centred at the origin: consecutive points are `step` apart
    and the whole thing stays inside a cube of `side * step` angstrom, so any probe fits the synthetic grid."""
    if n > side ** 3:
        raise ValueError(f"at most {side ** 3} probe atoms")
    points = []
    half = (side - 1) * step / 2
    for z in range(side):
        for y in range(side):
            xs = range(side) if (y + z) % 2 == 0 else range(side - 1, -1, -1)
            for x in xs:
                points.append((x * step - half, y * step - half, z * step - half))
    return points[:n]


def _atom(i: int, xyz: Tuple[float, float, float]) -> str:
    x, y, z = xyz
    return f"ATOM  {i:5d}  C   LIG A   1    {x:8.3f}{y:8.3f}{z:8.3f}  1.00  0.00    +0.000 C "


def chain_pdbqt(n_branches: int) -> str:
    """A PDBQT whose torsion tree is a chain of `n_branches` nested BRANCH records (one carbon per branch)."""
    xyz = _lattice(n_branches + 2)
    lines = ["ROOT", _atom(1, xyz[0]), _atom(2, xyz[1]), "ENDROOT"]
    for k in range(n_branches):
        lines += [f"BRANCH {k + 2:3d} {k + 3:3d}", _atom(k + 3, xyz[k + 2])]
    for k in reversed(range(n_branches)):
        lines.append(f"ENDBRANCH {k + 2:3d} {k + 3:3d}")
    lines.append(f"TORSDOF {n_branches}")
    return "\n".join(lines) + "\n"


def rigid_pdbqt(n_atoms: int) -> str:
    """A rigid PDBQT with `n_atoms` carbons (0 BRANCH)."""
    xyz = _lattice(n_atoms)
    return "\n".join(["ROOT"] + [_atom(i + 1, p) for i, p in enumerate(xyz)] + ["ENDROOT", "TORSDOF 0"]) + "\n"


def synthetic_maps(directory: Path, npts: int = 40, spacing: float = 0.375, types: Tuple[str, ...] = ("C",)) -> Path:
    """An all-zero AutoGrid map set (`.maps.fld`, `.xyz`, one map per type plus `e` and `d`) big enough for the probes.
    The engine only needs maps that exist and parse; the probe never looks at energies."""
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    stem = "probe"
    points = (npts + 1) ** 3
    header = (f"GRID_PARAMETER_FILE {stem}.gpf\nGRID_DATA_FILE {stem}.maps.fld\nMACROMOLECULE {stem}.pdbqt\n"
              f"SPACING {spacing}\nNELEMENTS {npts} {npts} {npts}\nCENTER 0.000 0.000 0.000\n")
    labels = [f"{t}-affinity" for t in types] + ["Electrostatics", "Desolvation"]
    files = [f"{stem}.{t}.map" for t in types] + [f"{stem}.e.map", f"{stem}.d.map"]
    for name in files:
        (directory / name).write_text(header + "0.000\n" * points)
    half = npts * spacing / 2
    (directory / f"{stem}.maps.xyz").write_text("".join(f"{-half:.3f} {half:.3f}\n" for _ in range(3)))
    fld = [f"# AVS field file\n#\n# synthetic probe maps written by Ligandry\n#\n#SPACING {spacing}\n"
           f"#NELEMENTS {npts} {npts} {npts}\n#CENTER 0.000 0.000 0.000\n#MACROMOLECULE {stem}.pdbqt\n"
           f"#GRID_PARAMETER_FILE {stem}.gpf\n#\nndim=3\ndim1={npts + 1}\ndim2={npts + 1}\ndim3={npts + 1}\n"
           f"nspace=3\nveclen={len(files)}\ndata=float\nfield=uniform\n"]
    fld += [f"coord {i} file={stem}.maps.xyz filetype=ascii offset={2 * (i - 1)}\n" for i in (1, 2, 3)]
    fld += [f"label={label}\n" for label in labels]
    fld += [f"variable {i + 1} file={name} filetype=ascii skip=6\n" for i, name in enumerate(files)]
    (directory / f"{stem}.maps.fld").write_text("".join(fld))
    return directory / f"{stem}.maps.fld"


def run_probe_batch(executable: Path, env: Optional[Dict[str, str]], workdir: Path, ligands: Dict[str, str],
                    timeout: float = 180) -> Tuple[str, Dict[str, Optional[dict]]]:
    """Dock a batch of probe PDBQTs for a moment (`--nrun 1 --nev 1000`) and return the engine's log and, per probe, the
    DLG header counts it printed (None when the engine wrote no DLG for that probe)."""
    workdir = Path(workdir)
    (workdir / "ligands").mkdir(parents=True, exist_ok=True)
    fld = synthetic_maps(workdir / "maps")
    lines = [f"maps/{fld.name}"]
    for name, text in ligands.items():
        (workdir / "ligands" / f"{name}.pdbqt").write_text(text)
        lines += [f"ligands/{name}.pdbqt", name]
    (workdir / "filelist.txt").write_text("\n".join(lines) + "\n")
    cmd = [str(executable), "--filelist", "filelist.txt", "--nrun", "1", "--nev", "1000", "--heuristics", "0",
           "--autostop", "0", "--xmloutput", "0", "--gbest", "0", "--seed", "7"]
    try:
        proc = subprocess.run(cmd, cwd=workdir, capture_output=True, text=True, timeout=timeout,
                              env={**os.environ, **(env or {})}, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise ProbeFailed(f"the engine did not finish the probe batch within {timeout:.0f}s") from None
    except OSError as exc:
        raise ProbeFailed(f"cannot run {executable}: {exc}") from None
    log = (proc.stdout or "") + (proc.stderr or "")
    results: Dict[str, Optional[dict]] = {}
    for name in ligands:
        dlg = workdir / f"{name}.dlg"
        results[name] = _dlg_header(dlg.read_text(errors="ignore")) if dlg.is_file() else None
    return log, results


def _dlg_header(text: str) -> dict:
    out = {}
    for key, pattern in (("atoms", r"^Number of atoms:\s+(\d+)"), ("torsions", r"^Number of rotatable bonds:\s+(\d+)")):
        m = re.search(pattern, text, re.M)
        if m:
            out[key] = int(m.group(1))
    return out


def probe_autodock_gpu(executable: Path, env: Optional[Dict[str, str]], workdir: Path, timeout: float = 180,
                       atom_types: Optional[Tuple[int, str]] = None) -> Limits:
    """Find the torsion and atom ceilings of an AutoDock-GPU binary by asking it (flexibility.md 7.4).

    Batch 1 docks a chain far above any plausible ceiling: the engine prints its own limit in the rejection
    ("more than 57", "Maximum number of atoms is 256"). Batch 2 then runs N and N+1 torsions and N and N+1 atoms and
    requires N to dock and N+1 to be rejected with that message. `atom_types` is (count, source) from the headers or the
    table, because the probe does not test atom types.
    """
    workdir = Path(workdir)
    version = engine_version(executable, env)
    log, _ = run_probe_batch(executable, env, workdir / "batch1",
                             {"torsions_start": chain_pdbqt(PROBE_START["torsions"]),
                              "atoms_start": rigid_pdbqt(PROBE_START["atoms"])}, timeout)
    torsions, atoms = _TOO_MANY_TORSIONS.search(log), _TOO_MANY_ATOMS.search(log)
    if not torsions or not atoms:
        raise ProbeFailed("the engine accepted the oversized probes or did not name its limits; log tail: "
                          + " | ".join(log.strip().splitlines()[-3:]))
    n, m = int(torsions.group(1)), int(atoms.group(1))
    if not (0 < n < MAX_PROBE_LIMIT and 0 < m < MAX_PROBE_LIMIT):
        raise ProbeFailed(f"implausible limits in the engine's message: {n} torsions, {m} atoms")
    log2, results = run_probe_batch(executable, env, workdir / "batch2",
                                    {"tors_n": chain_pdbqt(n), "tors_n1": chain_pdbqt(n + 1),
                                     "atoms_m": rigid_pdbqt(m), "atoms_m1": rigid_pdbqt(m + 1)}, timeout)
    checks = {
        f"{n} torsions docked": (results["tors_n"] or {}).get("torsions") == n,
        f"{n + 1} torsions rejected": results["tors_n1"] is None and f"more than {n}" in log2,
        f"{m} atoms docked": (results["atoms_m"] or {}).get("atoms") == m,
        f"{m + 1} atoms rejected": results["atoms_m1"] is None and f"Maximum number of atoms is {m}" in log2,
    }
    failed = [name for name, ok in checks.items() if not ok]
    if failed:
        raise ProbeFailed("the N / N+1 check did not confirm the engine's message: " + ", ".join(failed))
    count, source = atom_types or (0, "unknown")
    messages = sorted({ln.strip() for ln in (log + log2).splitlines()
                       if _TOO_MANY_TORSIONS.search(ln) or _TOO_MANY_ATOMS.search(ln) or "too many atoms" in ln})
    return Limits(n, m, count, "probe", version, now(), verified=True, atom_types_source=source,
                  notes=[f"probed: {name}" for name in checks] + [f"engine said: {msg}" for msg in messages])


def engine_limits(prefix: Path, data_dir: Path, engine_id: str, probe: bool = False,
                  workdir: Optional[Path] = None) -> Optional[Limits]:
    """The limits to print for an engine: stored probe result, else headers, else table; None when nothing is known.

    With `probe=True` and an installed AutoDock-GPU, the real binary is probed and the result stored (install time, Doctor,
    `POST /api/engines/{id}/probe-limits`); a plan never probes on its own.
    """
    stored = load_limits(data_dir, engine_id)
    if stored and not probe:
        return stored
    if engine_id != "autodock-gpu":
        return stored or table_limits(engine_id, "*")
    from ..engines import REGISTRY
    engine = REGISTRY.get(engine_id)
    status = engine.detect(Path(prefix)) if engine else None
    exe = status.executable if status and status.installed else None
    version = engine_version(exe, engine.environment(Path(prefix))) if exe else "unknown"
    headers = headers_limits(Path(prefix) / "components" / engine_id / "src", version)
    fallback = headers or table_limits(engine_id, version)
    if probe and exe:
        import tempfile
        with tempfile.TemporaryDirectory(dir=str(workdir) if workdir else None, prefix="ligandry-probe-") as tmp:
            try:
                limits = probe_autodock_gpu(exe, engine.environment(Path(prefix)), Path(tmp), atom_types=(
                    (fallback.max_atom_types, fallback.atom_types_source or fallback.source) if fallback else None))
            except ProbeFailed as exc:
                if fallback:
                    fallback.notes.append(f"probe failed: {exc}")
                    save_limits(data_dir, engine_id, fallback)
                return fallback
        if fallback and fallback.max_grid_points:
            limits.max_grid_points = fallback.max_grid_points
        save_limits(data_dir, engine_id, limits)
        return limits
    return stored or fallback
