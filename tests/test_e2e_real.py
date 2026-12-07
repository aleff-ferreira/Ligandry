"""Opt-in integration test: raw inputs to ranked hits with the real engines installed in ~/.ligandry.

These tests dock on the GPU, so they run only when `LIGANDRY_TEST_REAL=1` is set (tests/real_env.py) and are skipped, with that reason,
in a plain `pytest`. Even then they are skipped unless AutoDock-GPU, GNINA, Meeko/PDB2PQR and AutoGrid4 are all installed and start. They
check plumbing on a 10-residue receptor fragment, not science: the box is not a binding site.

`LIGANDRY_TEST_PREFIX` points the tests at another prefix (a scratch one with the components linked or installed), so an engine installed
for the test alone, such as Vina-GPU built into a scratch prefix, is exercised without touching ~/.ligandry.
"""

import hashlib
import json
import os
from pathlib import Path

import pytest

import real_env
from ligandry.consensus import Term, combine
from ligandry.engines import REGISTRY, Box, Ligand
from ligandry.prep.tools import PrepError, find_tool
from ligandry.runner import Campaign, EngineRun
from ligandry.runstore import RunStore

pytestmark = real_env.requires_real                  # docks on the GPU: never in a plain `pytest`

REAL = Path(os.environ.get("LIGANDRY_TEST_PREFIX") or Path.home() / ".ligandry")
FRAGMENT = Path(__file__).parent / "data" / "receptor_fragment.pdb"      # heavy atoms only: exercises PDB2PQR + Meeko


def linked_prefix(tmp_path: Path) -> Path:
    """The real installs, linked into a scratch prefix, so the grid cache of this test is its own."""
    prefix = tmp_path / "prefix"
    prefix.mkdir()
    for name in ("components", "envs", "bin"):
        if (REAL / name).exists():
            (prefix / name).symlink_to(REAL / name)
    return prefix


@pytest.fixture
def prefix(tmp_path):
    for tool in ("autogrid4", "meeko-python", "mk_prepare_receptor", "pdb2pqr"):
        try:
            find_tool(REAL, tool)
        except PrepError as exc:
            pytest.skip(str(exc))
    for engine_id in ("autodock-gpu", "gnina"):
        health = REGISTRY[engine_id].health(REAL)
        if not health.ok:
            pytest.skip(f"{engine_id} is not runnable here: {health.message}")
    return linked_prefix(tmp_path)


def centroid(pdb: Path):
    xyz = [(float(l[30:38]), float(l[38:46]), float(l[46:54])) for l in pdb.read_text().splitlines() if l.startswith("ATOM")]
    return tuple(round(sum(c) / len(xyz), 2) for c in zip(*xyz))


def test_receptor_pdb_and_smiles_to_ranked_consensus(prefix, tmp_path):
    ligands = [Ligand("benznidazole", smiles="Cc1ccc(CNC(=O)Cn2cnc([N+](=O)[O-])n2)cc1"),
               Ligand("nifurtimox", smiles="CC1CS(=O)(=O)CCN1N=Cc1ccc([N+](=O)[O-])o1"),
               Ligand("fluoro_amide", smiles="O=C(NCc1ccccc1)c1ccc(F)cc1"),       # F: needs its own grid map
               Ligand("broken", smiles="C1CC((")]
    box = Box(centroid(FRAGMENT), (14.0, 14.0, 14.0))
    store = RunStore(tmp_path / "db.sqlite")
    rid = store.create_run("e2e", {})
    events = []
    camp = Campaign(store, rid, FRAGMENT, ligands,
                    [EngineRun("autodock-gpu", {"nrun": 5, "seed": 1}), EngineRun("gnina", {"exhaustiveness": 4, "seed": 1})],
                    prefix, tmp_path / "work", box=box, on_event=events.append)
    assert camp.run() == "done"
    rows = {(r["ligand"], r["engine"]): r for r in store.results(rid)}
    for name in ("benznidazole", "nifurtimox", "fluoro_amide"):
        assert rows[(name, "autodock-gpu")]["status"] == "done" and rows[(name, "gnina")]["status"] == "done", name
        assert rows[(name, "autodock-gpu")]["extras"]["rotatable_bonds"] >= 1                 # flexible, not rigid
    for engine in ("autodock-gpu", "gnina"):
        bad = rows[("broken", engine)]
        assert bad["status"] == "failed" and "invalid SMILES" in bad["error"]                # one bad ligand, no collateral
    (grid,) = (prefix / "cache" / "grids").iterdir()
    meta = json.loads((grid / "meta.json").read_text())
    assert "F" in meta["ligand_types"] and meta["provenance"]["neint"] in (1024, 2048)
    ranked = combine(store.score_table(rid), [Term("autodock-gpu.score", 0.5), Term("gnina.cnn_affinity", 0.5, True)])
    assert [r["ligand"] for r in ranked if r["complete"]].__len__() == 3 and ranked[-1]["ligand"] == "broken"
    assert any(e["type"] == "prep.finished" and e["ligand_errors"] == 1 for e in events)


def test_exported_bash_script_runs_the_same_pipeline_without_ligandry(prefix, tmp_path):
    """The generated script gets only tool locations from its environment and produces results.csv on its own."""
    import csv
    import os
    import subprocess

    from ligandry.export import generate_bash_script

    library = tmp_path / "drugs.smi"
    library.write_text("Cc1ccc(CNC(=O)Cn2cnc([N+](=O)[O-])n2)cc1 benznidazole\nO=C(NCc1ccccc1)c1ccc(F)cc1 fluoro_amide\n")
    cx, cy, cz = centroid(FRAGMENT)
    script = tmp_path / "pipeline_run.sh"
    script.write_text(generate_bash_script({"workdir": str(tmp_path / "run"), "receptor": str(FRAGMENT), "library": str(library),
                                            "grid_center": f"{cx},{cy},{cz}", "grid_size": "14,14,14", "nrun": 5, "device": 1, "seed": 7}))
    envs = REAL / "envs"
    env = {**os.environ,
           "PYTHON": str(envs / "rdkit-meeko/bin/python"), "MK_PREPARE_RECEPTOR": str(envs / "rdkit-meeko/bin/mk_prepare_receptor.py"),
           "PDB2PQR": str(envs / "rdkit-meeko/bin/pdb2pqr"), "AUTOGRID4": str(envs / "autogrid4/bin/autogrid4"),
           "AUTODOCK_GPU": str(REAL / "components/autodock-gpu/autodock_gpu")}
    proc = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True, timeout=600)
    assert proc.returncode == 0, proc.stdout[-1500:] + proc.stderr[-1500:]
    rows = list(csv.DictReader((tmp_path / "run" / "results.csv").open()))
    assert sorted(r["ligand"] for r in rows) == ["benznidazole", "fluoro_amide"]
    assert all(float(r["best_energy_kcal_mol"]) < 0 and int(r["rotatable_bonds"]) >= 1 and int(r["runs"]) == 5 for r in rows)
    assert "Prepared 2" in proc.stdout or "prepared 2 ligand(s)" in proc.stdout


@pytest.fixture
def vina_prefix(tmp_path):
    for tool in ("meeko-python", "mk_prepare_receptor", "pdb2pqr"):
        try:
            find_tool(REAL, tool)
        except PrepError as exc:
            pytest.skip(str(exc))
    health = REGISTRY["vina-gpu"].health(REAL)
    if not health.ok:
        pytest.skip(f"vina-gpu is not runnable here: {health.message}")
    return linked_prefix(tmp_path)


def test_vina_gpu_runs_a_whole_campaign_and_its_poses_keep_the_audits_frozen_bonds(vina_prefix, tmp_path):
    """Vina-GPU 2.1 through the project's own installer, on a device OpenCL gives it (on the WSL2 host this was written on, the RTX 5070 through PoCL's CUDA backend):
    raw receptor and SMILES to docked poses, then the pose layer's bond roles and the measured frozen-bond check on a pose, against the audit the preparation wrote."""
    from ligandry import poses as pose_layer
    from ligandry.plan.audit import read_audit

    ligands = [Ligand("benznidazole", smiles="Cc1ccc(CNC(=O)Cn2cnc([N+](=O)[O-])n2)cc1"), Ligand("fluoro_amide", smiles="O=C(NCc1ccccc1)c1ccc(F)cc1"),
               Ligand("broken", smiles="C1CC((")]
    store = RunStore(tmp_path / "db.sqlite")
    rid = store.create_run("vina-gpu", {})
    events = []
    camp = Campaign(store, rid, FRAGMENT, ligands, [EngineRun("vina-gpu", {"seed": 1, "thread": 8000, "num_modes": 9})], vina_prefix, tmp_path / "work",
                    box=Box((67.36, 82.44, 109.1), (22.5, 22.5, 22.5)), on_event=events.append)
    assert camp.run() == "done"
    rows = {r["ligand"]: r for r in store.results(rid)}
    assert rows["benznidazole"]["status"] == "done" and rows["fluoro_amide"]["status"] == "done"
    assert rows["benznidazole"]["score"] < 0 and rows["fluoro_amide"]["score"] < 0
    assert rows["broken"]["status"] == "failed" and "invalid SMILES" in rows["broken"]["error"]                     # one bad ligand, no collateral
    row = rows["benznidazole"]
    listing = pose_layer.list_poses(row)
    assert listing["available"] and listing["n_poses"] == 9 and all(p["vina_kcal_mol"] < 0 for p in listing["poses"])
    audit_dir = next((tmp_path / "work").rglob("benznidazole.flex.json")).parent
    audit = read_audit(audit_dir, "benznidazole")
    prepared = (audit_dir / "benznidazole.pdbqt").read_text()
    assert hashlib.sha256(prepared.encode()).hexdigest() == audit["file"]["sha256"]                                  # the file the engine was handed is the audit's
    placed, sdf = pose_layer._place_roles(row, 1, vina_prefix, audit, None)
    assert placed["available"] and sum(1 for b in placed["bonds"] if b["state"] == "free") == 5
    check, moved = pose_layer.frozen_check(placed, sdf, prepared, audit, "vina-gpu")
    assert check["state"] == "verified" and check["checked"] >= 10 and check["max_change_deg"] < 0.5 and check["free"]["turned"] == 5
