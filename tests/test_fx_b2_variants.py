"""B2 regression tests: histidine overrides and water-treatment variants (F026, F027, F319).

Preparation runs against the stand-in `pdb2pqr` / `mk_prepare_receptor.py` of tests/test_receptors.py in a temporary
prefix; where a test must see the pH or the call arguments, `prepare_receptor` and `protonate_pdb` are replaced by
recorders. Nothing here touches ~/.ligandry or the owner's data folder.
"""

from __future__ import annotations

import math
from pathlib import Path

import pytest

from fx_b2_data import COFACTOR, client, fragment_plus_his, his_pdb, home, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry import targets
from ligandry.prep import receptor as prep_receptor
from ligandry.prep.tools import PrepError
from test_receptors import standin_prefix


def _atoms(pdbqt_or_pdb: str, name: str, chain: str, resseq: int):
    return [l for l in pdbqt_or_pdb.splitlines() if l.startswith(("ATOM", "HETATM")) and l[12:16].strip() == name
            and l[21] == chain and l[22:26].strip() == str(resseq)]


def _variant_pdbqt(tid: str, variant_id: str) -> Path:
    return targets.root() / tid / "variants" / variant_id / "receptor.pdbqt"


# ---- F026: the histidine override of a target reaches its variants ---------------------------------------------------
def test_variant_of_a_target_with_a_histidine_override_is_prepared_with_that_form(client, home):
    standin_prefix(home)
    tid = upload_text(client, fragment_plus_his(11), "his.pdb").json()["id"]
    r = client.patch(f"/api/receptors/{tid}", json={"histidines": {"A:11": "HID"}})
    assert r.status_code == 200, r.text
    v = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"})
    assert v.status_code == 200, v.text                                   # it used to be a 500: ImportError
    out = v.json()
    assert out["has_pdbqt"] is True and out["cached"] is False
    text = _variant_pdbqt(tid, out["variant_id"]).read_text()
    assert _atoms(text, "HD1", "A", 11), "the HID form places HD1 on the ring"
    assert not _atoms(text, "HE2", "A", 11)


def test_water_treatment_campaign_of_a_target_with_a_histidine_override_is_created(client, home):
    standin_prefix(home)
    tid = upload_text(client, fragment_plus_his(11), "his.pdb").json()["id"]
    assert client.patch(f"/api/receptors/{tid}", json={"histidines": {"A:11": "HIE"}}).status_code == 200
    lib = client.post("/api/libraries", files=[("files", ("set.smi", b"CCO ethanol\n", "text/plain"))])
    assert lib.status_code in (200, 201), lib.text
    r = client.post("/api/campaigns", json={
        "name": "his campaign", "base_receptor_id": tid, "library_id": lib.json()["id"], "launch": False, "replicates": 1,
        "treatments": [{"id": "dry", "label": "Dry", "waters": "remove", "selected_waters": []}], "engines": ["autodock-gpu"]})
    assert r.status_code == 201, r.text
    from ligandry.api import runstate
    run_ids = [rid for cell in r.json()["cells"] for rid in cell["run_ids"]]
    assert run_ids and all(runstate.store().get_run(rid)["config"]["histidines"] == {"A:11": "HIE"} for rid in run_ids)   # the runs prepare with the chosen form


# ---- F027: what a variant is keyed on -------------------------------------------------------------------------------
@pytest.fixture
def recorders(monkeypatch, home):
    """`protonate_pdb` and `prepare_receptor` of the targets module, replaced by functions that write the pH they were
    given into their output, and that can be told to fail."""
    standin_prefix(home)
    calls = {"protonate": [], "prepare": [], "fail": False}

    def fake_protonate(pdb, outdir, prefix, ph=7.4, keep_waters=False, log=None, metal_warnings=None, **kw):
        calls["protonate"].append({"pdb": Path(pdb), "ph": ph})
        out = Path(outdir) / f"{Path(pdb).stem}_h.pdb"
        out.write_text(Path(pdb).read_text().replace("END\n", "") + f"REMARK  protonated at pH {ph}\nEND\n")
        return out

    def fake_prepare(receptor, outdir, prefix, ph=7.4, keep_waters=False, log=None, metal_warnings=None, **kw):
        calls["prepare"].append({"receptor": Path(receptor), "ph": ph})
        if calls["fail"]:
            raise PrepError("mk_prepare_receptor failed (1): stand-in refusal")
        out = Path(outdir) / (Path(receptor).stem + ".pdbqt")
        lines = [l for l in Path(receptor).read_text().splitlines() if l.startswith(("ATOM", "HETATM"))]
        out.write_text(f"REMARK  prepared at pH {ph}\n" + "\n".join(l[:66].ljust(66) + "    0.000 C" for l in lines) + "\n")
        return out

    monkeypatch.setattr(targets, "protonate_pdb", fake_protonate)
    monkeypatch.setattr(targets, "prepare_receptor", fake_prepare)
    return calls


def test_a_changed_ph_makes_a_new_variant_with_the_new_ph(client, recorders):
    tid = upload_text(client, fragment_plus_his(11), "his.pdb").json()["id"]
    first = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"}).json()
    assert first["has_pdbqt"] and first["cached"] is False
    assert "pH 7.4" in _variant_pdbqt(tid, first["variant_id"]).read_text()
    assert client.patch(f"/api/receptors/{tid}", json={"ph": 5.0}).status_code == 200
    second = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"}).json()
    assert second["variant_id"] != first["variant_id"] and second["cached"] is False and second["has_pdbqt"] is True
    assert "pH 5" in _variant_pdbqt(tid, second["variant_id"]).read_text()
    assert [c["ph"] for c in recorders["prepare"]] == [7.4, 5.0]
    again = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"}).json()      # same choices: the cache works
    assert again["variant_id"] == second["variant_id"] and again["cached"] is True and len(recorders["prepare"]) == 2


def test_a_changed_histidine_form_makes_a_new_variant(client, recorders):
    tid = upload_text(client, fragment_plus_his(11), "his.pdb").json()["id"]
    first = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"}).json()
    assert client.patch(f"/api/receptors/{tid}", json={"histidines": {"A:11": "HIE"}}).status_code == 200
    second = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"}).json()
    assert second["variant_id"] != first["variant_id"]
    assert _atoms(_variant_pdbqt(tid, second["variant_id"]).read_text(), "HE2", "A", 11)


def test_a_variant_is_refused_while_a_decision_is_open_and_still_made_without_the_pdbqt(client, recorders):
    tid = upload_text(client, COFACTOR.read_text(), "cof.pdb").json()["id"]
    r = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"})
    assert r.status_code == 409 and r.json()["code"] == "DECISIONS_OPEN", r.text
    assert "hetero_group:FAD" in r.json()["current"]["decisions"]
    assert not (targets.root() / tid / "variants").exists()
    cleaned_only = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove", "prepare_pdbqt": False})
    assert cleaned_only.status_code == 200 and cleaned_only.json()["has_pdbqt"] is False        # rescoring needs only the cleaned file


def test_a_failed_preparation_of_a_variant_is_an_error_and_is_retried(client, recorders):
    tid = upload_text(client, fragment_plus_his(11), "his.pdb").json()["id"]
    recorders["fail"] = True
    r = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"})
    assert r.status_code >= 400 and r.json()["code"] == "E_PREPARE_FAILED", r.text
    assert "stand-in refusal" in (r.json().get("cause") or r.json().get("raw") or "")
    recorders["fail"] = False
    ok = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"})
    assert ok.status_code == 200 and ok.json()["has_pdbqt"] is True                 # the failure was not cached as a result


def test_preparing_a_variant_without_the_tool_environment_says_so(client):
    tid = upload_text(client, fragment_plus_his(11), "his.pdb").json()["id"]                  # no stand-in prefix: nothing installed
    r = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"})
    assert r.status_code == 503 and r.json()["code"] == "E_WORKER_UNAVAILABLE"
    assert [f["component"] for f in r.json()["fixes"]] == ["rdkit-meeko"]


def test_the_cached_cleaned_file_of_a_variant_is_not_edited_by_a_histidine_override(client, home):
    """A structure that already has hydrogens is not protonated, so the override used to be written into the cached cleaned.pdb."""
    standin_prefix(home)
    lines = []
    for l in fragment_plus_his(11).splitlines():
        lines.append(l)
        if l.startswith("ATOM"):                                       # one hydrogen per heavy atom, as the stand-in PDB2PQR does
            lines.append("ATOM      0  H   " + l[17:54] + "  1.00  0.00           H")
    tid = upload_text(client, "\n".join(lines) + "\n", "hyd.pdb").json()["id"]
    assert client.get(f"/api/receptors/{tid}").json()["analysis"]["hydrogens"]["present"] is True
    assert client.patch(f"/api/receptors/{tid}", json={"histidines": {"A:11": "HID"}}).status_code == 200
    out = client.post(f"/api/receptors/{tid}/variants", json={"waters": "remove"})
    assert out.status_code == 200, out.text
    vdir = targets.root() / tid / "variants" / out.json()["variant_id"]
    cleaned = (vdir / "cleaned.pdb").read_text()
    assert not _atoms(cleaned, "HD1", "A", 11), "the cached cleaned.pdb keeps the file's own atoms"
    assert _atoms(_variant_pdbqt(tid, out.json()["variant_id"]).read_text(), "HD1", "A", 11)


# ---- F319: an override that puts a hydrogen on the nitrogen a metal binds -------------------------------------------
def _zn_site(tmp_path: Path) -> Path:
    path = tmp_path / "his_zn.pdb"
    path.write_text(his_pdb("M", (222,), with_zinc=True))
    return path


def _h_zn_distance(pdb: Path, hname: str) -> float:
    lines = [l for l in pdb.read_text().splitlines() if l.startswith(("ATOM", "HETATM"))]
    h = next(l for l in lines if l[12:16].strip() == hname)
    zn = next(l for l in lines if l[17:20].strip() == "ZN")
    return math.dist([float(h[30 + 8 * i:38 + 8 * i]) for i in range(3)], [float(zn[30 + 8 * i:38 + 8 * i]) for i in range(3)])


def test_an_override_that_protonates_the_zinc_ligand_is_reported(tmp_path):
    site = _zn_site(tmp_path)
    work = tmp_path / "work.pdb"
    work.write_text(site.read_text())
    unmatched = []
    applied = prep_receptor.apply_histidine_states(work, {"M:222": "HIE"}, unmatched=unmatched)
    assert applied == {"M:222": "HIE"} and unmatched == []
    assert _h_zn_distance(work, "HE2") < 1.2                                         # the reported hazard: H about 1 A from the zinc
    warnings = prep_receptor.metal_override_warnings(site, applied, work)
    assert [(w["code"], w["his_id"], w["state"]) for w in warnings] == [("T-HIS-METAL-OVERRIDE", "M:222", "HIE")]
    assert "ZN" in warnings[0]["text"] and "NE2" in warnings[0]["text"] and "HE2" in warnings[0]["text"]
    assert warnings[0]["text"].count(" Å") >= 1


def test_the_form_that_keeps_the_zinc_ligand_free_is_not_a_conflict(tmp_path):
    site = _zn_site(tmp_path)
    work = tmp_path / "work.pdb"
    work.write_text(site.read_text())
    applied = prep_receptor.apply_histidine_states(work, {"M:222": "HID"})
    assert prep_receptor.metal_override_warnings(site, applied, work) == []
    other = tmp_path / "other.pdb"
    other.write_text(his_pdb("M", (222,)))                                           # no metal in this structure
    assert prep_receptor.metal_override_warnings(other, {"M:222": "HIE"}) == []


def test_a_doubly_protonated_override_next_to_a_metal_is_reported_too(tmp_path):
    site = _zn_site(tmp_path)
    work = tmp_path / "work.pdb"
    work.write_text(site.read_text())
    applied = prep_receptor.apply_histidine_states(work, {"M:222": "HIP"})
    assert [w["code"] for w in prep_receptor.metal_override_warnings(site, applied, work)] == ["T-HIS-METAL-OVERRIDE"]


def test_the_target_record_carries_the_metal_override_warning(client, home):
    standin_prefix(home)
    doc = upload_text(client, his_pdb("M", (222,), with_zinc=True, others=[(223, "ALA"), (224, "ALA")]), "znsite.pdb").json()
    tid = doc["id"]
    r = client.patch(f"/api/receptors/{tid}", json={"hetero": {"ZN": "keep"}, "histidines": {"M:222": "HIE"}})
    assert r.status_code == 200, r.text
    prepared = client.post(f"/api/receptors/{tid}/prepare?wait=1")
    assert prepared.status_code == 200, prepared.text
    body = prepared.json()
    assert body["prepared"]["histidines_applied"] == {"M:222": "HIE"}
    codes = [n["code"] for n in body["notices"]]
    assert "T-HIS-METAL-OVERRIDE" in codes and "T-HIS-METAL-CLASH" not in codes        # the guard's stale warning is replaced
    note = next(n for n in body["notices"] if n["code"] == "T-HIS-METAL-OVERRIDE")
    assert note["severity"] == "heads_up" and "M:222" in note["title"] and "ZN" in note["title"]
    assert any("M:222" in a and "HIE" in a for a in body["prepared"]["actions"]), body["prepared"]["actions"]


def test_the_histidine_override_notice_is_shown_whether_or_not_the_file_has_hydrogens(client):
    """The override is applied either way, so the notice that says so must not depend on the hydrogens of the file."""
    from test_receptors import TR, upload
    doc = upload(client, TR).json()
    assert doc["analysis"]["hydrogens"]["present"] is True
    patched = client.patch(f"/api/receptors/{doc['id']}", json={"histidines": {"A:461": "HIE"}}).json()
    note = next((n for n in patched["notices"] if n["code"] == "T-HIS-OVERRIDE"), None)
    assert note is not None and "1 histidine form" in note["title"]
