"""Pose, receptor, energy and contacts endpoints (API_CONTRACT 9) on real AutoDock-GPU and GNINA output fixtures.

The SDF conversion runs the pose worker in the real `rdkit-meeko` environment when it is installed under ~/.ligandry
(linked into the scratch prefix, never written to); without it the SDF checks are skipped and the 503 is asserted.
"""

import gzip
import json
import math
import shutil
import zipfile
import io
import time
from pathlib import Path

import pytest

from ligandry.api.app import app
from ligandry.api.runstate import run_dir, store
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, Result
from ligandry.engines.base import BatchSpec, Ligand
from ligandry.poses import in_box, parse_pose_id, pose_id, sdf_records
from ligandry.runstore import result_key
from ligandry import atom_map, poses as pose_layer
from pdbqt_truth import engine_free_bonds

DATA = Path(__file__).parent / "data"
ATOM_MAP = json.loads(gzip.open(DATA / "atom_map" / "real_molecules.json.gz", "rt").read())["molecules"]
REAL_ENVS = Path.home() / ".ligandry" / "envs"
SMILES = "Cc1ccc(CNC(=O)Cn2cnc([N+](=O)[O-])n2)cc1"


@pytest.fixture
def client(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    if (REAL_ENVS / "rdkit-meeko").is_dir():
        (home / "envs").symlink_to(REAL_ENVS)                      # read-only use of the real worker environment
    monkeypatch.setenv("LIGANDRY_HOME", str(home))
    return make_client(app), home


def header_center_x(home: Path) -> str:
    from ligandry.dlg import parse_dlg
    return f"{parse_dlg(gzip.open(DATA / 'dlg' / 'benznidazole_v16.dlg.gz', 'rt').read()).grid_center[0]:g}"


def has_worker(home: Path) -> bool:
    return (home / "envs" / "rdkit-meeko" / "bin" / "python").exists()


def seeded_run(home: Path) -> str:
    """A finished two-engine run whose files are the real fixtures: a v1.6 DLG + best pose and a GNINA SDF.gz."""
    st = store()
    from ligandry.dlg import parse_dlg
    header = parse_dlg(gzip.open(DATA / "dlg" / "benznidazole_v16.dlg.gz", "rt").read())
    rid = st.create_run("poses", {"receptor": str(DATA / "receptor_fragment.pdb"),
                                  "engines": [{"engine_id": "autodock-gpu", "params": {"nrun": 5, "seed": 1}}, {"engine_id": "gnina", "params": {}}],
                                  "ligands": [{"name": "benznidazole", "smiles": SMILES}],
                                  "box": {"center": list(header.grid_center), "size": list(header.grid_size)}}, plan_hash="f" * 64)
    wd = run_dir(rid) / "autodock-gpu" / "batch_00000"
    wd.mkdir(parents=True)
    (wd / "benznidazole.dlg").write_text(gzip.open(DATA / "dlg" / "benznidazole_v16.dlg.gz", "rt").read())
    shutil.copy(DATA / "dlg" / "benznidazole_v16-best.pdbqt", wd / "benznidazole-best.pdbqt")
    gd = run_dir(rid) / "gnina" / "benznidazole"
    gd.mkdir(parents=True)
    shutil.copy(DATA / "gnina_benznidazole_out.sdf.gz", gd / "benznidazole.sdf.gz")
    prep = run_dir(rid) / "prep" / "receptor"
    prep.mkdir(parents=True)
    shutil.copy(DATA / "receptor_fragment.pdbqt", prep / "receptor.pdbqt")
    adg = REGISTRY["autodock-gpu"].parse_batch(BatchSpec(Path("r"), [Ligand("benznidazole")], wd), "")[0]
    st.save_result(rid, adg, batch=0, flex={"free_bonds": 5, "engine_confirmed": {"value": 5, "basis": "engine"}, "valid": True,
                                             "flags": [], "mode": "flexible", "options_hash": "abc"})
    st.save_result(rid, Result("benznidazole", "gnina", score=-7.37788, pose_path=gd / "benznidazole.sdf.gz",
                               extras={"cnn_score": 0.5, "cnn_affinity": 5.2, "n_poses": 9.0}),
                   flex={"free_bonds": 5, "valid": True, "flags": []})
    st.set_status(rid, "running")
    st.set_status(rid, "done")
    st.update_meta(rid, total=1, names={"benznidazole": "benznidazole"},
                   seeds={"autodock-gpu": {"value": 1, "source": "given", "planned": [1]}})
    return rid


def test_pose_ids_are_opaque_and_scoped_to_a_result():
    assert pose_id("0123456789abcdef", 3) == "0123456789abcdef-3"
    assert parse_pose_id("0123456789abcdef-3") == ("0123456789abcdef", None, 3)
    b64 = "WyJhdXRvZG9jay1ncHUiLCAiYmVuem5pZGF6b2xlIiwgMl0"            # urlsafe_b64(json(["autodock-gpu", "benznidazole", 2])), no padding
    assert parse_pose_id(b64) == (None, ("autodock-gpu", "benznidazole"), 2)
    assert parse_pose_id("not a pose") is None and parse_pose_id("") is None
    assert in_box([1.0, 1.0, 1.0], {"center": [0, 0, 0], "size": [4, 4, 4]}) is True
    assert in_box([3.0, 0.0, 0.0], {"center": [0, 0, 0], "size": [4, 4, 4]}) is False and in_box(None, {}) is None


def test_the_typed_result_routes_take_real_engine_output_and_name_no_server_path(client):
    """Every JSON route of the results family answers 200 on real AutoDock-GPU and GNINA rows (their response models
    accept what the adapters store), and nothing public names the folder the server keeps the run in (11.1 rule 3)."""
    c, home = client
    rid = seeded_run(home)
    base = f"/api/runs/{rid}"
    unpaged = c.get(f"{base}/results")
    assert unpaged.status_code == 200
    rows = {r["engine"]: r for r in unpaged.json()["results"]}
    assert set(rows) == {"autodock-gpu", "gnina"}
    for row in rows.values():
        assert row["pose_path"].startswith("<ligandry>/runs/") and row["poses_url"] == f"{base}/results/benznidazole/poses"
    assert rows["autodock-gpu"]["seeds"] == [1] and rows["autodock-gpu"]["stop_reason"].startswith("stopped by AutoStop")
    assert rows["gnina"]["pose"]["format"] == "sdf" and rows["gnina"]["pose"]["n_poses"] == 9
    calls = [("GET", f"{base}/results?limit=5"), ("GET", f"{base}/results?preset=adg_gnina"), ("GET", f"{base}/results.csv"),
             ("GET", f"{base}/results/summary"), ("GET", f"{base}/results/aggregates"), ("GET", f"{base}/results/benznidazole"),
             ("GET", f"{base}/ranking"), ("GET", "/api/consensus/presets"), ("GET", f"{base}/results/benznidazole/poses"),
             ("GET", f"{base}/receptor?format=pdbqt")]
    calls += [("GET", f"{base}/results/benznidazole/explain?field={f}")
              for f in ("autodock-gpu.score", "autodock-gpu.ki_uM", "autodock-gpu.torsional_term_kcal", "gnina.cnn_affinity")]
    for method, url in calls:
        r = c.request(method, url)
        assert r.status_code == 200, (url, r.text[:300])
        assert str(home) not in r.text, f"{url} names the server's folder"
    saved = c.post(f"{base}/ranking", json={"terms": [{"source": "autodock-gpu.score", "weight": 1},
                                                      {"source": "gnina.cnn_affinity", "weight": 1, "direction": "higher_better"}], "method": "rank"})
    assert saved.status_code == 200 and str(home) not in saved.text
    assert saved.json()["saved"]["method"] == "rank" and [r["ligand"] for r in saved.json()["ranking"]] == ["benznidazole"]
    detail = c.get(f"{base}/results/benznidazole").json()
    assert set(detail["engines"]) == {"autodock-gpu", "gnina"} and detail["rank"] == {"position": 1, "of": 1, "top_pct": 100.0}
    assert detail["provenance"]["seeds"]["autodock-gpu"]["value"] == 1 and detail["urls"]["poses"] == f"{base}/results/benznidazole/poses"
    assert c.get(f"{base}/results/nobody").status_code == 404 and c.get(f"{base}/results/nobody/explain?field=gnina.score").status_code == 404


def test_pose_listing_from_real_dlg_and_gnina_output(client):
    c, home = client
    rid = seeded_run(home)
    doc = c.get(f"/api/runs/{rid}/results/benznidazole/poses").json()
    assert doc["ligand"] == "benznidazole" and set(doc["engines"]) == {"autodock-gpu", "gnina"}
    adg = doc["engines"]["autodock-gpu"]
    assert adg["available"] and adg["native_format"] == "pdbqt" and adg["frame"] == "receptor" and len(adg["poses"]) == 5
    key = result_key(rid, "autodock-gpu", "benznidazole")
    assert adg["best_pose_id"] == f"{key}-1" and adg["engine_top_pose_id"] == f"{key}-1"      # cluster 1's lowest energy is run 1
    best = adg["poses"][0]
    assert best["is_best"] and best["is_engine_top"] and best["run"] == 1 and best["url"] == f"/api/runs/{rid}/poses/{key}-1"
    assert best["scores"]["energy"] == {"basis": "dlg:benznidazole.dlg#pose 1", "state": "value", "value": -4.92, "unit": "kcal/mol", "direction": "lower_better"}
    assert best["cluster"] == {"rank": 1, "size": 3, "lowest_energy": -4.92, "mean_energy": -4.85}
    assert best["rmsd_to_best_A"]["state"] == "zero" and best["centroid"] is not None and best["in_box"] is True
    assert all(p["rmsd_to_best_A"]["state"] in ("value", "zero") for p in adg["poses"])    # heavy-atom RMSD to the best pose
    gn = doc["engines"]["gnina"]
    assert gn["available"] and gn["native_format"] == "sdf" and len(gn["poses"]) == 9
    gkey = result_key(rid, "gnina", "benznidazole")
    assert gn["best_pose_id"] == f"{gkey}-4" and gn["engine_top_pose_id"] == f"{gkey}-1"       # best Vina score is pose 4; GNINA's favourite is 1
    assert gn["pose_choice"]["id"] == "GN-RANK" and "pose 4 of 9" in gn["pose_choice"]["text"]
    p4 = next(p for p in gn["poses"] if p["index"] == 4)
    assert p4["is_best"] and not p4["is_engine_top"] and p4["scores"]["minimizedAffinity"]["value"] == pytest.approx(-7.37788)
    assert p4["scores"]["CNNaffinity"]["direction"] == "higher_better" and p4["scores"]["CNNscore"]["unit"] == "0 to 1"
    assert c.get(f"/api/runs/{rid}/results/benznidazole/poses?engine=autodock-gpu").json()["engines"].keys() == {"autodock-gpu"}
    assert c.get(f"/api/runs/{rid}/results/benznidazole/poses?engine=vina-gpu").status_code == 422
    assert c.get(f"/api/runs/{rid}/results/nothere/poses").status_code == 404                  # never another molecule


def test_pose_files_pdbqt_pdb_sdf_and_404_never_another_molecule(client):
    c, home = client
    rid = seeded_run(home)
    key = result_key(rid, "autodock-gpu", "benznidazole")
    r = c.get(f"/api/runs/{rid}/poses/{key}-1?format=pdbqt")
    assert r.status_code == 200 and r.headers["content-type"].startswith("chemical/x-pdbqt") and r.text.startswith("MODEL        1")
    assert r.headers["x-ligandry-frame"] == "receptor" and r.headers["x-ligandry-ligand"] == "benznidazole" and r.headers["etag"]
    pdb = c.get(f"/api/runs/{rid}/poses/{key}-1?format=pdb")
    all_atoms = sum(1 for l in pdb.text.splitlines() if l.startswith(("ATOM", "HETATM")))
    heavy = c.get(f"/api/runs/{rid}/poses/{key}-1?format=pdb&hydrogens=0").text
    assert all_atoms == 21 and sum(1 for l in heavy.splitlines() if l.startswith(("ATOM", "HETATM"))) == 20   # one polar H in the PDBQT
    meta = c.get(f"/api/runs/{rid}/poses/{key}-1?meta=1&format=pdbqt").json()
    assert meta["pose_id"] == f"{key}-1" and meta["engine"] == "autodock-gpu" and meta["atoms"] == 21 and meta["moved_bonds"] is None
    assert meta["source"] == {"file": "benznidazole-best.pdbqt", "model": 1} and len(meta["sha256"]) == 64
    assert c.get(f"/api/runs/{rid}/poses/{key}-1?format=cif").status_code == 422
    assert c.get(f"/api/runs/{rid}/poses/{key}-99").status_code == 404                        # no such pose
    assert c.get(f"/api/runs/{rid}/poses/0123456789abcdef-1").status_code == 404              # a key of no result in this run
    assert c.get(f"/api/runs/{rid}/poses/garbage").status_code == 404
    other = result_key("000000000000", "autodock-gpu", "benznidazole")                       # the same molecule in another run
    assert c.get(f"/api/runs/{rid}/poses/{other}-1").status_code == 404
    b64 = "WyJhdXRvZG9jay1ncHUiLCAiYmVuem5pZGF6b2xlIiwgMl0"
    assert c.get(f"/api/runs/{rid}/poses/{b64}?format=pdbqt").text.startswith("MODEL        2")  # the contract's id spelling resolves too
    gkey = result_key(rid, "gnina", "benznidazole")
    sdf = c.get(f"/api/runs/{rid}/poses/{gkey}-4")
    assert sdf.status_code == 200 and sdf.headers["content-type"].startswith("chemical/x-mdl-sdfile")
    tags = [l.strip("> <").split(">")[0] for l in sdf.text.splitlines() if l.startswith(">")]
    assert {"minimizedAffinity", "CNNscore", "ligandry_engine", "flex_free_bonds", "plan_hash"} <= set(tags)   # GNINA's own tags plus ours
    assert sdf.text.count("$$$$") == 1 and "f" * 64 in sdf.text
    assert c.get(f"/api/runs/{rid}/poses/{gkey}-4?format=pdbqt").status_code == 422           # GNINA poses are SDF: no PDBQT exists
    dl = c.get(f"/api/runs/{rid}/poses/{gkey}-4?download=1")
    assert dl.headers["content-disposition"].endswith('benznidazole_gnina_pose4.sdf"')
    sdf_adg = c.get(f"/api/runs/{rid}/poses/{key}-1")
    if not has_worker(home):
        assert sdf_adg.status_code == 503 and sdf_adg.json()["error"]["code"] == "E_WORKER_UNAVAILABLE"
        return
    assert sdf_adg.status_code == 200, sdf_adg.text
    lines = sdf_adg.text.splitlines()
    n_atoms, n_bonds = int(lines[3][:3]), int(lines[3][3:6])
    assert n_atoms == 33 and n_bonds == 34                                                     # hydrogens and bond orders from the template
    assert "2" in {l[6:9].strip() for l in lines[4 + n_atoms: 4 + n_atoms + n_bonds]}         # a double bond: orders, not a guess from geometry
    tags = [l.split("<")[1].split(">")[0] for l in lines if l.startswith(">")]
    assert tags.count("seed") == 1 and {"plan_hash", "flex_free_bonds", "flex_options_hash", "estimated_free_energy_kcal_mol"} <= set(tags)
    assert (run_dir(rid) / "autodock-gpu" / "batch_00000" / "benznidazole.poses.sdf").is_file()   # converted once, cached next to the DLG
    assert c.get(f"/api/runs/{rid}/poses/{key}-3").text.splitlines()[0].endswith("pose 3")


def write_audit(rid: str, **extra) -> None:
    """The audit file of the seeded molecule as the preparation writes it, with a real Meeko drawing of the same molecule from a
    SMILES written in another atom order (so its numbering is not the pose's)."""
    folder = run_dir(rid) / "prep" / "ligands"
    folder.mkdir(parents=True, exist_ok=True)
    audit = {"schema": 1, "ligand": "benznidazole", "safe_name": "benznidazole", "counts": {"free": 5}, "bonds": [], "flags": [],
             "drawing": ATOM_MAP["benznidazole_other_order"]["drawing"], **extra}
    (folder / "benznidazole.flex.json").write_text(json.dumps(audit))


def served_bonds(sdf: str) -> set:
    lines = sdf.splitlines()
    n_atoms, n_bonds = int(lines[3][:3]), int(lines[3][3:6])
    return {tuple(sorted((int(l[:3]) - 1, int(l[3:6]) - 1))) for l in lines[4 + n_atoms:4 + n_atoms + n_bonds]}


def test_bond_roles_are_unavailable_with_their_reason_until_an_audit_says_which_bonds_were_free(client):
    c, home = client
    rid = seeded_run(home)
    key = result_key(rid, "autodock-gpu", "benznidazole")
    roles = c.get(f"/api/runs/{rid}/poses/{key}-1?meta=1&format=pdbqt").json()["bond_roles"]
    assert roles["available"] is False and roles["code"] == "NO_AUDIT" and roles["measured"] is False and roles["bonds"] == []
    assert "no record of which of its bonds were free" in roles["reason"]
    assert pose_layer.bond_roles({"engine": "boltz2"}, 1, None, {"drawing": {}})["code"] == "ENGINE_DECIDES"         # the model generates the molecule
    assert "Boltz-2 decides how the molecule moves" in pose_layer.bond_roles({"engine": "boltz2"}, 1, None, None)["reason"]
    assert pose_layer.bond_roles({"engine": "dynamicbind"}, 1, None, None)["code"] == "ENGINE_DECIDES"


def test_gnina_roles_are_placed_only_when_gnina_read_the_prepared_pdbqt_and_every_marked_pair_is_a_bond_of_the_served_file(client):
    c, home = client
    rid = seeded_run(home)
    gkey = result_key(rid, "gnina", "benznidazole")
    url = f"/api/runs/{rid}/poses/{gkey}-1"
    write_audit(rid)                                                    # plain defaults: GNINA was handed the SDF and chose its own bonds
    chose = c.get(f"{url}?meta=1").json()["bond_roles"]
    assert chose["available"] is False and chose["code"] == "ENGINE_CHOSE" and "chose its own turning bonds" in chose["reason"]
    write_audit(rid, options={"flexible_amides": True})                  # settings that differ from defaults: GNINA is handed the PDBQT
    roles = c.get(f"{url}?meta=1").json()["bond_roles"]
    assert roles["available"] is True and roles["measured"] is False and roles["basis"] == "audit" and roles["code"] is None
    served = c.get(url).text
    assert roles["atoms"] == int(served.splitlines()[3][:3]) == 21        # the indices count the atoms of the file the viewer is given
    marked = {(b["a"], b["b"]) for b in roles["bonds"]}
    assert marked <= served_bonds(served)                                 # a role is only ever placed on a bond that exists in the pose
    # the molecule's five turning bonds in this file's own atom order: N-CH2, C(=O)-CH2, CH2-aryl, CH2-N(triazole), C(triazole)-N(nitro).
    # The prepared PDBQT numbers its atoms differently (two of these five would land on the wrong pair if its numbers were copied).
    assert [(b["a"], b["b"]) for b in roles["bonds"] if b["state"] == "free"] == [(0, 4), (1, 12), (4, 10), (12, 13), (16, 18)]
    assert [(b["a"], b["b"], b["reason"]) for b in roles["bonds"] if b["state"] == "frozen"] == [(0, 1, "amide")]
    assert roles["ambiguous"] == 0 and roles["unmarked"] == 15 and roles["hydrogens"] is True


def test_a_pose_of_another_molecule_than_the_audits_marks_nothing_and_says_how_the_numbers_differ(client):
    c, home = client
    rid = seeded_run(home)
    gkey = result_key(rid, "gnina", "benznidazole")
    audit = {"schema": 1, "options": {"flexible_amides": True}, "drawing": ATOM_MAP["estradiol"]["drawing"]}
    folder = run_dir(rid) / "prep" / "ligands"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "benznidazole.flex.json").write_text(json.dumps(audit))
    roles = c.get(f"/api/runs/{rid}/poses/{gkey}-1?meta=1").json()["bond_roles"]
    assert roles["available"] is False and roles["code"] == "NO_MATCH" and roles["bonds"] == []
    assert "no bond is marked rather than guessed" in roles["reason"]
    assert (roles["pose_atoms"], roles["pose_bonds"], roles["audit_atoms"], roles["audit_bonds"]) == (20, 21, 20, 23)   # heavy atoms and bonds of each


def test_autodock_gpu_roles_equal_the_bonds_its_own_output_declares_free(client):
    """End to end on real data: the audit is numbered in another order than the pose SDF the real worker rebuilds from the DLG's
    pose, and the five bonds placed are the five BRANCH bonds of AutoDock-GPU's own best-pose file."""
    c, home = client
    if not has_worker(home):
        pytest.skip("the rdkit-meeko worker is not installed on this machine")
    rid = seeded_run(home)
    write_audit(rid)
    key = result_key(rid, "autodock-gpu", "benznidazole")
    roles = c.get(f"/api/runs/{rid}/poses/{key}-1?meta=1").json()["bond_roles"]
    assert roles["available"] is True and roles["atoms"] == 33
    free = {(b["a"], b["b"]) for b in roles["bonds"] if b["state"] == "free"}
    assert free == engine_free_bonds((DATA / "dlg" / "benznidazole_v16-best.pdbqt").read_text())
    assert free <= served_bonds(c.get(f"/api/runs/{rid}/poses/{key}-1").text)


def test_the_fake_apis_bond_roles_fixture_is_what_the_server_answers():
    """`apps/web/fake-api/data/bond-roles.json` is what the browser tests are told `?meta=1` says about a pose: it must be what
    the server's own code answers. Regenerate it with `.venv/bin/python tests/data/atom_map/make_fake_fixture.py`."""
    drawing = ATOM_MAP["benznidazole_other_order"]["drawing"]
    first = sdf_records(gzip.open(DATA / "gnina_benznidazole_out.sdf.gz", "rt").read())[0][0]
    expected = {
        "placed": {**atom_map.match_roles(drawing, first), "measured": False, "basis": "audit", "code": None, "reason": None},
        "NO_AUDIT": pose_layer.bond_roles({"engine": "autodock-gpu"}, 1, None, None),
        "ENGINE_CHOSE": pose_layer.bond_roles({"engine": "gnina"}, 1, None, {"drawing": drawing}),
        "ENGINE_DECIDES": pose_layer.bond_roles({"engine": "boltz2"}, 1, None, None),
    }
    fixture = json.loads((Path(__file__).resolve().parent.parent / "apps" / "web" / "fake-api" / "data" / "bond-roles.json").read_text())
    assert fixture == expected


def test_energy_breakdown_comes_from_the_dlg_only(client):
    c, home = client
    rid = seeded_run(home)
    e = c.get(f"/api/runs/{rid}/results/benznidazole/energy").json()
    assert e["available"] is True and e["engine"] == "autodock-gpu" and e["run"] == 1
    assert e["terms"]["torsional"]["value"] == 1.49 and e["terms"]["intermolecular"]["value"] == -6.41
    assert e["torsional_breakdown"] == {"free_bonds": 5, "per_bond_kcal": 0.298, "total_kcal": 1.49, "text": "+1.49 = 5 free bonds × 0.2980 kcal/mol"}
    assert e["score_with_term"]["value"] == -4.92 and e["score_without_term"]["value"] == -6.41
    assert e["source"] == {"file": "benznidazole.dlg", "run": 1} and e["terms"]["unbound"]["basis"] == "dlg:benznidazole.dlg#run 1"
    key = result_key(rid, "autodock-gpu", "benznidazole")
    assert c.get(f"/api/runs/{rid}/results/benznidazole/energy?pose_id={key}-3").json()["run"] == 3
    gn = c.get(f"/api/runs/{rid}/results/benznidazole/energy?engine=gnina").json()
    assert gn == {"available": False, "engine": "gnina", "reason": "not available: GNINA reports no energy terms", "pose_id": None, "run": None,
                  "terms": None, "torsional_breakdown": None, "score_with_term": None, "score_without_term": None, "source": None}
    assert c.get(f"/api/runs/{rid}/results/benznidazole/energy?engine=boltz2").status_code == 422
    assert c.get(f"/api/runs/{rid}/results/nothere/energy").status_code == 404


def test_contacts_are_distance_only_and_never_a_hydrogen_bond_claim(client):
    c, home = client
    rid = seeded_run(home)
    doc = c.get(f"/api/runs/{rid}/results/benznidazole/contacts").json()
    assert doc["method"] == "distance_only" and doc["cutoff_A"] == 4.5 and doc["typed"] is None
    assert doc["note"] == "distance only: not a hydrogen-bond claim" and "hydrogen bond" not in json.dumps(doc["residues"])
    assert doc["pose_id"] == f"{result_key(rid, 'autodock-gpu', 'benznidazole')}-1"
    first = doc["residues"][0]
    assert first == {"chain": "A", "resnum": 7, "icode": None, "resname": "LEU", "min_distance_A": 2.71, "atoms_within": 7, "ligand_atoms": [17, 18, 20]}
    assert [r["min_distance_A"] for r in doc["residues"]] == sorted(r["min_distance_A"] for r in doc["residues"]) and len(doc["residues"]) == 7
    assert len(c.get(f"/api/runs/{rid}/results/benznidazole/contacts?cutoff_A=3").json()["residues"]) < 7
    gkey = result_key(rid, "gnina", "benznidazole")
    far = c.get(f"/api/runs/{rid}/results/benznidazole/contacts?pose_id={gkey}-4").json()
    assert far["residues"] == [] and far["pose_id"] == f"{gkey}-4"            # the GNINA fixture was docked elsewhere: 40 A away, so no contact
    assert c.get(f"/api/runs/{rid}/results/nothere/contacts").status_code == 404
    assert c.get(f"/api/runs/{rid}/results/benznidazole/contacts?pose_id=0123456789abcdef-1").status_code == 404


def test_receptor_is_served_in_the_docking_frame(client):
    c, home = client
    rid = seeded_run(home)
    r = c.get(f"/api/runs/{rid}/receptor")
    assert r.status_code == 200 and r.headers["content-type"].startswith("chemical/x-pdb") and r.headers["x-ligandry-frame"] == "receptor"
    assert r.headers["x-ligandry-source"] == "prepared PDBQT" and len(r.headers["x-ligandry-sha256"]) == 64
    atoms = [l for l in r.text.splitlines() if l.startswith("ATOM")]
    assert atoms and all(len(l) >= 78 and l[76:78].strip() in ("C", "N", "O", "S", "H") for l in atoms)   # elements from the AutoDock types
    raw = c.get(f"/api/runs/{rid}/receptor?format=pdbqt")
    assert raw.status_code == 200 and raw.text == (DATA / "receptor_fragment.pdbqt").read_text()
    assert c.get(f"/api/runs/{rid}/receptor?format=cif").status_code == 422
    cleaned = c.get(f"/api/runs/{rid}/receptor?view=cleaned")
    assert cleaned.status_code == 200 and cleaned.headers["x-ligandry-source"] == "input file"
    bare = store().create_run("bare", {"receptor": str(DATA / "receptor_fragment.pdb"), "engines": []})
    store().set_status(bare, "running")
    # a run that never prepared a receptor and is still running has nothing in the docking frame yet
    from ligandry.api import runstate
    runstate._ACTIVE[bare] = object()
    try:
        answer = c.get(f"/api/runs/{bare}/receptor")
    finally:
        runstate._ACTIVE.pop(bare, None)
    assert answer.status_code == 409 and answer.json()["error"]["code"] == "NOT_PREPARED"


def test_results_rows_carry_pose_urls_and_the_export_zip_has_poses_and_complexes(client):
    c, home = client
    rid = seeded_run(home)
    rows = {r["engine"]: r for r in c.get(f"/api/runs/{rid}/results").json()["results"]}
    key = result_key(rid, "autodock-gpu", "benznidazole")
    assert rows["autodock-gpu"]["poses_url"] == f"/api/runs/{rid}/results/benznidazole/poses"
    assert rows["autodock-gpu"]["pose"] == {"best_pose_id": f"{key}-1", "n_poses": 5, "engine_top_pose_id": f"{key}-1", "in_box": None, "format": "pdbqt"}
    assert rows["gnina"]["pose"]["format"] == "sdf" and rows["gnina"]["pose"]["n_poses"] == 9
    detail = c.get(f"/api/runs/{rid}/results/benznidazole").json()
    assert detail["urls"]["poses"].endswith("/poses") and detail["engines"]["autodock-gpu"]["pose_id"] == f"{key}-1"
    ex = c.post(f"/api/runs/{rid}/exports", json={"include": {"all_poses": {"max": 2}, "pdbqt_poses": True, "viewer_script": "chimerax",
                                                              "engine_outputs": True, "script": {"format": "slurm"}}}).json()
    paths = {f["path"]: f for f in ex["preview"]["files"]}
    assert paths["ligandry_poses/poses/"]["count"] == 2 and paths["ligandry_poses/poses_all/"]["count"] == 4
    assert ex["preview"]["caps"][0]["item"] == "all_poses" and ex["preview"]["caps"][0]["cap"] == 2
    for _ in range(600):
        state = c.get(f"/api/exports/{ex['export_id']}").json()
        if state["status"] in ("ready", "failed"):
            break
        time.sleep(0.05)
    assert state["status"] == "ready", state
    z = zipfile.ZipFile(io.BytesIO(c.get(f"/api/exports/{ex['export_id']}/download").content))
    names = z.namelist()
    assert "ligandry_poses/complexes/benznidazole_autodock-gpu.pdb" in names and "ligandry_poses/complexes/load.cxc" in names
    assert "ligandry_poses/poses/benznidazole_gnina.sdf" in names and "ligandry_poses/poses_pdbqt/benznidazole_autodock-gpu.pdbqt" in names
    assert sum(1 for n in names if "/poses_all/" in n) == 4 and "ligandry_poses/engine_outputs/autodock-gpu/benznidazole.dlg" in names
    complex_pdb = z.read("ligandry_poses/complexes/benznidazole_autodock-gpu.pdb").decode()
    assert "REMARK   plan_hash " + "f" * 64 in complex_pdb and "HETATM" in complex_pdb and " LIG L 999" in complex_pdb
    assert z.read("ligandry_poses/complexes/load.cxc").decode().startswith("# Ligandry") and "benznidazole_autodock-gpu.pdb" in z.read("ligandry_poses/complexes/load.cxc").decode()
    sbatch = z.read("ligandry_poses/run.sbatch").decode()
    assert sbatch.startswith("#!/bin/bash\n#SBATCH") and "# engine autodock-gpu: every effective parameter" in sbatch and "nrun = 5" in sbatch
    assert "[6] GNINA" in sbatch and f"--center_x {header_center_x(home)}" in sbatch and "SEED=1" in sbatch
    adg_pose = [n for n in names if n.startswith("ligandry_poses/poses/benznidazole_autodock-gpu")][0]
    if has_worker(home):
        assert adg_pose.endswith(".sdf") and "plan_hash" in z.read(adg_pose).decode()
    else:
        assert adg_pose.endswith(".pdbqt") and "SDF not available" in z.read(adg_pose).decode()
