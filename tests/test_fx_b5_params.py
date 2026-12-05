"""Engine parameters are checked against the engine's own schema, and AutoDock-GPU's schema carries the ranges it enforces
(cluster B5: F078, F079).

AutoDock-GPU stops with "Error: Value of --x must be ..." outside the ranges of `host/src/getparameters.cpp` and
`common/defines.h`, and reads `--seed` with sscanf `%u`: -1 becomes 4294967295 and 4294967297 becomes 1 while the plan says the typed
seed. Until now `POST /api/plan` built `--nrun 99999 ... --seed -1` and returned 200 with only the install and box blockers.
"""

import ctypes
import sys
from pathlib import Path

import pytest

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, EngineStatus, params
from ligandry.engines.autodock_gpu import AutoDockGPU
from ligandry.engines.boltz2 import Boltz2
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan
from test_plan import draft_doc, home, supplied  # noqa: F401  (home is a fixture)

ADG = REGISTRY["autodock-gpu"]
SEED_MAX = 2 ** 32 - 1


def stand_in(cls):
    return type(f"Installed{cls.__name__}", (cls,), {"detect": lambda self, prefix: EngineStatus(True, executable=Path(sys.executable))})()


def blocked(found):
    return {n["id"].rsplit(":", 1)[-1]: n for n in found}


# ---- the schema --------------------------------------------------------------------------------------------------------------
def test_the_schema_carries_the_ranges_the_engine_enforces():
    props = ADG.schema()["properties"]
    ranges = {k: (p.get("minimum"), p.get("maximum"), p.get("exclusiveMaximum")) for k, p in props.items() if k in
              ("nrun", "heurmax", "nev", "ngen", "asfreq", "stopstd", "psize", "lsit", "seed", "device")}
    assert ranges == {"nrun": (1, 8192, None), "heurmax": (1, 1_625_000_000, None), "nev": (1, 2_147_483_646, None),
                      "ngen": (1, 16_249_999, None), "asfreq": (1, 100, None), "stopstd": (0.01, None, 2.0),
                      "psize": (2, 2048, None), "lsit": (1, 262_143, None), "seed": (0, SEED_MAX, None), "device": (1, None, None)}
    assert REGISTRY["boltz2"].schema()["properties"]["seed"]["minimum"] == 0 and REGISTRY["boltz2"].schema()["properties"]["seed"]["maximum"] == SEED_MAX


def test_the_seed_range_is_what_the_engines_own_parser_makes_of_a_number():
    """AutoDock-GPU: `sscanf(argv[i+1], "%u,%u,%u", ...)` (getparameters.cpp:1454). The same call, from libc."""
    libc = ctypes.CDLL(None)
    out = ctypes.c_uint(0)

    def as_the_engine_reads(text: bytes) -> int:
        libc.sscanf(text, b"%u", ctypes.byref(out))
        return out.value

    assert as_the_engine_reads(b"-1") == SEED_MAX and as_the_engine_reads(b"4294967297") == 1
    assert as_the_engine_reads(b"5000000000") == 5_000_000_000 % 2 ** 32 and as_the_engine_reads(str(SEED_MAX).encode()) == SEED_MAX


# ---- the check -----------------------------------------------------------------------------------------------------------------
def test_every_value_the_engine_would_refuse_is_named_with_its_range():
    found = blocked(params.problems(ADG, {"asfreq": 0, "stopstd": 3.0, "heurmax": 2_000_000_000, "psize": 1, "lsit": 0, "nrun": 99999, "seed": -1}))
    assert sorted(found) == ["asfreq", "heurmax", "lsit", "nrun", "psize", "seed", "stopstd"]
    assert found["asfreq"]["title"].endswith("must be a whole number from 1 to 100")
    assert found["nrun"]["title"].endswith("must be a whole number from 1 to 8,192") and "99999" in found["nrun"]["cause"]
    assert found["stopstd"]["title"].endswith("must be a number from 0.01 up to but not including 2")
    assert found["heurmax"]["title"].endswith("from 1 to 1,625,000,000") and found["seed"]["title"].endswith("from 0 to 4,294,967,295")
    one = found["asfreq"]
    assert one["code"] == "E_PARAM_INVALID" and one["severity"] == "blocker" and one["id"] == "E_PARAM_INVALID:autodock-gpu:asfreq"
    assert one["subject"] == {"kind": "engine", "id": "autodock-gpu"} and one["fixes"][0]["kind"] == "navigate"
    assert "AutoDock-GPU" in one["cause"] and one["evidence"] == "engine_docs"


@pytest.mark.parametrize("params_, ok", [
    ({"nrun": 8192}, True), ({"nrun": 8193}, False), ({"nrun": 1}, True), ({"nrun": 0}, False),
    ({"nrun": "20"}, True), ({"nrun": "many"}, False), ({"nrun": True}, False), ({"nrun": 5.5}, False), ({"nrun": 20.0}, True),
    ({"nrun": float("nan")}, False), ({"nrun": None}, True),
    ({"stopstd": 0.01}, True), ({"stopstd": 0.009}, False), ({"stopstd": 1.99}, True), ({"stopstd": 2.0}, False),
    ({"seed": 0}, True), ({"seed": SEED_MAX}, True), ({"seed": SEED_MAX + 1}, False), ({"seed": -1}, False),
    ({"lsmet": "sd"}, True), ({"lsmet": "lga"}, False), ({"lsmet": ["sd"]}, False),
    ({"heuristics": "maybe"}, True),                                  # a boolean is not checked here
    ({"not_a_parameter": 12345678}, True), ({"maps_fld": "x.maps.fld"}, True),
])
def test_what_is_accepted_and_what_is_not(params_, ok):
    assert (params.problems(ADG, params_) == []) is ok


def test_the_seeds_a_plan_will_run_are_checked_and_one_notice_names_the_field():
    assert params.problems(ADG, {}, [SEED_MAX - 2, SEED_MAX - 1, SEED_MAX]) == []
    [found] = params.problems(ADG, {}, [SEED_MAX, SEED_MAX + 1, SEED_MAX + 2])
    assert found["id"] == "E_PARAM_INVALID:autodock-gpu:seed" and "4294967296" in found["cause"]      # the first replicate that wraps
    [found] = params.problems(ADG, {"seed": -5}, [-5, -4, -3])                                       # the typed seed and its replicates: one notice
    assert found["id"].endswith(":seed") and "-5" in found["cause"]
    [found] = params.problems(REGISTRY["boltz2"], {}, [SEED_MAX + 1])
    assert found["subject"]["id"] == "boltz2"


# ---- through the planner and the API ------------------------------------------------------------------------------------------
def plan_of(home, tmp_path, engine_doc):
    files = supplied(tmp_path, {"a": 3})
    document = draft_doc(tmp_path, files, ("fakepdbqt",), pocket={"center": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0]},
                         decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    document["engines"] = [engine_doc]
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"autodock-gpu": stand_in(AutoDockGPU), "boltz2": stand_in(Boltz2)},
                      resolve_receptor=lambda target: ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64))
    return compute_plan(Draft(**document), ctx)[0]


def test_a_plan_with_values_the_engine_refuses_cannot_start(home, tmp_path):
    ok = plan_of(home, tmp_path, {"id": "autodock-gpu", "params": {"nrun": 8192, "asfreq": 100, "stopstd": 1.99, "psize": 2048, "lsit": 262_143}})
    assert ok.can_start and ok.blockers == []
    plan = plan_of(home, tmp_path, {"id": "autodock-gpu", "params": {"asfreq": 0, "stopstd": 3.0, "heurmax": 2_000_000_000, "psize": 1,
                                                                     "lsit": 0, "nrun": 99999}, "seed": -1})
    assert not plan.can_start and not plan.valid
    ids = sorted(b.id for b in plan.blockers)
    assert ids == [f"E_PARAM_INVALID:autodock-gpu:{k}" for k in ("asfreq", "heurmax", "lsit", "nrun", "psize", "seed", "stopstd")]
    assert [n.id for n in plan.engines[0].rules if n.severity == "blocker"] == [b.id for b in plan.blockers]
    assert plan.engines[0].status == "blocked" and plan.start_label.startswith("Start blocked:")
    seed = next(b for b in plan.blockers if b.id.endswith(":seed"))
    assert seed.fixes[0].kind == "navigate" and seed.fixes[0].to == "engines" and "-1" in seed.cause


def test_replicate_seeds_that_would_wrap_are_a_blocker(home, tmp_path):
    plan = plan_of(home, tmp_path, {"id": "autodock-gpu", "seed": SEED_MAX, "replicates": 3})
    assert [b.id for b in plan.blockers] == ["E_PARAM_INVALID:autodock-gpu:seed"] and "4294967296" in plan.blockers[0].cause
    assert plan_of(home, tmp_path, {"id": "autodock-gpu", "seed": SEED_MAX - 2, "replicates": 3}).can_start


def test_a_value_a_rule_already_names_is_not_said_twice(home, tmp_path):
    """GNINA's `cnn_scoring` has a list of options in its schema and a rule (GN-CNN-INVALID) that says the same with its fix."""
    from ligandry.engines import rules

    gnina = REGISTRY["gnina"]
    assert [p["id"] for p in params.problems(gnina, {"cnn_scoring": "metrics_rescore"})] == ["E_PARAM_INVALID:gnina:cnn_scoring"]
    by_rule = rules.check("gnina", rules.Context(params={"cnn_scoring": "metrics_rescore"}))
    assert params.beyond_the_rules(params.problems(gnina, {"cnn_scoring": "metrics_rescore"}), by_rule) == []
    assert len(params.beyond_the_rules(params.problems(gnina, {"cnn_scoring": "metrics_rescore", "exhaustiveness": 0}), by_rule)) == 1


def test_a_word_where_a_number_belongs_is_a_blocker_not_a_crash(home, tmp_path):
    plan = plan_of(home, tmp_path, {"id": "autodock-gpu", "params": {"nrun": "many", "heurmax": "lots"}})
    assert sorted(b.id for b in plan.blockers) == ["E_PARAM_INVALID:autodock-gpu:heurmax", "E_PARAM_INVALID:autodock-gpu:nrun"]
    assert all(b.nrun is None and b.heurmax is None for b in plan.engines[0].buckets)


def test_a_body_without_a_plan_meets_the_same_blockers(tmp_path, monkeypatch):
    """`POST /api/runs` with the legacy body has no plan, so it had no check at all: it started and failed molecule by molecule."""
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setitem(REGISTRY, "autodock-gpu", stand_in(AutoDockGPU))
    (tmp_path / "rec.pdb").write_text("")
    c = make_client(app)

    def start(**engine):
        return c.post("/api/runs", json={"name": "t", "receptor": str(tmp_path / "rec.pdb"), "ligands": [{"name": "aa"}],
                                         "box": {"center": [0, 0, 0], "size": [20, 20, 20]}, "engines": [{"engine_id": "autodock-gpu", **engine}]})

    refused = start(params={"lsmet": "sd", "nrun": 99999})
    assert refused.status_code == 409, refused.text
    error = refused.json()["error"]
    assert error["code"] == "PLAN_INVALID" and error["effect"] == "Nothing started."
    assert "Refinement-only local search" in error["cause"] and "must be a whole number from 1 to 8,192" in error["cause"]
    assert start(params={"seed": -1}).status_code == 409
    assert c.get("/api/runs").json() == []                                # no screen was created
