"""Regenerates `real_molecules.json.gz` from the real stack (read-only use of ~/.ligandry): for each molecule, the audit's drawing
as the real Meeko preparation wrote it, the prepared PDBQT (which is a valid pose file: it carries the `REMARK SMILES` lines the
pose worker rebuilds the molecule from) and the pose SDF the real pose worker makes from it.

    python tests/data/atom_map/make_fixtures.py

The test (`tests/test_atom_map.py`) never needs the worker: it reads this file. The engine's own record of which bonds turn, the
BRANCH lines of the PDBQT through `REMARK SMILES IDX`, is the independent truth the structural match is held to."""
import gzip
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from ligandry.engines.base import Ligand                      # noqa: E402
from ligandry.prep.ligands import prepare_ligands              # noqa: E402
from ligandry.prep.tools import find_tool                      # noqa: E402

REAL = Path.home() / ".ligandry"
GOLDEN = json.loads((ROOT / "tests" / "data" / "flex" / "golden.json").read_text())["molecules"]
CASES = {
    # the SMILES of the golden benznidazole written in another atom order: the prepared numbering is then not the template's
    "benznidazole_other_order": {"smiles": "O=C(Cn1cnc([N+](=O)[O-])n1)NCc1ccc(C)cc1"},
    "estradiol": {"smiles": GOLDEN["estradiol"]["smiles"]},
    "muscone": {"smiles": GOLDEN["muscone"]["smiles"]},                          # a cut macrocycle
    "pep9_KLVFFAEDV": {"sequence": GOLDEN["pep9_KLVFFAEDV"]["sequence"]},        # carboxylic acids: two oxygens told apart by one hydrogen
}


def main() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="atom-map-"))
    prefix = tmp / "prefix"
    prefix.mkdir()
    for name in ("components", "envs", "bin"):
        if (REAL / name).exists():
            (prefix / name).symlink_to(REAL / name)
    python = find_tool(REAL, "meeko-python")
    out = {"_about": "Real Meeko audits (drawing), prepared PDBQT and the pose SDF of the real pose worker; see make_fixtures.py.", "molecules": {}}
    for name, spec in CASES.items():
        sub = tmp / name
        prepare_ligands([Ligand(name, **spec)], sub, prefix, ("pdbqt",), flexibility=None, overrides=None, workers=1)
        audit = json.loads(next(sub.rglob(f"{name}.flex.json")).read_text())
        pdbqt = next(sub.rglob(f"{name}.pdbqt"))
        job, sdf = sub / "job.json", sub / "pose.sdf"
        job.write_text(json.dumps({"source": str(pdbqt), "is_dlg": False, "out": str(sdf), "name": name, "properties": {}}))
        done = subprocess.run([str(python), str(ROOT / "ligandry" / "pose_worker.py"), str(job)], capture_output=True, text=True)
        if not sdf.exists():
            raise SystemExit(f"{name}: the pose worker failed: {done.stdout[-300:]} {done.stderr[-300:]}")
        out["molecules"][name] = {"free": audit["counts"]["free"], "cut": audit["counts"].get("cut", 0), "drawing": audit["drawing"],
                                  "pdbqt": pdbqt.read_text(), "sdf": sdf.read_text()}
        print(name, audit["counts"]["free"], "free")
    with gzip.open(Path(__file__).with_name("real_molecules.json.gz"), "wt", compresslevel=9) as fh:
        json.dump(out, fh, separators=(",", ":"))


if __name__ == "__main__":
    main()
