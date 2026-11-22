"""Regenerates `vina_poses.json.gz`: the poses of the real AutoDock Vina outputs (`tests/data/vina_benznidazole_out.pdbqt.gz`, `vina_more_out.json.gz`) and of the
real Vina-GPU 2.1 output (`tests/data/vina_gpu_benznidazole_out.pdbqt.gz`) as the
real pose worker rebuilds them (SDF, in the template's atom order, bond orders and hydrogens from the REMARK SMILES lines Vina kept).

    python tests/data/atom_map/make_vina_fixture.py

The frozen-bond check (`tests/test_frozen_check.py`) reads this file, so it never needs the worker. The worker's environment is only read."""
import gzip
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from ligandry.poses import pdbqt_models                    # noqa: E402
from ligandry.prep.tools import find_tool                  # noqa: E402

REAL = Path.home() / ".ligandry"
DATA = ROOT / "tests" / "data"
KEEP = 2                                                    # poses kept of each of the three extra molecules (benznidazole keeps all nine)


def convert(name: str, text: str, keep: int) -> list:
    """The first `keep` poses of a Vina output as (SDF the real worker rebuilds, the PDBQT model it came from)."""
    blocks = pdbqt_models(text)
    work = Path(tempfile.mkdtemp(prefix="vina-fixture-"))
    source, out, job = work / f"{name}_out.pdbqt", work / "poses.sdf", work / "job.json"
    source.write_text(text)
    job.write_text(json.dumps({"source": str(source), "is_dlg": False, "out": str(out), "name": name, "properties": {}}))
    python = find_tool(REAL, "meeko-python")
    done = subprocess.run([str(python), str(ROOT / "ligandry" / "pose_worker.py"), str(job)], capture_output=True, text=True)
    if not out.exists():
        raise SystemExit(f"the pose worker failed on {name}: {done.stdout[-300:]} {done.stderr[-300:]}")
    records = [r + "$$$$\n" for r in out.read_text().split("$$$$\n") if r.strip()]
    if len(records) != len(blocks):
        raise SystemExit(f"{name}: {len(blocks)} models in the PDBQT but {len(records)} poses in the SDF")
    return [{"n": i + 1, "sdf": record, "pdbqt": block} for i, (record, block) in enumerate(zip(records, blocks))][:keep]


def main() -> None:
    molecules = {"benznidazole": {"poses": convert("benznidazole", gzip.open(DATA / "vina_benznidazole_out.pdbqt.gz", "rt").read(), 99)},
                 "benznidazole_vina_gpu": {"poses": convert("benznidazole", gzip.open(DATA / "vina_gpu_benznidazole_out.pdbqt.gz", "rt").read(), 99)}}
    for name, text in json.loads(gzip.open(DATA / "atom_map" / "vina_more_out.json.gz", "rt").read())["outputs"].items():
        molecules[name] = {"poses": convert(name, text, KEEP)}
    about = ("Real AutoDock Vina 1.2.7 output (and, for `benznidazole_vina_gpu`, real Vina-GPU 2.1 output) as the real pose worker rebuilds it: per molecule, "
             "each pose as SDF (template atom order, bond orders and hydrogens from the REMARK SMILES lines the engine kept) and as the PDBQT model it came from. "
             "Benznidazole: all nine poses of each engine; the other molecules: the first two.")
    with gzip.open(Path(__file__).with_name("vina_poses.json.gz"), "wt", compresslevel=9) as fh:
        json.dump({"_about": about, "molecules": molecules}, fh, separators=(",", ":"))
    print({name: len(m["poses"]) for name, m in molecules.items()}, "poses")


if __name__ == "__main__":
    main()
