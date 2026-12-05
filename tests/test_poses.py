"""Pose, receptor, energy and contacts endpoints (API_CONTRACT 9) on real AutoDock-GPU and GNINA output fixtures.

The SDF conversion runs the pose worker in the real `rdkit-meeko` environment when it is installed under ~/.ligandry
(linked into the scratch prefix, never written to) and `LIGANDRY_TEST_REAL=1` is set (tests/real_env.py); without it the SDF checks
are skipped and the 503 is asserted.
"""

import gzip
import hashlib
import runpy
import json
import math
import shutil
import zipfile
import io
import time
from pathlib import Path

import pytest

import real_env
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
    if real_env.enabled() and (REAL_ENVS / "rdkit-meeko").is_dir():
        (home / "envs").symlink_to(REAL_ENVS)                      # read-only use of the real worker environment, only when asked for
    monkeypatch.setenv("LIGANDRY_HOME", str(home))
    return make_client(app), home


def no_worker() -> str:
    """Why a test that needs the real RDKit and Meeko worker is skipped here."""
    return "the rdkit-meeko worker is not installed on this machine" if real_env.enabled() else real_env.REASON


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


def test_pose_listing_from_real_dlg_and_gnina_output(client, monkeypatch):
    from ligandry import poses
    c, home = client
    rid = seeded_run(home)
    engines_listed = []
    list_poses = poses.list_poses

    def count_listing(result, **kwargs):
        engines_listed.append(result["engine"])
        return list_poses(result, **kwargs)

    monkeypatch.setattr(poses, "list_poses", count_listing)
    doc = c.get(f"/api/runs/{rid}/results/benznidazole/poses").json()
    assert sorted(engines_listed) == ["autodock-gpu", "gnina"]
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
        pytest.skip(no_worker())
    rid = seeded_run(home)
    write_audit(rid)
    key = result_key(rid, "autodock-gpu", "benznidazole")
    roles = c.get(f"/api/runs/{rid}/poses/{key}-1?meta=1").json()["bond_roles"]
    assert roles["available"] is True and roles["atoms"] == 33
    free = {(b["a"], b["b"]) for b in roles["bonds"] if b["state"] == "free"}
    assert free == engine_free_bonds((DATA / "dlg" / "benznidazole_v16-best.pdbqt").read_text())
    assert free <= served_bonds(c.get(f"/api/runs/{rid}/poses/{key}-1").text)


def prepared_of_the_run() -> str:
    """The PDBQT AutoDock-GPU was handed for the seeded molecule: every DLG echoes it in its `INPUT-LIGAND-PDBQT` lines."""
    text = gzip.open(DATA / "dlg" / "benznidazole_v16.dlg.gz", "rt").read()
    return "\n".join(line[len("INPUT-LIGAND-PDBQT: "):] for line in text.splitlines() if line.startswith("INPUT-LIGAND-PDBQT: ")) + "\n"


def write_prepared(rid: str, text: str, audited: str = None, **extra) -> None:
    """The prepared PDBQT beside the audit that holds its checksum (`audited` is the text the audit describes, the file's own by default)."""
    write_audit(rid, file={"format": "pdbqt", "sha256": hashlib.sha256((audited or text).encode()).hexdigest()}, **extra)
    (run_dir(rid) / "prep" / "ligands" / "benznidazole.pdbqt").write_text(text)


def test_the_measured_check_holds_every_pose_of_a_real_autodock_gpu_run_to_its_audit(client):
    """End to end on real data: the molecule the engine was handed and each of the five poses the real worker rebuilds from the DLG;
    every frozen bond keeps its dihedral to a tenth of a degree and the five free bonds are the ones that moved."""
    c, home = client
    if not has_worker(home):
        pytest.skip(no_worker())
    rid = seeded_run(home)
    write_prepared(rid, prepared_of_the_run())
    key = result_key(rid, "autodock-gpu", "benznidazole")
    for n in range(1, 6):
        meta = c.get(f"/api/runs/{rid}/poses/{key}-{n}?meta=1").json()
        check = meta["frozen_check"]
        assert check["state"] == "verified" and check["basis"] == "measured" and check["code"] is None and check["reason"] is None
        assert check["checked"] == 12 and check["max_change_deg"] < 0.2 and check["moved_frozen"] == 0 and check["tolerance_deg"] == 1.0
        assert check["free"]["checked"] == 5 and check["free"]["turned"] == 5
        assert check["atoms"] == meta["bond_roles"]["atoms"] == 33                                   # the numbers count the atoms of the served file
        assert {(m["a"], m["b"]) for m in meta["moved_bonds"]} == {(b["a"], b["b"]) for b in meta["bond_roles"]["bonds"] if b["state"] == "free"}
        assert {m["declared"] for m in meta["moved_bonds"]} == {"free"}
        assert "every" not in meta["bond_roles"]


def test_the_measured_check_says_why_it_measured_nothing_and_never_calls_that_verified(client):
    c, home = client
    rid = seeded_run(home)
    key = result_key(rid, "autodock-gpu", "benznidazole")
    url = f"/api/runs/{rid}/poses/{key}-1?meta=1&format=pdbqt"                     # no worker needed: with no audit nothing is converted
    meta = c.get(url).json()
    assert meta["frozen_check"]["state"] == "not_measured" and meta["frozen_check"]["code"] == "NO_AUDIT" and meta["moved_bonds"] is None
    assert meta["frozen_check"]["reason"] == meta["bond_roles"]["reason"] and meta["frozen_check"]["checked"] == 0
    assert meta["frozen_check"]["max_change_deg"] is None and meta["frozen_check"]["worst"] is None
    gkey = result_key(rid, "gnina", "benznidazole")
    write_audit(rid)
    chose = c.get(f"/api/runs/{rid}/poses/{gkey}-1?meta=1").json()["frozen_check"]
    assert chose["state"] == "not_measured" and chose["code"] == "ENGINE_CHOSE"            # GNINA chose its own bonds: the plan does not apply
    if not has_worker(home):
        return
    write_audit(rid, file={"format": "pdbqt", "sha256": hashlib.sha256(prepared_of_the_run().encode()).hexdigest()})
    gone = c.get(url).json()["frozen_check"]                                                   # the audit is there, the prepared file is not
    assert gone["state"] == "not_measured" and gone["code"] == "NO_PREPARED" and "not on this computer" in gone["reason"]
    write_prepared(rid, prepared_of_the_run() + "REMARK edited by hand\n", audited=prepared_of_the_run())
    other = c.get(url).json()["frozen_check"]                                                  # a file that is not the one the audit describes
    assert other["state"] == "not_measured" and other["code"] == "PREPARED_CHANGED" and "checksum differs" in other["reason"]


def test_no_server_path_reaches_the_measured_answers_even_when_a_conversion_fails_with_one_in_its_message(client, monkeypatch):
    c, home = client
    rid = seeded_run(home)
    write_prepared(rid, prepared_of_the_run())
    key = result_key(rid, "autodock-gpu", "benznidazole")
    cause = f"the converter stopped: {home}/envs/rdkit-meeko/bin/python raised an error in {Path.home()}/somewhere"

    def broken(*args, **kwargs):
        raise pose_layer.PoseError("E_POSE_CONVERSION_FAILED", "The pose could not be converted to SDF.", cause=cause, status=500)

    monkeypatch.setattr(pose_layer, "sdf_for", broken)
    meta = c.get(f"/api/runs/{rid}/poses/{key}-1?meta=1&format=pdbqt")
    assert meta.status_code == 200 and str(home) not in meta.text and str(Path.home()) not in meta.text
    assert meta.json()["bond_roles"]["code"] == "NO_SDF" and meta.json()["frozen_check"]["state"] == "not_measured"
    assert "<ligandry>" in meta.json()["frozen_check"]["reason"] or "<home>" in meta.json()["frozen_check"]["reason"]
    flex = c.get(f"/api/runs/{rid}/results/benznidazole/flex")
    assert flex.status_code == 200 and str(home) not in flex.text and str(Path.home()) not in flex.text
    assert flex.json()["frozen_verified"]["state"] == "not_verifiable"


def test_gnina_handed_the_prepared_pdbqt_is_measured_in_its_own_atom_order_and_a_file_of_another_order_is_refused(client):
    c, home = client
    rid = seeded_run(home)
    gkey = result_key(rid, "gnina", "benznidazole")
    url = f"/api/runs/{rid}/poses/{gkey}-1?meta=1"
    prepared = (DATA / "benznidazole_prepared.pdbqt").read_text()
    write_prepared(rid, prepared, options={"flexible_amides": True})                           # settings that differ from defaults: GNINA is handed the PDBQT
    refused = c.get(url).json()["frozen_check"]                                                # but this seeded pose came from the SDF, in another order
    assert refused["state"] == "not_measured" and refused["code"] == "NO_TIE" and "rather than guessed" in refused["reason"]
    shutil.copy(DATA / "gnina_from_pdbqt_out.sdf.gz", run_dir(rid) / "gnina" / "benznidazole" / "benznidazole.sdf.gz")   # a real run handed the PDBQT
    meta = c.get(url).json()
    check = meta["frozen_check"]
    assert check["state"] == "verified" and check["checked"] == 12 and check["max_change_deg"] < 0.2 and check["atoms"] == 21
    assert check["free"]["checked"] == 5 and check["free"]["turned"] == 5 and meta["bond_roles"]["available"] is True


def seed_vina(rid: str, output: str = "vina_benznidazole_out.pdbqt.gz", score: float = -5.136) -> str:
    """Adds a `vina-gpu` result to the seeded run whose pose file is real output: AutoDock Vina 1.2.7 (tests/data/vina_benznidazole_out.README.md) or,
    with `vina_gpu_benznidazole_out.pdbqt.gz`, Vina-GPU 2.1 itself (tests/data/vina_gpu_benznidazole_out.README.md)."""
    folder = run_dir(rid) / "vina-gpu" / "benznidazole"
    folder.mkdir(parents=True)
    pose_file = folder / "benznidazole_out.pdbqt"
    pose_file.write_text(gzip.open(DATA / output, "rt").read())
    store().save_result(rid, Result("benznidazole", "vina-gpu", score=score, pose_path=pose_file), flex={"free_bonds": 5, "valid": True, "flags": []})
    return result_key(rid, "vina-gpu", "benznidazole")


def test_real_vina_output_goes_through_the_whole_pose_route_and_its_frozen_bonds_are_verified(client):
    """AutoDock Vina 1.2.7 (CPU) is the only Vina that has run here; its nine poses take the route Vina-GPU's would: listed, converted to SDF by the
    real worker through the `REMARK SMILES` lines Vina kept, their bond roles placed on the pose, and the frozen bonds measured against the prepared file."""
    c, home = client
    if not has_worker(home):
        pytest.skip(no_worker())
    rid = seeded_run(home)
    key = seed_vina(rid)
    write_prepared(rid, (DATA / "benznidazole_prepared.pdbqt").read_text())
    listing = c.get(f"/api/runs/{rid}/results/benznidazole/poses?engine=vina-gpu").json()["engines"]["vina-gpu"]
    assert [p["scores"]["vina"]["value"] for p in listing["poses"]] == [-5.136, -4.842, -4.822, -4.746, -4.631, -4.315, -4.315, -4.297, -4.222]
    assert all(p["in_box"] is True and p["atoms"] == 21 for p in listing["poses"])                  # Vina's own box held; the polar hydrogen is in the file
    models = pose_layer.pdbqt_models(gzip.open(DATA / "vina_benznidazole_out.pdbqt.gz", "rt").read())
    for n in range(1, 10):
        meta = c.get(f"/api/runs/{rid}/poses/{key}-{n}?meta=1").json()
        roles, check = meta["bond_roles"], meta["frozen_check"]
        assert roles["available"] is True and roles["atoms"] == 33
        assert {(b["a"], b["b"]) for b in roles["bonds"] if b["state"] == "free"} == engine_free_bonds(models[n - 1])      # the model's own BRANCH bonds
        assert check["state"] == "verified" and check["checked"] == 12 and check["max_change_deg"] < 0.2 and check["free"]["turned"] == 5
    sdf, pdbqt, pdb = (c.get(f"/api/runs/{rid}/poses/{key}-1?format={f}") for f in ("sdf", "pdbqt", "pdb"))
    assert [r.status_code for r in (sdf, pdbqt, pdb)] == [200, 200, 200] and sdf.headers["X-Ligandry-Frame"] == "receptor"
    assert served_bonds(sdf.text) and sdf.text.splitlines()[3][:3].strip() == "33"                               # the template's hydrogens and bond orders
    assert pdbqt.text.count("ATOM") == 21 and "REMARK VINA RESULT:    -5.136" in pdbqt.text and pdb.text.count("HETATM") == 21
    verdict = c.get(f"/api/runs/{rid}/results/benznidazole/flex").json()["frozen_verified"]
    assert verdict["by_engine"]["vina-gpu"]["poses"] == 9 and verdict["by_engine"]["vina-gpu"]["ok"] is True


def test_real_vina_gpu_output_goes_through_the_whole_pose_route_and_its_frozen_bonds_are_verified(client):
    """Vina-GPU 2.1's own output (run on an RTX 5070 Laptop GPU through PoCL's CUDA backend): listed, converted by the real worker through the `REMARK SMILES`
    lines it kept, its bond roles placed and its frozen bonds measured against the prepared file, exactly as for AutoDock-GPU, GNINA and plain Vina."""
    c, home = client
    if not has_worker(home):
        pytest.skip(no_worker())
    rid = seeded_run(home)
    key = seed_vina(rid, "vina_gpu_benznidazole_out.pdbqt.gz", -4.8)
    write_prepared(rid, (DATA / "benznidazole_prepared.pdbqt").read_text())
    listing = c.get(f"/api/runs/{rid}/results/benznidazole/poses?engine=vina-gpu").json()["engines"]["vina-gpu"]
    assert [p["scores"]["vina"]["value"] for p in listing["poses"]] == [-4.8, -4.7, -4.7, -4.6, -4.6, -4.5, -4.5, -4.5, -4.5]
    models = pose_layer.pdbqt_models(gzip.open(DATA / "vina_gpu_benznidazole_out.pdbqt.gz", "rt").read())
    for n in range(1, 10):
        meta = c.get(f"/api/runs/{rid}/poses/{key}-{n}?meta=1").json()
        roles, check = meta["bond_roles"], meta["frozen_check"]
        assert roles["available"] is True and roles["atoms"] == 33
        assert {(b["a"], b["b"]) for b in roles["bonds"] if b["state"] == "free"} == engine_free_bonds(models[n - 1])
        assert check["state"] == "verified" and check["checked"] == 12 and check["max_change_deg"] < 0.2 and check["free"]["turned"] == 5
    verdict = c.get(f"/api/runs/{rid}/results/benznidazole/flex").json()["frozen_verified"]
    assert verdict["by_engine"]["vina-gpu"]["poses"] == 9 and verdict["by_engine"]["vina-gpu"]["ok"] is True


def test_the_after_run_audit_carries_the_measured_verdict_over_every_pose_and_says_what_was_not_measured(client):
    c, home = client
    if not has_worker(home):
        pytest.skip(no_worker())
    rid = seeded_run(home)
    write_prepared(rid, prepared_of_the_run())
    verdict = c.get(f"/api/runs/{rid}/results/benznidazole/flex").json()["frozen_verified"]
    assert verdict["ok"] is True and verdict["poses"] == 5 and verdict["of"] == 14 and verdict["max_change_deg"] < 0.2
    assert verdict["tolerance_deg"] == 1.0
    adg = verdict["by_engine"]["autodock-gpu"]
    assert (adg["poses"], adg["of"], adg["ok"], adg["moved"]) == (5, 5, True, []) and adg["max_change_deg"] == verdict["max_change_deg"]
    assert verdict["by_engine"]["gnina"]["poses"] == 0 and verdict["by_engine"]["gnina"]["of"] == 9 and verdict["by_engine"]["gnina"]["ok"] is None
    (run_dir(rid) / "prep" / "ligands" / "benznidazole.pdbqt").unlink()
    nothing = c.get(f"/api/runs/{rid}/results/benznidazole/flex").json()["frozen_verified"]
    assert nothing["state"] == "not_verifiable" and "not on this computer" in nothing["reason"]


def test_the_fake_apis_bond_roles_fixture_is_what_the_server_answers():
    """`apps/web/fake-api/data/bond-roles.json` is what the browser tests are told `?meta=1` says about a pose (the bond roles, and
    the measured check on the real AutoDock-GPU run): it must be what the server's own code answers. Regenerate it with
    `.venv/bin/python tests/data/atom_map/make_fake_fixture.py`."""
    expected = runpy.run_path(str(DATA / "atom_map" / "make_fake_fixture.py"), run_name="fixture")["build"]()
    fixture = json.loads((Path(__file__).resolve().parent.parent / "apps" / "web" / "fake-api" / "data" / "bond-roles.json").read_text())
    assert fixture == expected
    assert "every" not in fixture["placed"]                                     # the public answer never carries the measured check's inputs
    assert {k: v["check"]["state"] for k, v in fixture["frozen"].items()} == {
        "verified": "verified", "violated": "violated", "NO_PREPARED": "not_measured", "NO_AUDIT": "not_measured", "ENGINE_CHOSE": "not_measured"}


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
    assert {**first, "ligand_atoms": []} == {
        "chain": "A", "resnum": 7, "icode": None, "resname": "LEU", "min_distance_A": 2.71,
        "atoms_within": 7, "ligand_atoms": [],
    }
    assert first["ligand_atoms"][:6] == [0, 1, 2, 4, 5, 6]
    assert first["ligand_atoms"] == sorted(set(first["ligand_atoms"]))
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


def test_sdf_to_pdb_unique_atom_names_and_vina_poses_rmsd(tmp_path):
    from ligandry.poses import contacts_doc, sdf_to_pdb, vina_poses
    sdf = (
        "mol\n  Ligandry\n\n  2  1  0  0  0  0  0  0  0  0999 V2000\n"
        "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "    1.5000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "  1  2  1  0\nM  END\n> <minimizedAffinity>\n-7.2\n\n$$$$\n"
    )
    pdb = sdf_to_pdb(sdf, "mol")
    assert "C1  " in pdb and "C2  " in pdb
    sdf_file = tmp_path / "gnina.sdf"
    sdf_file.write_text(sdf)
    receptor = "ATOM      1  CA  ALA A   1       0.500   0.000   0.000  1.00  0.00           C\n"
    doc = contacts_doc({"ligand": "mol", "engine": "gnina", "status": "done", "pose_path": str(sdf_file), "key": "a" * 16},
                       1, receptor, 4.5, None)
    assert doc["residues"][0]["ligand_atoms"] == [0, 1]
    vina_file = tmp_path / "vina.pdbqt"
    vina_file.write_text(
        "MODEL 1\nREMARK VINA RESULT:   -8.100      0.000      0.000\n"
        "HETATM    1  C1  LIG L   1       0.000   0.000   0.000  1.00  0.00     0.000 C\nENDMDL\n"
        "MODEL 2\nREMARK VINA RESULT:   +1.200      2.000      2.000\n"
        "HETATM    1  C1  LIG L   1       2.000   0.000   0.000  1.00  0.00     0.000 C\nENDMDL\n"
    )
    vp = vina_poses({"engine": "vina-gpu", "status": "done", "pose_path": str(vina_file)})
    assert vp["poses"][0]["rmsd_to_best_angstrom"] == 0.0 and vp["poses"][1]["rmsd_to_best_angstrom"] == 2.0
    assert vp["poses"][1]["vina_kcal_mol"] == 1.2


def test_symmetry_rmsd_handles_flipped_phenyl_and_carboxylate_and_cross_engine_rmsd(client):
    from ligandry.poses import heavy_rmsd, symmetry_rmsd
    # A 4-substituted benzoate where ortho/meta phenyl carbons (C2<->C6, C3<->C5) and carboxylate oxygens (O1<->O2) are flipped 180 deg
    pose_a = [
        {"element": "N", "x": -1.40, "y": 0.00, "z": 0.00},
        {"element": "C", "x": 0.00, "y": 0.00, "z": 0.00},
        {"element": "C", "x": 0.70, "y": 1.21, "z": 0.00},
        {"element": "C", "x": 2.10, "y": 1.21, "z": 0.00},
        {"element": "C", "x": 2.80, "y": 0.00, "z": 0.00},
        {"element": "C", "x": 2.10, "y": -1.21, "z": 0.00},
        {"element": "C", "x": 0.70, "y": -1.21, "z": 0.00},
        {"element": "C", "x": 4.30, "y": 0.00, "z": 0.00},
        {"element": "O", "x": 4.90, "y": 1.08, "z": 0.00},
        {"element": "O", "x": 4.90, "y": -1.08, "z": 0.00},
    ]
    pose_b = [
        pose_a[0],
        pose_a[1],
        pose_a[6],  # C2 <-> C6
        pose_a[5],  # C3 <-> C5
        pose_a[4],
        pose_a[3],  # C5 <-> C3
        pose_a[2],  # C6 <-> C2
        pose_a[7],
        pose_a[9],  # O1 <-> O2
        pose_a[8],  # O2 <-> O1
    ]
    assert heavy_rmsd(pose_a, pose_b) > 1.5
    assert symmetry_rmsd(pose_a, pose_b) == 0.0
    c, home = client
    rid = seeded_run(home)
    doc = c.get(f"/api/runs/{rid}/results/benznidazole/poses").json()
    adg = doc["engines"]["autodock-gpu"]
    assert adg["poses"][0]["rmsd_symmetry_to_best_A"]["value"] == 0.0
    assert adg["poses"][1]["rmsd_symmetry_to_best_A"]["value"] <= adg["poses"][1]["rmsd_to_best_A"]["value"]
    assert "gnina" in adg["cross_engine_rmsd_A"]
    assert adg["cross_engine_rmsd_A"]["gnina"]["unit"] == "Å"


def test_dynamicbind_uses_the_derived_paired_receptor_when_a_frame_was_repaired(tmp_path):
    from ligandry.poses import _dynamicbind_pose_files

    ligand = tmp_path / "rank1_ligand_lddt0.9.sdf"
    original = tmp_path / "rank1_receptor_lddt0.9.pdb"
    ligand.write_text("$$$$\n")
    original.write_text("END\n")
    assert _dynamicbind_pose_files(ligand)[0][1] == original
    corrected_dir = tmp_path / "frame-corrected"
    corrected_dir.mkdir()
    corrected = corrected_dir / original.name
    corrected.write_text("END\n")
    assert _dynamicbind_pose_files(ligand)[0][1] == corrected
    assert original.is_file()


def test_kabsch_superposition_and_unified_boltz2_dynamicbind_receptor_frame(client, tmp_path):
    """Boltz-2 co-folded PDBs and DynamicBind induced-fit SDF+PDB pairs in arbitrary prediction frames are Kabsch-aligned
    onto the reference receptor C-alpha trace so in_box, contacts, and cross_engine_rmsd_A work in a unified 3D frame."""
    import numpy as np
    from ligandry.poses import _apply_transform_pdb, _apply_transform_sdf, kabsch_transform

    # 1. Verify kabsch_transform recovers exact rigid-body rotation + translation with det(R) = +1
    ref_pts = [(0.0, 0.0, 0.0), (5.0, 0.0, 0.0), (0.0, 6.0, 0.0), (0.0, 0.0, 7.0), (3.0, 4.0, 5.0)]
    # 90 deg rotation around Z: (x, y, z) -> (-y, x, z), plus translation (+50, -30, +20)
    mob_pts = [(-y + 50.0, x - 30.0, z + 20.0) for (x, y, z) in ref_pts]
    kabsch = kabsch_transform(mob_pts, ref_pts)
    assert kabsch is not None
    rot, trans, rmsd = kabsch
    assert rmsd == 0.0
    assert np.linalg.det(np.asarray(rot)) == pytest.approx(1.0, abs=1e-6)

    # 2. Seed a run with AutoDock-GPU, GNINA, Boltz-2 (rotated/translated frame), and DynamicBind (rotated/translated frame)
    c, home = client
    rid = seeded_run(home)
    st = store()
    adg_key = result_key(rid, "autodock-gpu", "benznidazole")
    adg_lig_pdb = c.get(f"/api/runs/{rid}/poses/{adg_key}-1?format=pdb").text
    rec_pdb = c.get(f"/api/runs/{rid}/receptor?format=pdb").text

    # Forward transform from receptor frame into an arbitrary prediction frame: 90 deg Z-rotation + (+50, -30, +20) shift
    fwd_rot = [[0.0, 1.0, 0.0], [-1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]
    fwd_trans = [50.0, -30.0, 20.0]

    # Build Boltz-2 complex PDB in the arbitrary prediction frame (with pLDDT 88.5 in B-factor column)
    pred_rec_lines = []
    for line in _apply_transform_pdb(rec_pdb, fwd_rot, fwd_trans).splitlines():
        if line.startswith("ATOM") and len(line) >= 66:
            line = f"{line[:60]} 88.50{line[66:]}"
            pred_rec_lines.append(line)
    pred_lig_lines = [
        l for l in _apply_transform_pdb(adg_lig_pdb, fwd_rot, fwd_trans).splitlines()
        if l.startswith("HETATM")
    ]
    boltz_dir = run_dir(rid) / "boltz2" / "benznidazole"
    boltz_dir.mkdir(parents=True)
    boltz_pdb_0 = boltz_dir / "benznidazole_model_0.pdb"
    boltz_pdb_0.write_text("\n".join([*pred_rec_lines, *pred_lig_lines, "END"]) + "\n")
    (boltz_dir / "confidence_benznidazole_model_0.json").write_text(json.dumps({"confidence_score": 0.86, "iptm": 0.81}))
    st.save_result(
        rid,
        Result("benznidazole", "boltz2", score=0.93, score_direction="higher_better", pose_path=boltz_pdb_0,
               extras={"binder_probability": 0.93, "confidence_score": 0.86, "iptm": 0.81}),
    )

    # Build DynamicBind output folder in the arbitrary prediction frame
    from ligandry.poses import pdb_to_sdf
    db_dir = run_dir(rid) / "dynamicbind" / "results" / "screen" / "index0_idx_0"
    db_dir.mkdir(parents=True)
    db_sdf_1 = db_dir / "rank1_ligand_lddt0.84_affinity6.70.sdf"
    db_rec_1 = db_dir / "rank1_receptor_lddt0.84_affinity6.70.pdb"
    db_sdf_1.write_text(_apply_transform_sdf(pdb_to_sdf(adg_lig_pdb, "benznidazole"), fwd_rot, fwd_trans))
    db_rec_1.write_text("\n".join([*pred_rec_lines, "END"]) + "\n")
    st.save_result(
        rid,
        Result("benznidazole", "dynamicbind", score=6.70, score_direction="higher_better", pose_path=db_sdf_1,
               extras={"lddt": 0.84, "affinity_best_pose": 6.70, "n_poses": 1.0}),
    )

    poses_doc = c.get(f"/api/runs/{rid}/results/benznidazole/poses").json()
    b2 = poses_doc["engines"]["boltz2"]
    db = poses_doc["engines"]["dynamicbind"]

    # Both Boltz-2 and DynamicBind are now Kabsch-aligned into the receptor frame!
    assert b2["available"] is True and b2["frame"] == "receptor"
    assert b2["poses"][0]["in_box"] is True
    assert b2["poses"][0]["backbone_rmsd_A"]["value"] == pytest.approx(0.0, abs=0.02)
    assert b2["poses"][0]["plddt_mean"] == pytest.approx(88.5, abs=0.1)
    assert b2["poses"][0]["protein_url"].endswith("?format=pdb&part=protein")
    assert b2["cross_engine_rmsd_A"]["autodock-gpu"]["value"] == pytest.approx(0.0, abs=0.05)

    assert db["available"] is True and db["frame"] == "receptor" and db["native_format"] == "sdf"
    assert db["poses"][0]["in_box"] is True
    assert db["poses"][0]["scores"]["lddt"]["value"] == pytest.approx(0.84)
    assert db["poses"][0]["scores"]["affinity"]["value"] == pytest.approx(6.70)
    assert db["poses"][0]["backbone_rmsd_A"]["value"] == pytest.approx(0.0, abs=0.02)
    assert db["cross_engine_rmsd_A"]["autodock-gpu"]["value"] == pytest.approx(0.0, abs=0.05)
    assert db["cross_engine_rmsd_A"]["boltz2"]["value"] == pytest.approx(0.0, abs=0.05)

    # Cross-engine Protein-Ligand Interaction Fingerprint (PLIF / IFP) consensus across all 4 receptor-frame engines
    plif = poses_doc["interaction_consensus"]
    assert plif["conserved_residues"] >= 1
    assert set(plif["engines"]) >= {"autodock-gpu", "gnina", "boltz2", "dynamicbind"}
    assert plif["ifp_tanimoto"]["autodock-gpu:boltz2"]["value"] == pytest.approx(1.0, abs=0.05)
    assert plif["ifp_tanimoto"]["autodock-gpu:dynamicbind"]["value"] == pytest.approx(1.0, abs=0.05)

    # Verify serving ligand SDF/PDB, aligned protein PDB, and full complex PDB
    bkey = result_key(rid, "boltz2", "benznidazole")
    b_sdf = c.get(f"/api/runs/{rid}/poses/{bkey}-1?format=sdf")
    assert b_sdf.status_code == 200 and b_sdf.headers["x-ligandry-frame"] == "receptor"
    assert "x-ligandry-backbone-rmsd" in b_sdf.headers
    b_prot = c.get(f"/api/runs/{rid}/poses/{bkey}-1?format=pdb&part=protein")
    assert b_prot.status_code == 200 and "ATOM" in b_prot.text and "HETATM" not in b_prot.text
    b_comp = c.get(f"/api/runs/{rid}/poses/{bkey}-1?format=pdb&part=complex")
    assert b_comp.status_code == 200 and "ATOM" in b_comp.text and "HETATM" in b_comp.text

    dkey = result_key(rid, "dynamicbind", "benznidazole")
    d_sdf = c.get(f"/api/runs/{rid}/poses/{dkey}-1?format=sdf")
    assert d_sdf.status_code == 200 and d_sdf.headers["x-ligandry-frame"] == "receptor"
    d_prot = c.get(f"/api/runs/{rid}/poses/{dkey}-1?format=pdb&part=protein")
    assert d_prot.status_code == 200 and "ATOM" in d_prot.text

    # Contacts on the Kabsch-aligned Boltz-2 pose match the AutoDock-GPU pocket residues
    b_contacts = c.get(f"/api/runs/{rid}/results/benznidazole/contacts?pose_id={bkey}-1").json()
    assert len(b_contacts["residues"]) == 7 and b_contacts["residues"][0]["resname"] == "LEU"

    # Export bundle writes Kabsch-aligned SDF poses, induced-fit PDB complexes, and report Methods for Boltz-2 and DynamicBind
    ex = c.post(f"/api/runs/{rid}/exports", json={"include": {"best_pose_sdf": True, "complexes_pdb": True, "report_html": True}}).json()
    for _ in range(600):
        state = c.get(f"/api/exports/{ex['export_id']}").json()
        if state["status"] in ("ready", "failed"):
            break
        time.sleep(0.05)
    assert state["status"] == "ready", state
    z = zipfile.ZipFile(io.BytesIO(c.get(f"/api/exports/{ex['export_id']}/download").content))
    znames = z.namelist()
    assert "ligandry_poses/poses/benznidazole_boltz2.sdf" in znames
    assert "ligandry_poses/poses/benznidazole_dynamicbind.sdf" in znames
    assert "ligandry_poses/complexes/benznidazole_boltz2.pdb" in znames
    assert "ligandry_poses/complexes/benznidazole_dynamicbind.pdb" in znames
    boltz_exported_sdf = z.read("ligandry_poses/poses/benznidazole_boltz2.sdf").decode()
    assert ">  <coordinate_frame>\nreceptor" in boltz_exported_sdf
    assert ">  <plddt_mean>\n88.5" in boltz_exported_sdf
    report_html = z.read("ligandry_poses/report.html").decode()
    assert "Kabsch-superposed onto the reference receptor" in report_html



def test_geometry_aware_typed_interactions_opt_in(client):
    """`?typed=1` classifies geometry-aware non-covalent interactions (H-bond, salt bridge, halogen bond, pi-stacking,
    hydrophobic, steric clash) while `?typed=0` (default) remains strictly distance-only."""
    from ligandry.poses import typed_interactions

    rec_atoms = [
        {"chain": "A", "resnum": "10", "resname": "ASP", "name": "OD1", "element": "O", "x": 0.0, "y": 0.0, "z": 0.0},
        {"chain": "A", "resnum": "20", "resname": "SER", "name": "OG", "element": "O", "x": 10.0, "y": 0.0, "z": 0.0},
        {"chain": "A", "resnum": "30", "resname": "PHE", "name": "CZ", "element": "C", "x": 20.0, "y": 0.0, "z": 0.0},
        {"chain": "A", "resnum": "40", "resname": "LEU", "name": "CD1", "element": "C", "x": 30.0, "y": 0.0, "z": 0.0},
        {"chain": "A", "resnum": "50", "resname": "ALA", "name": "CB", "element": "C", "x": 40.0, "y": 0.0, "z": 0.0},
    ]
    lig_atoms = [
        # Salt bridge: an ammonium N (a carbon and three hydrogens) at 2.9 A from ASP10 OD1. The nitrogen alone is not charged: since the
        # fix of F279 a salt bridge needs a group that carries its charge, and a neutral amide nitrogen at this distance is an H-bond.
        {"name": "N1", "element": "N", "x": 2.9, "y": 0.0, "z": 0.0, "index": 0},
        {"name": "C0", "element": "C", "x": 4.3, "y": 0.2, "z": 0.0, "index": 9},
        {"name": "H1", "element": "H", "x": 2.6, "y": 0.9, "z": 0.0, "index": 10},
        {"name": "H2", "element": "H", "x": 2.6, "y": -0.5, "z": 0.8, "index": 11},
        {"name": "H3", "element": "H", "x": 2.6, "y": -0.5, "z": -0.8, "index": 12},
        # H-bond O at 2.8 A from SER20 OG, bonded to C at (12.8, 1.0, 0.0) so angle > 100 deg
        {"name": "O1", "element": "O", "x": 12.8, "y": 0.0, "z": 0.0, "index": 1},
        {"name": "C1", "element": "C", "x": 14.0, "y": 0.8, "z": 0.0, "index": 2},
        # Stacking: a flat benzene ring, 3.6 A above PHE30 CZ (a chain atom with two neighbours is not an aromatic ring: F279)
        *[{"name": f"R{k}", "element": "C", "x": 20.0 + 1.4 * math.cos(k * math.pi / 3), "y": 1.4 * math.sin(k * math.pi / 3), "z": 3.6, "index": 20 + k}
          for k in range(6)],
        # Nonpolar C at 3.6 A from LEU40 CD1
        {"name": "C5", "element": "C", "x": 33.6, "y": 0.0, "z": 0.0, "index": 6},
        {"name": "C6", "element": "C", "x": 35.0, "y": 0.0, "z": 0.0, "index": 7},
        # Steric clash at 1.7 A from ALA50 CB
        {"name": "C7", "element": "C", "x": 41.7, "y": 0.0, "z": 0.0, "index": 8},
    ]
    found = typed_interactions(rec_atoms, lig_atoms)
    kinds = {item["kind"] for item in found}
    assert {"salt_bridge", "hbond", "pi_stacking", "hydrophobic", "steric_clash"} <= kinds

    c, home = client
    rid = seeded_run(home)
    opt_in = c.get(f"/api/runs/{rid}/results/benznidazole/contacts?typed=1").json()
    assert opt_in["method"] == "distance_and_geometry"
    assert isinstance(opt_in["typed"], list)
    assert isinstance(opt_in["checks"], dict)
    assert "bond_lengths_ok" in opt_in["checks"]


def test_pose_plausibility_checks_non_blocking_telemetry(client):
    """PoseBusters-inspired geometric checks evaluate bond lengths, intramolecular 1,4+ clashes, and intermolecular
    clashes without blocking or rejecting poses."""
    from ligandry.poses import pose_plausibility_checks

    # Clean 4-atom chain: C1-C2-C3-C4 with normal 1.5 A bonds and 1,4 distance > 2.5 A
    clean_lig = [
        {"element": "C", "x": 0.0, "y": 0.0, "z": 0.0},
        {"element": "C", "x": 1.5, "y": 0.0, "z": 0.0},
        {"element": "C", "x": 2.25, "y": 1.3, "z": 0.0},
        {"element": "C", "x": 3.75, "y": 1.3, "z": 0.0},
    ]
    clean_rec = [{"element": "C", "x": 0.0, "y": 4.0, "z": 0.0}]
    res_ok = pose_plausibility_checks(clean_lig, clean_rec, in_box_val=True)
    assert res_ok["passed"] is True
    assert res_ok["passed_count"] == 4 and res_ok["total_checks"] == 4
    assert res_ok["bond_lengths_ok"] is True
    assert res_ok["intramolecular_clash_free"] is True and res_ok["intramolecular_clashes"] == 0
    assert res_ok["intermolecular_clash_free"] is True and res_ok["intermolecular_clashes"] == 0

    # Clashingreceptor atom at 1.6 A from C1
    clash_rec = [{"element": "O", "x": 0.0, "y": 1.6, "z": 0.0}]
    res_clash = pose_plausibility_checks(clean_lig, clash_rec, in_box_val=True)
    assert res_clash["passed"] is False
    assert res_clash["intermolecular_clash_free"] is False and res_clash["intermolecular_clashes"] == 1
    assert res_clash["passed_count"] == 3 and res_clash["total_checks"] == 4

    c, home = client
    rid = seeded_run(home)
    poses_doc = c.get(f"/api/runs/{rid}/results/benznidazole/poses").json()
    assert "autodock-gpu:gnina" in poses_doc["cross_engine_rmsd_A"]
    first_pose_checks = poses_doc["engines"]["autodock-gpu"]["poses"][0]["checks"]
    assert isinstance(first_pose_checks, dict)
    assert first_pose_checks["bond_lengths_ok"] is True
    assert first_pose_checks["intramolecular_clash_free"] is True




def test_predicted_pose_contacts_use_the_protein_from_the_same_model(monkeypatch):
    from ligandry import poses

    reference = "ATOM      1  CA  ALA A   1      15.000   0.000   0.000  1.00  0.00           C\n"
    paired = "ATOM      1  CA  ALA A   1       3.000   0.000   0.000  1.00  0.00           C\n"
    ligand = "HETATM    1  O   LIG L   1       0.000   0.000   0.000  1.00  0.00           O\n"

    def pose_text(result, n, fmt, prefix, receptor_text, part="ligand"):
        assert n == 2 and receptor_text == reference
        return (paired if part == "protein" else ligand), "chemical/x-pdb"

    monkeypatch.setattr(poses, "pose_text", pose_text)
    result = {"engine": "boltz2", "key": "sample"}
    doc = poses.contacts_doc(result, 2, reference, 4.0, None)
    assert doc["pairs"][0]["distance_angstrom"] == 3.0


def test_contacts_doc_marks_zinc_donor_vs_non_donor_clash(monkeypatch):
    from ligandry import poses

    reference = "HETATM 9001 ZN    ZN M 301       0.000   0.000   0.000  1.00 10.00          ZN\n"
    ligand = (
        "HETATM    1  O17 LIG L   1       2.150   0.000   0.000  1.00  0.00           O\n"
        "HETATM    2  C9  LIG L   1       0.000   2.450   0.000  1.00  0.00           C\n"
        "HETATM    3  C10 LIG L   1       0.000   0.000   2.850  1.00  0.00           C\n"
    )

    def fake_pose_text(result, n, fmt, prefix, receptor_text, part="ligand"):
        return (reference if part == "protein" else ligand), "chemical/x-pdb"

    monkeypatch.setattr(poses, "pose_text", fake_pose_text)
    doc = poses.contacts_doc({"engine": "autodock-gpu", "key": "k1"}, 1, reference, 4.0, None)
    by_atom = {p["ligand_atom"]: p for p in doc["pairs"]}
    assert by_atom["O17"]["is_metal_donor"] is True and by_atom["O17"]["non_donor_metal_clash"] is False
    assert by_atom["C9"]["is_metal_donor"] is False and by_atom["C9"]["non_donor_metal_clash"] is True
    assert by_atom["C9"]["non_donor_metal_cutoff_A"] == 2.8
    assert by_atom["C10"]["is_metal_donor"] is False and by_atom["C10"]["non_donor_metal_clash"] is False


def test_pose_list_doc_checks_paired_receptor_for_boltz2(tmp_path):
    from ligandry import poses

    # Reference receptor is far away (20 A); paired protein in pred_model_0.pdb clashes at 1.4 A with ligand.
    ref_rec = tmp_path / "rec.pdb"
    ref_rec.write_text(
        "ATOM      1  CA  ALA A   1      20.000   0.000   0.000  1.00 20.00           C\n"
        "HETATM    2  ZN   ZN M 301      22.000   0.000   0.000  1.00 20.00          ZN\n"
        "END\n"
    )
    pred = tmp_path / "pred_model_0.pdb"
    pred.write_text(
        "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 90.00           C\n"
        "HETATM    2  C1  LIG L   1       1.400   0.000   0.000  1.00 90.00           C\n"
        "END\n"
    )
    res = {"ligand": "lig1", "engine": "boltz2", "key": "k-b2", "status": "done", "score": 0.8, "pose_path": str(pred), "extras": {}, "meta": {}}
    doc = poses.pose_list_doc("r1", [res], {"center": [0, 0, 0], "size": [20, 20, 20]}, receptor_text=ref_rec.read_text())
    b2 = doc["engines"]["boltz2"]
    assert b2["cofactors_excluded"] is True and b2["excluded_cofactors"] == ["ZN"]
    assert b2["receptor_mode"] == "sequence_only"
    assert b2["poses"][0]["checks_frame"] == "paired_receptor"
    assert b2["poses"][0]["checks"]["intermolecular_clash_free"] is False
