"""AC-3 of docs/design/UPGRADE_RECOMMENDATION_2026-11-20.md: class-level reproduction with Ligandry's own engines on the public benchmark.

    LIGANDRY_VALIDITY_PYTHON=/path/to/python-with-posebusters \\
    .venv/bin/python docs/design/upgrade-validity/bench_engines.py --bench /path/to/bench --out results.jsonl \\
        [--set astex|posebusters308] [--limit N] [--stride K] [--engines autodock-gpu,gnina]

For every complex of the Astex Diverse set (85) or the 308 complexes the paper reports on, through Ligandry's own Campaign (receptor preparation with
PDB2PQR and Meeko, AutoGrid4 maps, Meeko ligand preparation with a torsion tree, the real engines): re-dock the crystal ligand from the paper's
ETKDGv3+UFF start conformer into the crystal protein, take each engine's best pose, and run Ligandry's validity worker on it with the crystal ligand as the
reference. One JSON line per complex: RMSD to the crystal pose, the 18 published checks and the verdict of each engine. Resumable (finished complexes are skipped).

The protocol is Ligandry's, not the paper's: the paper's box and effort for AutoDock Vina and GOLD were not read, and the engines are not those two. The receptor is cleaned by Ligandry's own receptor cleaning with water and every hetero group removed (what the product does when the user removes them).
The box is
the crystal ligand's extent plus 8 A in each direction (16 A at least); AutoDock-GPU 20 runs, GNINA exhaustiveness 8, seed 1. The result is therefore a
comparison of classes (AC-3 does not claim to reproduce a number), read with `bench_engines_summary.py`.
The real installs under ~/.ligandry are linked read-only into a scratch prefix, never written to.
"""
import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from ligandry import poses as pose_layer                    # noqa: E402
from ligandry import validity                               # noqa: E402
from ligandry.engines import Box, Ligand                    # noqa: E402
from ligandry.prep.tools import find_tool                   # noqa: E402
from ligandry.runner import Campaign, EngineRun             # noqa: E402
from ligandry.runstore import RunStore                      # noqa: E402

REAL = Path.home() / ".ligandry"
FOLDER = {"astex": "astex_diverse_set", "posebuster": "posebusters_benchmark_set"}
EFFORT = {"autodock-gpu": {"nrun": 20, "seed": 1}, "gnina": {"exhaustiveness": 8, "seed": 1}}
MARGIN_A, MIN_EDGE_A = 8.0, 16.0


def sdf_atoms(path: Path):
    lines = path.read_text().splitlines()
    n = int(lines[3][:3])
    return [(float(l[0:10]), float(l[10:20]), float(l[20:30]), l[31:34].strip()) for l in lines[4:4 + n]]


def protein_only(source: Path, target: Path) -> Path:
    """The receptor as the product hands it to every engine once the user has removed every hetero group: Ligandry's own cleaning
    (`ligandry/prep/receptor_analysis.py`, which the receptor screens run in the rdkit-meeko environment), with water and every hetero group removed.
    The paper's files keep cofactors, which Meeko cannot always template; a cofactor-free receptor is also what the cofactor checks then report as not applicable."""
    python = find_tool(REAL, "meeko-python")
    script = ROOT / "ligandry" / "prep" / "receptor_analysis.py"
    env = {"PYTHONDONTWRITEBYTECODE": "1", "PATH": "/usr/bin:/bin"}
    analysed = subprocess.run([str(python), str(script), "analyse", str(source)], capture_output=True, text=True, timeout=300, env=env)
    answer = json.loads(analysed.stdout.strip().splitlines()[-1])
    if not answer.get("ok"):
        raise RuntimeError(f"Ligandry's receptor analysis refused the file: {answer.get('reason')}")
    hetero = {g["resname"]: "remove" for g in answer["analysis"].get("hetero_groups", [])}
    # a modified residue the user would be asked about: it is treated as the residue the analysis itself suggests (`treat_as`, e.g. CSO as CYS), else removed
    nonstandard = {r["resname"]: (r.get("treat_as") or "remove") for r in answer["analysis"].get("nonstandard_residues", []) if r.get("resname")}
    choices = target.with_suffix(".choices.json")
    choices.write_text(json.dumps({"model": 1, "altloc": "highest_occupancy", "waters": "remove", "hetero": hetero, "nonstandard": nonstandard}))
    cleaned = subprocess.run([str(python), str(script), "clean", str(source), str(choices), str(target)], capture_output=True, text=True, timeout=300, env=env)
    if not json.loads(cleaned.stdout.strip().splitlines()[-1]).get("ok"):
        raise RuntimeError("Ligandry's receptor cleaning failed")
    return target


def box_for(ligand: Path) -> Box:
    heavy = [(x, y, z) for x, y, z, e in sdf_atoms(ligand) if e != "H"]
    lo = [min(p[i] for p in heavy) for i in range(3)]
    hi = [max(p[i] for p in heavy) for i in range(3)]
    return Box(tuple(round((a + b) / 2, 3) for a, b in zip(lo, hi)), tuple(round(max(MIN_EDGE_A, b - a + MARGIN_A), 2) for a, b in zip(lo, hi)))


def linked_prefix(root: Path) -> Path:
    prefix = root / "prefix"
    prefix.mkdir(parents=True, exist_ok=True)
    for name in ("components", "envs", "bin"):
        if (REAL / name).exists() and not (prefix / name).exists():
            (prefix / name).symlink_to(REAL / name)
    return prefix


def dock_one(ident: str, folder: Path, engines, prefix: Path, scratch: Path, python: Path) -> dict:
    started = time.time()
    crystal = folder / f"{ident}_ligand.sdf"
    start = folder / f"{ident}_ligand_start_conf.sdf"
    work = scratch / ident
    work.mkdir(parents=True, exist_ok=True)
    protein = protein_only(folder / f"{ident}_protein.pdb", work / "protein_only.pdb")
    out = {"id": ident, "engines": {}, "seconds": None}
    store = RunStore(work / "db.sqlite")
    rid = store.create_run(ident, {})
    box = box_for(crystal)
    out["box"] = {"center": list(box.center), "size": list(box.size)}
    camp = Campaign(store, rid, protein, [Ligand("ligand", path=start)], [EngineRun(e, dict(EFFORT[e])) for e in engines], prefix, work / "run", box=box)
    status = camp.run()
    out["campaign"] = status
    rows = {r["engine"]: r for r in store.results(rid)}
    recepts = pose_layer.receptor_pdb({"config": {"receptor": str(protein)}}, work / "run")[0]
    (work / "receptor.pdb").write_text(recepts)
    texts, order = [], []
    for engine in engines:
        row = rows.get(engine)
        if row is None or row["status"] != "done":
            out["engines"][engine] = {"state": "no_result", "error": (row or {}).get("error") or "no result row"}
            continue
        listing = pose_layer.list_poses(row)
        if not listing.get("available") or listing.get("best") is None:
            out["engines"][engine] = {"state": "no_poses", "error": listing.get("reason")}
            continue
        best = int(listing["best"])
        texts.append(validity._record(pose_layer.pose_text(row, best, "sdf", prefix)[0]))
        order.append((engine, best, row.get("score")))
    if texts:
        (work / "poses.sdf").write_text("".join(texts))
        job = {"poses": str(work / "poses.sdf"), "protein": str(work / "receptor.pdb"), "reference": str(crystal), "out": str(work / "out.json")}
        answer = validity._run_worker(python, job, work, 300)
        for (engine, best, score), posed in zip(order, answer["poses"]):
            checks = {cid: c["state"] for cid, c in posed["checks"].items() if cid in {i for i, _ in validity.PUBLISHED_IDS}}
            out["engines"][engine] = {"state": "ok", "pose": best, "score": score, "rmsd_A": posed.get("rmsd_A"), "checks": checks,
                                      "failed": [c for c, s in checks.items() if s == "fail"]}
        out["versions"] = answer.get("versions")
    out["seconds"] = round(time.time() - started, 1)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bench", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--set", choices=["astex", "posebusters308"], default="astex")
    ap.add_argument("--limit", type=int, default=10 ** 9)
    ap.add_argument("--stride", type=int, default=1, help="take every K-th complex of the sorted list (a deterministic subset)")
    ap.add_argument("--engines", default="autodock-gpu,gnina")
    ap.add_argument("--keep", action="store_true", help="keep the scratch folder (grids, poses) after the run")
    a = ap.parse_args()
    bench, out = Path(a.bench), Path(a.out)
    engines = a.engines.split(",")
    python = validity.python_for(REAL)
    ids308 = {x.strip() for x in (bench / "ids308" / "posebusters_pdb_ccd_ids.txt").read_text().splitlines() if x.strip()}
    if a.set == "astex":
        todo = sorted((p.name, p) for p in (bench / "data" / FOLDER["astex"]).iterdir() if p.is_dir())
    else:
        todo = sorted((p.name, p) for p in (bench / "data" / FOLDER["posebuster"]).iterdir() if p.is_dir() and p.name in ids308)
    todo = todo[:: max(1, a.stride)]
    done = {json.loads(line)["id"] for line in out.read_text().splitlines() if line.strip()} if out.exists() else set()
    scratch = Path(tempfile.mkdtemp(prefix="ligandry-bench-"))
    prefix = linked_prefix(scratch)
    print(f"scratch {scratch}; {len(todo)} complexes, {len(done)} already done", flush=True)
    for n, (ident, folder) in enumerate(todo[: a.limit]):
        if ident in done:
            continue
        try:
            record = dock_one(ident, folder, engines, prefix, scratch, python)
        except Exception as exc:                                   # noqa: BLE001  a failure is a result, recorded and counted
            record = {"id": ident, "error": f"{type(exc).__name__}: {exc}"[:300], "trace": traceback.format_exc()[-600:]}
        with open(out, "a") as fh:
            fh.write(json.dumps(record) + "\n")
        shutil.rmtree(scratch / ident, ignore_errors=True)
        print(f"{n + 1}/{len(todo)} {ident}: {record.get('seconds')} s {record.get('error', '')}", flush=True)
    if not a.keep:
        shutil.rmtree(scratch, ignore_errors=True)


if __name__ == "__main__":
    main()
