"""The Methods paragraph says what a reader needs to rerun the screen (cluster B4 of the December 2026 review; F071)."""

import sys
from pathlib import Path

from ligandry.engines import EngineStatus
from ligandry.engines.autodock_gpu import AutoDockGPU
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan, engine_label
from ligandry.plan.sentence import methods
from test_plan import draft_doc, home, supplied  # noqa: F401  (home is a fixture)


class InstalledAdg(AutoDockGPU):
    """The real AutoDock-GPU adapter (its schema, its defaults, its annotations) reporting an installed build."""

    def detect(self, prefix):
        return EngineStatus(True, version="v1.6", executable=Path(sys.executable))


def plan_with(home, tmp_path, engine=None, params=None, receptor=None, target=None, engines=("autodock-gpu",)):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 5}), engines, decisions={"supplied_pdbqt": {"option": "dock_as_is"}},
                    pocket={"center": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0]})
    if params:
        doc["engines"][0]["params"] = params
    if target:
        doc["target"].update(target)
    registry = {"autodock-gpu": engine or InstalledAdg()}
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines=registry, resolve_receptor=(lambda t: receptor) if receptor else
                      PlanContext.__dataclass_fields__["resolve_receptor"].default)
    return compute_plan(Draft(**doc), ctx)[0]


# ---- the engine, its version and every setting that sets the search ---------------------------------------------------------------------
def test_the_paragraph_names_the_engine_version_and_every_setting_of_the_search(home, tmp_path):
    """It read 'Docking used AutoDock-GPU (Balanced: nrun 20, seed N)': the version of the engine, and the heuristic budget, the AutoStop
    tolerance and the local search that its defaults set, were nowhere in it."""
    text = plan_with(home, tmp_path).methods
    [line] = [s for s in text.split(". ") if s.startswith("Docking used")]
    assert line.startswith("Docking used AutoDock-GPU v1.6 (Balanced: ")
    for setting in ("asfreq 5", "autostop on", "heuristics on", "heurmax 12000000", "lsit 300", "lsmet ad", "nrun 20", "psize 150", "stopstd 0.15"):
        assert setting in line, setting
    assert "seed " in line and "maps_fld" not in line and "gbest" not in line and "xmloutput" not in line     # the search, not the housekeeping of the output
    chosen = plan_with(home, tmp_path / "c", params={"stopstd": 0.05, "heuristics": False, "nev": 2_500_000}).methods
    assert "stopstd 0.05" in chosen and "stopstd 0.15" not in chosen and "heuristics off" in chosen and "nev 2500000" in chosen


def test_an_engine_whose_version_is_not_known_is_named_without_one(home, tmp_path):
    class Unversioned(InstalledAdg):
        def detect(self, prefix):
            return EngineStatus(True, executable=Path(sys.executable))

    assert "Docking used AutoDock-GPU (Balanced: " in plan_with(home, tmp_path, engine=Unversioned()).methods


def test_the_label_does_not_say_the_name_twice():
    class Named:
        id, name = "gnina", "GNINA"

    assert engine_label(Named, "gnina v1.3.3") == "GNINA v1.3.3" and engine_label(Named, "v1.3.3") == "GNINA v1.3.3"
    assert engine_label(Named, "GNINA 1.3.3") == "GNINA 1.3.3" and engine_label(Named, None) == "GNINA" and engine_label(Named, "unknown") == "GNINA"


# ---- the waters that were kept --------------------------------------------------------------------------------------------------
def test_selected_waters_are_named_in_the_paragraph(home, tmp_path):
    ids = ["A:HOH:301", "A:HOH:305"]
    here = tmp_path / "rec.pdb"
    here.write_text("ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\n")
    path_based = ReceptorInfo(here, "rec.pdb", "0" * 64, waters=12)
    plan = plan_with(home, tmp_path, receptor=path_based, target={"waters": "selected", "selected_waters": ids})
    assert "Kept as part of the receptor: selected waters (A:HOH:301, A:HOH:305)." in plan.methods
    stored = ReceptorInfo(here, "rec.pdb", "0" * 64, id="r1", waters=12, water_choice="selected", selected_waters=ids)
    assert "Kept as part of the receptor: selected waters (A:HOH:301, A:HOH:305)." in plan_with(home, tmp_path / "s", receptor=stored).methods
    assert "selected waters are kept as part of the protein" in plan.sentence_plain                  # the one-line Sentence stays short
    all_kept = plan_with(home, tmp_path / "k", receptor=ReceptorInfo(here, "rec.pdb", "0" * 64, id="r2", waters=12, water_choice="keep"))
    assert "Kept as part of the receptor: waters." in all_kept.methods                                 # unchanged


def test_the_methods_function_names_the_selected_waters_only_when_it_is_told_which():
    base = {"n": 1, "receptor": "rec.pdb", "protein": "The protein is held rigid.", "kept": ["ZN", "selected waters"]}
    assert "Kept as part of the receptor: ZN and selected waters." in methods(base)
    assert "Kept as part of the receptor: ZN and selected waters (A:HOH:301)." in methods({**base, "selected_waters": ["A:HOH:301"]})
