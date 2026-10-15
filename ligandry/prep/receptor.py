"""Receptor preparation: PDB (or PDBQT) to the PDBQT that AutoGrid4 and Vina-style engines read.

PDB2PQR/PROPKA adds hydrogens at the requested pH when the file has none (Meeko needs them to pick the
protonation and tautomer of each residue), then Meeko assigns AutoDock atom types and charges. On the thesis
receptor (trypanothione reductase) this chain gives the same atom-type census as Meeko run on the thesis'
own hydrogens, i.e. the same histidine states.
"""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import Callable, Optional

from .tools import PrepError, find_tool, run_tool

MIN_H_FRACTION = 0.2                 # proteins are about half hydrogen; a file below this was stripped


def has_hydrogens(pdb: Path) -> bool:
    atoms = hydrogens = 0
    for line in Path(pdb).read_text(errors="ignore").splitlines():
        if line.startswith("ATOM"):
            atoms += 1
            element = line[76:78].strip() if len(line) >= 78 else ""
            if element == "H" or (not element and line[12:16].strip().startswith("H")):
                hydrogens += 1
    return atoms > 0 and hydrogens / atoms >= MIN_H_FRACTION


def prepare_receptor(receptor: Path, outdir: Path, prefix: Path, ph: float = 7.4,
                     log: Optional[Callable[[str], None]] = None, timeout: float = 900) -> Path:
    """Return the path of the prepared receptor PDBQT inside `outdir`."""
    receptor = Path(receptor)
    outdir.mkdir(parents=True, exist_ok=True)
    stem = receptor.stem
    target = outdir / f"{stem}.pdbqt"
    if receptor.suffix.lower() == ".pdbqt":
        if receptor.resolve() != target.resolve():
            shutil.copy2(receptor, target)
        return target
    if receptor.suffix.lower() != ".pdb":
        raise PrepError(f"receptor must be a .pdb or .pdbqt file, got {receptor.name}")
    pdb = receptor
    if not has_hydrogens(receptor):
        if log:
            log(f"{receptor.name} has no hydrogens: protonating with PDB2PQR/PROPKA at pH {ph}")
        pdb = outdir / f"{stem}_h.pdb"
        run_tool([find_tool(prefix, "pdb2pqr"), "--ff", "AMBER", "--ffout", "AMBER", "--with-ph", str(ph),
                  "--titration-state-method", "propka", "--keep-chain", "--drop-water",
                  "--pdb-output", pdb, receptor, outdir / f"{stem}_h.pqr"], timeout=timeout, log=log)
    run_tool([find_tool(prefix, "mk_prepare_receptor"), "--read_pdb", pdb, "-o", outdir / stem, "-p"],
             cwd=outdir, timeout=timeout, log=log)
    if not target.is_file():
        raise PrepError(f"Meeko wrote no PDBQT for {receptor.name}")
    return target
