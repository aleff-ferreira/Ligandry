"""Pose conversion worker. Runs inside the `rdkit-meeko` env (RDKit + Meeko), not in Ligandry's own env.

    python pose_worker.py JOB.json

JOB.json: {"source": path to a DLG or a PDBQT pose file, "is_dlg": bool, "out": path of the SDF to write,
           "name": molecule name, "properties": {pose index (1-based, as string) -> {tag: value}}, "template_smiles": str | null}

Meeko rebuilds the molecule with bond orders and hydrogens from the `REMARK SMILES` lines it wrote into the prepared
PDBQT (which AutoDock-GPU copies into the DLG and the `-best.pdbqt` file), so no guessing from geometry happens.
Prints one JSON line: {"ok": true, "poses": n, "atoms": m} or {"ok": false, "error": str}.
"""

import json
import sys
from pathlib import Path


def main() -> None:
    job = json.loads(Path(sys.argv[1]).read_text())
    from meeko import PDBQTMolecule, RDKitMolCreate
    from rdkit import Chem

    text = Path(job["source"]).read_text()
    pdbqt_mol = PDBQTMolecule(text, is_dlg=bool(job.get("is_dlg")), skip_typing=True)
    mols = RDKitMolCreate.from_pdbqt_mol(pdbqt_mol, only_cluster_leads=False)
    mol = next((m for m in mols if m is not None), None)
    if mol is None:
        raise ValueError("Meeko could not rebuild the molecule: the pose file has no REMARK SMILES lines")
    properties = job.get("properties") or {}
    writer = Chem.SDWriter(job["out"])
    n = 0
    for conf in mol.GetConformers():
        index = conf.GetId() + 1                              # pose order in the file, 1-based
        mol.SetProp("_Name", f"{job.get('name', 'pose')} pose {index}")
        for key, value in (properties.get(str(index)) or {}).items():
            mol.SetProp(str(key), str(value))
        mol.SetProp("pose_index", str(index))
        writer.write(mol, confId=conf.GetId())
        n += 1
    writer.close()
    print(json.dumps({"ok": True, "poses": n, "atoms": mol.GetNumAtoms()}))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:                                  # noqa: BLE001  the caller shows this to the user
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}))
        sys.exit(1)
