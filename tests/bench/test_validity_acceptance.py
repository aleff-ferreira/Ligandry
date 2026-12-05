"""Acceptance checks AC-1 and AC-2 of docs/design/UPGRADE_RECOMMENDATION_2026-11-20.md, on public, non-sensitive data, with Ligandry's own worker.

    bash docs/design/upgrade-validity/fetch_reference_data.sh /path/to/bench        # Zenodo 8278563 (CC BY 4.0), checksum-verified
    pip install --target /tmp/pbsite posebusters==0.6.5                              # Python 3.12
    LIGANDRY_BENCH_DATA=/path/to/bench LIGANDRY_TEST_POSEBUSTERS_SITE=/tmp/pbsite LIGANDRY_TEST_REAL=1 .venv/bin/python -m pytest tests/bench -q

(`LIGANDRY_TEST_REAL=1` lets AC-2 read the owner's rdkit-meeko environment, tests/real_env.py; AC-1 needs only the other two.)

AC-1  the checker reproduces the published per-check booleans of the 513 crystal ligands: no miss on the 393 complexes the paper reports on
      (Astex Diverse set 85 + PoseBusters Benchmark 308); on the other 120 only the one recorded borderline result (energy ratio of 7T0U_E3I).
AC-2  Ligandry's own conversion (Meeko prepares the ligand, `ligandry/pose_worker.py` rebuilds it in the real `rdkit-meeko` environment) keeps
      the molecule itself and valid: the four identity checks never change; all 18 outcomes are unchanged on the 393 headline complexes; on the
      other 120 only the two recorded hydrogen-dependent changes; no heavy atom moves (RMSD to the crystal pose at most 0.01 A).
The golden lists were measured on 2026-11-20 (PoseBusters 0.6.5, RDKit 2026.09.2, Meeko 0.8.0) and live in docs/design/upgrade-validity/results/.
A version bump that changes them is a finding to review, not a number to edit.
"""

import csv
import json
import os
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

import real_env
from ligandry import validity, validity_worker
from test_poses import REAL_ENVS

BENCH = os.environ.get("LIGANDRY_BENCH_DATA")
pytestmark = pytest.mark.skipif(not BENCH, reason="set LIGANDRY_BENCH_DATA to a folder made by docs/design/upgrade-validity/fetch_reference_data.sh")
GOLDEN_AC1 = {("7T0U_E3I", "internal_energy")}
GOLDEN_AC2 = {("7P4J_5JK", "double_bond_flatness"), ("7T0U_E3I", "internal_energy")}
IDENTITY = set(validity_worker.IDENTITY)
CSV_TO_CHECK = {
    "docked_ligand_successfully_loaded": "loaded", "molecule_passes_rdkit_sanity_check": "sanitization", "molecular_formula_preserved": "molecular_formula",
    "molecular_bonds_preserved": "molecular_bonds", "sp3_stereochemistry_preserved": "tetrahedral_chirality",
    "double_bond_stereochemistry_preserved": "double_bond_stereochemistry", "bond_lengths_within_bounds": "bond_lengths", "bond_angles_within_bounds": "bond_angles",
    "no_internal_clashes": "internal_steric_clash", "aromatic_ring_flatness_passes": "aromatic_ring_flatness", "double_bond_flatness_passes": "double_bond_flatness",
    "energy_ratio_within_threshold": "internal_energy", "no_clashes_with_protein": "minimum_distance_to_protein",
    "no_clashes_with_organic_cofactors": "minimum_distance_to_organic_cofactors", "no_clashes_with_inorganic_cofactors": "minimum_distance_to_inorganic_cofactors",
    "no_volume_clash_with_protein": "volume_overlap_with_protein", "no_volume_clash_with_organic_cofactors": "volume_overlap_with_organic_cofactors",
    "no_volume_clash_with_inorganic_cofactors": "volume_overlap_with_inorganic_cofactors",
}
FOLDER = {"astex": "astex_diverse_set", "posebuster": "posebusters_benchmark_set"}
JOBS = 8


@pytest.fixture(scope="module")
def complexes():
    work = Path(BENCH)
    ids308 = {x.strip() for x in (work / "ids308" / "posebusters_pdb_ccd_ids.txt").read_text().splitlines() if x.strip()}
    out = []
    with open(work / "csv" / "posebusters_paper_results.csv", newline="") as f:
        for row in csv.DictReader(f):
            if row["method"] != "crystal_structures":
                continue
            ident = f'{row["pdb_id"]}_{row["ccd_id"]}'
            folder = work / "data" / FOLDER[row["dataset"]] / ident
            out.append({"id": ident, "headline": row["dataset"] == "astex" or ident in ids308, "ligand": folder / f"{ident}_ligand.sdf",
                        "protein": folder / f"{ident}_protein.pdb", "paper": {CSV_TO_CHECK[c]: row[c] == "True" for c in CSV_TO_CHECK}})
    assert len(out) == 513 and sum(c["headline"] for c in out) == 393
    return out


def run_worker(python, complex_, workdir, poses=None, reference=True):
    workdir.mkdir(parents=True, exist_ok=True)
    job = {"poses": str(poses or complex_["ligand"]), "protein": str(complex_["protein"]), "out": str(workdir / "out.json"),
           "planned": {"sdf": str(complex_["ligand"]), "smiles": None}, "reference": str(complex_["ligand"]) if reference else None}
    return validity._run_worker(python, job, workdir, 300)["poses"][0]


def states(pose):
    """True where a check passes or has nothing to check, as the paper's table counts them; False for a fail or a check that was not made."""
    return {cid: pose["checks"][cid]["state"] in ("pass", "not_applicable") for cid in validity_worker.PUBLISHED_IDS_FLAT}


def run_all(python, complexes, root, poses_for=None):
    def one(c):
        poses = poses_for(c) if poses_for else None
        return c["id"], run_worker(python, c, root / c["id"], poses=poses)
    with ThreadPoolExecutor(max_workers=JOBS) as pool:
        return dict(pool.map(one, complexes))


@pytest.fixture(scope="module")
def checker_python(tmp_path_factory):
    """Python 3.12 with a pip --target folder holding posebusters and RDKit: a stand-in for the `pose-validity` environment."""
    site, py = os.environ.get("LIGANDRY_TEST_POSEBUSTERS_SITE"), shutil.which(os.environ.get("LIGANDRY_TEST_POSEBUSTERS_PYTHON", "python3.12"))
    if not site or not Path(site).is_dir() or not py:
        pytest.skip("set LIGANDRY_TEST_POSEBUSTERS_SITE to a `pip install --target` folder with posebusters (Python 3.12)")
    wrapper = tmp_path_factory.mktemp("checker") / "pose-validity-python"
    wrapper.write_text(f'#!/bin/sh\nexport PYTHONPATH="{site}"\nexec "{py}" "$@"\n')
    wrapper.chmod(0o755)
    return wrapper


@pytest.fixture(scope="module")
def ac1(complexes, checker_python, tmp_path_factory):
    return run_all(checker_python, complexes, tmp_path_factory.mktemp("ac1"))


def test_ac1_the_checker_reproduces_the_published_crystal_results(ac1, complexes):
    misses = {(c["id"], cid) for c in complexes for cid, expected in c["paper"].items() if states(ac1[c["id"]])[cid] != expected}
    headline = {c["id"] for c in complexes if c["headline"]}
    assert not {m for m in misses if m[0] in headline}, "a published result on the paper's own 393 complexes is not reproduced"
    assert misses <= GOLDEN_AC1, f"unrecorded differences: {sorted(misses - GOLDEN_AC1)}"
    assert len(ac1) == 513


def test_ac2_ligandrys_own_conversion_keeps_the_molecule_itself_and_valid(ac1, complexes, checker_python, tmp_path_factory):
    real_env.require()                                    # AC-2 reads the owner's rdkit-meeko environment (LIGANDRY_TEST_REAL=1, tests/real_env.py)
    prefix = REAL_ENVS.parent
    python_meeko = prefix / "envs" / "rdkit-meeko" / "bin" / "python"
    if not python_meeko.is_file():
        pytest.skip("needs the real rdkit-meeko environment (used read-only)")
    root = tmp_path_factory.mktemp("ac2")
    here = Path(__file__).parent
    job = {"items": [{"id": c["id"], "sdf": str(c["ligand"]), "pdbqt": str(root / f"{c['id']}.pdbqt")} for c in complexes]}
    (root / "prepare.json").write_text(json.dumps(job))
    done = subprocess.run([str(python_meeko), str(here / "meeko_prepare.py"), str(root / "prepare.json")], capture_output=True, text=True, timeout=1800)
    summary = json.loads(done.stdout.strip().splitlines()[-1])
    assert summary["prepared"] == 513 and not summary["failed"], summary["failed"]

    def convert(c):
        source, sdf = root / f"{c['id']}.pdbqt", root / f"{c['id']}.rebuilt.sdf"
        (root / f"{c['id']}.job.json").write_text(json.dumps({"source": str(source), "is_dlg": False, "out": str(sdf), "name": c["id"], "properties": {}}))
        proc = subprocess.run([str(python_meeko), str(Path(validity.__file__).parent / "pose_worker.py"), str(root / f"{c['id']}.job.json")],
                              capture_output=True, text=True, timeout=300)           # Ligandry's own worker, unchanged
        assert proc.returncode == 0, (c["id"], proc.stdout[-300:])
        return sdf
    with ThreadPoolExecutor(max_workers=JOBS) as pool:
        rebuilt_files = dict(zip((c["id"] for c in complexes), pool.map(convert, complexes)))
    rebuilt = run_all(checker_python, complexes, root / "checks", poses_for=lambda c: rebuilt_files[c["id"]])
    changed = {(c["id"], cid) for c in complexes for cid in validity_worker.PUBLISHED_IDS_FLAT if states(rebuilt[c["id"]])[cid] != states(ac1[c["id"]])[cid]}
    headline = {c["id"] for c in complexes if c["headline"]}
    assert not {x for x in changed if x[1] in IDENTITY}, "the conversion changed the molecule itself"
    assert not {x for x in changed if x[0] in headline}, "the conversion changed an outcome on the paper's own complexes"
    assert changed <= GOLDEN_AC2, f"unrecorded changes: {sorted(changed - GOLDEN_AC2)}"
    assert max(p["rmsd_A"] for p in rebuilt.values()) <= 0.01, "a heavy atom moved in the conversion"


def test_ac4_the_reference_file_is_exactly_what_the_public_data_give(tmp_path):
    out = tmp_path / "regenerated.json"
    root = Path(__file__).resolve().parents[2]
    subprocess.run(["python3", "-I", str(root / "docs" / "design" / "upgrade-validity" / "make_reference.py"), "--work", str(BENCH), "--out", str(out)], check=True,
                   capture_output=True)
    assert json.loads(out.read_text()) == validity.reference(), "ligandry/reference/posebusters_reference.json is not what the checksummed public data give"
