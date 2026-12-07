"""Engine seeds and parameters in a Plan (cluster B4 of the December 2026 review; F325). Fixtures and fake engines are those of tests/test_plan.py."""

from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, compute_plan
from test_fx_b4_methods import InstalledAdg
from test_plan import FakePdbqt, draft_doc, home, supplied  # noqa: F401  (home is a fixture)


def plan_of_engine(home, tmp_path, engine=None, **entry):
    """The Plan of one molecule docked by the engine entry `entry` (a stand-in that reads PDBQT unless `engine` is given)."""
    engine = engine or FakePdbqt()
    tmp_path.mkdir(parents=True, exist_ok=True)
    (tmp_path / "rec.pdb").write_text("ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\n")    # one protein per folder
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), (engine.id,), decisions={"supplied_pdbqt": {"option": "dock_as_is"}},
                    pocket={"center": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0]})
    doc["engines"][0].update(entry)
    return compute_plan(Draft(**doc), PlanContext(prefix=home, data_dir=home, wait=True, engines={engine.id: engine}))[0]


# ---- the seeds a person listed are the seeds -----------------------------------------------------------------------------------------
def test_explicit_replicate_seeds_are_the_seeds_of_the_plan(home, tmp_path):
    """[10, 20, 30] for three replicates became [10, 11, 12] without a word, and the plan, the Record and the runner kept the wrong ones."""
    plan = plan_of_engine(home, tmp_path, seeds=[10, 20, 30], replicates=3)
    assert plan.engines[0].seeds == [10, 20, 30] and plan.engines[0].seed == 10 and plan.seeds == {"fakepdbqt": [10, 20, 30]}
    assert plan.reproducibility.seeds == {"fakepdbqt": [10, 20, 30]}
    assert plan_of_engine(home, tmp_path / "a", seeds=[10], replicates=3).engines[0].seeds == [10, 11, 12]          # one seed counts up, as before
    assert plan_of_engine(home, tmp_path / "b", seeds=[10, 20], replicates=3).engines[0].seeds == [10, 20, 21]      # a short list goes on from its last seed
    assert plan_of_engine(home, tmp_path / "c", seeds=[10, 20, 30], replicates=1).engines[0].seeds == [10]
    assert plan_of_engine(home, tmp_path / "d", seed=10, replicates=5).engines[0].seeds == [10, 11, 12, 13, 14]     # the legacy `seed` is a list of one
    managed = plan_of_engine(home, tmp_path / "e", replicates=3).engines[0]
    assert managed.seeds == [managed.seed, managed.seed + 1, managed.seed + 2] and 1 <= managed.seed <= 99999


def test_a_seed_in_the_engine_parameters_is_the_seed_the_plan_names(home, tmp_path):
    """The command got `--seed 7` from the parameters while the plan, the Sentence and the Record named the managed seed."""
    plan = plan_of_engine(home, tmp_path, params={"seed": 7})
    engine = plan.engines[0]
    assert engine.params["seed"] == 7 and engine.seeds == [7] and engine.seed == 7 and plan.seeds == {"fakepdbqt": [7]}
    assert "Seed 7." in plan.sentence_plain and "Random seed 7." in plan.methods and engine.effective_params["seed"].provenance == "chosen"
    assert [t.status for t in plan.sentence if t.text == " Seed 7."] == ["chosen"]                                  # a seed the person typed is marked as theirs
    assert plan_of_engine(home, tmp_path / "r", params={"seed": 7}, replicates=3).engines[0].seeds == [7, 8, 9]
    both = plan_of_engine(home, tmp_path / "s", params={"seed": 7}, seeds=[5]).engines[0]                          # two seeds that disagree: the draft's own list wins ...
    assert both.seeds == [5] and both.params["seed"] == 5                                                           # ... and it is the one the command gets


def test_a_seed_an_engine_cannot_read_blocks_the_start(home, tmp_path):
    """Engines read a seed as an unsigned 32-bit number: -5 and 2**32 would run with other seeds than the ones the plan records."""
    for bad in (-5, 2 ** 32, 10 ** 13):
        plan = plan_of_engine(home, tmp_path / str(bad), seeds=[bad])
        [blocker] = [b for b in plan.blockers if b.code == "E_SEED_RANGE"]
        assert blocker.id == "E_SEED_RANGE:fakepdbqt" and blocker.severity == "blocker" and blocker.subject.id == "fakepdbqt"
        assert str(bad) in blocker.title and "4,294,967,295" in blocker.cause and not plan.can_start and plan.engines[0].status == "blocked"
    edge = plan_of_engine(home, tmp_path / "edge", seeds=[0, 2 ** 32 - 1], replicates=3)                       # 0 and the largest seed are seeds (the third is counted up)
    assert [b.code for b in edge.blockers] == ["E_SEED_RANGE"] and edge.engines[0].seeds == [0, 2 ** 32 - 1, 2 ** 32]
    assert plan_of_engine(home, tmp_path / "ok", seeds=[0, 2 ** 32 - 1], replicates=1).can_start
    assert plan_of_engine(home, tmp_path / "p", params={"seed": -1}).blockers[0].code == "E_SEED_RANGE"


# ---- parameters are checked against what the engine's own schema says ---------------------------------------------------------------------
def adg(home, tmp_path, **params):
    return plan_of_engine(home, tmp_path, engine=InstalledAdg(), params=params)


def problems(plan):
    return {b.id: b.cause for b in plan.blockers if b.code == "E_PARAM_INVALID"}


def test_a_parameter_the_schema_forbids_is_a_blocker_that_names_the_field_and_the_range(home, tmp_path):
    """`--nrun 0 ... --seed -5`, `--nrun abc` and `--nrun 1000000000` were planned and sealed, and failed in the engine."""
    # Where the engine's own schema check (ligandry.engines.params, cluster B5) knows the parameter it speaks, in the engine's words and with the range in the title;
    # the plan's own check (cluster B4) says the rest, such as a switch that is neither on nor off.
    assert problems(adg(home, tmp_path / "0", nrun=0)) == {"E_PARAM_INVALID:autodock-gpu:nrun": "AutoDock-GPU was given 0 for nrun."}
    assert problems(adg(home, tmp_path / "1", nrun=10 ** 9)) == {"E_PARAM_INVALID:autodock-gpu:nrun": "AutoDock-GPU was given 1000000000 for nrun."}
    assert problems(adg(home, tmp_path / "2", nrun="abc")) == {"E_PARAM_INVALID:autodock-gpu:nrun": "AutoDock-GPU was given abc for nrun."}
    assert problems(adg(home, tmp_path / "3", nrun=True)) == {"E_PARAM_INVALID:autodock-gpu:nrun": "AutoDock-GPU was given True for nrun."}      # a switch is not a count
    assert problems(adg(home, tmp_path / "4", lsmet="xx")) == {"E_PARAM_INVALID:autodock-gpu:lsmet": "AutoDock-GPU was given xx for lsmet."}
    assert problems(adg(home, tmp_path / "5", heuristics="yes")) == {"E_PARAM_INVALID:autodock-gpu:heuristics": "heuristics must be on or off, not 'yes'."}
    assert problems(adg(home, tmp_path / "6", stopstd="x", device=0)) == {"E_PARAM_INVALID:autodock-gpu:stopstd": "AutoDock-GPU was given x for stopstd.",
                                                                          "E_PARAM_INVALID:autodock-gpu:device": "AutoDock-GPU was given 0 for device."}
    plan = adg(home, tmp_path / "7", nrun=0)
    [blocker] = [b for b in plan.blockers if b.code == "E_PARAM_INVALID"]
    assert blocker.subject.id == "autodock-gpu" and blocker.title == "Search repetitions must be a whole number from 1 to 8,192" and blocker.fixes[0].to == "engines"
    assert not plan.can_start and plan.engines[0].status == "blocked" and plan.engines[0].reason == blocker.title


def test_valid_parameters_and_the_ones_the_schema_does_not_know_are_left_alone(home, tmp_path):
    ok = adg(home, tmp_path, nrun=50, lsmet="sw", heuristics=False, nev=2_500_000, stopstd=0.05, device=2, seed=7, rmstol=2, flexres="x.pdbqt",
             not_in_the_schema="whatever")
    assert problems(ok) == {}                                                                          # an integer for a number, and keys it has no word on, pass
    assert problems(adg(home, tmp_path / "n", nrun=None, nev=None)) == {}                               # null is unset
    for preset in ("fast_triage", "balanced", "max_accuracy"):                                           # what the presets set is valid by construction
        assert problems(plan_of_engine(home, tmp_path / preset, engine=InstalledAdg(), preset=preset)) == {}, preset
