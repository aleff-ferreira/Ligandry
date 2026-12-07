"""Two things about metals in the Plan that the December 2026 review left open (N059, N120).

N059: the per-molecule retype fix of the NA-TZ notice (`retype_na:<name>`) must leave the plan without the blocker that names a stale answer of that
molecule (`E_NA_RETYPE_STALE`): the fix is built from the atoms that still match, and the browser's merge patch replaces the molecule's list.

N120: a target whose preparation raised `T-HIS-METAL-FLIP`, `T-HIS-METAL-CLASH` or `T-HIS-METAL-OVERRIDE` (`prepared.metal_warnings`) says so in the Plan,
once each, in the catalogue's words, as heads-ups that block nothing. Data and stand-ins are those of tests/test_plan_natz.py and tests/test_fx_b4_natz.py.
"""

from natz_data import MORPHOLINE_N, RETYPE_BOTH, SULFONAMIDE_N
from ligandry import targets
from ligandry.plan.models import Draft, TargetDraft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan, default_receptor_resolver
from test_fx_b4_natz import STALE, after
from test_plan import FakePdbqt, client, draft_doc, home, supplied  # noqa: F401  (home and client are fixtures)
from test_plan_natz import codes, notice, plan_for


# ---- N059 ---------------------------------------------------------------------------------------------------------------------------------------
def test_applying_the_retype_fix_of_a_molecule_leaves_no_stale_blocker_for_it(home, tmp_path):
    for tag, answer in (("mixed", STALE), ("only_stale", {"sc74020_init": [7]}), ("two_stale", {"sc74020_init": [7, 9]}),
                        ("stale_and_valid_other", {"sc74020_init": [MORPHOLINE_N, 7]})):
        plan, _, document = plan_for(home, tmp_path / tag, molecules={"retype": answer})
        assert "E_NA_RETYPE_STALE" in codes(plan) and not plan.can_start, tag
        per_molecule = next(f for f in notice(plan, "ADG-NA-TZ").fixes if f.id == "retype_na:sc74020_init")
        applied = after(per_molecule, document["molecules"])
        again, private, _ = plan_for(home, tmp_path / f"{tag}_after", molecules={"retype": applied["retype"]})
        assert "E_NA_RETYPE_STALE" not in codes(again) and again.can_start, tag                         # the fix resolves the blocker it sits next to
        assert private["retype"] == {"sc74020_init": sorted(RETYPE_BOTH)} and SULFONAMIDE_N in private["retype"]["sc74020_init"], tag


def test_the_fix_of_one_molecule_does_not_hide_the_stale_answer_of_another(home, tmp_path):
    """The other molecule's answer is not this fix's to change: its own blocker stays, with its own fix."""
    from natz_data import stage_ligand
    other = stage_ligand(tmp_path / "in", name="other")
    ligands = [{"name": "sc74020_init", "path": str(stage_ligand(tmp_path / "in"))}, {"name": "other", "path": str(other)}]
    plan, _, document = plan_for(home, tmp_path, ligands=ligands, molecules={"retype": {"sc74020_init": [MORPHOLINE_N], "other": [7]}})
    fix = next(f for f in notice(plan, "ADG-NA-TZ").fixes if f.id == "retype_na:sc74020_init")
    again, _, _ = plan_for(home, tmp_path / "x", ligands=ligands, molecules={"retype": after(fix, document["molecules"])["retype"]})
    stale = notice(again, "E_NA_RETYPE_STALE")
    assert stale.ligands == ["other"] and [f.id for f in stale.fixes] == ["retype_stale:other"]


# ---- N120 ---------------------------------------------------------------------------------------------------------------------------------------
WARNINGS = [
    {"code": "T-HIS-METAL-FLIP", "his_id": "A:140", "metal": "ZN A:300", "state": "HID",
     "text": "kept metal-coordinating geometry for HIS A:140 near ZN A:300 (prevented ring flip; set HID)"},
    {"code": "T-HIS-METAL-CLASH", "his_id": "A:168", "metal": "ZN A:300", "state": "HIE",
     "text": "set HIS A:168 to HIE near ZN A:300 so ND1 stays unprotonated for coordination"},
    {"code": "T-HIS-METAL-OVERRIDE", "his_id": "A:183", "metal": "ZN A:300", "state": "HID", "enforced": "HIE",
     "text": "HIS A:183 is HID as you chose, but its ND1 binds ZN A:300. HD1 then sits 1.0 Å from it. HIE keeps that nitrogen free."},
]


def plan_of_receptor(home, tmp_path, receptor):
    document = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakepdbqt": FakePdbqt()}, resolve_receptor=lambda t: receptor)
    return compute_plan(Draft(**document), ctx)[0]


def metal_notices(plan):
    return [n for n in plan.notices if n.code.startswith("T-HIS-METAL")]


def test_the_warnings_of_the_preparation_reach_the_plan_once_each_in_the_catalogues_words(home, tmp_path):
    plan = plan_of_receptor(home, tmp_path, ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64, id="r1", metal_warnings=WARNINGS))
    found = {n.code: n for n in metal_notices(plan)}
    assert sorted(found) == ["T-HIS-METAL-CLASH", "T-HIS-METAL-FLIP", "T-HIS-METAL-OVERRIDE"] and len(metal_notices(plan)) == 3
    flip, clash, override = found["T-HIS-METAL-FLIP"], found["T-HIS-METAL-CLASH"], found["T-HIS-METAL-OVERRIDE"]
    assert flip.title == "Kept metal-coordinating geometry for HIS A:140 near ZN A:300" and flip.severity == "heads_up"
    assert flip.cause == "PDB2PQR's hydrogen-bond optimizer flipped the histidine ring away from the metal."
    assert flip.effect == "Original ring heavy-atom coordinates were restored and the non-coordinating tautomer (HID) was kept."
    assert clash.title == "Set HIS A:168 to HIE near ZN A:300" and clash.cause == "PROPKA placed a hydrogen on the metal-coordinating histidine nitrogen."
    assert override.title == "HIS A:183 is HID as you chose, but its nitrogen binds ZN A:300" and override.effect.endswith("HIE would keep the nitrogen free.")
    assert [n.id for n in metal_notices(plan)] == ["T-HIS-METAL-FLIP:A:140", "T-HIS-METAL-CLASH:A:168", "T-HIS-METAL-OVERRIDE:A:183"]
    assert all(n.subject.kind == "target" and n.subject.id == "r1" and n.group == n.code for n in metal_notices(plan))
    assert plan.can_start and not plan.blockers                                                       # a heads-up: it says what was done, it blocks nothing


def test_a_warning_the_catalogue_cannot_word_is_said_in_its_own_words(home, tmp_path):
    old = {"code": "T-HIS-METAL-OVERRIDE", "his_id": "A:9", "metal": "ZN A:1", "state": "HID", "text": "HIS A:9 is HID as you chose. HIE keeps the nitrogen free."}   # stored before `enforced`
    plan = plan_of_receptor(home, tmp_path, ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64, id="r1", metal_warnings=[old, {"code": "T-OTHER", "text": "x"}]))
    [only] = metal_notices(plan)
    assert only.title == old["text"] and only.cause is None and only.severity == "heads_up"           # an unknown code is not a metal warning of the Plan's


def test_a_protein_without_warnings_adds_nothing_and_a_recomputed_plan_does_not_repeat_them(home, tmp_path):
    clean = plan_of_receptor(home, tmp_path, ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64, id="r1"))
    assert metal_notices(clean) == []
    receptor = ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64, id="r1", metal_warnings=WARNINGS)
    first, second = plan_of_receptor(home, tmp_path, receptor), plan_of_receptor(home, tmp_path, receptor)
    assert [n.id for n in metal_notices(first)] == [n.id for n in metal_notices(second)] and len(metal_notices(second)) == 3


def test_a_stored_target_hands_its_preparation_warnings_to_the_plan(client):
    from fx_b2_data import FRAGMENT, upload_text
    created = upload_text(client, FRAGMENT.read_text(), "fragment.pdb")
    assert created.status_code == 201, created.text
    doc = targets.load(created.json()["id"])
    folder = targets.root() / doc["id"] / "prepared"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "receptor.pdbqt").write_text("REMARK x\n")
    doc["prepared"] = {"state": "done", "file": "receptor.pdbqt", "sha256": "ab" * 32, "hydrogens_added": True, "ph_used": 7.4, "metal_warnings": WARNINGS}
    targets.save(doc)
    info = default_receptor_resolver(TargetDraft(receptor_id=doc["id"]))
    assert [w["code"] for w in info.metal_warnings] == ["T-HIS-METAL-FLIP", "T-HIS-METAL-CLASH", "T-HIS-METAL-OVERRIDE"]
    doc["prepared"]["state"] = "stale"                                                                  # a preparation that is not the plan's protein says nothing about it
    targets.save(doc)
    assert default_receptor_resolver(TargetDraft(receptor_id=doc["id"])).metal_warnings == []
