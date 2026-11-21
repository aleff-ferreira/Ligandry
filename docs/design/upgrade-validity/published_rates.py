"""Recompute the published PoseBusters rates from the authors' public CSV (Zenodo 8278563, CC BY 4.0).

    python3 -I published_rates.py --work WORK_DIR [--out rates.json]

For every method (post-processing = none) on the Astex Diverse set (85) and the PoseBusters Benchmark subset the
journal paper reports on (308): RMSD <= 2 A success, PB-valid (all 18 checks pass), both, and the two conditional rates
P(valid | RMSD <= 2 A) and P(valid | RMSD > 2 A). The conditional rates answer one question the paper does not ask:
does passing the checks say anything about whether a pose is native-like? Rows with post-processing = "energy
minimization" are left out: the planarity columns are empty there, so "all checks pass" is not defined for them.
"""
import argparse
import collections
import csv
import json
import math
from pathlib import Path

# the 18 checks of Table 4 of the paper, as named in the CSV (the RMSD column is a separate criterion, not a check)
CHECKS = [
    "docked_ligand_successfully_loaded", "molecule_passes_rdkit_sanity_check", "molecular_formula_preserved",
    "molecular_bonds_preserved", "sp3_stereochemistry_preserved", "double_bond_stereochemistry_preserved",
    "bond_lengths_within_bounds", "bond_angles_within_bounds", "no_internal_clashes", "aromatic_ring_flatness_passes",
    "double_bond_flatness_passes", "energy_ratio_within_threshold", "no_clashes_with_protein",
    "no_clashes_with_organic_cofactors", "no_clashes_with_inorganic_cofactors", "no_volume_clash_with_protein",
    "no_volume_clash_with_organic_cofactors", "no_volume_clash_with_inorganic_cofactors",
]


def wilson(k: int, n: int, z: float = 1.96):
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return ((c - h) / d, (c + h) / d)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", required=True)
    ap.add_argument("--out")
    a = ap.parse_args()
    work = Path(a.work)
    ids308 = {line.strip() for line in (work / "ids308" / "posebusters_pdb_ccd_ids.txt").read_text().splitlines() if line.strip()}
    with open(work / "csv" / "posebusters_paper_results.csv", newline="") as f:
        rows = [r for r in csv.DictReader(f) if r["post-processing"] == "none"]
    truth = lambda x: x == "True"           # noqa: E731  empty string = not evaluated = not True

    sets = {
        "astex85": lambda r: r["dataset"] == "astex",
        "posebusters308": lambda r: r["dataset"] == "posebuster" and f'{r["pdb_id"]}_{r["ccd_id"]}' in ids308,
    }
    result = {}
    for name, select in sets.items():
        groups = collections.defaultdict(list)
        for r in rows:
            if select(r):
                groups[r["method"]].append(r)
        print(f"\n### {name}: {len(next(iter(groups.values())))} complexes per method (post-processing: none)\n")
        print("| method | n | RMSD ≤ 2 Å | PB-valid | both | P(valid \\| RMSD ≤ 2 Å) | P(valid \\| RMSD > 2 Å) | 95% CI of PB-valid |")
        print("|---|---|---|---|---|---|---|---|")
        for method, rs in sorted(groups.items()):
            n = len(rs)
            ok = [truth(r["rmsd_within_threshold"]) for r in rs]
            valid = [all(truth(r[c]) for c in CHECKS) for r in rs]
            both = sum(o and v for o, v in zip(ok, valid))
            n_ok = sum(ok)
            n_bad = n - n_ok
            valid_bad = sum((not o) and v for o, v in zip(ok, valid))
            lo, hi = wilson(sum(valid), n)
            pct = lambda k, m: f"{100 * k / m:.1f}%" if m else "n/a"      # noqa: E731
            print(f"| {method} | {n} | {pct(n_ok, n)} | {pct(sum(valid), n)} | {pct(both, n)} | {pct(both, n_ok)} | "
                  f"{pct(valid_bad, n_bad)} | [{100 * lo:.1f}, {100 * hi:.1f}] |")
            fails = collections.Counter(c for r in rs for c in CHECKS if not truth(r[c]))
            result[f"{name}|{method}"] = {
                "n": n, "rmsd_ok": n_ok, "valid": sum(valid), "both": both, "valid_given_ok": both,
                "valid_given_bad": valid_bad, "bad": n_bad, "failing_checks": dict(fails.most_common()),
            }
        for method in ("vina", "gold"):
            print(f"\nfailing checks, {method}: {result[f'{name}|{method}']['failing_checks']}")
    if a.out:
        Path(a.out).write_text(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
