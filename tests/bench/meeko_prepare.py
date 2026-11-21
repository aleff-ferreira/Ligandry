"""Run inside the `rdkit-meeko` environment: prepare crystal ligands exactly as ligandry/prep/meeko_worker.py does (MoleculePreparation, then
PDBQTWriterLegacy.write_string), so the conversion test (AC-2) exercises the real Meeko of the real environment.

    python meeko_prepare.py JOB.json        JOB.json: {"items": [{"id": str, "sdf": path, "pdbqt": path}]}

Prints one JSON line {"prepared": n, "failed": {id: reason}}.
"""
import json
import sys
from pathlib import Path


def main() -> None:
    from meeko import MoleculePreparation, PDBQTWriterLegacy
    from rdkit import Chem
    job = json.loads(Path(sys.argv[1]).read_text())
    failed, done = {}, 0
    for item in job["items"]:
        try:
            mol = Chem.MolFromMolFile(item["sdf"], removeHs=False)
            if mol is None:
                raise ValueError("the crystal ligand does not sanitize")
            mol = Chem.AddHs(mol, addCoords=True)
            pdbqt, ok, err = PDBQTWriterLegacy.write_string(MoleculePreparation().prepare(mol)[0])
            if not ok:
                raise ValueError(str(err)[:200])
            Path(item["pdbqt"]).write_text(pdbqt)
            done += 1
        except Exception as exc:                                  # noqa: BLE001  recorded per ligand, never hidden
            failed[item["id"]] = f"{type(exc).__name__}: {exc}"[:200]
    print(json.dumps({"prepared": done, "failed": failed}))


if __name__ == "__main__":
    main()
