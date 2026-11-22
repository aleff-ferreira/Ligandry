"""Regenerates `ad_poses.json.gz`: the input ligand AutoDock-GPU was handed (the `INPUT-LIGAND-PDBQT` lines every DLG echoes) and its five
docked poses as the real pose worker rebuilds them (SDF in the template's atom order), from the repository's real DLG.

    python tests/data/atom_map/make_ad_fixture.py

The frozen-bond check (`tests/test_frozen_check.py`) reads this file, so it never needs the worker."""
import gzip
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from ligandry.dlg import extract_pose, parse_dlg           # noqa: E402
from ligandry.prep.tools import find_tool                  # noqa: E402

REAL = Path.home() / ".ligandry"
DLG = ROOT / "tests" / "data" / "dlg" / "benznidazole_v16.dlg.gz"


def main() -> None:
    text = gzip.open(DLG, "rt").read()
    parsed = parse_dlg(text)
    input_pdbqt = "\n".join(line[len("INPUT-LIGAND-PDBQT: "):] for line in text.splitlines() if line.startswith("INPUT-LIGAND-PDBQT: ")) + "\n"
    work = Path(tempfile.mkdtemp(prefix="ad-fixture-"))
    dlg = work / "benznidazole.dlg"
    dlg.write_text(text)
    out = work / "poses.sdf"
    job = work / "job.json"
    job.write_text(json.dumps({"source": str(dlg), "is_dlg": True, "out": str(out), "name": "benznidazole", "properties": {}}))
    python = find_tool(REAL, "meeko-python")
    done = subprocess.run([str(python), str(ROOT / "ligandry" / "pose_worker.py"), str(job)], capture_output=True, text=True)
    if not out.exists():
        raise SystemExit(f"the pose worker failed: {done.stdout[-300:]} {done.stderr[-300:]}")
    records = [r + "$$$$\n" for r in out.read_text().split("$$$$\n") if r.strip()]
    order = parsed.model_order                               # run numbers in the order the SDF holds them
    poses = [{"run": run, "sdf": records[i], "pdbqt": extract_pose(dlg, run)} for i, run in enumerate(order)]
    with gzip.open(Path(__file__).with_name("ad_poses.json.gz"), "wt", compresslevel=9) as fh:
        json.dump({"_about": "Real AutoDock-GPU 1.6 DLG of benznidazole: its input PDBQT and its poses as SDF (template order) and PDBQT.",
                   "input_pdbqt": input_pdbqt, "poses": poses}, fh, separators=(",", ":"))
    print(len(poses), "poses; runs", order)


if __name__ == "__main__":
    main()
