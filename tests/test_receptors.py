"""Targets (receptors): analysis document, Decisions and notices of NEW.TARGET, choices, cleaning, preparation,
box suggestion and checks of NEW.POCKET, pockets, saved boxes, deletion while referenced.

Preparation runs against stand-in `pdb2pqr` and `mk_prepare_receptor.py` executables in a temporary prefix; the
opt-in test at the end uses the real tools of ~/.ligandry (read-only) on the 15,000-atom thesis protein.
"""

import io
import json
import os
import stat
import urllib.error
from pathlib import Path

import pytest

from ligandry import targets
from ligandry.api import session
from ligandry.api.app import app
from ligandry.prep import receptor_analysis as ra
from ligandry.prep.receptor import MIN_H_FRACTION
from ligandry.prep.tools import PrepError, find_tool

DATA = Path(__file__).parent / "data"
TR = Path(__file__).resolve().parents[1] / "ligandry" / "samples" / "tr.pdb"      # thesis receptor: 2 chains, no HETATM
FRAGMENT = DATA / "receptor_fragment.pdb"                                          # 10 residues, heavy atoms only
COFACTOR = DATA / "cofactor_fixture.pdb"                                           # synthetic: FAD, NDP, GOL, SO4, ZN, HOH, MSE, altloc
THESIS_CENTRE, THESIS_SIZE = [58.99, 58.47, 49.19], [30.0, 26.25, 26.25]

PDB2PQR_STANDIN = """#!/usr/bin/env python3
import sys
args = sys.argv[1:]
out = args[args.index('--pdb-output') + 1]
src = args[-2]
lines = [l for l in open(src).read().splitlines() if l.startswith(('ATOM', 'HETATM'))]
extra = []
for l in lines:                                        # one fake hydrogen per heavy atom: the file now "has hydrogens"
    extra.append('ATOM  ' + '    0' + ' H   ' + l[17:30] + l[30:54] + '  1.00  0.00           H')
open(out, 'w').write('\\n'.join(lines + extra) + '\\nEND\\n')
open(args[-1], 'w').write('')
"""
MEEKO_STANDIN = """#!/usr/bin/env python3
import sys
args = sys.argv[1:]
pdb = args[args.index('--read_pdb') + 1]
stem = args[args.index('-o') + 1]
out = []
for l in open(pdb).read().splitlines():
    if l.startswith(('ATOM', 'HETATM')):
        el = l[76:78].strip() or l[12:16].strip()[:1]
        t = {'H': 'HD', 'O': 'OA', 'N': 'N', 'C': 'C', 'S': 'SA', 'P': 'P', 'Zn': 'Zn'}.get(el, el)
        out.append(l[:66].ljust(66) + '    0.000 ' + t)
open(stem + '.pdbqt', 'w').write('\\n'.join(out) + '\\n')
"""


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A scratch software prefix and data folder: the owner's real ones are never touched."""
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return tmp_path / "home"


@pytest.fixture
def client(home):
    return session.test_client(app)


def upload(client, path: Path, name=None, filename=None):
    data = {"name": name} if name else {}
    return client.post("/api/receptors", files={"file": (filename or path.name, path.read_bytes())}, data=data)


def standin_prefix(home: Path) -> Path:
    """A prefix whose rdkit-meeko env holds stand-in tools (and no python, so the worker is not used)."""
    bin_dir = home / "envs" / "rdkit-meeko" / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    for name, text in (("pdb2pqr", PDB2PQR_STANDIN), ("mk_prepare_receptor.py", MEEKO_STANDIN)):
        p = bin_dir / name
        p.write_text(text)
        p.chmod(p.stat().st_mode | stat.S_IEXEC)
    return home


# ---- the analysis document ------------------------------------------------------------------------------------
def test_thesis_receptor_report(client):
    r = upload(client, TR)
    assert r.status_code == 201, r.text
    doc = r.json()
    a = doc["analysis"]
    assert doc["format"] == "pdb" and doc["status"] == "ready" and doc["decisions"] == []
    assert [(c["id"], c["kind"], c["residues"]) for c in a["chains"]] == [("A", "protein", 491), ("B", "protein", 491)]
    assert a["atoms"]["total"] == 14938 and a["atoms"]["hydrogens"] == 7464 and a["residues"] == 982
    assert a["hydrogens"]["present"] is True and a["hetero_groups"] == [] and a["waters"]["count"] == 0 and a["ions"] == []
    assert a["chains"][0]["sequence"].startswith("MPRAYDLVVLGAGSGG") and len(a["chains"][0]["sequence"]) == 491
    assert [(d["a"], d["b"]) for d in a["disulfides"]] == [("A:CYS52", "A:CYS57"), ("B:CYS52", "B:CYS57")]
    assert a["gaps"] == [] and a["altlocs"]["atoms"] == 0 and a["models"] == 1 and a["bounding_box"]["size"] == [79.0, 82.64, 113.42]
    assert doc["choices"]["chains"] == ["A", "B"] and doc["choices"]["waters"] == "remove" and doc["choices"]["ph"] == 7.4
    notices = {n["id"]: n for n in doc["notices"]}
    assert notices["T-HYDROGENS"]["title"].startswith("Found in your file (7,464). Kept as they are.")
    assert "pH is not used" in notices["T-HYDROGENS"]["title"]
    assert notices["X-REC-RIGID"]["title"].startswith("The protein is held still for AutoDock-GPU, Vina-GPU and GNINA")
    assert "T-WATER" not in notices and "T-ADDITIVES" not in notices
    assert len(a["histidines"]) == 20 and a["histidines"][0]["state_in_file"] == "HID"
    assert doc["sha256"] == "24a01a4ccd8a841baca67e41b97e564ebe09faaa25671d2de8e85aca1ddbcd13"
    # the summary row of the list page carries counts, never a path
    (row,) = client.get("/api/receptors").json()
    assert row["id"] == doc["id"] and row["chains"] == 2 and row["atoms"] == 14938 and row["used_by"] == []
    assert "/" not in json.dumps(doc).replace("kcal/mol", "")


def test_fragment_without_hydrogens_gets_the_ph_rule(client):
    doc = upload(client, FRAGMENT).json()
    a = doc["analysis"]
    assert a["hydrogens"] == {"present": False, "count": 0, "fraction": 0.0, "rule": f"at least {int(MIN_H_FRACTION * 100)} percent of the protein atoms"}
    assert a["chains"][0]["kind"] == "peptide" and doc["status"] == "ready"
    notices = {n["id"]: n["title"] for n in doc["notices"]}
    assert notices["T-HYDROGENS"] == "Hydrogens will be added at pH 7.4 with PDB2PQR and PROPKA."
    doc = client.patch(f"/api/receptors/{doc['id']}", json={"ph": 6.5}).json()
    assert {n["id"]: n["title"] for n in doc["notices"]}["T-HYDROGENS"] == "Hydrogens will be added at pH 6.5 with PDB2PQR and PROPKA."
    assert doc["ph_recommended"] == [6.0, 8.0]
    bad = client.patch(f"/api/receptors/{doc['id']}", json={"ph": 20})
    assert bad.status_code == 422 and bad.json()["code"] == "T-PH"


def test_cofactor_fixture_raises_one_decision_per_group_and_names_additives(client):
    doc = upload(client, COFACTOR).json()
    a = doc["analysis"]
    assert doc["status"] == "needs_you"
    groups = {g["resname"]: g for g in a["hetero_groups"]}
    assert groups["FAD"]["role"] == {"label": "flavin adenine dinucleotide", "kind": "cofactor", "guess": False}
    assert groups["NDP"]["role"]["label"] == "NADPH" and groups["GOL"]["additive"] is True and groups["GOL"]["count"] == 2
    assert groups["SO4"]["additive"] is True and groups["FAD"]["additive"] is False
    assert [(i["resname"], i["role"]["label"]) for i in a["ions"]] == [("ZN", "zinc")]
    assert a["waters"]["count"] == 3 and a["altlocs"] == {"atoms": 2, "residues": 1, "labels": ["A", "B"]}
    assert a["nonstandard_residues"] == [{"resname": "MSE", "count": 1, "treat_as": "MET"}]
    assert a["chains"][0]["seqres_residues"] == 14 and a["chains"][0]["unmodelled"] == 4
    decisions = {d["id"]: d for d in doc["decisions"]}
    assert set(decisions) == {"hetero_group:FAD", "hetero_group:NDP", "hetero_group:ZN", "nonstandard_residue:MSE"}
    fad = decisions["hetero_group:FAD"]
    assert fad["question"] == "FAD x1 found (flavin adenine dinucleotide). Cofactors shape many pockets. Keep it as part of the protein?"
    assert [o["label"] for o in fad["options"]] == ["Keep as part of the protein", "Remove"]
    assert all(o.get("recommended") is None for o in fad["options"]) and fad["answered_by"] is None
    assert "AutoDock-GPU, GNINA, Vina-GPU: part of the receptor" in fad["options"][0]["consequence"]
    assert decisions["nonstandard_residue:MSE"]["question"] == "MSE x1 found. Treat them as methionine?"
    assert doc["choices"]["hetero"] == {"FAD": None, "NDP": None, "ZN": None} and doc["choices"]["additives"] == {"GOL": "remove", "SO4": "remove"}
    notices = {n["id"]: n["title"] for n in doc["notices"]}
    assert notices["T-ADDITIVES"] == "Removed as crystallisation additives: glycerol (GOL) x2, sulfate (SO4) x1."
    assert notices["T-WATER"].startswith("3 waters are removed.")
    assert notices["T-ALTLOC"] == "2 atoms have two possible positions. Using the more likely one (A)."
    assert a["additive_list"][0] == {"resname": "GOL", "label": "glycerol"} and len(a["additive_list"]) == 13
    # an unknown group is a guess
    text = COFACTOR.read_text().replace("GOL A 601", "XYZ A 601")
    r = client.post("/api/receptors", files={"file": ("odd.pdb", text.encode())})
    xyz = [g for g in r.json()["analysis"]["hetero_groups"] if g["resname"] == "XYZ"][0]
    assert xyz["role"] == {"label": "unknown group", "kind": "unknown", "guess": True} and "hetero_group:XYZ" in {d["id"] for d in r.json()["decisions"]}


def test_prepare_is_refused_until_every_decision_is_answered(client, home):
    standin_prefix(home)
    doc = upload(client, COFACTOR).json()
    tid = doc["id"]
    r = client.post(f"/api/receptors/{tid}/prepare")
    assert r.status_code == 409
    err = r.json()
    assert err["code"] == "E_DECISIONS_OPEN" and err["title"] == "4 decisions to make first." and err["severity"] == "decision"
    assert {"code", "severity", "title", "cause", "effect", "fixes", "raw", "subject"} <= set(err)
    # answer them through the Decision patches
    doc = client.patch(f"/api/receptors/{tid}", json={"hetero": {"FAD": "keep", "NDP": "remove", "ZN": "keep"},
                                                      "nonstandard": {"MSE": "treat"}}).json()
    assert doc["status"] == "ready" and all(d["answered_by"] for d in doc["decisions"])
    assert {d["id"]: d["answered_by"]["option"] for d in doc["decisions"]} == {
        "hetero_group:FAD": "keep", "hetero_group:NDP": "remove", "hetero_group:ZN": "keep", "nonstandard_residue:MSE": "treat"}
    assert "T-HETERO-KEEP-UNVERIFIED" in {n["id"] for n in doc["notices"]}
    # the cleaned structure the viewer gets: FAD and ZN kept, NDP, additives and waters gone, MSE now MET
    pdb = client.get(f"/api/receptors/{tid}/structure").text
    assert " FAD " in pdb and "ZN" in pdb and " NDP " not in pdb and " HOH " not in pdb and " GOL " not in pdb and " SO4 " not in pdb
    assert " MSE " not in pdb and " MET A   1" in pdb and "SE  " not in pdb
    assert sum(1 for l in pdb.splitlines() if l[12:16].strip() == "CB" and l[22:26].strip() == "3") == 1    # one altloc kept
    r = client.post(f"/api/receptors/{tid}/prepare")
    assert r.status_code == 200, r.text
    card = r.json()["prepared_card"]
    assert card["state"] == "done" and card["hydrogens_added"] is True and card["ph_used"] == 7.4 and len(card["sha256"]) == 64
    assert card["text"] == ("What we changed: removed 3 waters and 3 additives and NDP x1 and chain B; kept FAD x1, ZN x1; treated MSE x1 as MET; "
                            "chose one position for 1 atom with alternates; added hydrogens at pH 7.4. Prepared protein sha256 " + card["sha256"][:8] + "...")
    assert "HD" in card["atom_types"] and card["atoms"] > 0 and "file" not in card
    assert "T-NOH-ADDED" in {n["id"] for n in r.json()["notices"]}
    prepared = client.get(f"/api/receptors/{tid}/structure?which=prepared")
    assert prepared.status_code == 200 and prepared.text.count("\n") == card["atoms"]
    # changing a choice makes the prepared protein stale and never changes it silently
    doc = client.patch(f"/api/receptors/{tid}", json={"waters": "keep"}).json()
    assert doc["prepared_card"]["state"] == "stale"


def test_keep_both_chains_default_and_chain_validation(client):
    doc = upload(client, TR).json()
    tid = doc["id"]
    r = client.patch(f"/api/receptors/{tid}", json={"chains": ["Z"]})
    assert r.status_code == 422 and r.json()["code"] == "T-CHAIN-UNKNOWN"
    r = client.patch(f"/api/receptors/{tid}", json={"chains": []})
    assert r.status_code == 422 and r.json()["code"] == "T-CHAINS-NONE"
    doc = client.patch(f"/api/receptors/{tid}", json={"chains": ["A"], "name": "TR chain A"}).json()
    assert doc["choices"]["chains"] == ["A"] and doc["name"] == "TR chain A"
    pdb = client.get(f"/api/receptors/{tid}/structure").text
    assert not any(l[21] == "B" for l in pdb.splitlines() if l.startswith("ATOM"))


def test_histidine_override_rewrites_ring_hydrogens(tmp_path):
    pdb = tmp_path / "tr.pdb"
    pdb.write_text(TR.read_text())
    applied = targets.apply_histidine_states(pdb, {"A:461": "HIE", "A:40": "HIP"})
    assert applied == {"A:461": "HIE", "A:40": "HIP"}
    lines = [l for l in pdb.read_text().splitlines() if l.startswith("ATOM")]
    his461 = {l[12:16].strip(): l for l in lines if l[21] == "A" and int(l[22:26]) == 461}
    assert "HD1" not in his461 and "HE2" in his461 and his461["HE2"][17:20] == "HIS"
    import math
    n = [float(his461["NE2"][30 + 8 * i:38 + 8 * i]) for i in range(3)]
    h = [float(his461["HE2"][30 + 8 * i:38 + 8 * i]) for i in range(3)]
    assert math.dist(n, h) == pytest.approx(1.01, abs=0.01)
    his40 = {l[12:16].strip() for l in lines if l[21] == "A" and int(l[22:26]) == 40}
    assert {"HD1", "HE2"} <= his40
    assert [int(l[6:11]) for l in lines] == list(range(1, len(lines) + 1))                   # renumbered


def test_prepare_with_histidine_choice_records_it(client, home):
    standin_prefix(home)
    doc = upload(client, TR).json()
    r = client.patch(f"/api/receptors/{doc['id']}", json={"histidines": {"A:461": "HIE", "Z:1": "HID"}})
    assert r.status_code == 422 and r.json()["code"] == "T-HIS-UNKNOWN"
    client.patch(f"/api/receptors/{doc['id']}", json={"histidines": {"A:461": "HIE"}})
    card = client.post(f"/api/receptors/{doc['id']}/prepare").json()["prepared_card"]
    assert card["state"] == "done" and card["histidines_applied"] == {"A:461": "HIE"} and card["hydrogens_added"] is False
    assert card["text"].endswith("kept your hydrogens; set 1 histidine form as you chose. Prepared protein sha256 " + card["sha256"][:8] + "...")


def test_failure_notices_on_upload(client):
    cases = {
        "T-EMPTY": b"REMARK nothing here\n",
        "T-NOT-PROTEIN": b"".join(f"HETATM{i:5d}  C{i:<2d} LIG A 900      {i * 1.5:8.3f}{0.0:8.3f}{0.0:8.3f}  1.00  0.00           C\n".encode()
                                  for i in range(1, 15)),
        "T-CA-ONLY": "".join(l + "\n" for l in FRAGMENT.read_text().splitlines() if l[12:16].strip() == "CA").encode(),
        "T-NO-PROTEIN": b"".join(f"ATOM  {i:5d}  P    DA A{i:4d}      {i * 3.4:8.3f}{0.0:8.3f}{0.0:8.3f}  1.00  0.00           P\n".encode()
                                 for i in range(1, 9)),
    }
    for code, data in cases.items():
        r = client.post("/api/receptors", files={"file": ("x.pdb", data)})
        assert r.status_code == 201, code
        doc = r.json()
        blockers = [n for n in doc["notices"] if n["severity"] == "blocker"]
        assert doc["status"] == "blocked" and [b["id"] for b in blockers] == [code], (code, doc["notices"])
        assert client.post(f"/api/receptors/{doc['id']}/prepare").status_code == 409
    assert {n["id"]: n["title"] for n in client.post("/api/receptors", files={"file": ("x.pdb", cases["T-NO-PROTEIN"])}).json()["notices"]}[
        "T-NO-PROTEIN"] == "No protein found in this file: it contains 1 DNA or RNA chain and 0 other groups. Ligandry docks into proteins."
    bad = client.post("/api/receptors", files={"file": ("bad.pdb", b"ATOM      1  N   MET A   1      abc\n")})
    assert bad.status_code == 201 and bad.json()["status"] == "error"
    (notice,) = bad.json()["notices"]
    assert notice["id"] == "T-UNREADABLE" and notice["title"].startswith("That file is not a protein structure we can read: line 1:")
    too_big = client.post("/api/receptors", files={"file": ("big.pdb", b"A" * (targets.MAX_UPLOAD_BYTES + 1))})
    assert too_big.status_code == 413 and too_big.json()["code"] == "T-TOO-BIG"
    assert client.post("/api/receptors", json={"pdb_id": "zz"}).status_code == 422
    assert client.get("/api/receptors/0123456789ab").status_code == 404
    assert client.get("/api/receptors/0123456789ab").json()["code"] == "E_TARGET_UNKNOWN"


def test_gzipped_pdb_and_pdbqt_uploads(client):
    import gzip
    r = client.post("/api/receptors", files={"file": ("frag.pdb.gz", gzip.compress(FRAGMENT.read_bytes()))})
    assert r.status_code == 201 and r.json()["gzipped"] is True and r.json()["analysis"]["atoms"]["total"] == 81
    r = client.post("/api/receptors", files={"file": ("frag.pdbqt", (DATA / "receptor_fragment.pdbqt").read_bytes())})
    doc = r.json()
    assert doc["format"] == "pdbqt" and doc["choices"]["as_is"] is True
    assert "T-PDBQT-AS-IS" in {n["id"] for n in doc["notices"]} and doc["analysis"]["atoms"]["hydrogens"] > 0
    elements = {c["id"] for c in doc["analysis"]["chains"]}
    assert elements == {"A"} and doc["analysis"]["ions"] == []                     # NA/OA types are not sodium or unknown


def test_fetch_by_pdb_id_uses_rcsb_or_says_offline(client, monkeypatch):
    calls = []

    class Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def fake_open(url, timeout=0):
        calls.append(url)
        return Resp(FRAGMENT.read_bytes())

    monkeypatch.setattr("ligandry.api.receptors.urllib.request.urlopen", fake_open)
    r = client.post("/api/receptors", json={"pdb_id": "1bzl"})
    assert r.status_code == 201 and calls == ["https://files.rcsb.org/download/1bzl.pdb"]
    assert r.json()["source"] == {"kind": "pdb_id", "filename": None, "pdb_id": "1BZL", "sample_id": None} and r.json()["name"] == "1BZL"

    def offline(url, timeout=0):
        raise urllib.error.URLError("no network")

    monkeypatch.setattr("ligandry.api.receptors.urllib.request.urlopen", offline)
    r = client.post("/api/receptors", json={"pdb_id": "1bzl"})
    assert r.status_code == 503 and r.json()["code"] == "T-FETCH-OFFLINE"
    assert r.json()["detail"]["title"] == "Needs the internet. The PDB could not be reached."

    def missing(url, timeout=0):
        raise urllib.error.HTTPError(url, 404, "nf", {}, None)

    monkeypatch.setattr("ligandry.api.receptors.urllib.request.urlopen", missing)
    r = client.post("/api/receptors", json={"pdb_id": "9zzz"})
    assert r.status_code == 404 and r.json()["code"] == "T-FETCH-UNKNOWN"


# ---- boxes --------------------------------------------------------------------------------------------------
def test_thesis_box_check_and_cost_are_measured_on_tr(client):
    tid = upload(client, TR).json()["id"]
    r = client.post(f"/api/receptors/{tid}/box/check", json={"center": THESIS_CENTRE, "size": THESIS_SIZE,
                                                             "engines": ["autodock-gpu", "gnina", "vina-gpu", "boltz2", "dynamicbind"]})
    assert r.status_code == 200, r.text
    chk = r.json()
    assert chk["intervals"] == [80, 70, 70] and chk["points"] == [81, 71, 71] and chk["size"] == [30.0, 26.25, 26.25]
    assert chk["readout"] == "80 x 70 x 70 intervals = 81 x 71 x 71 grid points" and chk["valid"] is True
    assert chk["cost"] == {"grid_points": 408321, "maps": 10, "maps_mb": 36.0, "autogrid_seconds": 9.0, "evidence": "measured_here",
                           "basis": chk["cost"]["basis"]}
    assert chk["blocked_engines"] == [] and {k: v["status"] for k, v in chk["engines"].items()} == {
        "autodock-gpu": "ok", "gnina": "ok", "vina-gpu": "ok", "boltz2": "not_used", "dynamicbind": "not_used"}
    assert chk["near_protein_fraction"] > 0.5 and chk["residues_inside"]["count"] > 50
    assert {c["id"]: c["level"] for c in chk["checks"]} == {"BOX-BURIED": "ok", "ADG-BOX-SMALL": "info"}
    assert "A:HIS461" in chk["histidines_inside"]
    assert chk["engines"]["autodock-gpu"]["limits"]["source"] == "table"


def test_big_box_blocks_autodock_gpu_before_any_map_is_built(client):
    tid = upload(client, TR).json()["id"]
    chk = client.post(f"/api/receptors/{tid}/box/check", json={"center": THESIS_CENTRE, "size": [96, 96, 96],
                                                               "engines": ["autodock-gpu", "gnina", "vina-gpu"]}).json()
    levels = {c["id"]: c for c in chk["checks"]}
    assert levels["ADG-BOX-MAX"]["level"] == "block" and levels["ADG-BOX-MAX"]["engine"] == "autodock-gpu"
    assert levels["ADG-BOX-MAX"]["text"] == ("This box is 96.0 Å wide. AutoDock-GPU supports at most 255 grid points per side, which is "
                                             "95.25 Å at 0.375 Å spacing. Make the box smaller or the spacing coarser.")
    assert levels["ADG-BOX-BIG"]["level"] == "warn" and levels["VG-BOX"]["level"] == "block" and levels["VG-BOX"]["evidence"] == "unverified"
    assert chk["blocked_engines"] == ["autodock-gpu", "vina-gpu"] and chk["engines"]["gnina"]["status"] == "ok"
    assert chk["cost"]["evidence"] == "estimate" and chk["points"] == [257, 257, 257]
    coarse = client.post(f"/api/receptors/{tid}/box/check", json={"center": THESIS_CENTRE, "size": [96, 96, 96], "spacing": 0.5,
                                                                  "engines": ["autodock-gpu"]}).json()
    assert "ADG-BOX-MAX" not in {c["id"] for c in coarse["checks"]} and coarse["points"] == [193, 193, 193]
    spacing = client.post(f"/api/receptors/{tid}/box/check", json={"center": THESIS_CENTRE, "size": THESIS_SIZE, "spacing": 1.5,
                                                                   "engines": ["autodock-gpu"]}).json()
    assert {c["id"]: c["level"] for c in spacing["checks"]}["ADG-SPACING"] == "block" and spacing["blocked_engines"] == ["autodock-gpu"]
    warn = client.post(f"/api/receptors/{tid}/box/check", json={"center": THESIS_CENTRE, "size": [30.2, 26.25, 26.25], "spacing": 0.6,
                                                                "engines": ["autodock-gpu"]}).json()
    assert {c["id"]: c["level"] for c in warn["checks"]}["ADG-SPACING"] == "warn"
    assert warn["snapped_notes"] == ["Snapped from 30.2 to 30.0 Å: sizes are multiples of 2 spacings."] and warn["size"][0] == 30.0
    far = client.post(f"/api/receptors/{tid}/box/check", json={"center": [300, 300, 300], "size": [20, 20, 20]}).json()
    assert {c["id"]: c["level"] for c in far["checks"]} >= {"BOX-BURIED": "warn", "BOX-CENTRE": "warn"}
    small = client.post(f"/api/receptors/{tid}/box/check", json={"center": THESIS_CENTRE, "size": [20, 20, 20], "longest_molecule_angstrom": 18})
    assert {c["id"]: c["level"] for c in small.json()["checks"]}["ADG-BOX-SMALL"] == "warn"
    invalid = client.post(f"/api/receptors/{tid}/box/check", json={"center": THESIS_CENTRE, "size": [4, 20, 20]}).json()
    assert invalid["valid"] is False and {c["id"] for c in invalid["checks"]} >= {"BOX-SIZE"}


def test_box_suggestions_for_each_way(client):
    tid = upload(client, TR).json()["id"]
    r = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "residues", "residues": "A:461, B:466"})
    assert r.status_code == 200, r.text
    s = r.json()
    assert s["selection"] == ["A:HIS461", "B:GLU466"] and s["selection_atoms"] == 19 and s["padding"] == 4.0
    assert s["rationale"] == "Around 2 residues you chose, plus 4 Å." and s["check"]["picked_inside_fraction"] == 1.0
    assert {c["id"]: c["level"] for c in s["check"]["checks"]}["BOX-PICK-IN"] == "ok"
    r = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "residues", "residues": "A:4x61"})
    assert r.status_code == 422 and r.json()["code"] == "BOX-PICK-TEXT"
    r = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "ligand", "group": "FAD"})
    assert r.status_code == 422 and r.json()["code"] == "BOX-GROUP" and "No group named FAD" in r.json()["detail"]["title"]
    blind = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "blind", "engines": ["autodock-gpu", "gnina"]}).json()
    assert blind["size"] == [86.25, 90.75, 120.0] and "Do not rank them together" in blind["rationale"]
    assert blind["check"]["blocked_engines"] == ["autodock-gpu"]
    sdf = ("ref\n  tool\n\n  2  1  0  0  0  0  0  0  0  0999 V2000\n"
           f"{58.0:10.4f}{58.0:10.4f}{49.0:10.4f} C   0  0  0  0  0  0  0  0  0  0  0  0\n"
           f"{62.0:10.4f}{60.0:10.4f}{51.0:10.4f} N   0  0  0  0  0  0  0  0  0  0  0  0\n  1  2  1  0\nM  END\n$$$$\n")
    ref = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "reference", "reference": {"filename": "ref.sdf", "text": sdf}}).json()
    assert ref["center"] == [60.0, 59.0, 50.0] and ref["size"] == [12.0, 10.5, 10.5] and ref["check"]["reference_inside_fraction"] == 1.0
    chk = client.post(f"/api/receptors/{tid}/box/check", json={"center": [40, 40, 40], "size": [10, 10, 10],
                                                               "reference": {"filename": "ref.sdf", "text": sdf}}).json()
    assert {c["id"]: c["level"] for c in chk["checks"]}["BOX-REF-IN"] == "warn"
    # around a molecule in the structure (the synthetic FAD)
    cid = upload(client, COFACTOR).json()["id"]
    fad = client.post(f"/api/receptors/{cid}/box/suggest", json={"mode": "ligand", "group": "fad", "padding": 2}).json()
    assert fad["rationale"] == "Around FAD: its extent plus 2 Å on every side." and fad["selection"] == ["A:FAD500"] and fad["selection_atoms"] == 15
    assert fad["check"]["picked_inside_fraction"] == 1.0


def test_pocket_scan_is_labelled_not_verified_and_feeds_a_suggestion(client):
    tid = upload(client, TR).json()["id"]
    r = client.post(f"/api/receptors/{tid}/pockets")
    assert r.status_code == 200, r.text
    doc = r.json()
    assert doc["evidence"] == "unverified" and doc["pockets"] and doc["pockets"][0]["rank"] == 1
    assert all(p["evidence"] == "unverified" and p["residues"] and "points" not in p for p in doc["pockets"])
    assert doc["note"].startswith("Suggestions from a geometric scan. They are starting points")
    s = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "pocket", "pocket_rank": 2}).json()
    assert s["evidence"] == "unverified" and s["pocket"]["rank"] == 2 and s["mode"] == "pocket"
    assert client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "pocket", "pocket_rank": 99}).status_code == 422


def test_saved_boxes_and_redock_stub(client):
    tid = upload(client, TR).json()["id"]
    r = client.post(f"/api/receptors/{tid}/boxes", json={"name": "Thesis box", "center": THESIS_CENTRE, "size": THESIS_SIZE, "source": "coordinates"})
    assert r.status_code == 201 and r.json()["name"] == "Thesis box" and r.json()["size"] == THESIS_SIZE
    box_id = r.json()["id"]
    doc = client.get(f"/api/receptors/{tid}").json()
    assert [b["id"] for b in doc["saved_boxes_list"]] == [box_id] and doc["saved_boxes"] == 1
    assert client.delete(f"/api/receptors/{tid}/boxes/{box_id}").json() == {"ok": True, "id": box_id}
    assert client.delete(f"/api/receptors/{tid}/boxes/{box_id}").status_code == 404
    assert client.post(f"/api/receptors/{tid}/redock").json() == {"capability": "redock_check", "available": False,
                                                                 "reason": "Not available yet in this version"}


def test_delete_refuses_while_a_screen_references_the_target(client, home):
    from ligandry.runstore import RunStore
    tid = upload(client, FRAGMENT).json()["id"]
    other = upload(client, FRAGMENT).json()["id"]
    store = RunStore(Path(os.environ["LIGANDRY_DATA"]) / "ligandry.db")
    store.create_run("my first screen", {"target_id": tid, "receptor": "x"})
    r = client.delete(f"/api/receptors/{tid}")
    assert r.status_code == 409
    err = r.json()
    assert err["code"] == "E_TARGET_IN_USE" and err["title"] == "This target is used by 1 screen: my first screen."
    assert client.get(f"/api/receptors/{tid}").json()["used_by"] == [{"id": store.list_runs()[0]["id"], "name": "my first screen", "status": "queued"}]
    assert client.delete(f"/api/receptors/{other}").json() == {"ok": True, "id": other}
    assert client.get(f"/api/receptors/{other}").status_code == 404


# ---- the worker and the real tools (opt-in) ---------------------------------------------------------------------
def real_tool(tool):
    try:
        return find_tool(Path.home() / ".ligandry", tool)
    except PrepError:
        pytest.skip(f"{tool} is not installed in ~/.ligandry")


def test_worker_env_and_in_process_analysis_agree(tmp_path):
    """The gemmi reader (worker env) and the pure-Python reader produce the same document for the fixtures."""
    import subprocess
    python = real_tool("meeko-python")
    for path in (TR, FRAGMENT, COFACTOR):
        proc = subprocess.run([str(python), str(targets.WORKER), "analyse", str(path)], capture_output=True, text=True, timeout=120)
        worker = json.loads(proc.stdout)["analysis"]
        assert worker == ra.analyse_file(path), path.name
    import gzip
    gz = tmp_path / "frag.pdb.gz"
    gz.write_bytes(gzip.compress(FRAGMENT.read_bytes()))
    proc = subprocess.run([str(python), str(targets.WORKER), "analyse", str(gz)], capture_output=True, text=True, timeout=120)
    assert json.loads(proc.stdout)["analysis"]["atoms"]["total"] == 81


def test_real_preparation_of_the_thesis_protein(tmp_path, monkeypatch):
    """Real Meeko on the 15,000-atom dimer (hydrogens present, so PDB2PQR is skipped); the time is measured here."""
    real_tool("mk_prepare_receptor"), real_tool("meeko-python")
    home = tmp_path / "home"
    home.mkdir()
    for name in ("components", "envs", "bin"):
        if (Path.home() / ".ligandry" / name).exists():
            (home / name).symlink_to(Path.home() / ".ligandry" / name)
    monkeypatch.setenv("LIGANDRY_HOME", str(home))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    client = session.test_client(app)
    doc = upload(client, TR).json()
    assert doc["analysis_backend"] == "worker"
    r = client.post(f"/api/receptors/{doc['id']}/prepare")
    assert r.status_code == 200, r.text
    card = r.json()["prepared_card"]
    assert card["state"] == "done" and card["hydrogens_added"] is False and card["atoms"] == 9138      # the thesis PDBQT atom count [N]
    assert {"HD", "C", "N", "OA", "SA", "A"} <= set(card["atom_types"]) and card["polar_hydrogens"] > 1000
    assert card["text"].startswith("What we changed: removed nothing; kept your hydrogens. Prepared protein sha256 ")
    print(f"\nreal preparation of tr.pdb took {card['seconds']} s")
    cif = client.get(f"/api/receptors/{doc['id']}/structure?format=cif&which=cleaned")
    assert cif.status_code == 200 and cif.text.startswith("data_")
