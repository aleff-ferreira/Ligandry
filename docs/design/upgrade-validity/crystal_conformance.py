"""Does an installed PoseBusters release reproduce the published per-check results on the crystal ligands?

    python3 -I crystal_conformance.py --work WORK_DIR --out result.json [--site DIR] [--limit N] [--repeat K]

Reference: the `crystal_structures` rows of the authors' public CSV (Zenodo 8278563): 513 complexes (85 Astex Diverse set +
428 PoseBusters Benchmark, 308 of which the journal paper reports on), 18 pass/fail checks each.
Input: the crystal ligand and protein from the authors' public zip (inputs only: the zip holds no predicted poses).
Method: run the installed `posebusters` ("redock" preset, the crystal ligand as both prediction and truth) and compare
every check with the published boolean. `--repeat K` runs each complex K times to measure the run-to-run flip rate of the
one stochastic check (energy ratio: 50 random conformers).
`--site DIR` is a pip `--target` directory holding posebusters and RDKit (kept off the global environment on purpose).
"""
import argparse
import collections
import csv
import json
import sys
import time
from pathlib import Path

# CSV column -> column of the installed package's report
MAP = {
    "docked_ligand_successfully_loaded": "mol_pred_loaded",
    "molecule_passes_rdkit_sanity_check": "sanitization",
    "molecular_formula_preserved": "molecular_formula",
    "molecular_bonds_preserved": "molecular_bonds",
    "sp3_stereochemistry_preserved": "tetrahedral_chirality",
    "double_bond_stereochemistry_preserved": "double_bond_stereochemistry",
    "bond_lengths_within_bounds": "bond_lengths",
    "bond_angles_within_bounds": "bond_angles",
    "no_internal_clashes": "internal_steric_clash",
    "aromatic_ring_flatness_passes": "aromatic_ring_flatness",
    "double_bond_flatness_passes": "double_bond_flatness",
    "energy_ratio_within_threshold": "internal_energy",
    "no_clashes_with_protein": "minimum_distance_to_protein",
    "no_clashes_with_organic_cofactors": "minimum_distance_to_organic_cofactors",
    "no_clashes_with_inorganic_cofactors": "minimum_distance_to_inorganic_cofactors",
    "no_volume_clash_with_protein": "volume_overlap_with_protein",
    "no_volume_clash_with_organic_cofactors": "volume_overlap_with_organic_cofactors",
    "no_volume_clash_with_inorganic_cofactors": "volume_overlap_with_inorganic_cofactors",
}
FOLDER = {"astex": "astex_diverse_set", "posebuster": "posebusters_benchmark_set"}


def as_bool(x):
    if isinstance(x, str):
        return {"True": True, "False": False}.get(x)
    return None if x is None else bool(x)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--site")
    ap.add_argument("--limit", type=int, default=10 ** 9)
    ap.add_argument("--repeat", type=int, default=1)
    a = ap.parse_args()
    if a.site:
        sys.path.insert(0, a.site)
    import posebusters                     # noqa: PLC0415  after the sys.path change
    import rdkit                           # noqa: PLC0415
    from posebusters import PoseBusters    # noqa: PLC0415

    work = Path(a.work)
    ids308 = {line.strip() for line in (work / "ids308" / "posebusters_pdb_ccd_ids.txt").read_text().splitlines() if line.strip()}
    reference = {}
    with open(work / "csv" / "posebusters_paper_results.csv", newline="") as f:
        for row in csv.DictReader(f):
            if row["method"] == "crystal_structures":
                reference[(row["dataset"], row["pdb_id"], row["ccd_id"])] = row

    buster = PoseBusters(config="redock")
    records, started = [], time.time()
    for n, ((dataset, pdb, ccd), row) in enumerate(sorted(reference.items())):
        if n >= a.limit:
            break
        folder = work / "data" / FOLDER[dataset] / f"{pdb}_{ccd}"
        ligand, protein = folder / f"{pdb}_{ccd}_ligand.sdf", folder / f"{pdb}_{ccd}_protein.pdb"
        record = {"dataset": dataset, "id": f"{pdb}_{ccd}", "in308": f"{pdb}_{ccd}" in ids308, "runs": [],
                  "paper": {c: as_bool(row[c]) for c in MAP}}
        for _ in range(a.repeat):
            try:
                frame = buster.bust(ligand, ligand, protein, full_report=False)
                record["runs"].append({c: (as_bool(frame.iloc[0][MAP[c]]) if MAP[c] in frame.columns else None) for c in MAP})
            except Exception as exc:       # noqa: BLE001  recorded, not hidden
                record["runs"].append({"error": f"{type(exc).__name__}: {exc}"[:300]})
        records.append(record)
        if (n + 1) % 50 == 0:
            print(f"{n + 1} complexes, {time.time() - started:.0f} s", flush=True)

    def summarise(subset):
        per_check = {c: {"agree": 0, "disagree": 0, "not_evaluated": 0} for c in MAP}
        examples, all_agree, all_disagree, errors = collections.defaultdict(list), 0, 0, 0
        paper_valid = mine_valid = 0
        for r in subset:
            run = r["runs"][0]
            if "error" in run:
                errors += 1
                continue
            for c in MAP:
                mine, theirs = run[c], r["paper"][c]
                if mine is None or theirs is None:
                    per_check[c]["not_evaluated"] += 1
                elif mine == theirs:
                    per_check[c]["agree"] += 1
                else:
                    per_check[c]["disagree"] += 1
                    if len(examples[c]) < 8:
                        examples[c].append({"id": r["id"], "this_run": mine, "paper": theirs})
            mv, pv = all(v is True for v in run.values()), all(v is True for v in r["paper"].values())
            mine_valid += mv
            paper_valid += pv
            all_agree += mv == pv
            all_disagree += mv != pv
        return {"complexes": len(subset), "errors": errors, "per_check": per_check, "examples": dict(examples),
                "all_18_pass_agree": all_agree, "all_18_pass_disagree": all_disagree,
                "paper_all_18_pass": paper_valid, "this_run_all_18_pass": mine_valid}

    flips = collections.Counter()
    if a.repeat > 1:
        for r in records:
            runs = [x for x in r["runs"] if "error" not in x]
            for c in MAP:
                if len({x[c] for x in runs}) > 1:
                    flips[c] += 1
    summary = {
        "posebusters_version": getattr(posebusters, "__version__", "?"), "rdkit_version": rdkit.__version__,
        "seconds": round(time.time() - started, 1), "repeat": a.repeat, "run_to_run_flips": dict(flips),
        "all_513": summarise(records),
        "paper_subset_308": summarise([r for r in records if r["dataset"] == "posebuster" and r["in308"]]),
        "astex_85": summarise([r for r in records if r["dataset"] == "astex"]),
    }
    Path(a.out).write_text(json.dumps({"summary": summary, "records": records}, indent=1))
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
