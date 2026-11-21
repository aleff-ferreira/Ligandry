"""Read the lines `bench_engines.py` wrote and apply the AC-3 rule of docs/design/UPGRADE_RECOMMENDATION_2026-11-20.md.

    python3 -I bench_engines_summary.py RESULTS.jsonl [--set astex85|posebusters308] [--json out.json]

Per engine: complexes attempted, poses obtained (a receptor or ligand that could not be prepared is a failure, counted and named, never dropped),
RMSD <= 2 A rate, the share of poses that pass all 18 published checks (a check with nothing to check counts as a pass, as in the paper's table), and the two
conditional rates. Reference: the published classical engines (AutoDock Vina and GOLD) on the same set, from ligandry/reference/posebusters_reference.json.

AC-3 rule (a comparison of classes, not a reproduction of a number: the paper's protocol was not read and these engines are not Vina or GOLD):
    PASS when an engine's valid rate is at or above the lower edge of the published classical range, that is GOLD's rate minus the sampling noise of two
    independent samples, 1.96 * sqrt(p (1 - p) (1/n_published + 1/n_here)), taken at p = GOLD's rate.
    The success rate (RMSD <= 2 A) is reported against Vina's and GOLD's with the same noise bound and is NOT gated.
"""
import argparse
import json
import math
from pathlib import Path

REFERENCE = Path(__file__).resolve().parents[3] / "ligandry" / "reference" / "posebusters_reference.json"


def wilson(k: int, n: int, z: float = 1.96):
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return ((c - h) / d, (c + h) / d)


def margin(p: float, n_published: int, n_here: int) -> float:
    return 1.96 * math.sqrt(p * (1 - p) * (1 / n_published + 1 / max(1, n_here)))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("results")
    ap.add_argument("--set", default="astex85", choices=["astex85", "posebusters308"])
    ap.add_argument("--json")
    a = ap.parse_args()
    ref = json.loads(REFERENCE.read_text())["sets"][a.set]
    records = [json.loads(line) for line in Path(a.results).read_text().splitlines() if line.strip()]
    engines = sorted({e for r in records for e in (r.get("engines") or {})})
    n_pub = ref["vina"]["n"]
    out = {"set": a.set, "complexes": len(records), "records_with_error": sum(1 for r in records if r.get("error")), "engines": {}}
    print(f"### AC-3 on {a.set}: {len(records)} complexes attempted ({out['records_with_error']} with an error of their own)\n")
    print("| engine | attempted | poses | RMSD ≤ 2 Å (of attempted) | RMSD ≤ 2 Å (of poses) | pass all 18 (of poses) | valid given correct | valid given incorrect | AC-3 bound | verdict |")
    print("|---|---|---|---|---|---|---|---|---|---|")
    for engine in engines:
        rows = [r["engines"][engine] for r in records if engine in (r.get("engines") or {})]
        posed = [r for r in rows if r.get("state") == "ok" and r.get("rmsd_A") is not None]
        correct = [r for r in posed if r["rmsd_A"] <= 2.0]
        valid = [r for r in posed if all(s in ("pass", "not_applicable") for s in r["checks"].values())]
        both = [r for r in correct if r in valid]
        bad = [r for r in posed if r not in correct]
        gold = ref["gold"]
        bound = gold["valid"] / gold["n"] - margin(gold["valid"] / gold["n"], n_pub, len(posed))
        rate = len(valid) / len(posed) if posed else float("nan")
        verdict = "PASS" if posed and rate >= bound else "BELOW THE BOUND"
        lo, hi = wilson(len(valid), len(posed))
        failures = {}
        for r in rows:
            if r.get("state") != "ok":
                key = (r.get("error") or r.get("state") or "no result").splitlines()[0][:80]
                failures[key] = failures.get(key, 0) + 1
        print(f"| {engine} | {len(rows)} | {len(posed)} | {len(correct)}/{len(rows)} = {100 * len(correct) / max(1, len(rows)):.1f}% | "
              f"{len(correct)}/{len(posed)} = {100 * len(correct) / max(1, len(posed)):.1f}% | {len(valid)}/{len(posed)} = {100 * rate:.1f}% [{100 * lo:.1f}, {100 * hi:.1f}] | "
              f"{len(both)}/{len(correct)} | {len(valid) - len(both)}/{len(bad)} | ≥ {100 * bound:.1f}% | {verdict} |")
        out["engines"][engine] = {"attempted": len(rows), "poses": len(posed), "correct": len(correct), "valid": len(valid), "both": len(both),
                                  "valid_given_correct": [len(both), len(correct)], "valid_given_incorrect": [len(valid) - len(both), len(bad)],
                                  "bound": bound, "verdict": verdict, "no_pose_reasons": failures,
                                  "failing_checks": {c: sum(1 for r in posed if r["checks"].get(c) == "fail") for c in sorted({c for r in posed for c in r["failed"]})}}
        for reason, count in sorted(failures.items(), key=lambda x: -x[1]):
            print(f"|  ↳ no pose ×{count} | | | | | | | | | {reason} |")
    print("\nPublished classical engines on the same set (counts):")
    for m in ("vina", "gold"):
        r = ref[m]
        print(f"- {m}: RMSD ≤ 2 Å {r['correct']}/{r['n']} = {100 * r['correct'] / r['n']:.1f}%, pass all 18 {r['valid']}/{r['n']} = {100 * r['valid'] / r['n']:.1f}%")
    if a.json:
        Path(a.json).write_text(json.dumps(out, indent=1, sort_keys=True))


if __name__ == "__main__":
    main()
