"""What a screen runs in each band of free bonds is what the Plan shows for it (N043, N054, N042 of the December 2026 review; also N055).

AutoDock-GPU's presets give a different search to molecules with 8, 15, 24 or more free bonds (`plan.presets.ADG_BUCKETS`) and the Plan shows the values of
every band, but the run was given one set of parameters for the whole engine, the dominant band's, so the other bands' values were displayed and never
run. Now the run configuration carries the values of each band beside `params` and the batches of a band are launched with them; the Record says what each
band ran with. Fixtures and the stand-in engines are those of tests/test_plan.py and tests/test_runner.py.
"""

import json
import sys
from pathlib import Path

import pytest

from ligandry.api import runs as runs_api
from ligandry.engines import REGISTRY, BatchEngine, EngineStatus, Result, register
from ligandry.engines.autodock_gpu import AutoDockGPU, count_branches
from ligandry.engines.base import BatchSpec
from ligandry.paths import get_data
from ligandry.plan import limits as plan_limits, planner, presets
from ligandry.record import receipts_for
from ligandry.runner import Campaign, EngineRun
from test_plan import client, draft_doc, home, plan_of, supplied, wait_done  # noqa: F401  (home and client are fixtures)
from test_runner import make, pdbqt_ligands

BALANCED = {"0": {"nrun": 20}, "1": {"nrun": 50}, "2": {"nrun": 100, "heurmax": 50_000_000}, "3": {"nrun": 100, "heurmax": 50_000_000}}
MAX_ACCURACY_FIRST = {"nrun": 100, "stopstd": 0.05, "heuristics": False, "nev": 2_500_000}


def bands_of(preset, counts=(3, 12, 20, 30), params=None):
    _, buckets = presets.effective_params("autodock-gpu", preset, params or {}, 7, list(counts))
    return buckets


# ---- the Plan's bands become what a run gives each band ----------------------------------------------------------------------------------------
def test_the_values_the_plan_shows_per_band_are_the_values_the_run_configuration_carries():
    settings = presets.bucket_settings("autodock-gpu", "balanced", bands_of("balanced"))
    assert settings == {"bucket_bounds": [8, 15, 24], "bucket_params": BALANCED}
    again = presets.bucket_settings("autodock-gpu", "max_accuracy", bands_of("max_accuracy"))
    assert again["bucket_params"]["0"] == MAX_ACCURACY_FIRST and again["bucket_params"]["1"] == {"nrun": 200, "heurmax": 50_000_000}
    assert sorted(again["bucket_params"]["0"]) == ["heuristics", "nev", "nrun", "stopstd"]        # the values of one band are the settings the preset names for it


@pytest.mark.parametrize("engine_id, preset, counts", [("autodock-gpu", "fast_triage", (3, 12, 20, 30)), ("autodock-gpu", "custom", (3, 30)),
                                                      ("gnina", "balanced", (3, 30)), ("vina-gpu", "balanced", (3, 30))])
def test_an_engine_with_one_set_of_values_gets_no_bands(engine_id, preset, counts):
    _, buckets = presets.effective_params(engine_id, preset, {}, 7, list(counts))
    assert presets.bucket_settings(engine_id, preset, buckets) == {}


def test_a_value_the_person_set_is_in_every_band_and_a_name_no_preset_mentions_is_not_a_band_value():
    buckets = bands_of("balanced", params={"nrun": 7, "seed": 99, "device": 2, "maps_fld": "m.fld"})
    settings = presets.bucket_settings("autodock-gpu", "balanced", buckets)
    assert [band["nrun"] for band in settings["bucket_params"].values()] == [7, 7, 7, 7]
    assert all(set(band) <= {"nrun", "heurmax"} for band in settings["bucket_params"].values())        # the seed of a replicate is never overwritten by a band


def test_a_band_runs_its_own_values_and_does_not_inherit_those_of_another_band():
    base = {"nrun": 100, "heurmax": 50_000_000, "seed": 7, "device": 1, "maps_fld": "m.fld"}          # the dominant band's values and the engine's own
    maxed = presets.bucket_settings("autodock-gpu", "max_accuracy", bands_of("max_accuracy"))["bucket_params"]
    first = presets.bucket_overlay(base, maxed, 0)
    assert first == {"seed": 7, "device": 1, "maps_fld": "m.fld", **MAX_ACCURACY_FIRST}              # the heurmax of the 9 to 15 band stays out of the converged search
    assert presets.bucket_overlay(base, maxed, 1) == {"seed": 7, "device": 1, "maps_fld": "m.fld", "nrun": 200, "heurmax": 50_000_000}
    assert presets.bucket_overlay(base, {}, 0) == base and presets.bucket_overlay(base, {"0": {"nrun": 1}}, 5) == base       # no values for a band: unchanged
    assert presets.bucket_overlay(base, {"0": {"nrun": 1}}, 0) is not base


def test_the_adapter_leaves_out_the_evaluation_limit_of_a_budget_that_is_switched_off():
    """N055: `--heurmax` limits the automatic budget; with `--heuristics 0` it is inert, and the command line the Record keeps says it anyway."""
    engine = AutoDockGPU()

    def argv(**params):
        return engine.build_batch_command(BatchSpec(Path("rec.pdbqt"), [], Path("w"), None, params), Path("adg"))

    off = argv(nrun=100, heuristics=False, nev=2_500_000, heurmax=50_000_000)
    assert "--heuristics" in off and off[off.index("--heuristics") + 1] == "0" and "--heurmax" not in off and off[off.index("--nev") + 1] == "2500000"
    on = argv(nrun=100, heurmax=50_000_000)
    assert on[on.index("--heurmax") + 1] == "50000000" and on[on.index("--heuristics") + 1] == "1"
    assert "--heurmax" not in argv(nrun=100, heuristics=False)                                          # nothing was named: the default stays the engine's


# ---- the run: each band's batches run with its values ---------------------------------------------------------------------------------------------
class Banded(BatchEngine):
    """A batch engine that reads PDBQT files and keeps the parameters and the command of every batch it is given."""
    id, name, component = "banded", "Banded engine", "banded"
    capabilities = frozenset()
    ligand_formats = ("pdbqt",)
    batches = []

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        raise NotImplementedError

    def parse(self, job, stdout):
        raise NotImplementedError

    def prepare_batch(self, batch):
        batch.workdir.mkdir(parents=True, exist_ok=True)
        Banded.batches.append(([l.name for l in batch.ligands], {k: v for k, v in batch.params.items() if k != "header"}))

    def build_batch_command(self, batch, executable):
        return [str(executable), "-c", "print('ok')", "--nrun", str(batch.params.get("nrun")), "--heuristics", str(batch.params.get("heuristics", True))]

    def parse_batch(self, batch, stdout):
        return [Result(l.name, self.id, score=-1.0) for l in batch.ligands]


@pytest.fixture
def banded():
    register(Banded())
    Banded.batches = []
    yield
    REGISTRY.pop("banded", None)


def banded_run(**kw):
    return EngineRun("banded", {"nrun": 100, "heurmax": 50_000_000, "device": 1}, batch_size=10, **kw)


def test_every_batch_runs_with_the_values_of_its_band(tmp_path, banded):
    bands = {int(k): v for k, v in presets.bucket_settings("autodock-gpu", "max_accuracy", bands_of("max_accuracy"))["bucket_params"].items()}
    store, rid, c, _ = make(tmp_path, pdbqt_ligands(tmp_path, {"a": 3, "b": 12, "c": 20, "d": 30}), [banded_run(bucket_params=bands)])
    assert c.run() == "done"
    ran = {tuple(names): params for names, params in Banded.batches}
    assert [names for names, _ in Banded.batches] == [["a"], ["b"], ["c"], ["d"]]                      # one batch per band, the lightest first
    assert ran[("a",)] == {"device": 1, **MAX_ACCURACY_FIRST}                                           # no heurmax: it belongs to the other bands, and the budget is off here
    assert ran[("b",)] == {"device": 1, "nrun": 200, "heurmax": 50_000_000}
    assert ran[("c",)]["nrun"] == ran[("d",)]["nrun"] == 300 and ran[("d",)]["heurmax"] == 50_000_000


def test_an_engine_with_one_set_of_values_runs_every_batch_with_it(tmp_path, banded):
    store, rid, c, _ = make(tmp_path, pdbqt_ligands(tmp_path, {"a": 3, "b": 12, "c": 20, "d": 30}), [banded_run()])
    assert c.run() == "done"
    assert {(params["nrun"], params["heurmax"]) for _, params in Banded.batches} == {(100, 50_000_000)}
    assert "buckets" not in (store.get_run(rid)["record"]["observed"])                                 # nothing to say about bands that did not differ


def test_the_record_says_what_each_band_ran_with(tmp_path, banded):
    bands = {int(k): v for k, v in presets.bucket_settings("autodock-gpu", "balanced", bands_of("balanced"))["bucket_params"].items()}
    store, rid, c, _ = make(tmp_path, pdbqt_ligands(tmp_path, {"a": 3, "c": 20, "d": 30}), [banded_run(bucket_params=bands)])
    assert c.run() == "done"
    record = store.get_run(rid)["record"]
    seen = record["observed"]["buckets"]["banded"]
    assert sorted(seen) == ["0", "2", "3"]                                                              # the bands that had molecules
    assert seen["0"]["max_free_bonds"] == 8 and seen["0"]["params"] == {"nrun": 20, "device": 1}
    assert seen["2"]["max_free_bonds"] == 24 and seen["2"]["params"]["nrun"] == 100 and seen["3"]["max_free_bonds"] is None
    assert seen["0"]["command"][-4:] == ["--nrun", "20", "--heuristics", "True"] and seen["2"]["command"][-4:] == ["--nrun", "100", "--heuristics", "True"]
    assert record["observed"]["commands"]["banded"][1:] == seen["0"]["command"][1:]                   # the first command is still the engine's recorded one


# ---- through the API: the Plan, the stored configuration, the run, a retry -----------------------------------------------------------------------
class FakeAutoDock(AutoDockGPU):
    """AutoDock-GPU's name, schema, presets and parameters (the real adapter's), with a process that only answers: the molecules and the parameters
    of every batch are kept, and a molecule listed in `fail` is refused."""
    capabilities = frozenset({"needs_pdbqt", "batch"})                      # no maps to build: the run is about the batches
    batches = []
    fail = set()

    def detect(self, prefix):
        return EngineStatus(True, version="fake 1.6", executable=Path(sys.executable))

    def health(self, prefix, executable=None):
        from ligandry.runtime import Health
        return Health(True, version="fake 1.6", message="fake")

    def prepare_batch(self, batch):
        batch.workdir.mkdir(parents=True, exist_ok=True)
        FakeAutoDock.batches.append(([l.name for l in batch.ligands], {k: v for k, v in batch.params.items() if k not in ("header", "maps_fld")}))

    def build_batch_command(self, batch, executable):
        return [str(executable), "-c", "print('ok')", "--nrun", str(batch.params.get("nrun"))]

    def parse_batch(self, batch, stdout, log=None):
        return [Result(l.name, self.id, error="refused") if l.name in FakeAutoDock.fail else Result(l.name, self.id, score=-1.0) for l in batch.ligands]


@pytest.fixture
def adg(home):
    real = REGISTRY["autodock-gpu"]
    register(FakeAutoDock())
    FakeAutoDock.batches, FakeAutoDock.fail = [], set()
    plan_limits.save_limits(get_data(), "autodock-gpu", plan_limits.Limits(100, 1000, 40, "probe", "fake 1.6", "2026-12-05T00:00:00+00:00", verified=True))
    yield
    register(real)


def screen(client, tmp_path, preset="balanced", counts=None, over=None):
    counts = counts or {"a_small": 3, "b_middle": 12, "c_long": 20, "d_peptide": 30}
    doc = draft_doc(tmp_path, supplied(tmp_path, counts), engines=("autodock-gpu",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    doc["engines"] = [{"id": "autodock-gpu", "preset": preset, **(over or {})}]
    plan = plan_of(client, doc)
    assert plan["can_start"], plan["start_label"]
    return plan


def test_the_plan_the_configuration_and_the_run_agree_on_every_band(adg, client, tmp_path):
    plan = screen(client, tmp_path)
    engine = plan["engines"][0]
    shown = {i: b["params"] for i, b in enumerate(engine["buckets"])}
    assert [b["nrun"] for b in engine["buckets"]] == [20, 50, 100, 100] and [b["molecules"] for b in engine["buckets"]] == [1, 1, 1, 1]
    started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert started.status_code == 201, started.text
    rid = started.json()["id"]
    config = runs_api.store().get_run(rid)["config"]["engines"][0]
    assert config["bucket_bounds"] == [8, 15, 24] and {int(i): band for i, band in config["bucket_params"].items()} == {
        i: {k: v for k, v in shown[i].items() if k in ("nrun", "heurmax")} for i in shown}                # what is shown for a band is what the configuration holds
    assert wait_done(client, rid)["status"] == "done"
    ran = {tuple(names): params for names, params in FakeAutoDock.batches}
    assert [names for names, _ in FakeAutoDock.batches] == [["a_small"], ["b_middle"], ["c_long"], ["d_peptide"]]
    assert [ran[(n,)]["nrun"] for n in ("a_small", "b_middle", "c_long", "d_peptide")] == [20, 50, 100, 100]    # each batch got its band's runs, as the Plan said
    assert "heurmax" not in ran[("a_small",)] and "heurmax" not in ran[("b_middle",)] and ran[("c_long",)]["heurmax"] == 50_000_000
    assert ran[("a_small",)]["seed"] == ran[("d_peptide",)]["seed"] == engine["seed"]                    # what is not a band's is the engine's, the same everywhere
    # the Plan names the command of every band, and the Record shows the command each band ran: they agree, so the receipt says so
    assert [b["command"][b["command"].index("--nrun") + 1] for b in engine["buckets"]] == ["20", "50", "100", "100"]
    record = client.get(f"/api/runs/{rid}/record").json()
    assert sorted(record["observed"]["buckets"]["autodock-gpu"]) == ["0", "1", "2", "3"]
    assert record["observed"]["buckets"]["autodock-gpu"]["1"]["params"]["nrun"] == 50
    receipts = client.get(f"/api/runs/{rid}/receipts", params={"claim": "command"}).json()["rows"]
    [command] = [r for r in receipts if r["claim"] == "command"]
    assert command["verdict"] == "confirmed" and sorted(command["observed"]) == sorted(command["planned"]) and len(command["planned"]) == 4


def test_a_retry_runs_the_failed_molecule_with_the_values_of_its_band(adg, client, tmp_path):
    plan = screen(client, tmp_path)
    FakeAutoDock.fail = {"c_long"}
    rid = client.post("/api/runs", json={"plan_id": plan["plan_id"]}).json()["id"]
    assert wait_done(client, rid)["counts"]["failed"] == 1
    FakeAutoDock.batches, FakeAutoDock.fail = [], set()
    retried = client.post(f"/api/runs/{rid}/retry", json={"items": [{"ligand": "c_long", "engine": "autodock-gpu"}]})
    assert retried.status_code == 202 and retried.json()["launched"], retried.text
    assert wait_done(client, rid)["counts"]["failed"] == 0
    assert FakeAutoDock.batches == [(["c_long"], {**FakeAutoDock.batches[0][1], "nrun": 100, "heurmax": 50_000_000})]      # the 16 to 24 band's values, from the stored configuration
    assert "nrun" in FakeAutoDock.batches[0][1] and runs_api._engine_runs(runs_api.store().get_run(rid)["config"])[0].bucket_params[2] == BALANCED["2"]


def test_fast_triage_has_one_set_of_values_and_a_configuration_without_bands(adg, client, tmp_path):
    plan = screen(client, tmp_path, preset="fast_triage")
    started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    rid = started.json()["id"]
    config = runs_api.store().get_run(rid)["config"]["engines"][0]
    assert "bucket_params" not in config and "bucket_bounds" not in config and all(b.get("command") is None for b in plan["engines"][0]["buckets"])
    assert wait_done(client, rid)["status"] == "done"
    assert len(FakeAutoDock.batches) == 4 and {(p["nrun"], p["heurmax"]) for _, p in FakeAutoDock.batches} == {(10, 1_000_000)}
    assert "buckets" not in client.get(f"/api/runs/{rid}/record").json()["observed"]


def methods_line(plan):
    [line] = [s for s in plan["methods"].split(". ") if s.startswith("Docking used")]
    return line


def test_the_methods_text_names_the_values_of_every_band_that_holds_molecules(adg, client, tmp_path):
    line = methods_line(screen(client, tmp_path))
    assert "; by free bonds, up to 8 free bonds: " in line and "nrun 20" in line and "9 to 15 free bonds: " in line and "nrun 50" in line and "nrun 100" in line
    assert "nrun 20" not in line.split("; by free bonds, ")[0]                                           # the numbers of one band are not the engine's as a whole
    single = methods_line(screen(client, tmp_path, counts={"a_small": 3, "b_small": 5}))                 # every molecule in one band: the text is the one it always was
    assert "by free bonds" not in single and "nrun 20" in single


def test_the_configuration_builders_carry_the_same_bands(home, tmp_path):
    buckets = bands_of("balanced")
    plan = {"plan_id": "p1", "plan_hash": "h1", "name": "t", "box": None, "molecules": {}, "target": {}, "inputs": {},
            "engines": [{"id": "autodock-gpu", "use": True, "status": "ready", "params": {"nrun": 100}, "seeds": [1], "preset": {"id": "balanced"}, "buckets": buckets}]}
    private = {"receptor_path": str(tmp_path / "rec.pdb"), "ligands": [{"name": "a"}]}
    (tmp_path / "rec.pdb").write_text("ATOM\n")
    from_planner = planner.run_config(plan, private)["engines"][0]
    from_api = runs_api._config_from_plan(plan, private, [], runs_api.RunIn(plan_id="p1"))["engines"][0]
    assert from_planner["bucket_params"] == from_api["bucket_params"] == BALANCED and from_planner["bucket_bounds"] == from_api["bucket_bounds"] == [8, 15, 24]
    [engine_run] = runs_api._engine_runs({"engines": [from_api]})
    assert engine_run.buckets == (8, 15, 24) and engine_run.bucket_params == {int(i): band for i, band in BALANCED.items()}
    [old] = runs_api._engine_runs({"engines": [{"engine_id": "autodock-gpu", "params": {"nrun": 100}}]})   # a configuration stored before: no bands
    assert old.bucket_params == {} and old.buckets == (8, 15, 24)


# ---- the reproduction script cannot run bands, and says so ------------------------------------------------------------------------------------------
def test_the_script_of_a_screen_that_ran_bands_says_it_runs_one_set_of_values():
    from ligandry.export import generate_run_script
    box = {"center": [1.0, 2.0, 3.0], "size": [20.0, 20.0, 20.0]}
    engine = {"engine_id": "autodock-gpu", "params": {"nrun": 100, "heurmax": 50_000_000}, "seeds": [7], "bucket_bounds": [8, 15, 24], "bucket_params": BALANCED}
    script = generate_run_script({"id": "r1", "name": "s", "plan_hash": "a" * 64, "meta": {}, "config": {"receptor": "rec.pdbqt", "box": box, "engines": [engine]}},
                                 library="/x/l.smi", workdir="/x/w", receptor="rec.pdbqt")
    assert "ran different values for each band of free bonds" in script and "does not reproduce those bands" in script
    assert "#     up to 8 free bonds: nrun = 20" in script and "#     9 to 15: nrun = 50" in script and "#     25 or more: heurmax = 50000000, nrun = 100" in script
    plain = generate_run_script({"id": "r1", "name": "s", "plan_hash": "a" * 64, "meta": {}, "config": {"receptor": "rec.pdbqt", "box": box,
                                                                                                         "engines": [{**engine, "bucket_params": {}}]}},
                                library="/x/l.smi", workdir="/x/w", receptor="rec.pdbqt")
    assert "ran different values" not in plain


# ---- N042: what the notice about long molecules says, and how sure the Fast triage bands are ---------------------------------------------------------
def unreliable(plan):
    [notice] = [n for n in plan["notices"] if n["code"] == "ADG-TORS-UNRELIABLE"]
    return notice


@pytest.mark.parametrize("preset, runs, limit", [("fast_triage", 10, "1,000,000"), ("balanced", 100, "50,000,000"), ("max_accuracy", 300, "50,000,000")])
def test_the_notice_says_what_was_measured_and_that_the_preset_in_use_was_not(adg, client, tmp_path, preset, runs, limit):
    plan = screen(client, tmp_path, preset=preset, counts={"small": 3, "peptide": 30})
    notice = unreliable(plan)
    assert notice["title"].startswith("At 20 runs a molecule this size took 20 to 100 s") and "per molecule" not in notice["title"]
    assert notice["cause"] == (f"{plan['engines'][0]['preset']['name']} runs {runs} runs with a limit of {limit} evaluations on molecules this size, "
                               "not the 20 runs of that measurement, so its time there is not verified.")
    assert notice["count"] == 1 and notice["ligands"] == ["peptide"]


def test_a_preset_with_no_bands_of_its_own_says_its_settings_were_not_measured(adg, client, tmp_path):
    plan = screen(client, tmp_path, preset="custom", counts={"small": 3, "peptide": 30}, over={"params": {"nrun": 20}})
    assert unreliable(plan)["cause"] == "Your own settings were not measured on molecules this size, so their time there is not verified."


def test_fast_triage_is_as_unverified_as_the_other_presets_from_16_free_bonds(adg, client, tmp_path):
    fast = screen(client, tmp_path, preset="fast_triage", counts={"small": 3, "peptide": 30})["engines"][0]
    assert [b["evidence"] for b in fast["buckets"]] == ["estimate", "estimate", "unverified", "unverified"]
    assert fast["estimate"]["evidence"] == "unverified" and "not verified" in fast["estimate"]["basis"]       # the time of the peptide is not the rate of a drug-like molecule
    assert fast["estimate"]["per_ligand_s"]["high"] > 50 and presets.seconds_per_molecule("autodock-gpu", "fast_triage", [3, 4])[2] == "estimate"


# ---- the receipts: a screen from before the bands read as it always was -----------------------------------------------------------------------------
def test_the_command_receipt_of_a_screen_that_ran_before_the_bands_compares_the_one_command():
    plan = {"engines": [{"id": "autodock-gpu", "params": {"nrun": 100}, "buckets": [{"label": "up to 8 free bonds", "nrun": 20, "command": ["<adg>", "--nrun", "20"]},
                                                                                     {"label": "9 to 15", "nrun": 50, "command": ["<adg>", "--nrun", "50"]}]}]}
    record = {"plan": plan, "commands": [{"engine": "autodock-gpu", "argv": ["<adg>", "--nrun", "100"]}], "seeds": {}}
    run = {"id": "r", "status": "done", "meta": {"commands": {"autodock-gpu": ["/x/adg", "--nrun", "100"]}}, "config": {}}
    receipts, _ = receipts_for(run, [], record)
    [command] = [r for r in receipts if r["claim"] == "command"]
    assert command["verdict"] == "confirmed" and command["planned"] == ["<adg>", "--nrun", "100"]
    run["meta"]["bucket_runs"] = {"autodock-gpu": {"0": {"command": ["/x/adg", "--nrun", "20"]}, "1": {"command": ["/x/adg", "--nrun", "40"]}}}
    receipts, _ = receipts_for(run, [], record)
    [command] = [r for r in receipts if r["claim"] == "command"]
    assert command["verdict"] == "differs" and "9 to 15" in command["reason"] and "up to 8 free bonds" not in command["reason"]
