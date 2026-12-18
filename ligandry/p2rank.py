"""Local, protein-only P2Rank predictions in the selected receptor's coordinate frame."""
from __future__ import annotations

import csv
import hashlib
import json
import os
import subprocess
import tempfile
import threading
from pathlib import Path

import numpy as np

from . import targets
from .paths import get_home

VERSION = "2.5.1"
JAVA_DIR = "jdk-21.0.13.1+2-jre"
METHOD = f"P2Rank {VERSION}"
_AMINO = set("ALA ARG ASN ASP CYS GLN GLU GLY HIS ILE LEU LYS MET PHE PRO SER THR TRP TYR VAL ASX GLX SEC PYL MSE HID HIE HIP CYX".split())
_SCAN_SLOT = threading.Lock()


class PredictionError(ValueError):
    pass


def runtime():
    directory = get_home() / "components" / "p2rank"
    return directory / f"p2rank_{VERSION}" / "prank", directory / JAVA_DIR


def available() -> bool:
    launcher, java = runtime()
    return launcher.is_file() and os.access(launcher, os.X_OK) and os.access(java / "bin/java", os.X_OK)


def cache_path(doc: dict) -> Path:
    key = hashlib.sha256(f'{METHOD}|1|{doc["sha256"]}|{targets.options_hash(doc)}'.encode()).hexdigest()
    return targets.root() / doc["id"] / f"p2rank-{key}.json"


def cached(doc: dict):
    path = cache_path(doc)
    return json.loads(path.read_text()) if path.is_file() else None


def protein_input(text: str):
    """Prepare serials for P2Rank and retain their coordinates for sizing the boxes."""
    atoms, lines = {}, []
    for line in text.splitlines():
        if not line.startswith(("ATOM  ", "HETATM")) or line[17:20].strip() not in _AMINO:
            continue
        name = line[12:16].strip().lstrip("0123456789")
        element = line[76:78].strip().upper()
        if element not in {"C", "N", "O", "S", "P", "SE", "H", "D"}:
            element = "SE" if name == "SE" else name[:1]
        if element in {"H", "D"}:
            continue
        serial = len(atoms) + 1
        if serial > 99999:
            raise PredictionError("Select fewer protein chains for P2Rank. Its PDB input supports up to 99,999 heavy atoms.")
        atoms[serial] = [float(line[i:i+8]) for i in (30, 38, 46)]
        lines.append(f"ATOM  {serial:5}{line[11:66]:55}          {element:>2}")
    if not atoms:
        raise PredictionError("Select a protein chain containing amino-acid coordinates before predicting pockets.")
    return "\n".join(lines) + "\nEND\n", atoms


def parse_predictions(path: Path, atoms: dict, key: str, id_map=None) -> list:
    """The pockets of a predictions table. P2Rank read the cleaned structure, so the residues it names carry the cleaned chain ids
    and numbers; with the cleaning's `id_map` they are given back as the file's."""
    found = []
    with path.open(newline="") as source:
        reader = csv.DictReader(source)
        for raw in reader:
            row = {k.strip(): v.strip() for k, v in raw.items()}
            rank = int(row["rank"])
            center = np.array([float(row[f"center_{i}"]) for i in "xyz"])
            probability = float(row["probability"])
            lining = np.array([atoms[int(i)] for i in row["surf_atom_ids"].split()])
            if rank != len(found) + 1 or not len(lining) or not np.isfinite(center).all() or not 0 <= probability <= 1:
                raise PredictionError("P2Rank returned an incomplete pocket. Run the prediction again.")
            # Symmetric bounds preserve the predictor's reported center and enclose all lining atoms.
            half = np.max(np.abs(lining - center), axis=0)
            found.append({"id": f"p2rank-{key[:16]}-{rank}", "rank": rank, "center": center.tolist(),
                          "points": [(center - half).tolist(), (center + half).tolist()],
                          "residues": [(id_map.id_to_file(r) or r) if id_map else r
                                       for r in (v.replace("_", ":", 1) for v in row["residue_ids"].split())],
                          "surface_atoms": len(lining), "probability": probability, "method": METHOD})
    return found


def _environment(java: Path) -> dict:
    env = {**os.environ, "JAVA_HOME": str(java)}
    if env.get("LIGANDRY_HOSTED") == "1":
        # The JVM ignores TMPDIR and the Zstd reader extracts its library at
        # startup. The process already runs in a private, short-lived folder.
        env["JAVA_OPTS"] = "-Djava.io.tmpdir=. -XX:ActiveProcessorCount=2"
    return env


def predict(doc: dict) -> list:
    with _SCAN_SLOT:
        prior = cached(doc)
        if prior is not None:
            return prior
        if not available():
            raise PredictionError("Install P2Rank in Components to predict pockets on this computer.")
        path = cache_path(doc)
        launcher, java = runtime()
        clean, changes = targets.cleaned_pdb(doc)
        id_map = targets.ra.IdMap(changes.get("id_map"))
        protein, atoms = protein_input(clean.read_text())
        with tempfile.TemporaryDirectory(dir=path.parent, prefix="p2rank-work-") as tmp:
            work = Path(tmp)
            source = work / "protein.pdb"
            source.write_text(protein)
            try:
                result = subprocess.run([str(launcher), "predict", "-f", str(source), "-o", str(work / "out"),
                                         "-threads", "2", "-visualizations", "0"], cwd=work, capture_output=True,
                                        text=True, timeout=300, env=_environment(java))
            except subprocess.TimeoutExpired as exc:
                raise PredictionError("The prediction exceeded five minutes. Select fewer chains and try again.") from exc
            predictions = work / "out/protein.pdb_predictions.csv"
            if result.returncode or not predictions.is_file():
                raise PredictionError("P2Rank could not read this target. Check the protein chain selection and the P2Rank component.")
            try:
                found = parse_predictions(predictions, atoms, path.stem.removeprefix("p2rank-"), id_map)
            except (KeyError, TypeError, ValueError) as exc:
                raise PredictionError("P2Rank returned an unreadable pocket table. Check the target and run the prediction again.") from exc
            result_file = work / "result.json"
            result_file.write_text(json.dumps(found))
            result_file.replace(path)
        return found
