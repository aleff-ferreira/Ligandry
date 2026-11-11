"""Publication-grade scientific rigor, determinism, numerical stability, and provenance tests."""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from ligandry.engines.base import Box, JobSpec, Ligand, Result
from ligandry.engines.vina_gpu import VinaGPU
from ligandry.export import generate_bash_script
from ligandry.exports import _citations, _ro_crate
from ligandry.plan import planner
from ligandry.poses import symmetry_rmsd
from ligandry.prep.ligands import is_2d_sdf
from ligandry.prep.receptor_analysis import Atom, _resolve_altlocs, clean_file, Unreadable
from ligandry.record import finish as finish_record, seal as seal_record
from ligandry.results import ResultsTable, enrichment_metrics, parse_atoms, summary
from ligandry.runner import Campaign
from ligandry.runstore import RunStore


def test_enrichment_metrics_tie_unbiased_and_curve() -> None:
    """Equal-score ties must not inflate ROC-AUC, BEDROC_20, or EF via alphabetical ligand ordering."""
    # Suppose 20 molecules ("active_01".."active_05", "decoy_01".."decoy_15") all received identical score -7.0.
    flags = [True] * 5 + [False] * 15
    tied_scores = [-7.0] * 20
    res = enrichment_metrics(flags, scores=tied_scores)
    assert res is not None
    assert res["roc_auc"]["value"] == pytest.approx(0.5, abs=1e-6)
    assert res["ef_1pct"]["value"] == pytest.approx(1.0, abs=1e-6)
    assert res["ef_5pct"]["value"] == pytest.approx(1.0, abs=1e-6)
    assert res["ef_10pct"]["value"] == pytest.approx(1.0, abs=1e-6)
    assert res["curve"][0] == {"x": 0.0, "y": 0.0}
    assert res["curve"][-1] == {"x": 1.0, "y": 1.0}

    # Reversing tie order with identical scores produces the exact same BEDROC_20 and ROC-AUC.
    res_rev = enrichment_metrics(list(reversed(flags)), scores=tied_scores)
    assert res_rev is not None
    assert res_rev["roc_auc"]["value"] == res["roc_auc"]["value"]
    assert res_rev["bedroc_20"]["value"] == pytest.approx(res["bedroc_20"]["value"], abs=1e-6)


def test_summary_excludes_control_nonbinder_from_actives() -> None:
    run = {"id": "r1", "status": "done", "config": {"engines": ["gnina"]}, "meta": {}}
    results = [
        {"ligand": "act1", "engine": "gnina", "status": "done", "score": -9.0},
        {"ligand": "nonbind", "engine": "gnina", "status": "done", "score": -8.5},
        {"ligand": "decoy1", "engine": "gnina", "status": "done", "score": -6.0},
        {"ligand": "decoy2", "engine": "gnina", "status": "done", "score": -5.5},
    ]
    info = {
        "act1": {"role": "control_binder", "control": True, "tags": []},
        "nonbind": {"role": "control_nonbinder", "control": False, "tags": []},
        "decoy1": {"role": None, "control": False, "tags": []},
        "decoy2": {"role": None, "control": False, "tags": []},
    }
    table = ResultsTable(run, results, (), info)
    doc = summary(table)
    assert doc["enrichment"]["n_actives"] == 1
    assert doc["enrichment"]["roc_auc"]["value"] == 1.0


def test_vina_gpu_and_export_propagate_seed(tmp_path: Path) -> None:
    vg = VinaGPU()
    assert "seed" in vg.schema()["properties"]
    rec = tmp_path / "rec.pdbqt"
    rec.write_text("ATOM      1  C   ALA A   1       0.000   0.000   0.000  1.00  0.00     0.000 C\n")
    lig_dir = tmp_path / "ligs"
    lig_dir.mkdir()
    lig_file = lig_dir / "lig1.pdbqt"
    lig_file.write_text("ATOM      1  C   LIG L   1       0.000   0.000   0.000  1.00  0.00     0.000 C\n")
    out_dir = tmp_path / "out"
    out_dir.mkdir()
    cmd = vg.build_command(
        JobSpec(
            ligand=Ligand(name="lig1", path=lig_file, files={"pdbqt": lig_file}),
            receptor=rec,
            workdir=out_dir,
            box=Box((0.0, 0.0, 0.0), (20.0, 20.0, 20.0)),
            params={"thread": 8000, "seed": 1337},
        ),
        tmp_path / "Vina-GPU",
    )
    assert "--seed" in cmd
    assert cmd[cmd.index("--seed") + 1] == "1337"

    run_sh = generate_bash_script({
        "workdir": str(tmp_path / "export_pkg"),
        "receptor": str(rec),
        "library": "ligs.smi",
        "grid_center": [0.0, 0.0, 0.0],
        "grid_size": [20.0, 20.0, 20.0],
        "seed": 777,
    })
    assert '--seed "$SEED"' in run_sh
    assert "SEED=777" in run_sh


def test_conformer_seed_propagates_to_planner_and_campaign(tmp_path: Path) -> None:
    plan_doc = {
        "plan_id": "p1",
        "receptor": {"path": str(tmp_path / "rec.pdb")},
        "pocket": {"kind": "box", "center_A": [1.0, 2.0, 3.0], "size_A": [20.0, 20.0, 20.0]},
        "molecules": {"library_id": "lib1", "controls": {"binders": [], "nonbinders": []}, "shape_seed": 31415},
        "flexibility": {"effective": {"mode": "flexible"}},
        "engines": [{"id": "gnina", "use": True, "params": {"seed": 99}}],
    }
    rc = planner.run_config(plan_doc, {"seed": 27182})
    assert rc["conformer_seed"] == 27182

    rc_fallback = planner.run_config(plan_doc, {})
    assert rc_fallback["conformer_seed"] == 31415

    rec = tmp_path / "rec.pdb"
    rec.write_text("ATOM      1  C   ALA A   1       0.000   0.000   0.000  1.00  0.00           C\nEND\n")
    st = RunStore(tmp_path / "runs.db")
    try:
        camp = Campaign(st, "r_seed", rec, [], [], tmp_path / "prefix", tmp_path / "work", conformer_seed=27182)
        assert camp.conformer_seed == 27182
    finally:
        st.close()


def test_runstore_rejects_nonfinite_scores_syncs_record_and_reconciles_exports(tmp_path: Path) -> None:
    rec_file = tmp_path / "rec.pdb"
    rec_file.write_bytes(b"ATOM      1  N   ALA A   1       1.000   2.000   3.000  1.00 20.00           N\nEND\n")

    st = RunStore(tmp_path / "runs.db")
    try:
        run_id = st.create_run("rigor", {"engines": ["gnina"]})
        run_dir = tmp_path / "runs" / run_id
        run_dir.mkdir(parents=True)
        sealed = seal_record(
            None,
            run_id,
            {"receptor": str(rec_file), "engines": [{"engine_id": "gnina", "params": {"seed": 42}}]},
            run_folder=run_dir,
        )
        assert (run_dir / "record.json").is_file()
        assert sealed["inputs"]["receptor"]["sha256"] is not None
        st.set_record(run_id, sealed)

        # Save a NaN score and a finite score with NaN extra; NaN main score becomes failed NONFINITE_SCORE
        st.save_result(run_id, Result("ligB", "gnina", score=float("nan"), extras={"cnn": float("inf"), "ok": 0.8}))
        st.save_result(run_id, Result("ligA", "gnina", score=-8.2, extras={"cnn": 0.91, "bad": float("nan")}))

        rows = {r["ligand"]: r for r in st.results(run_id)}
        assert rows["ligB"]["status"] == "failed"
        assert rows["ligB"]["score"] is None
        assert rows["ligB"]["code"] == "NONFINITE_SCORE"
        assert rows["ligA"]["status"] == "done"
        assert rows["ligA"]["extras"] == {"cnn": 0.91}

        # Finalize record in reverse insertion order vs forward order -> canonical result hash must match
        run_view = {"id": run_id, "status": "done", "meta": {}}
        fin1 = finish_record(dict(sealed), run_view, [rows["ligB"], rows["ligA"]])
        fin2 = finish_record(dict(sealed), run_view, [rows["ligA"], rows["ligB"]])
        assert fin1["hashes"]["result"] == fin2["hashes"]["result"]
        assert fin1["failures"] == fin2["failures"]

        digest = st.finalize_record(run_id, {"done": 1, "failed": 1}, status="done")
        assert digest is not None
        disk_record = json.loads((run_dir / "record.json").read_text())
        assert disk_record["record_hash"] == digest
        assert disk_record["hashes"]["result"] == fin1["hashes"]["result"]

        # Orphaned export in 'building' state must be reconciled on restart
        exp_id = st.create_export(run_id, {"include": {}})
        st.reconcile_interrupted(active=())
        exp = st.get_export(exp_id)
        assert exp is not None and exp["status"] == "failed"
    finally:
        st.close()


def test_parse_atoms_normalizes_halogens_and_pdbqt_types() -> None:
    pdb_text = "\n".join([
        "ATOM      1  CA  ALA A   1       1.000   2.000   3.000  1.00 20.00           C  ",
        "HETATM    2 CL1  LIG L   1       4.000   2.000   3.000  1.00 20.00          CL  ",
        "HETATM    3 BR1  LIG L   1       5.000   2.000   3.000  1.00 20.00              ",
        "HETATM    4  O1  LIG L   1       6.000   2.000   3.000  1.00  0.00    -0.300 OA",
        "HETATM    5  H1  LIG L   1       6.900   2.000   3.000  1.00  0.00     0.200 HD",
    ])
    atoms = parse_atoms(pdb_text)
    assert [a["element"] for a in atoms] == ["C", "Cl", "Br", "O", "H"]


def test_symmetry_rmsd_enforces_chiral_parity_and_ignores_drifted_counterion() -> None:
    # Meso-like 2-stereocenter scaffold: F-CH(Cl)-CH(Cl)-F where C0 and C1 have opposite chirality (R vs S)
    # C0 at (0,0,0) bonded to C1(1.5,0,0), F0(-0.5, 1.2, 0.0), Cl0(-0.5, -0.6, +1.2)
    # C1 at (1.5,0,0) bonded to C0(0,0,0), F1(2.0, 1.2, 0.0), Cl1(2.0, -0.6, +1.2) -> mirror across x=0.75 => meso!
    pose_a = [
        {"element": "C", "x": 0.0, "y": 0.0, "z": 0.0},
        {"element": "C", "x": 1.5, "y": 0.0, "z": 0.0},
        {"element": "F", "x": -0.5, "y": 1.2, "z": 0.0},
        {"element": "Cl", "x": -0.5, "y": -0.6, "z": 1.2},
        {"element": "F", "x": 2.0, "y": 1.2, "z": 0.0},
        {"element": "Cl", "x": 2.0, "y": -0.6, "z": 1.2},
    ]
    # Reflect across x = 0.75 in space (improper reflection -> swaps C0 and C1 spatial positions while keeping
    # the exact same meso molecule only via 180-deg rotation, NOT via direct x-reflection!).
    # In pose_b, keep C0/C1 at displaced positions where swapping C0<->C1 would give 0.0 if chirality were ignored,
    # while true C0->C0, C1->C1 gives > 1.0 A!
    pose_b = [
        {"element": "C", "x": 1.5, "y": 0.0, "z": 0.0},      # C0 moved to (1.5, 0, 0) with rotated R configuration:
        {"element": "C", "x": 0.0, "y": 0.0, "z": 0.0},      # wait: let's rotate pose_a by 180 deg around y-axis centered at x=0.75!
        # 180-deg rotation around (x=0.75, z=0): x' = 1.5 - x, y' = y, z' = -z (proper rotation, det=+1!):
        {"element": "F", "x": 2.0, "y": 1.2, "z": 0.0},      # F0 at (2.0, 1.2, 0.0)
        {"element": "Cl", "x": 2.0, "y": -0.6, "z": -1.2},   # Cl0 at (2.0, -0.6, -1.2) -> z is -1.2, NOT +1.2!
        {"element": "F", "x": -0.5, "y": 1.2, "z": 0.0},     # F1 at (-0.5, 1.2, 0.0)
        {"element": "Cl", "x": -0.5, "y": -0.6, "z": -1.2},  # Cl1 at (-0.5, -0.6, -1.2)
    ]
    # Notice! In pose_b vs pose_a:
    # - True mapping C0->C0, C1->C1 has RMSD > 1.5 A (molecule rotated 180 deg in pocket!).
    # - Achiral illegal mapping C0->C1, C1->C0 maps F0(2.0,1.2,0) to F1(2.0,1.2,0) (dist 0!), C0(1.5,0,0) to C1(1.5,0,0) (dist 0!),
    #   and Cl0(2.0,-0.6,-1.2) to Cl1(2.0,-0.6,+1.2) (dist 2.4 -> smaller SQ than rotating the whole backbone if arms were long!).
    # Even simpler: enantiomer test! (R)-CH(F)(Cl)(Br) vs (S)-CH(F)(Cl)(Br) must return None (cannot map R to S):
    r_enantiomer = [
        {"element": "C", "x": 0.0, "y": 0.0, "z": 0.0},
        {"element": "F", "x": 1.3, "y": 0.0, "z": 0.0},
        {"element": "Cl", "x": -0.5, "y": 1.5, "z": 0.0},
        {"element": "Br", "x": -0.5, "y": -0.7, "z": 1.6},
    ]
    s_enantiomer = [
        {"element": "C", "x": 0.0, "y": 0.0, "z": 0.0},
        {"element": "F", "x": 1.3, "y": 0.0, "z": 0.0},
        {"element": "Cl", "x": -0.5, "y": 1.5, "z": 0.0},
        {"element": "Br", "x": -0.5, "y": -0.7, "z": -1.6},
    ]
    assert symmetry_rmsd(r_enantiomer, s_enantiomer) is None
    assert symmetry_rmsd(r_enantiomer, r_enantiomer) == 0.0
    assert symmetry_rmsd(pose_a, pose_b) is not None and symmetry_rmsd(pose_a, pose_b) > 1.5

    # Disconnected salt counterion drifted by 10 A should not inflate scaffold RMSD
    salt_a = r_enantiomer + [{"element": "Na", "x": 8.0, "y": 0.0, "z": 0.0}]
    salt_b = r_enantiomer + [{"element": "Na", "x": 18.0, "y": 0.0, "z": 0.0}]
    assert symmetry_rmsd(salt_a, salt_b) == 0.0


def test_is_2d_sdf_detects_flat_v2000_blocks(tmp_path: Path) -> None:
    flat_sdf = tmp_path / "flat.sdf"
    flat_sdf.write_text(
        "lig2d\n  RDKit          2D\n\n  3  2  0  0  0  0  0  0  0  0999 V2000\n"
        "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "    1.5000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "    2.2500    1.2990    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "  1  2  1  0\n  2  3  1  0\nM  END\n$$$$\n"
    )
    assert is_2d_sdf(flat_sdf) is True

    sdf_3d = tmp_path / "conf3d.sdf"
    sdf_3d.write_text(
        "lig3d\n  RDKit          3D\n\n  3  2  0  0  0  0  0  0  0  0999 V2000\n"
        "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "    1.5000    0.0000    0.4200 C   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "    2.2500    1.2990   -0.3100 O   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "  1  2  1  0\n  2  3  1  0\nM  END\n$$$$\n"
    )
    assert is_2d_sdf(sdf_3d) is False


def test_coherent_altloc_resolution_and_empty_receptor_guard(tmp_path: Path) -> None:
    # Conformer B has higher summed occupancy across the sidechain (0.55 + 0.55 = 1.10 > 0.60 + 0.40 = 1.00)
    # even though atom CB has A=0.60 > B=0.55; coherent resolution picks conformer B for both CB and OG without chimeric geometry!
    ratoms = [
        Atom("ATOM", 1, "CA", "", "SER", "A", 10, "", 0.0, 0.0, 0.0, 1.0, "C", 1),
        Atom("ATOM", 2, "CB", "A", "SER", "A", 10, "", 1.5, 0.0, 0.0, 0.60, "C", 1),
        Atom("ATOM", 3, "CB", "B", "SER", "A", 10, "", 1.5, 0.2, 0.0, 0.55, "C", 1),
        Atom("ATOM", 4, "OG", "A", "SER", "A", 10, "", 2.4, 0.9, 0.0, 0.40, "O", 1),
        Atom("ATOM", 5, "OG", "B", "SER", "A", 10, "", 2.4, -0.9, 0.0, 0.55, "O", 1),
    ]
    changes = {"altloc_atoms_resolved": 0}
    resolved = _resolve_altlocs(ratoms, "highest_occupancy", changes)
    assert len(resolved) == 3
    by_name = {a.name: a for a in resolved}
    assert by_name["CB"].y == pytest.approx(0.2)
    assert by_name["OG"].y == pytest.approx(-0.9)
    assert all(a.altloc == "" for a in resolved)
    assert ratoms[1].altloc == "A"  # input atoms not mutated

    # Empty receptor after stripping waters raises Unreadable
    water_only = tmp_path / "water.pdb"
    water_only.write_text("HETATM    1  O   HOH A 101       1.000   2.000   3.000  1.00 10.00           O\nEND\n")
    with pytest.raises(Unreadable):
        clean_file(water_only, {"waters": "remove"}, tmp_path / "cleaned.pdb")


def test_ro_crate_and_complete_citations() -> None:
    bib = _citations(["autodock-gpu", "gnina", "vina-gpu", "boltz2", "dynamicbind"])
    for token in ("autodockgpu", "gnina", "vinagpu2", "boltz2", "dynamicbind", "morris2009autodock4", "meeko", "rdkit"):
        assert token in bib
    crate = _ro_crate(
        {"id": "run42", "name": "CDK2 Screen", "record_hash": "abc123"},
        "cdk2-screen",
        "plan999",
        [{"path": "cdk2-screen/results.csv", "bytes": 128, "sha256": "deadbeef"}],
        "2026-11-10T00:00:00Z",
    )
    assert crate["@context"] == "https://w3id.org/ro/crate/1.1/context"
    graph_ids = {node["@id"]: node for node in crate["@graph"]}
    assert "ro-crate-metadata.json" in graph_ids
    assert graph_ids["results.csv"]["sha256"] == "deadbeef"
