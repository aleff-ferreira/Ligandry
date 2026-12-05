"""AutoGrid4 affinity maps for AutoDock-GPU: GPF writing, running AutoGrid and a content-addressed cache.

The box comes from the caller, ligand atom types come from the library being screened, and the cache key covers
everything that changes the maps. Sizes are in angstrom here; AutoGrid's own `npts` counts grid *intervals* (a map has
npts+1 points per axis, so an 80x70x70-interval box corresponds to 30 x 26.25 x 26.25 angstrom at 0.375 spacing).
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Tuple

from ..engines.base import Box
from .tools import PrepError, run_tool

DEFAULT_LIGAND_TYPES = ("A", "C", "HD", "N", "NA", "OA", "SA", "S")       # the thesis set: peptides and drug-like molecules
BSI_PARAMS = "boron-silicon-atom_par.dat"
BSI_TEXT = ("atom_par Si     4.10  0.200  35.8235  -0.00143  0.0  0.0  0  -1  -1  6\n"
            "atom_par B      3.84  0.155  29.6478  -0.00152  0.0  0.0  0  -1  -1  0\n")
_FILE = re.compile(r"\bfile=(\S+)")
_BANNER = re.compile(r"AutoGrid\s+(\d+\.\d+[\w.]*)")
_NEINT = re.compile(r"NEINT=(\d+)")
A_DIV = 128                                      # AutoGrid's distance-table resolution (entries per angstrom)
PAIR_TOLERANCE = 1e-3                            # of a pair of grid intervals: 0.001 A at 0.5 A spacing, above the four-decimal rounding of a snapped size
_CACHE_VERSION = "1"
_GLUE = re.compile(r"^(CG|G)\d+$")                # Meeko's ring-closure pseudo-atom types


@dataclass(frozen=True)
class GridSpec:
    center: Tuple[float, float, float]
    npts: Tuple[int, int, int]                       # AutoGrid intervals per axis (even); maps hold npts + 1 points
    spacing: float = 0.375

    @classmethod
    def from_box(cls, box: Box, spacing: float = 0.375) -> "GridSpec":
        # AutoGrid wants even counts. A size that is already a whole number of spacing pairs (`pocket.snap_size` rounds it to
        # four decimals) must not gain a pair from floating-point noise (8.4 / 0.3 is 28.000000000000004): the grid a run builds
        # is the box the page reported, for any spacing.
        npts = tuple(max(2, 2 * math.ceil(s / spacing / 2 - PAIR_TOLERANCE)) for s in box.size)
        return cls(tuple(float(c) for c in box.center), npts, spacing)             # type: ignore[arg-type]

    @property
    def size(self) -> Tuple[float, float, float]:
        """Box edge lengths in angstrom."""
        return tuple(n * self.spacing for n in self.npts)                           # type: ignore[return-value]


@dataclass
class GridMaps:
    fld: Path                                        # the .maps.fld descriptor AutoDock-GPU takes as --ffile
    ligand_types: Tuple[str, ...]
    grid: GridSpec
    provenance: Dict[str, object] = field(default_factory=dict)    # AutoGrid version and vdW/H-bond cutoff
    built: bool = False                              # `ensure_grid` ran AutoGrid for these maps (False: they were found in the cache)

    @property
    def directory(self) -> Path:
        return self.fld.parent


def pdbqt_atom_types(path: Path) -> List[str]:
    """Sorted AutoDock atom types used in a PDBQT file."""
    types = set()
    for line in Path(path).read_text(errors="ignore").splitlines():
        if line.startswith(("ATOM", "HETATM")) and len(line) > 77:
            types.add(line[77:].strip())
    types.discard("")
    return sorted(types)


def pdbqt_atom_positions(path: Path, types: Iterable[str]) -> List[Tuple[str, Tuple[float, float, float]]]:
    """(AutoDock type, (x, y, z)) of the atoms of a PDBQT file whose type is one of `types` (compared without case)."""
    wanted = {t.upper() for t in types}
    out: List[Tuple[str, Tuple[float, float, float]]] = []
    for line in Path(path).read_text(errors="ignore").splitlines():
        if line.startswith(("ATOM", "HETATM")) and len(line) > 77 and line[77:].strip().upper() in wanted:
            try:
                out.append((line[77:].strip(), (float(line[30:38]), float(line[38:46]), float(line[46:54]))))
            except ValueError:
                continue
    return out


def map_types(types: Iterable[str]) -> List[str]:
    """Ligand types that need an affinity map. Meeko's macrocycle glue (`CG0`, `G0`, ...) is left out: AutoGrid4 rejects
    them ("unknown ligand atom type CG0") and AutoDock-GPU scores `CG` atoms with the `C` map and ignores `G` [N]."""
    return sorted({t for t in types if t and not _GLUE.fullmatch(t)})


def write_gpf(path: Path, stem: str, grid: GridSpec, receptor_types: Sequence[str], ligand_types: Sequence[str]) -> None:
    """Write an AutoGrid parameter file in the layout of the thesis' `tr.gpf`."""
    lines = []
    if {"B", "Si"} & set(ligand_types):
        lines.append(f"parameter_file {BSI_PARAMS}")
        (path.parent / BSI_PARAMS).write_text(BSI_TEXT)
    lines += [f"npts {grid.npts[0]} {grid.npts[1]} {grid.npts[2]}",
              f"gridfld {stem}.maps.fld",
              f"spacing {grid.spacing:g}",
              f"receptor_types {' '.join(receptor_types)}",
              f"ligand_types {' '.join(ligand_types)}",
              f"receptor {stem}.pdbqt",
              f"gridcenter {grid.center[0]:.3f} {grid.center[1]:.3f} {grid.center[2]:.3f}",
              "smooth 0.5"]
    lines += [f"map {stem}.{t}.map" for t in ligand_types]
    lines += [f"elecmap {stem}.e.map", f"dsolvmap {stem}.d.map", "dielectric -0.1465"]
    path.write_text("\n".join(lines) + "\n")


def supplied_grid_hash(path: Path, expected: Optional[GridSpec] = None) -> str:
    """Check an AutoGrid field and fingerprint the descriptor and the files it names."""
    path = Path(path)
    try:
        if not path.is_absolute() or not path.name.endswith(".maps.fld"):
            raise ValueError("enter an absolute path to a .maps.fld file")
        body = path.read_bytes()
        text = body.decode("ascii")
        if expected is not None:
            header = dict(line[1:].split(maxsplit=1) for line in text.splitlines()
                          if line.startswith(("#CENTER ", "#NELEMENTS ", "#SPACING ")))
            center = tuple(map(float, header["CENTER"].split()))
            intervals = tuple(map(int, header["NELEMENTS"].split()))
            spacing = float(header["SPACING"])
            if (len(center) != 3 or any(not math.isclose(a, b, abs_tol=0.001) for a, b in zip(center, expected.center))
                    or intervals != expected.npts or not math.isclose(spacing, expected.spacing, abs_tol=0.00001)):
                raise ValueError("the map centre, grid dimensions and spacing must match the selected pocket")
        files = sorted(set(_FILE.findall(text)))
        if not any(name.endswith(".map") for name in files):
            raise ValueError("the field descriptor contains no affinity maps")
        parent = path.parent.resolve()
        hash_ = hashlib.sha256(body)
        for name in files:
            member = path.parent / name
            if Path(name).name != name or member.resolve().parent != parent or member.suffix not in (".map", ".xyz"):
                raise ValueError("referenced files must be maps or coordinates next to the descriptor")
            if not member.is_file() or member.stat().st_size == 0:
                raise ValueError(f"missing or empty {member.name}")
            digest = hashlib.sha256()
            with member.open("rb") as handle:
                for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                    digest.update(chunk)
            sha = digest.digest()
            hash_.update(name.encode("utf-8") + b"\0" + sha)
        return hash_.hexdigest()
    except (KeyError, OSError, TypeError, ValueError) as exc:
        raise PrepError(f"Cannot use supplied maps: {exc}") from exc


def _safe_stem(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "_", name) or "receptor"


def _provenance(glg: Path) -> Dict[str, object]:
    """What built these maps. The conda-forge/meson AutoGrid cuts vdW and H-bond terms at 8 A (NEINT 1024), the
    classic autotools build at 16 A (NEINT 2048); on the thesis ligands that moves docking energies by <= 0.02 kcal/mol."""
    text = glg.read_text(errors="ignore") if glg.is_file() else ""
    banner, neint = _BANNER.search(text), _NEINT.search(text)
    out: Dict[str, object] = {}
    if banner:
        out["autogrid"] = banner.group(1)
    if neint:
        out["neint"] = int(neint.group(1))
        out["vdw_cutoff_A"] = int(neint.group(1)) / A_DIV
    return out


def build_grid(receptor_pdbqt: Path, grid: GridSpec, outdir: Path, autogrid4: Path,
               ligand_types: Sequence[str] = DEFAULT_LIGAND_TYPES, log: Optional[Callable[[str], None]] = None,
               timeout: Optional[float] = None) -> GridMaps:
    """Run AutoGrid4 in `outdir` and return the maps. Raises PrepError if AutoGrid fails or leaves maps missing."""
    receptor_pdbqt = Path(receptor_pdbqt)
    outdir.mkdir(parents=True, exist_ok=True)
    stem = _safe_stem(receptor_pdbqt.stem)
    shutil.copy2(receptor_pdbqt, outdir / f"{stem}.pdbqt")
    types = tuple(map_types(ligand_types))
    write_gpf(outdir / f"{stem}.gpf", stem, grid, pdbqt_atom_types(receptor_pdbqt), types)
    run_tool([autogrid4, "-p", f"{stem}.gpf", "-l", f"{stem}.glg"], cwd=outdir, timeout=timeout, log=log)
    fld = outdir / f"{stem}.maps.fld"
    glg = outdir / f"{stem}.glg"
    if not fld.is_file() or (glg.is_file() and "Successful Completion" not in glg.read_text(errors="ignore")):
        tail = "\n".join(glg.read_text(errors="ignore").strip().splitlines()[-8:]) if glg.is_file() else ""
        raise PrepError(f"AutoGrid4 did not complete for {receptor_pdbqt.name}:\n{tail}")
    for name in _FILE.findall(fld.read_text(errors="ignore")):
        if not (outdir / name).is_file() or (outdir / name).stat().st_size == 0:
            raise PrepError(f"AutoGrid4 left {name} missing or empty in {outdir}")
    return GridMaps(fld, types, grid, _provenance(glg))


def grid_key(receptor_pdbqt: Path, grid: GridSpec, ligand_types: Iterable[str]) -> str:
    h = hashlib.sha256(_CACHE_VERSION.encode())
    h.update(Path(receptor_pdbqt).read_bytes())
    h.update(json.dumps([grid.center, grid.npts, grid.spacing, sorted(ligand_types)]).encode())
    return h.hexdigest()[:20]


def ensure_grid(receptor_pdbqt: Path, grid: GridSpec, cache_dir: Path, autogrid4: Path,
                ligand_types: Optional[Sequence[str]] = None, extra_types: Iterable[str] = (),
                log: Optional[Callable[[str], None]] = None, timeout: Optional[float] = None) -> GridMaps:
    """Maps for this receptor, box and ligand types: from the cache if present, else computed and cached.

    `ligand_types` defaults to the thesis set plus `extra_types` (atom types found in the library, so a
    halogenated or phosphorus-containing compound does not fail with 'type not in the grid').
    """
    types = tuple(map_types(set(ligand_types) if ligand_types is not None else set(DEFAULT_LIGAND_TYPES) | set(extra_types)))
    key = grid_key(receptor_pdbqt, grid, types)
    dest = Path(cache_dir) / key
    meta = dest / "meta.json"
    if meta.is_file():
        if log:
            log(f"using cached grid maps {key}")
        try:
            os.utime(dest)                       # Storage cleans maps "unused for 30 days" by this folder's mtime: a hit is a use (F126)
        except OSError:
            pass
        saved = json.loads(meta.read_text())
        return GridMaps(dest / saved["fld"], types, grid, saved.get("provenance", {}))
    cache_dir.mkdir(parents=True, exist_ok=True)
    tmp = cache_dir / f".{key}.{uuid.uuid4().hex[:8]}"
    try:
        built = build_grid(receptor_pdbqt, grid, tmp, autogrid4, types, log, timeout)
        (tmp / "meta.json").write_text(json.dumps({
            "fld": built.fld.name, "ligand_types": types, "center": grid.center, "npts": grid.npts,
            "spacing": grid.spacing, "provenance": built.provenance}))
        try:
            os.replace(tmp, dest)                    # atomic: a half-built grid is never visible under its key
        except OSError:
            shutil.rmtree(tmp, ignore_errors=True)   # another process finished the same grid first
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    return GridMaps(dest / built.fld.name, types, grid, built.provenance, built=True)
