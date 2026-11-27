"""A kept zinc that an engine would score as a plain ion is a Decision, never silent (ligandry/plan/metals.py).

AutoDock-GPU scores a zinc kept in the receptor as a charged sphere unless the receptor has AutoDock4Zn TZ atoms and the matching maps.
Ligandry's own preparation makes neither, so before this check a screen of a zinc enzyme went through with no word about it.
"""

import sys
from pathlib import Path

from ligandry.engines import Engine, EngineStatus, Result
from ligandry.engines.base import Box
from ligandry.plan import decisions as D
from ligandry.plan.metals import COORDINATION_REACH, within_reach, zinc_exposure
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan
from ligandry.plan.policies import FORBIDDEN_CLASSES
from test_plan import FakePdbqt, draft_doc, home, supplied  # noqa: F401  (home is a fixture)

BOX = Box((0.0, 0.0, 0.0), (20.0, 20.0, 20.0))


def atom(record, serial, name, resname, x, y, z, charge, atype):
    return f"{record:<6}{serial:5d} {name:<4} {resname:>3} A{serial:4d}    {x:8.3f}{y:8.3f}{z:8.3f}{1.0:6.2f}{0.0:6.2f}    {charge:+6.3f} {atype:<2}"


def receptor_pdbqt(path: Path, zinc=(), tz=()) -> Path:
    lines = [atom("ATOM", 1, "CA", "ALA", 20.0, 20.0, 20.0, 0.1, "C")]
    lines += [atom("HETATM", 10 + i, "ZN", "ZN", *p, 2.0, "Zn") for i, p in enumerate(zinc)]
    lines += [atom("HETATM", 50 + i, "TZ", "ZN", *p, -0.2, "TZ") for i, p in enumerate(tz)]
    path.write_text("\n".join(lines) + "\n")
    return path


def zn_ion(*centroids):
    return {"resname": "ZN", "chain": "A", "count": len(centroids), "element": "ZN", "centroid": list(centroids[0]),
            "instances": [{"id": f"ZN:A:{300 + i}", "resseq": 300 + i, "centroid": list(c)} for i, c in enumerate(centroids)]}


# ---- what a ligand can reach ----------------------------------------------------------------------------------------
def test_a_metal_is_in_reach_inside_the_box_or_within_the_coordination_shell_outside_it():
    assert COORDINATION_REACH == 3.0
    assert within_reach((0, 0, 0), BOX) and within_reach((10, 10, 10), BOX)
    assert within_reach((13.0, 0, 0), BOX) and not within_reach((13.1, 0, 0), BOX)
    assert not within_reach((0, -13.5, 0), BOX) and within_reach((0, 0, -12.9), BOX)
    assert not within_reach((5, 5, 40), BOX)


def test_zinc_from_the_analysis_counts_only_what_is_kept_and_near():
    ions = [zn_ion((1.0, 2.0, 3.0), (60.0, 0.0, 0.0)), {"resname": "CA", "element": "CA", "centroid": [0, 0, 0], "instances": []}]
    found = zinc_exposure(BOX, None, ions, {})
    assert found.positions == ((1.0, 2.0, 3.0),) and found.source == "analysis" and not found.has_tz
    assert zinc_exposure(BOX, None, ions, {"ZN": "keep"}) is not None
    assert zinc_exposure(BOX, None, ions, {"ZN": "remove"}) is None                    # the person removed it
    assert zinc_exposure(BOX, None, [zn_ion((60.0, 0.0, 0.0))], {}) is None             # too far to be coordinated
    assert zinc_exposure(BOX, None, [{"resname": "MG", "element": "MG", "centroid": [0, 0, 0], "instances": []}], {}) is None


def test_the_prepared_receptor_is_what_counts_when_there_is_one(tmp_path):
    plain = receptor_pdbqt(tmp_path / "plain.pdbqt", zinc=[(2.0, 0.0, 0.0)])
    found = zinc_exposure(BOX, plain, [], {"ZN": "remove"})                           # the file wins over the analysis and the choice
    assert found.positions == ((2.0, 0.0, 0.0),) and found.source == "prepared_pdbqt" and not found.has_tz
    modelled = receptor_pdbqt(tmp_path / "modelled.pdbqt", zinc=[(2.0, 0.0, 0.0)], tz=[(2.0, 1.0, 0.0), (2.0, -1.0, 0.0)])
    assert zinc_exposure(BOX, modelled, [], {}).has_tz
    far = receptor_pdbqt(tmp_path / "far.pdbqt", zinc=[(50.0, 0.0, 0.0)])
    assert zinc_exposure(BOX, far, [zn_ion((1.0, 1.0, 1.0))], {}) is None               # a zinc far from the box, whatever the analysis says
    assert zinc_exposure(BOX, tmp_path / "missing.pdbqt", [zn_ion((1.0, 1.0, 1.0))], {}).source == "analysis"


# ---- the Decision ---------------------------------------------------------------------------------------------------
def test_the_decision_recommends_leaving_the_engine_out_and_says_what_docking_anyway_means():
    d = D.metal_model("adg", "AutoDock-GPU", 2, 1)
    assert d.id == "metal_model:adg" and d.kind == "metal_model" and d.required and d.step == "engines"
    assert d.question.startswith("A zinc ion lies in or within 3 Å of the box, and AutoDock-GPU would score it as a plain ion.")
    assert "AutoDock4Zn" in d.question and "TZ" in d.question and d.question.endswith("What should happen?")
    assert [o.id for o in d.options] == ["leave_engine_out", "dock_plain_ion"] and [o.recommended for o in d.options] == [True, False]
    assert d.options[0].patch == [{"op": "replace", "path": "/engines/2/use", "value": False}]
    assert d.options[1].patch == [{"op": "add", "path": "/decisions/metal_model:adg", "value": {"option": "dock_plain_ion"}}]
    assert not any(o.needs_ack for o in d.options)                                     # the rigid-body acknowledgement is not this
    assert D.metal_model("adg", "AutoDock-GPU", 0, 3).question.startswith("3 zinc ions lie in or within 3 Å of the box, and AutoDock-GPU would score them")
    assert "metal_model" in FORBIDDEN_CLASSES                                          # no saved Policy answers it


# ---- through the planner --------------------------------------------------------------------------------------------
class FakeAutoDock(Engine):
    """Stands in for AutoDock-GPU: reads PDBQT, needs maps and a box, and scores a metal as a plain ion."""
    id, name, component = "fakeadg", "Fake AutoDock", "fakeadg"
    capabilities = frozenset({"needs_pdbqt", "needs_grid_maps", "returns_pose"})
    ligand_formats = ("pdbqt",)
    metal_treatment = "plain_ion"

    def detect(self, prefix):
        return EngineStatus(True, version="fake 1.0", executable=Path(sys.executable))

    def schema(self):
        return {"type": "object", "properties": {"maps_fld": {"type": "string", "title": "Maps"}, "nrun": {"type": "integer", "default": 5, "title": "Runs"}}}

    def build_command(self, job, executable):
        return [str(executable), "-c", "print('SCORE -1')"]

    def parse(self, job, stdout):
        return Result(job.ligand.name, self.id, score=-1.0)


def plan_for(home, tmp_path, receptor, engines=("fakeadg",), **doc):
    files = supplied(tmp_path, {"a": 2})
    decisions = {"supplied_pdbqt": {"option": "dock_as_is"}, **(doc.pop("decisions", {}))}
    document = draft_doc(tmp_path, files, engines, decisions=decisions, pocket={"center": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0]}, **doc)
    registry = {"fakeadg": FakeAutoDock(), "fakepdbqt": FakePdbqt()}
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines=registry, resolve_receptor=lambda target: receptor)
    return compute_plan(Draft(**document), ctx)[0], document


def native(tmp_path, ions, **kw):
    return ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64, ions=ions, **kw)


def metal_decisions(plan):
    return [d for d in plan.decisions if d.kind == "metal_model"]


def test_a_kept_zinc_in_the_box_stops_the_start_until_the_person_decides(home, tmp_path):
    plan, _ = plan_for(home, tmp_path, native(tmp_path, [zn_ion((1.0, 2.0, 3.0))]))
    [d] = metal_decisions(plan)
    assert d.id == "metal_model:fakeadg" and d.answered_by is None and d.affects.engines == ["fakeadg"]
    assert not plan.can_start and plan.start_label.startswith("Start blocked: 1 decision")
    assert d.options[0].patch == [{"op": "replace", "path": "/engines/0/use", "value": False}]


def test_docking_anyway_is_recorded_stamped_and_named_in_the_methods_text(home, tmp_path):
    open_plan, document = plan_for(home, tmp_path, native(tmp_path, [zn_ion((1.0, 2.0, 3.0))]))
    plan, _ = plan_for(home, tmp_path, native(tmp_path, [zn_ion((1.0, 2.0, 3.0))]), decisions={"metal_model:fakeadg": {"option": "dock_plain_ion"}})
    [d] = metal_decisions(plan)
    assert d.answered_by.option == "dock_plain_ion" and plan.can_start and plan.plan_hash != open_plan.plan_hash
    [notice] = [n for n in plan.notices if n.code == "ADG-ZINC-PLAIN-ION"]
    assert notice.severity == "heads_up" and notice.persistent and "plain ion (your choice)" in notice.title and notice.subject.id == "fakeadg"
    assert "Fake AutoDock scored the zinc ion as a plain ion (no AutoDock4Zn pseudo-atoms or maps)." in plan.methods
    assert not any(n.code == "ADG-ZINC-PLAIN-ION" for n in open_plan.notices) and "plain ion" not in open_plan.methods


def test_the_decision_goes_away_with_the_engine_and_returns_with_it(home, tmp_path):
    receptor = native(tmp_path, [zn_ion((1.0, 2.0, 3.0))])
    both, _ = plan_for(home, tmp_path, receptor, engines=("fakepdbqt", "fakeadg"))
    [d] = metal_decisions(both)
    assert d.options[0].patch == [{"op": "replace", "path": "/engines/1/use", "value": False}]       # the index of the engine in the draft
    only_other, _ = plan_for(home, tmp_path, receptor, engines=("fakepdbqt",))
    assert metal_decisions(only_other) == [] and only_other.can_start


def test_no_decision_when_there_is_nothing_to_decide(home, tmp_path):
    far = plan_for(home, tmp_path, native(tmp_path, [zn_ion((40.0, 0.0, 0.0))]))[0]
    assert metal_decisions(far) == []                                                  # a zinc a ligand cannot reach
    removed = plan_for(home, tmp_path, native(tmp_path, [zn_ion((1.0, 2.0, 3.0))]), target={"path": str(tmp_path / "rec.pdb"), "hetero": {"ZN": "remove"}})[0]
    assert metal_decisions(removed) == []                                              # the person took the zinc out
    other_ion = plan_for(home, tmp_path, native(tmp_path, [{"resname": "MG", "element": "MG", "centroid": [0, 0, 0], "instances": []}]))[0]
    assert metal_decisions(other_ion) == []
    no_engine_of_the_kind = plan_for(home, tmp_path, native(tmp_path, [zn_ion((1.0, 2.0, 3.0))]), engines=("fakepdbqt",))[0]
    assert metal_decisions(no_engine_of_the_kind) == []


def test_a_supplied_prepared_receptor_is_read_for_its_zinc_and_its_tz_atoms(home, tmp_path):
    plain = receptor_pdbqt(tmp_path / "plain.pdbqt", zinc=[(2.0, 0.0, 0.0)])
    plan, _ = plan_for(home, tmp_path, ReceptorInfo(plain, "plain.pdbqt", "1" * 64, as_supplied=True, prepared_path=plain))
    assert len(metal_decisions(plan)) == 1 and not any(n.code == "E_ZINC_MAPS_REQUIRED" for n in plan.blockers)
    modelled = receptor_pdbqt(tmp_path / "modelled.pdbqt", zinc=[(2.0, 0.0, 0.0)], tz=[(2.0, 1.0, 0.0), (2.0, -1.0, 0.0)])
    plan, _ = plan_for(home, tmp_path, ReceptorInfo(modelled, "modelled.pdbqt", "2" * 64, as_supplied=True, prepared_path=modelled))
    assert metal_decisions(plan) == [] and [b.code for b in plan.blockers] == ["E_ZINC_MAPS_REQUIRED"] and not plan.can_start       # the existing path, unchanged


def test_supplied_maps_are_the_persons_own_zinc_model_so_nothing_is_asked(home, tmp_path):
    maps = tmp_path / "site.maps.fld"
    maps.write_text("# not a real field\n")
    plan, _ = plan_for(home, tmp_path, native(tmp_path, [zn_ion((1.0, 2.0, 3.0))]))
    assert len(metal_decisions(plan)) == 1
    document = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), ("fakeadg",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}},
                         pocket={"center": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0]})
    document["engines"][0]["params"] = {"maps_fld": str(maps)}
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakeadg": FakeAutoDock()},
                      resolve_receptor=lambda target: native(tmp_path, [zn_ion((1.0, 2.0, 3.0))]))
    with_maps = compute_plan(Draft(**document), ctx)[0]
    assert metal_decisions(with_maps) == []


def test_default_receptor_resolver_filters_ions_by_kept_chains(home, tmp_path, monkeypatch):
    from ligandry import targets
    from ligandry.plan.models import TargetDraft
    from ligandry.plan.plan import default_receptor_resolver
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(home))
    pdb_bytes = (
        "ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00 20.00           N\n"
        "ATOM      2  CA  ALA A   1       1.400   0.000   0.000  1.00 20.00           C\n"
        "ATOM      3  C   ALA A   1       2.000   1.200   0.000  1.00 20.00           C\n"
        "ATOM      4  N   ALA M   1      30.000   0.000   0.000  1.00 20.00           N\n"
        "ATOM      5  CA  ALA M   1      31.400   0.000   0.000  1.00 20.00           C\n"
        "ATOM      6  C   ALA M   1      32.000   1.200   0.000  1.00 20.00           C\n"
        "HETATM    7 ZN    ZN A 301       1.000   1.000   1.000  1.00 20.00          ZN\n"
        "HETATM    8 ZN    ZN M 301      31.000   1.000   1.000  1.00 20.00          ZN\n"
        "END\n"
    ).encode()
    doc = targets.create("zn_chains.pdb", pdb_bytes, {"kind": "upload"})
    targets.apply_choices(doc, {"chains": ["M"]})
    targets.save(doc)
    info = default_receptor_resolver(TargetDraft(receptor_id=doc["id"]))
    assert info is not None
    assert [i["chain"] for i in info.ions] == ["M"]
    assert zinc_exposure(BOX, None, info.ions, info.hetero_choices) is None
