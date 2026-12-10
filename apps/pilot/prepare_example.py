"""Prepare the pinned example into a NEW directory, before starting the GPU worker."""

import argparse
import gzip
import hashlib
import json
import os
import tempfile
from math import dist
from pathlib import Path
from urllib.request import urlopen

from ligandry.engines.base import Box, Ligand
from ligandry.prep.grid import GridSpec, ensure_grid
from ligandry.prep.ligands import prepare_ligands
from ligandry.prep.receptor import prepare_receptor
from ligandry.prep.tools import find_tool

from pilot.example import BOX_EDGE, MAP_TYPES, MOLECULES, SOURCE_SHA256, SOURCE_URL, atom, structure


def prepare(assembly, state, prefix):
    if hashlib.sha256(assembly).hexdigest() != SOURCE_SHA256:
        raise ValueError("Unexpected 1STP biological assembly. Check the source revision.")
    with tempfile.TemporaryDirectory(dir=state) as temporary:
        work = Path(temporary)
        package = work / "example"
        package.mkdir()
        protein, reference, atoms = [], [], []
        chain = None
        for line in assembly.decode("ascii").splitlines():
            if line.startswith("MODEL"):
                chain = "ABCD"[int(line.split()[1]) - 1]
            elif line.startswith("ATOM  ") and line[16] in (" ", "A"):
                protein.append(line[:16] + " " + line[17:21] + chain + line[22:])
                atoms.append(atom(line))
            elif line.startswith("TER "):
                protein.append("TER")
            elif chain == "A" and line.startswith("HETATM") and line[17:20] == "BTN":
                reference.append(atom(line))
        center = [round(sum(a[i] for a in reference) / len(reference), 3) for i in range(3)]
        pdb = work / "1stp.pdb"
        pdb.write_text("\n".join(protein + ["END", ""]))
        receptor = prepare_receptor(pdb, work / "receptor", prefix)
        (package / "1stp.pdbqt").write_bytes(receptor.read_bytes())
        ligands = [Ligand(key, smiles=smiles) for key, (_, smiles) in MOLECULES.items()]
        library = prepare_ligands(ligands, work / "library", prefix, workers=1, seed=42, timeout=120)
        if library.errors:
            raise RuntimeError(library.errors)
        for ligand in library.ligands:
            (package / (ligand.name + ".pdbqt")).write_bytes(ligand.file_for(("pdbqt",)).read_bytes())
        box = Box(tuple(center), (BOX_EDGE,) * 3)
        ensure_grid(
            package / "1stp.pdbqt",
            GridSpec.from_box(box),
            state / "grids",
            find_tool(prefix, "autogrid4"),
            ligand_types=MAP_TYPES,
            timeout=180,
        )
        pocket = [a for a in atoms if min(dist(a[:3], b[:3]) for b in reference) <= 4.5]
        (package / "scene.json").write_text(
            json.dumps(
                {"center": center, "protein": structure(pocket), "reference": structure(reference)},
                separators=(",", ":"),
            )
        )
        os.rename(package, state / "example")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assembly", type=Path, help="Offline copy of the RCSB .pdb1.gz")
    args = parser.parse_args()
    state = Path(os.environ["LIGANDRY_PILOT_STATE"]).resolve()
    prefix = Path(os.environ["LIGANDRY_HOME"]).resolve()
    if (state / "example").is_dir():
        parser.exit(message="The prepared example is already present.\n")
    if args.assembly:
        raw = args.assembly.read_bytes()
    else:
        with urlopen(SOURCE_URL, timeout=30) as response:
            raw = response.read()
    prepare(gzip.decompress(raw), state, prefix)
