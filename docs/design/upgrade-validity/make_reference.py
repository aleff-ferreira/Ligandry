"""Generate `ligandry/reference/posebusters_reference.json`: the published numbers the interface quotes next to a validity flag.

    python3 -I make_reference.py --work WORK_DIR --out ligandry/reference/posebusters_reference.json

Everything is recomputed from the authors' public data (Zenodo record 8278563, CC BY 4.0), which `fetch_reference_data.sh` downloads and
checksums; nothing is typed by hand, so the interface can never quote a number the data do not give. Counts, not only percentages, are kept
so that the interface (and anyone auditing it) can see the denominators. Rows of the "energy minimization" post-processing are left out: their planarity
columns are empty, so "all checks pass" is not defined for them.
"""
import argparse
import collections
import csv
import json
from pathlib import Path

CHECK_COLUMNS = [
    "docked_ligand_successfully_loaded", "molecule_passes_rdkit_sanity_check", "molecular_formula_preserved",
    "molecular_bonds_preserved", "sp3_stereochemistry_preserved", "double_bond_stereochemistry_preserved",
    "bond_lengths_within_bounds", "bond_angles_within_bounds", "no_internal_clashes", "aromatic_ring_flatness_passes",
    "double_bond_flatness_passes", "energy_ratio_within_threshold", "no_clashes_with_protein",
    "no_clashes_with_organic_cofactors", "no_clashes_with_inorganic_cofactors", "no_volume_clash_with_protein",
    "no_volume_clash_with_organic_cofactors", "no_volume_clash_with_inorganic_cofactors",
]
CLASSICAL = ["vina", "gold"]
DEEP_LEARNING = ["deepdock", "diffdock", "equibind", "tankbind", "unimol"]
MD5 = {"posebusters_paper_results.csv": "a7cbe725e86e412fdfeb3c3e35c566dd", "posebusters_paper_data.zip": "f004ac7c4e68317b5348497d2bb6bee6"}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    work = Path(a.work)
    ids308 = {line.strip() for line in (work / "ids308" / "posebusters_pdb_ccd_ids.txt").read_text().splitlines() if line.strip()}
    with open(work / "csv" / "posebusters_paper_results.csv", newline="") as f:
        rows = [r for r in csv.DictReader(f) if r["post-processing"] == "none"]
    truth = lambda x: x == "True"          # noqa: E731  an empty cell is "not evaluated", which is not a pass
    sets = {"astex85": lambda r: r["dataset"] == "astex",
            "posebusters308": lambda r: r["dataset"] == "posebuster" and f'{r["pdb_id"]}_{r["ccd_id"]}' in ids308}
    out_sets = {}
    for name, select in sets.items():
        groups = collections.defaultdict(list)
        for r in rows:
            if select(r):
                groups[r["method"]].append(r)
        out_sets[name] = {}
        for method, rs in sorted(groups.items()):
            correct = [truth(r["rmsd_within_threshold"]) for r in rs]
            valid = [all(truth(r[c]) for c in CHECK_COLUMNS) for r in rs]
            n, k = len(rs), sum(correct)
            both = sum(c and v for c, v in zip(correct, valid))
            bad_valid = sum((not c) and v for c, v in zip(correct, valid))
            fails = collections.Counter(c for r in rs for c in CHECK_COLUMNS if not truth(r[c]))
            out_sets[name][method] = {"n": n, "correct": k, "valid": sum(valid), "both": both,
                                      "valid_given_correct": [both, k], "valid_given_incorrect": [bad_valid, n - k],
                                      "failing_checks": dict(fails.most_common())}
    doc = {
        "available": True,
        "title": "PoseBusters results recomputed from the authors' public data",
        "paper": {"authors": "Buttenschoen M, Morris GM, Deane CM", "journal": "Chem Sci 2024;15(9):3130-3139", "doi": "10.1039/d3sc04185a"},
        "source": {"zenodo_record": "8278563", "url": "https://zenodo.org/records/8278563", "license": "CC-BY-4.0", "md5": MD5,
                   "ids308": "https://github.com/maabuu/posebusters/files/14516485/posebusters_pdb_ccd_ids.txt",
                   "post_processing": "none", "generated_by": "docs/design/upgrade-validity/make_reference.py"},
        "definitions": {"correct": "heavy-atom RMSD to the crystal pose of 2 A or less (the paper's threshold, which the authors call arbitrary but common)",
                        "valid": "all 18 published checks pass", "valid_given_correct": "[poses that are correct and pass, poses that are correct]",
                        "valid_given_incorrect": "[poses that are not correct and pass, poses that are not correct]"},
        "sets": out_sets, "classical": CLASSICAL, "deep_learning": DEEP_LEARNING,
        "set_descriptions": {"astex85": "Astex Diverse set, 85 complexes (re-docking of the crystal ligand)",
                             "posebusters308": "PoseBusters Benchmark, the 308 complexes the journal paper reports on"},
    }
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(doc, indent=1, sort_keys=True) + "\n")
    print(f"wrote {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
