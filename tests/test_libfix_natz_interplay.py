"""Interplay of the library fix (fix/library-atomtype-dedupe) with the NA-TZ guard (feat/na-tz-guard), real data of tests/data/natz.

A molecule set of the typings of I52 (the compound of the MMP study, Ligandry's own preparation, Data S10: NA at serials 25 and 38) must reach
the planning-time check whole. Before the library fix the set kept only its alphabetically first typing, the fully retyped one, so the check
saw no NA atom at all and the guard stayed silent on exactly the molecules it exists for.
"""

from natz_data import BOX, DATA, stage_maps
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan
from test_plan import FakePdbqt, draft_doc, home  # noqa: F401  (home is a fixture)
from test_plan_metals import FakeAutoDock


def typed(text: str, serials) -> str:
    """The file with the NA atoms of `serials` retyped to N, as the study's files were."""
    out = []
    for line in text.splitlines():
        if line.startswith("ATOM") and int(line[6:11]) in serials:
            assert line.rstrip().endswith("NA")
            line = line.rstrip()[:-2] + "N "
        out.append(line)
    return "\n".join(out) + "\n"


def plan_of_library(home, tmp_path, library_id, molecules=None):
    document = draft_doc(tmp_path, [], ("fakeadg",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}}, pocket=dict(BOX))
    document["molecules"] = {"library_id": library_id, **(molecules or {})}
    document["engines"][0]["params"] = {"maps_fld": str(stage_maps(tmp_path / "maps"))}
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakeadg": FakeAutoDock(), "fakepdbqt": FakePdbqt()},
                      resolve_receptor=lambda target: ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64))
    return compute_plan(Draft(**document), ctx)


def test_the_typings_of_a_set_reach_the_na_tz_check_whole(home, tmp_path):
    client = make_client(app)
    orig = (DATA / "i52_orig.pdbqt").read_text()
    files = {"I52_orig.pdbqt": orig, "I52_morphN.pdbqt": typed(orig, {38}), "I52_both.pdbqt": typed(orig, {25, 38}), "I52_copy_of_orig.pdbqt": orig}
    r = client.post("/api/libraries", files=[("files", (n, t.encode())) for n, t in files.items()])
    assert r.status_code == 201, r.text
    funnel = r.json()["funnel"]
    assert (funnel["valid"], funnel["unique"], funnel["duplicates"], funnel["selected"]) == (4, 3, 1, 3)       # the copy is a repeat, the typings are not
    plan, _, private = plan_of_library(home, tmp_path, r.json()["id"])
    assert plan.na_tz is not None and plan.na_tz.checked == 3 and plan.na_tz.with_na == 2 and private["retype"] == {}
    notice = next(n for n in plan.notices if n.code == "ADG-NA-TZ")
    assert sorted(notice.ligands) == ["I52_morphN", "I52_orig"]                                                 # `both` has no NA atom
    repeats = next(n for n in plan.notices if n.code == "X-LIG-DUPLICATES")
    assert repeats.ligands == ["I52_copy_of_orig"] and "I52_copy_of_orig repeats I52_orig: the same file content" in repeats.cause
    # the retype answer is keyed by the names of the set's molecules and reaches the plan untouched by the library's own rule
    answered, _, answered_private = plan_of_library(home, tmp_path, r.json()["id"], molecules={"retype_rule": "recommended"})
    assert answered_private["retype"] == {"I52_orig": [25, 38], "I52_morphN": [25]}
    assert not any(n.code == "ADG-NA-TZ" for n in answered.notices) and any(n.code == "ADG-NA-TZ-RETYPED" for n in answered.notices)
    assert any(n.code == "X-LIG-DUPLICATES" for n in answered.notices)
