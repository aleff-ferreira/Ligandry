"""Seeds: the draft's conformer and selection seeds reach the run as written (cluster B4 of the December 2026 review; F064, F065)."""

import random
import threading

import pytest

from ligandry.engines import Ligand
from ligandry.plan import planner
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, compute_plan, resolve_molecules
from ligandry.runner import Campaign
from test_plan import FakePdbqt, client, draft_doc, home, plan_of, supplied  # noqa: F401  (home and client are fixtures)


# ---- F065: 0 is a seed like any other -------------------------------------------------------------------------------------------
def test_a_conformer_seed_of_zero_is_the_seed_the_run_prepares_with(home, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), ("fakepdbqt",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    doc["molecules"].update(shape="rebuild_all", shape_seed=0)
    plan, _, private = compute_plan(Draft(**doc), PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakepdbqt": FakePdbqt()}))
    assert private["seed"] == 0 and plan.molecules.shape_seed == 0
    assert planner.run_config(plan.model_dump(), private, doc)["conformer_seed"] == 0                 # it was 42 here: not the seed that was audited


def test_the_conformer_seed_falls_back_only_when_nothing_is_set():
    plan_doc = {"plan_id": "p", "molecules": {"shape_seed": 31415}, "engines": []}
    assert planner.run_config(plan_doc, {"seed": 0})["conformer_seed"] == 0
    assert planner.run_config({**plan_doc, "molecules": {"shape_seed": 0}}, {})["conformer_seed"] == 0
    assert planner.run_config(plan_doc, {})["conformer_seed"] == 31415
    assert planner.run_config({"plan_id": "p", "engines": []}, {})["conformer_seed"] == 42
    assert planner.conformer_seed_of(None, None) == 42 and planner.conformer_seed_of(None, 0) == 0 and planner.conformer_seed_of(0, 5) == 0


def test_a_seed_of_zero_reaches_the_launch_of_a_screen(client, tmp_path, monkeypatch):
    from ligandry.api.runs import RunIn, _config_from_plan
    from ligandry.api.plan import plans

    captured, done = {}, threading.Event()

    def fake_run(self):
        captured["seed"] = self.conformer_seed
        done.set()

    monkeypatch.setattr(Campaign, "run", fake_run)
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 3}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    doc["molecules"].update(shape="rebuild_all", shape_seed=0)
    plan = plan_of(client, doc)
    config = _config_from_plan(plan, plans().private(plan["plan_id"]), [], RunIn(plan_id=plan["plan_id"]))
    assert config["conformer_seed"] == 0
    assert client.post("/api/runs", json={"plan_id": plan["plan_id"]}).status_code == 201
    assert done.wait(20) and captured["seed"] == 0


def test_a_random_selection_with_seed_zero_is_drawn_with_seed_zero(home, tmp_path):
    names = [f"m{i:02d}" for i in range(20)]
    doc = draft_doc(tmp_path, [{"name": n, "smiles": "CCO"} for n in names], ("fakepdbqt",))
    drawn = {seed: sorted(random.Random(seed).sample(sorted(names), 3)) for seed in (0, 7)}
    assert drawn[0] != drawn[7]                                                                        # the two seeds draw different molecules from these
    ligands_in = [Ligand(n, "CCO") for n in names]

    def chosen(seed):
        doc["molecules"]["selection"] = {"kind": "random", "n": 3, "seed": seed}
        ctx = PlanContext(prefix=home, data_dir=home, engines={"fakepdbqt": FakePdbqt()}, load_library=lambda _: (list(ligands_in), "sha", "set"))
        doc["molecules"]["library_id"] = "0123456789ab"
        doc["molecules"].pop("ligands", None)
        ligands, *_ = resolve_molecules(Draft(**doc), ctx)
        return [l.name for l in ligands]

    def expected(seed):
        return sorted(l.name for l in random.Random(seed).sample(ligands_in, 3))

    assert chosen(0) == expected(0) and chosen(0) != chosen(7)
    assert chosen(None) == expected(7)                                                                # no seed at all: the default


# ---- F064: a conformer seed that a client set is not overwritten by the default shape seed ---------------------------------------------
def test_the_conformer_and_the_shape_seed_are_one_setting_and_the_one_that_was_set_wins():
    from ligandry.plan.models import MoleculesDraft

    only_conformer = MoleculesDraft(conformer={"seed": 7})
    assert (only_conformer.conformer.seed, only_conformer.shape_seed, only_conformer.conformer.method) == (7, 7, "file_or_build")   # it said 42
    only_shape = MoleculesDraft(shape_seed=9)
    assert (only_shape.conformer.seed, only_shape.shape_seed) == (9, 9)
    rebuild = MoleculesDraft(conformer={"method": "rebuild", "seed": 7})
    assert (rebuild.shape, rebuild.shape_seed, rebuild.conformer.seed) == ("rebuild_all", 7, 7)
    both = MoleculesDraft(shape_seed=9, conformer={"seed": 7})                                          # a request that says two things: the shape seed, the contract's
    assert (both.shape_seed, both.conformer.seed) == (9, 9)
    assert MoleculesDraft().shape_seed == 42 and MoleculesDraft().conformer.seed == 42
    assert (MoleculesDraft(conformer={"seed": 0}).shape_seed, MoleculesDraft(shape="rebuild_all", conformer={"seed": 5}).conformer.seed) == (0, 5)   # whatever the method


def test_a_conformer_seed_written_by_a_patch_is_the_seed_of_the_plan(client, tmp_path):
    created = client.post("/api/drafts", json={"molecules": {"conformer": {"seed": 7}}})
    assert created.status_code == 201 and created.json()["molecules"]["conformer"]["seed"] == 7 and created.json()["molecules"]["shape_seed"] == 7
    draft = created.json()

    def patched(body):
        r = client.patch(f"/api/drafts/{draft['id']}", json=body, headers={"If-Match": draft["etag"]})
        assert r.status_code == 200, r.text
        return r.json()

    draft = patched({"molecules": {"conformer": {"seed": 11}}})                                        # the stored shape seed no longer stands in the way
    assert (draft["molecules"]["conformer"]["seed"], draft["molecules"]["shape_seed"]) == (11, 11)
    draft = patched({"molecules": {"shape_seed": 13}})                                                   # the contract's own field, as the web writes it
    assert (draft["molecules"]["conformer"]["seed"], draft["molecules"]["shape_seed"]) == (13, 13)
    draft = patched({"molecules": {"conformer": {"seed": 0}}})
    assert (draft["molecules"]["conformer"]["seed"], draft["molecules"]["shape_seed"]) == (0, 0)
    draft = patched({"name": "renamed"})                                                                  # an unrelated edit changes neither
    assert (draft["molecules"]["conformer"]["seed"], draft["molecules"]["shape_seed"]) == (0, 0)
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    draft = patched({**{k: doc[k] for k in ("target", "molecules", "engines", "decisions")}, "molecules": {**doc["molecules"], "conformer": {"seed": 21}}})
    plan = plan_of(client, {**doc, "molecules": draft["molecules"]})
    assert plan["molecules"]["shape_seed"] == 21 and "ETKDGv3 seed 21" in plan["flexibility"]["conformer"]
