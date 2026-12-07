"""The retype answers of the NA-TZ notice can be taken out again, and a stale one is cleared by the notice that names it (cluster B4 of the
December 2026 review; F159). The data are those of tests/test_plan_natz.py."""

import copy

from natz_data import MORPHOLINE_N, RETYPE_BOTH, SULFONAMIDE_N, stage_ligand, stage_maps
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan
from ligandry.plan.store import merge_patch
from test_plan import FakePdbqt, draft_doc, home  # noqa: F401  (home is a fixture)
from test_plan_metals import FakeAutoDock
from test_plan_natz import codes, notice, plan_for


def after(fix, molecules):
    """The `molecules` of the draft after the browser applied the `apply` fix `fix`: the JSON Patch on the draft, then the whole top-level part it
    touched as a merge patch (apps/web/src/shared/plan/patch.ts: jsonPatchAsChange), which is what the server merges into the stored draft."""
    patched = {"molecules": copy.deepcopy(molecules)}
    for op in fix.patch:
        parts = [part.replace("~1", "/").replace("~0", "~") for part in op["path"].lstrip("/").split("/")]
        assert parts[0] == "molecules", op
        parent = patched
        for part in parts[:-1]:
            parent = parent[part]
        if op["op"] == "remove":
            del parent[parts[-1]]
        else:
            assert op["op"] in ("add", "replace"), op
            assert op["op"] == "add" or parts[-1] in parent, op                                  # a replace names something that is there
            parent[parts[-1]] = copy.deepcopy(op["value"])
    return merge_patch({"molecules": molecules}, {"molecules": patched["molecules"]})["molecules"]


STALE = {"sc74020_init": [MORPHOLINE_N, 7]}                                                       # atom 7 is the amide N, typed N: it does not match


# ---- the fix of the per-molecule retype is built from the atoms that match ----------------------------------------------------------
def test_the_retype_fix_of_a_molecule_does_not_send_the_stale_atoms_again(home, tmp_path):
    plan, _, _ = plan_for(home, tmp_path, molecules={"retype": STALE})
    assert "E_NA_RETYPE_STALE" in [b.code for b in plan.blockers]
    _, one = notice(plan, "ADG-NA-TZ").fixes
    assert one.id == "retype_na:sc74020_init" and one.patch == [{"op": "add", "path": "/molecules/retype", "value": {"sc74020_init": RETYPE_BOTH}}]
    elsewhere = {"sc74020_init": [MORPHOLINE_N, 7], "someone_else": [3, 4]}                          # an answer for a molecule that is not prepared here is kept
    plan, _, _ = plan_for(home, tmp_path / "e", molecules={"retype": elsewhere})
    _, one = notice(plan, "ADG-NA-TZ").fixes
    assert one.patch[0]["value"] == {"sc74020_init": RETYPE_BOTH, "someone_else": [3, 4]}


# ---- a stale answer is cleared by the blocker that names it ----------------------------------------------------------------------------
def test_a_stale_answer_has_a_fix_that_clears_it_and_the_plan_can_start(home, tmp_path):
    plan, private, document = plan_for(home, tmp_path, molecules={"retype": STALE})
    blocker = notice(plan, "E_NA_RETYPE_STALE")
    assert not plan.can_start and [f.id for f in blocker.fixes] == ["retype_stale:sc74020_init"]
    [fix] = blocker.fixes
    assert fix.kind == "apply" and fix.label == "Take the atoms that no longer match out of sc74020_init"
    assert fix.patch == [{"op": "replace", "path": "/molecules/retype/sc74020_init", "value": [MORPHOLINE_N]}]       # what matches stays
    cleared, private, _ = plan_for(home, tmp_path / "c", molecules={"retype": after(fix, document["molecules"])["retype"]})
    assert cleared.can_start and "E_NA_RETYPE_STALE" not in codes(cleared) and private["retype"] == {"sc74020_init": [MORPHOLINE_N]}
    only_stale, _, document = plan_for(home, tmp_path / "o", molecules={"retype": {"sc74020_init": [7]}})
    [fix] = notice(only_stale, "E_NA_RETYPE_STALE").fixes
    assert fix.patch == [{"op": "replace", "path": "/molecules/retype/sc74020_init", "value": []}]                    # nothing matches: the answer goes
    cleared, private, _ = plan_for(home, tmp_path / "p", molecules={"retype": after(fix, document["molecules"])["retype"]})
    assert cleared.can_start and private["retype"] == {} and "ADG-NA-TZ" in codes(cleared)                           # and the notice offers the choice again
    assert not cleared.na_tz.retype.atoms


def test_the_clearing_fix_escapes_a_molecule_name_in_its_path(home, tmp_path):
    weird = stage_ligand(tmp_path / "in", name="a_b")
    plan, _, document = plan_for(home, tmp_path, ligands=[{"name": "a/b~c", "path": str(weird)}], molecules={"retype": {"a/b~c": [7]}})
    [fix] = notice(plan, "E_NA_RETYPE_STALE").fixes
    assert fix.patch == [{"op": "replace", "path": "/molecules/retype/a~1b~0c", "value": []}]
    assert "a/b~c" in after(fix, document["molecules"])["retype"] and not after(fix, document["molecules"])["retype"]["a/b~c"]


def test_the_stale_notice_offers_a_fix_for_the_first_few_molecules_only(home, tmp_path):
    from ligandry.plan import metals

    many = {f"m{i}": [7] for i in range(metals.MAX_FIXES + 3)}
    ligands = [{"name": name, "path": str(stage_ligand(tmp_path / "in", name=name))} for name in many]
    plan, _, _ = plan_for(home, tmp_path, ligands=ligands, molecules={"retype": many})
    blocker = notice(plan, "E_NA_RETYPE_STALE")
    assert blocker.count == len(many) and len(blocker.fixes) == metals.MAX_FIXES


# ---- the retype can be taken out, to compare --------------------------------------------------------------------------------------------
def test_a_retype_can_be_taken_out_from_the_notice_that_reports_it(home, tmp_path):
    plan, _, document = plan_for(home, tmp_path, molecules={"retype": {"sc74020_init": RETYPE_BOTH}, "retype_rule": "recommended"})
    retyped = notice(plan, "ADG-NA-TZ-RETYPED")
    [fix] = retyped.fixes
    assert (fix.id, fix.kind, fix.label) == ("retype_clear", "apply", "Take the retype out")
    assert fix.patch == [{"op": "replace", "path": "/molecules/retype/sc74020_init", "value": []},
                         {"op": "replace", "path": "/molecules/retype_rule", "value": None}]
    molecules = after(fix, document["molecules"])
    back, private, _ = plan_for(home, tmp_path / "b", molecules={"retype": molecules["retype"], "retype_rule": molecules.get("retype_rule")})
    assert private["retype"] == {} and "ADG-NA-TZ-RETYPED" not in codes(back) and "ADG-NA-TZ" in codes(back) and back.can_start
    assert "retyped" not in back.methods and "NA to N" not in back.methods
    by_atom, _, document = plan_for(home, tmp_path / "a", molecules={"retype": {"sc74020_init": [MORPHOLINE_N]}})                 # an answer without the rule
    [fix] = notice(by_atom, "ADG-NA-TZ-RETYPED").fixes
    assert fix.patch == [{"op": "replace", "path": "/molecules/retype/sc74020_init", "value": []}]
    unanswered, _, _ = plan_for(home, tmp_path / "x")                                                                          # nothing to take out: no such notice or fix
    assert "ADG-NA-TZ-RETYPED" not in codes(unanswered) and not any(f.id == "retype_clear" for n in unanswered.notices for f in n.fixes)


def test_the_answer_that_needs_an_n_map_can_be_taken_out_beside_the_link_to_the_engines(home, tmp_path):
    types = ("A", "C", "HD", "NA", "OA", "S", "SA")
    plan, _, document = plan_for(home, tmp_path, types=types, molecules={"retype_rule": "recommended", "retype": {"sc74020_init": RETYPE_BOTH}})
    blocker = notice(plan, "E_NA_RETYPE_NO_MAP")
    assert not plan.can_start and [f.id for f in blocker.fixes] == ["retype_clear", "maps"]
    clear, maps = blocker.fixes
    assert clear.kind == "apply" and clear.label == "Take the retype out"
    assert maps.kind == "navigate" and maps.to == "/screens/new/engines"                              # a route, not a step name the router cannot resolve
    molecules = after(clear, document["molecules"])
    cleared, private, _ = plan_for(home, tmp_path / "c", types=types, molecules={"retype": molecules["retype"], "retype_rule": molecules.get("retype_rule")})
    assert cleared.can_start and "E_NA_RETYPE_NO_MAP" not in codes(cleared) and private["retype"] == {}
