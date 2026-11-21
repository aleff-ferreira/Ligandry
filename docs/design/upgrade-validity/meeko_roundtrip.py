"""Does Ligandry's own pose conversion keep a molecule itself, and valid? (the first link of the combined workflow)

    python3 -I meeko_roundtrip.py --work WORK_DIR --site SITE_DIR --out result.json [--limit N] [--jobs J]

The published PoseBusters results were produced without Meeko. Ligandry hands every AutoDock-GPU and Vina-GPU pose
through Meeko (PDBQT -> RDKit molecule, ligandry/pose_worker.py) before anything chemical can be said about it, so the
published numbers only transfer if that conversion does not change what the checks see. This script tests exactly that
conversion on the public crystal ligands, with no docking involved:
  1. add hydrogens to the crystal ligand (the public SDFs hold heavy atoms only);
  2. prepare it as ligandry/prep/meeko_worker.py does (MoleculePreparation, PDBQTWriterLegacy.write_string);
  3. rebuild it as ligandry/pose_worker.py does (PDBQTMolecule, RDKitMolCreate.from_pdbqt_mol, written to SDF);
  4. run PoseBusters ("redock" preset) on the rebuilt molecule with the original crystal ligand as the truth, and on the
     crystal ligand itself; compare the 18 checks one by one.
`--site` is a pip `--target` directory holding meeko, posebusters and RDKit (kept off the global environment).
"""
import argparse
import collections
import json
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

CHECK_COLUMNS = {
    "load": "mol_pred_loaded", "sanitization": "sanitization", "formula": "molecular_formula", "bonds": "molecular_bonds",
    "chirality": "tetrahedral_chirality", "double_bond_stereo": "double_bond_stereochemistry", "bond_lengths": "bond_lengths",
    "bond_angles": "bond_angles", "internal_clash": "internal_steric_clash", "aromatic_flat": "aromatic_ring_flatness",
    "double_bond_flat": "double_bond_flatness", "energy_ratio": "internal_energy", "protein_distance": "minimum_distance_to_protein",
    "organic_cofactor_distance": "minimum_distance_to_organic_cofactors",
    "inorganic_cofactor_distance": "minimum_distance_to_inorganic_cofactors", "protein_volume": "volume_overlap_with_protein",
    "organic_cofactor_volume": "volume_overlap_with_organic_cofactors",
    "inorganic_cofactor_volume": "volume_overlap_with_inorganic_cofactors",
}
FOLDER = {"astex": "astex_diverse_set", "posebuster": "posebusters_benchmark_set"}
_STATE = {}


def _init(site: str) -> None:
    sys.path.insert(0, site)
    from posebusters import PoseBusters
    _STATE["buster"] = PoseBusters(config="redock")


def _checks(frame):
    row = frame.iloc[0]
    return {k: (bool(row[c]) if c in frame.columns and row[c] == row[c] else None) for k, c in CHECK_COLUMNS.items()}


def one(job):
    from meeko import MoleculePreparation, PDBQTMolecule, PDBQTWriterLegacy, RDKitMolCreate
    from rdkit import Chem
    work, dataset, ident, tmp = Path(job["work"]), job["dataset"], job["id"], Path(job["tmp"])
    folder = work / "data" / FOLDER[dataset] / ident
    ligand, protein = folder / f"{ident}_ligand.sdf", folder / f"{ident}_protein.pdb"
    out = {"dataset": dataset, "id": ident, "in308": job["in308"]}
    buster = _STATE["buster"]
    try:
        direct = buster.bust(ligand, ligand, protein, full_report=False)
        out["direct"] = _checks(direct)
    except Exception as exc:                                         # noqa: BLE001  recorded, not hidden
        out["direct_error"] = f"{type(exc).__name__}: {exc}"[:200]
        return out
    mol = Chem.MolFromMolFile(str(ligand), removeHs=False)
    if mol is None:
        out["stage"] = "input_not_sanitizable"
        return out
    try:
        mol = Chem.AddHs(mol, addCoords=True)
        setups = MoleculePreparation().prepare(mol)
        pdbqt, ok, err = PDBQTWriterLegacy.write_string(setups[0])
        if not ok:
            out["stage"], out["error"] = "pdbqt_not_written", str(err)[:200]
            return out
    except Exception as exc:                                         # noqa: BLE001
        out["stage"], out["error"] = "meeko_prepare_failed", f"{type(exc).__name__}: {exc}"[:200]
        return out
    try:
        rebuilt = next((m for m in RDKitMolCreate.from_pdbqt_mol(PDBQTMolecule(pdbqt, is_dlg=False, skip_typing=True),
                                                                   only_cluster_leads=False) if m is not None), None)
        if rebuilt is None:
            out["stage"], out["error"] = "rebuild_failed", "Meeko returned no molecule"
            return out
        sdf = tmp / f"{ident}_rebuilt.sdf"
        writer = Chem.SDWriter(str(sdf))
        writer.write(rebuilt, confId=0)
        writer.close()
        result = buster.bust(sdf, ligand, protein, full_report=True)
        out["rebuilt"] = _checks(result)
        out["rmsd_to_crystal_A"] = float(result.iloc[0]["rmsd"]) if "rmsd" in result.columns else None
        out["stage"] = "ok"
    except Exception as exc:                                         # noqa: BLE001
        out["stage"], out["error"] = "rebuilt_check_failed", f"{type(exc).__name__}: {exc}"[:200]
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", required=True)
    ap.add_argument("--site", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=10 ** 9)
    ap.add_argument("--jobs", type=int, default=6)
    a = ap.parse_args()
    work = Path(a.work)
    ids308 = {x.strip() for x in (work / "ids308" / "posebusters_pdb_ccd_ids.txt").read_text().splitlines() if x.strip()}
    tmp = work / "roundtrip_tmp"
    tmp.mkdir(exist_ok=True)
    jobs = []
    for dataset, folder in FOLDER.items():
        for d in sorted((work / "data" / folder).iterdir()):
            if d.is_dir():
                jobs.append({"work": str(work), "dataset": dataset, "id": d.name, "tmp": str(tmp), "in308": d.name in ids308})
    jobs = jobs[: a.limit]
    started = time.time()
    with ProcessPoolExecutor(max_workers=a.jobs, initializer=_init, initargs=(a.site,)) as pool:
        records = list(pool.map(one, jobs, chunksize=4))
    sys.path.insert(0, a.site)
    import meeko
    import posebusters
    import rdkit

    def summarise(subset):
        stages = collections.Counter(r.get("stage", "direct_failed") for r in subset)
        ok = [r for r in subset if r.get("stage") == "ok"]
        per_check = {k: {"same": 0, "changed": 0, "unknown": 0} for k in CHECK_COLUMNS}
        changed_examples = collections.defaultdict(list)
        valid_same = valid_changed = 0
        direct_valid = rebuilt_valid = 0
        for r in ok:
            for k in CHECK_COLUMNS:
                d, b = r["direct"][k], r["rebuilt"][k]
                if d is None or b is None:
                    per_check[k]["unknown"] += 1
                elif d == b:
                    per_check[k]["same"] += 1
                else:
                    per_check[k]["changed"] += 1
                    if len(changed_examples[k]) < 6:
                        changed_examples[k].append({"id": r["id"], "direct": d, "rebuilt": b})
            dv, rv = all(v is True for v in r["direct"].values()), all(v is True for v in r["rebuilt"].values())
            direct_valid += dv
            rebuilt_valid += rv
            valid_same += dv == rv
            valid_changed += dv != rv
        rmsds = sorted(r["rmsd_to_crystal_A"] for r in ok if r.get("rmsd_to_crystal_A") is not None)
        q = lambda p: rmsds[min(len(rmsds) - 1, int(p * len(rmsds)))] if rmsds else None      # noqa: E731
        return {"complexes": len(subset), "stages": dict(stages), "compared": len(ok), "per_check": per_check,
                "changed_examples": dict(changed_examples), "all_18_pass_direct": direct_valid,
                "all_18_pass_rebuilt": rebuilt_valid, "all_18_same_outcome": valid_same, "all_18_changed_outcome": valid_changed,
                "rmsd_to_crystal_A": {"median": q(0.5), "p95": q(0.95), "max": rmsds[-1] if rmsds else None}}

    summary = {"meeko": getattr(meeko, "__version__", "?"), "posebusters": getattr(posebusters, "__version__", "?"),
               "rdkit": rdkit.__version__, "seconds": round(time.time() - started, 1),
               "all": summarise(records), "paper_subset_308": summarise([r for r in records if r["dataset"] == "posebuster" and r["in308"]]),
               "astex_85": summarise([r for r in records if r["dataset"] == "astex"])}
    Path(a.out).write_text(json.dumps({"summary": summary, "records": records}, indent=1))
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
