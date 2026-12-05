"""The CellGemma engine inside Ligandry: its card, schema, presets and notices; the adapter's request, command and results through the
real worker in test mode; the planner; and a whole screen through the API whose results have no pose and no use of the protein."""

import io
import json
import re
import subprocess
import sys
import time
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest

from cellgemma_data import make_model_dir
from ligandry import cellgemma as cg
from ligandry.api import engines as api_engines
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.components import PROFILES, PROFILE_ENGINE, PROFILE_TITLES, Catalog, resolve_profile
from ligandry.engines import REGISTRY, BatchSpec, Engine, EngineStatus, JobSpec, Ligand, Result, annotations, presets, register, rules
from ligandry.engines.cellgemma import CellGemma, DEFAULTS
from ligandry.engines.describe import build_doc
from ligandry.messages import load

ENGINE = REGISTRY["cellgemma"]
ASPIRIN, CAFFEINE = "CC(=O)Oc1ccccc1C(=O)O", "Cn1cnc2c1c(=O)n(C)c(=O)n2C"


@pytest.fixture
def installed(tmp_path, monkeypatch):
    """A fake install: the engine environment's Python (this interpreter, through a wrapper so its packages are found) and a complete
    small model folder; the worker runs in test mode and the start-up probe prints what a healthy environment would."""
    prefix = tmp_path / "prefix"
    bin_dir = prefix / "envs" / "cellgemma" / "bin"
    bin_dir.mkdir(parents=True)
    python = bin_dir / "python"
    python.write_text(f'#!/bin/sh\nexec "{sys.executable}" "$@"\n')
    python.chmod(0o755)
    model = make_model_dir(prefix / "components" / "cellgemma")
    entries = [cg.FileEntry(str(p.relative_to(model)), p.stat().st_size, "0" * 64, "model") for p in sorted(model.rglob("*")) if p.is_file()]
    monkeypatch.setattr(cg, "expected_files", lambda *a, **k: entries)
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv(cg.STUB_ENV, "1")
    monkeypatch.setattr(CellGemma, "probe_command", lambda self, exe: [str(exe), "-c", "print('CellGemma runtime: torch 2.10.0 transformers 5.26.0')"])
    return SimpleNamespace(prefix=prefix, model=model, python=python, tmp=tmp_path, entries=entries)


def batch_of(installed, names=("aspirin", "caffeine"), **params):
    smiles = {"aspirin": ASPIRIN, "caffeine": CAFFEINE}
    return BatchSpec(Path("rec.pdb"), [Ligand(n, smiles.get(n, "CCO")) for n in names], installed.tmp / "work", None, {"seed": 11, **params})


def run_batch(installed, batch):
    ENGINE.prepare_batch(batch)
    cmd = ENGINE.build_batch_command(batch, installed.python)
    done = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stderr
    return ENGINE.parse_batch(batch, done.stdout), done


# ---- the card ---------------------------------------------------------------------------------------------------------------------
def test_the_engine_states_the_facts_of_a_cell_response_engine():
    assert (ENGINE.id, ENGINE.name, ENGINE.short, ENGINE.component) == ("cellgemma", "CellGemma", "cg", "cellgemma")
    assert ENGINE.capabilities == frozenset({"cell_response", "needs_smiles", "batch"}) and ENGINE.ligand_formats == () and ENGINE.receptor_format is None
    assert (ENGINE.needs_box, ENGINE.protein_treatment, ENGINE.molecule_treatment, ENGINE.runtime_model) == ("none", "not_used", "smiles_text", "batch")
    assert (ENGINE.pose_format, ENGINE.pose_collected, ENGINE.uses_cuda, ENGINE.device_param, ENGINE.device_kind) == ("none", False, True, "device", "index")
    assert ENGINE.to_engine_index(0) == 0 and ENGINE.to_engine_index(1) == 1 and ENGINE.unverified is True and ENGINE.timing()["per_ligand_s"] is None
    assert not any(c in ENGINE.capabilities for c in ("needs_box", "needs_box_or_reference", "needs_grid_maps", "returns_pose"))     # the planner asks for no pocket
    assert all(ENGINE.honours(kind)["status"] == "not_applicable" for kind in ("free_bonds", "opened_ring", "frozen_bonds", "rigid_body", "protein"))
    assert ENGINE.input_file_for(None, {})["format"] == "smiles" and ENGINE.reads_file_rule().startswith("always the SMILES")


def test_the_card_says_what_it_does_and_what_it_does_not(installed):
    doc = build_doc(ENGINE, installed.prefix, None, installed.tmp / "data")
    api_engines.EngineDoc.model_validate(doc)
    assert doc["installed"] is True and doc["verified"] is False and doc["component"] == "cellgemma"
    card = doc["card"]
    assert "does not dock" in card["what"] and "cell's gene activity" in card["what"] and "not used" in card["protein"] and "SMILES" in card["molecule"]
    assert "log-fold change" in card["score"] and card["reads"] == "Reads: SMILES"
    assert doc["protein"]["treatment"] == "not_used" and doc["molecule"]["treatment"] == "smiles_text" and doc["needs_box"] == "none"
    assert doc["licence"] == "Apache 2.0" and doc["citation"]["url"] == cg.MODEL_CARD_URL and "no paper" in doc["citation"]["bibtex"]
    assert "paper" in doc["citation"]["text"] and "Google DeepMind" in doc["citation"]["text"]
    assert doc["timing"]["per_ligand_s"] is None and doc["timing"]["evidence"] == "unverified" and doc["limits"]["source"] == "unknown"
    assert doc["score"]["primary"]["key"] == "score" and doc["score"]["primary"]["direction"] == "higher_better"
    assert {s["key"] for s in doc["score"]["extras"]} == {"response_strength", "signature_score"}
    assert doc["pose"]["collected"] is False and doc["pose"]["format"] == "none"
    assert [p["id"] for p in doc["presets"]] == ["balanced", "max_accuracy"] and all(p["evidence"] == "unverified" and p["per_ligand_s"] is None for p in doc["presets"])
    assert {n["code"] for n in doc["notices"]} == {"CG-NOT-DOCKING", "CG-RESEARCH-ONLY"}
    cat = load()
    assert "binds" in cat.text("engines.CG-NOT-DOCKING.title") and "laboratory" in cat.text("engines.CG-RESEARCH-ONLY.title")


def test_a_graphics_card_under_18_gb_adds_the_quantisation_heads_up(installed):
    def system(memory_mb):
        return SimpleNamespace(gpus=[SimpleNamespace(name="GPU", compute_cap="12.0", index=0, memory_mb=memory_mb)], opencl_available=False, wsl=True, cpu_count=8)
    small = build_doc(ENGINE, installed.prefix, system(8151), installed.tmp / "data")
    note = next(n for n in small["notices"] if n["code"] == "CG-SMALL-GPU")
    assert note["severity"] == "heads_up" and "8 GB" in note["title"] and "18 GB" in note["title"] and "4-bit" in note["title"]
    for memory in (24576, 18432):
        assert "CG-SMALL-GPU" not in {n["code"] for n in build_doc(ENGINE, installed.prefix, system(memory), installed.tmp / "data")["notices"]}
    assert "CG-SMALL-GPU" not in {n["code"] for n in build_doc(ENGINE, installed.prefix, None, installed.tmp / "data")["notices"]}


def test_the_schema_has_the_parameters_levels_and_words_the_brief_asks_for():
    schema = ENGINE.schema()
    api_engines.SchemaOut.model_validate(schema)
    props = schema["properties"]
    assert set(props) == set(DEFAULTS)
    assert props["dataset"]["enum"] == ["tahoe", "l1000", "emeraldbay", "sciplex"] and props["dataset"]["default"] == "tahoe"
    assert props["concentration"]["default"] == 0.5 and props["n_samples"]["default"] == 1 and props["temperature"]["default"] == 0.7
    assert props["max_new_tokens"]["default"] == 8192 and props["precision"]["enum"] == ["auto", "bf16", "8bit", "4bit"] and props["save_expression"]["default"] is True
    assert props["readout"]["enum"] == ["response_strength", "signature"] and props["readout"]["default"] == "response_strength"
    level = {k: p["x-ligandry"]["level"] for k, p in props.items()}
    assert level["precision"] == "managed" and level["temperature"] == "advanced" and level["max_new_tokens"] == "advanced"
    assert level["dataset"] == level["concentration"] == level["readout"] == level["n_samples"] == "basic" and level["max_gpu_memory_gb"] == "advanced"
    assert props["device"]["x-ligandry"]["kind"] == "device" and props["device"]["x-ligandry"]["index_base"] == 0
    assert props["baseline_file"]["x-ligandry"]["kind"] == "file" and props["seed"]["x-ligandry"]["kind"] == "seed"
    assert props["up_genes"]["x-ligandry"]["visible_if"] == "readout == 'signature'" and props["down_genes"]["x-ligandry"]["kind"] == "text"
    assert props["concentration"]["x-ligandry"]["unit"] == "µM" and props["n_samples"]["x-ligandry"]["cost_hint"]["evidence"] == "unverified"
    assert set(props["dataset"]["x-ligandry"]["option_labels"]) == set(cg.SMALL_MOLECULE_DATASETS)
    assert schema["x-ligandry"]["managed"] == ["precision"]
    assert {r["id"] for r in schema["x-ligandry"]["rules"]} == {"CG-NO-SIGNATURE", "CG-NOT-DOCKING", "CG-RESEARCH-ONLY", "CG-SMALL-GPU"}
    assert ENGINE.defaults() == {k: v for k, v in DEFAULTS.items() if v is not None}
    requires = props["readout"]["x-ligandry"]["requires"][0]
    assert annotations.holds(requires, {"readout": "response_strength"}) and not annotations.holds(requires, {"readout": "signature"})
    assert annotations.holds(requires, {"readout": "signature", "up_genes": "TP53"})


def test_the_two_preset_tables_agree_and_a_preset_values_match_what_the_planner_applies():
    from ligandry.plan.presets import CELLGEMMA_PRESETS, preset_values
    card = {p.id: p.values for p in presets.presets_for("cellgemma")}
    assert card == CELLGEMMA_PRESETS == {"balanced": {"n_samples": 1}, "max_accuracy": {"n_samples": 5}}
    assert all(preset_values("cellgemma", name) == values for name, values in card.items()) and preset_values("cellgemma", "fast_triage") == {}
    assert presets.match("cellgemma", {"n_samples": 5}, ENGINE.defaults()) == "max_accuracy" and presets.match("cellgemma", {}, ENGINE.defaults()) == "balanced"
    assert presets.match("cellgemma", {"n_samples": 2}, ENGINE.defaults()) is None
    assert presets.expand("cellgemma", "max_accuracy") == {"n_samples": 5}


def test_the_rules_fire_from_their_inputs_and_only_then():
    assert {n["code"] for n in rules.check("cellgemma", rules.Context())} == {"CG-NOT-DOCKING", "CG-RESEARCH-ONLY"}
    blocked = rules.check("cellgemma", rules.Context(params={"readout": "signature", "up_genes": " , "}))
    assert blocked[0]["code"] == "CG-NO-SIGNATURE" and blocked[0]["severity"] == "blocker" and blocked[0]["fixes"][0]["patch"] == [
        {"op": "replace", "path": "/readout", "value": "response_strength"}]
    assert "CG-NO-SIGNATURE" not in {n["code"] for n in rules.check("cellgemma", rules.Context(params={"readout": "signature", "down_genes": "MYC"}))}
    assert rules.blockers("cellgemma", rules.Context()) == []
    codes = {n["code"] for n in rules.check("cellgemma", rules.Context(gpu_memory_gb=17.9))}
    assert "CG-SMALL-GPU" in codes and "CG-SMALL-GPU" not in {n["code"] for n in rules.check("cellgemma", rules.Context(gpu_memory_gb=18.0))}
    for note in rules.check("cellgemma", rules.Context(params={"readout": "signature"}, gpu_memory_gb=8.0)):
        api_engines.NoticeOut.model_validate(note)


# ---- detection, command and environment ---------------------------------------------------------------------------------------------
def test_detection_needs_the_environment_and_every_model_file_with_its_size(installed):
    status = ENGINE.detect(installed.prefix)
    assert status.installed is True and status.executable == installed.python and status.version == cg.MODEL_VERSION and status.message == ""
    empty = installed.tmp / "nothing"
    assert ENGINE.detect(empty) == EngineStatus(False, message="component not installed")
    (installed.model / "controls_sample.json").write_text("short")
    broken = ENGINE.detect(installed.prefix)
    assert broken.installed is False and broken.executable == installed.python
    assert broken.message.startswith("model files missing or incomplete: wrong size: controls_sample.json")
    (installed.model / "controls_sample.json").unlink()
    (installed.model / "decoders" / "tahoe" / "config.json").unlink()
    assert "missing: controls_sample.json; missing: decoders/tahoe/config.json" in ENGINE.detect(installed.prefix).message


def test_detection_against_the_real_table_names_the_missing_files(tmp_path):
    prefix = tmp_path / "prefix"
    (prefix / "envs" / "cellgemma" / "bin").mkdir(parents=True)
    (prefix / "envs" / "cellgemma" / "bin" / "python").write_text("")
    status = ENGINE.detect(prefix)
    assert status.installed is False and "missing: config.json" in status.message and "(and 18 more)" in status.message


def test_the_probe_starts_the_environment_and_reads_its_versions_and_the_environment_keeps_the_model_offline():
    cmd = CellGemma().probe_command(Path("/p/envs/cellgemma/bin/python"))
    assert cmd[0] == "/p/envs/cellgemma/bin/python" and cmd[1] == "-c" and "import importlib.metadata as m, torch, transformers" in cmd[2]
    assert ENGINE.parse_version("CellGemma runtime: torch 2.10.0 transformers 5.26.0") == f"{cg.MODEL_VERSION} (torch 2.10.0, transformers 5.26.0)"
    assert ENGINE.parse_version("something else") is None and ENGINE.parse_version(None) is None
    env = ENGINE.environment(Path("/p"))
    assert env["HF_HUB_OFFLINE"] == "1" and env["TRANSFORMERS_OFFLINE"] == "1" and env["TOKENIZERS_PARALLELISM"] == "false"


def test_the_command_runs_the_worker_in_the_engine_environment_and_the_plan_can_preview_it(installed):
    batch = batch_of(installed)
    cmd = ENGINE.build_batch_command(batch, installed.python)
    assert cmd == [str(installed.python), str(Path(sys.modules["ligandry.engines.cellgemma"].__file__).with_name("cellgemma_worker.py")),
                   "--request", str(batch.workdir / "request.json"), "--workdir", str(batch.workdir),
                   "--model-dir", str(installed.prefix / "components" / "cellgemma" / "model")]
    preview = ENGINE.build_batch_command(BatchSpec(Path("<receptor>"), [], Path("<workdir>"), None, {}), Path("<cellgemma>"))
    assert preview[0] == "<cellgemma>" and preview[-1] == "<prefix>/components/cellgemma/model" and preview[3] == "<workdir>/request.json"
    assert Path(cmd[1]).is_file()


# ---- the request --------------------------------------------------------------------------------------------------------------------
def test_the_request_carries_every_setting_and_the_molecules_and_clears_what_an_earlier_attempt_left(installed):
    batch = batch_of(installed, n_samples=3, dataset="sciplex", concentration=2, readout="signature", up_genes="tp53 myc", down_genes="egfr",
                     temperature=0.5, max_new_tokens=100, precision="4bit", max_gpu_memory_gb=6, device=1, save_expression=False, cell_index=2)
    stale = batch.workdir / "aspirin"
    stale.mkdir(parents=True)
    for name in ("response.json", "error.json", "predicted_lfc.csv"):
        (stale / name).write_text("old")
    ENGINE.prepare_batch(batch)
    assert not any((stale / n).exists() for n in ("response.json", "error.json", "predicted_lfc.csv"))
    request = json.loads((batch.workdir / "request.json").read_text())
    assert request == {"schema": 1, "dataset": "sciplex", "concentration": 2, "concentration_unit": "uM", "cell_index": 2, "baseline_file": None,
                       "readout": "signature", "up_genes": ["TP53", "MYC"], "down_genes": ["EGFR"], "temperature": 0.5, "max_new_tokens": 100, "n_samples": 3,
                       "seed": 11, "precision": "4bit", "max_gpu_memory_gb": 6, "device": 1, "save_expression": False,
                       "ligands": [{"name": "aspirin", "smiles": ASPIRIN}, {"name": "caffeine", "smiles": CAFFEINE}]}
    ENGINE.prepare_batch(batch_of(installed))
    defaults = json.loads((batch.workdir / "request.json").read_text())
    assert defaults["dataset"] == "tahoe" and defaults["concentration"] == 0.5 and defaults["n_samples"] == 1 and defaults["readout"] == "response_strength"
    assert defaults["precision"] == "auto" and defaults["temperature"] == 0.7 and defaults["max_new_tokens"] == 8192 and defaults["device"] == 0


def test_settings_the_engine_cannot_run_with_are_refused_in_words(installed):
    good = {"dataset": "tahoe"}
    assert ENGINE.check_params(good) == [] and ENGINE.check_params({}) == [] and ENGINE.check_params({"seed": None, "baseline_file": None}) == []
    cases = [({"dataset": "k562"}, "not 'k562'"), ({"concentration": 0}, "above zero"), ({"concentration": "x"}, "not a number"),
             ({"cell_index": -1}, "0 or more"), ({"baseline_file": "/no/such.csv"}, "was not found"), ({"readout": "binding"}, "must be one of"),
             ({"readout": "signature"}, "at least one gene"), ({"readout": "signature", "up_genes": " ; "}, "at least one gene"),
             ({"n_samples": 0}, "1 or more"), ({"temperature": 0}, "above 0"), ({"temperature": 3}, "at most 2"), ({"max_new_tokens": 0}, "1 token"),
             ({"precision": "fp8"}, "precision must be"), ({"max_gpu_memory_gb": -1}, "above 0")]
    for params, message in cases:
        problems = ENGINE.check_params(params)
        assert len(problems) == 1 and message in problems[0], (params, problems)
    assert ENGINE.check_params({"readout": "signature", "down_genes": "MYC"}) == []
    with pytest.raises(ValueError, match="at least one gene"):
        ENGINE.prepare_batch(BatchSpec(Path("r"), [Ligand("a", "CCO")], Path("/tmp/never"), None, {"readout": "signature"}))


# ---- the whole adapter against the worker in test mode ------------------------------------------------------------------------------
def test_a_batch_goes_through_the_command_the_worker_and_back_into_results(installed):
    names = ("aspirin", "caffeine", "bad one")
    batch = batch_of(installed, names=names, n_samples=2)
    batch.ligands[2] = Ligand("bad one", "CC O")
    results, done = run_batch(installed, batch)
    assert [r.ligand for r in results] == list(names) and all(r.engine == "cellgemma" for r in results)
    good = results[0]
    assert good.error is None and good.score is not None and good.score > 0 and good.score_direction == "higher_better" and good.pose_path is None
    assert good.score == good.extras["response_strength"] and good.extras["n_samples"] == 2.0 and good.extras["seconds"] >= 0
    assert good.extras["n_up"] > 0 and good.extras["n_down"] > 0 and good.extras["precision_used"] == "stub" and "signature_score" not in good.extras
    details = good.extras["_details"]
    assert details["stub"] is True and details["dataset"] == "tahoe" and details["concentration_uM"] == 0.5 and details["engine_version"] == cg.MODEL_VERSION
    assert details["readout"] == "response_strength" and len(details["seeds"]) == 2 and details["response"] == "aspirin/response.json"
    assert details["notices"][0]["id"] == "CG-STUB" and "not a prediction" in details["notices"][0]["title"] and details["notices"][0]["subject"] == {"kind": "ligand", "id": "aspirin"}
    assert results[1].score != good.score and results[1].error is None
    bad = results[2]
    assert bad.score is None and "must not contain spaces" in bad.error and bad.extras["_details"]["code"] == "E_CELLGEMMA_REQUEST" and bad.pose_path is None
    events = [json.loads(line) for line in done.stdout.splitlines()]
    assert [e["event"] for e in events if e["event"].startswith("ligand_")] == ["ligand_start", "ligand_done", "ligand_start", "ligand_done", "ligand_start", "ligand_error"]


def test_the_signature_readout_scores_the_genes_the_person_named(installed):
    names = ["g01", "g02", "g03"]
    results, _ = run_batch(installed, batch_of(installed, names=("aspirin",), readout="signature", up_genes="g01,g02", down_genes="g03"))
    r = results[0]
    assert r.error is None and r.score == r.extras["signature_score"] and "response_strength" in r.extras and r.extras["_details"]["readout"] == "signature"
    plain, _ = run_batch(installed, batch_of(installed, names=("aspirin",)))
    assert plain[0].score == plain[0].extras["response_strength"] and "signature_score" not in plain[0].extras
    assert r.score != plain[0].score


def test_a_missing_or_damaged_or_empty_answer_becomes_a_result_with_its_reason(installed):
    batch = batch_of(installed)
    ENGINE.prepare_batch(batch)
    nothing = ENGINE.parse_batch(batch, "")
    assert all(r.score is None and "wrote no answer" in r.error and r.extras["_details"]["code"] == "NO_OUTPUT" for r in nothing)
    (batch.workdir / "aspirin").mkdir(exist_ok=True)
    (batch.workdir / "aspirin" / "response.json").write_text("{not json")
    (batch.workdir / "caffeine").mkdir(exist_ok=True)
    (batch.workdir / "caffeine" / "response.json").write_text(json.dumps({"readouts": {"response_strength": None, "signature_score": 1.0}, "samples": []}))
    damaged = ENGINE.parse_batch(batch, "")
    assert "damaged" in damaged[0].error and damaged[0].extras["_details"]["code"] == "BAD_OUTPUT"
    assert "did not report the response strength" in damaged[1].error and damaged[1].extras["_details"]["code"] == "NO_READOUT"
    (batch.workdir / "caffeine" / "error.json").write_text(json.dumps({"error": "CUDA out of memory", "code": "E_CELLGEMMA_MOLECULE", "traceback_tail": ["a", "b"]}))
    crashed = ENGINE.parse_batch(batch, "")[1]
    assert crashed.error == "CUDA out of memory" and crashed.extras["_details"] == {"code": "E_CELLGEMMA_MOLECULE", "raw": "a\nb", "engine_version": cg.MODEL_VERSION}


def test_after_a_stop_only_the_molecules_that_were_written_completely_are_kept(installed):
    batch = batch_of(installed, names=("aspirin", "caffeine", "ibuprofen"))
    ENGINE.prepare_batch(batch)
    assert ENGINE.parse_partial(batch) == []
    results, _ = run_batch(installed, batch_of(installed, names=("aspirin",)))
    (batch.workdir / "caffeine").mkdir(exist_ok=True)
    (batch.workdir / "caffeine" / "response.json.tmp").write_text("{")                       # a write that was cut off is never an answer
    kept = ENGINE.parse_partial(batch)
    assert [r.ligand for r in kept] == ["aspirin"] and kept[0].score == results[0].score


def test_the_runner_counts_each_molecule_as_it_finishes_from_the_workers_lines():
    log = ENGINE.log_reader()
    assert log.feed("Loading checkpoint shards: 100%") == [] and log.feed("{not json") == [] and log.feed("") == []
    start = log.feed(json.dumps({"event": "ligand_start", "ligand": "aspirin", "index": 0}))
    assert start[0].kind == "started" and log.current_ligand == "aspirin"
    done = log.feed(json.dumps({"event": "ligand_done", "ligand": "aspirin", "seconds": 12.5}))
    assert done[0].kind == "finished" and done[0].ligand == "aspirin" and done[0].seconds == 12.5
    failed = log.feed(json.dumps({"event": "ligand_error", "ligand": "bad", "error": "boom", "seconds": 0.1}))
    assert failed[0].kind == "finished" and failed[0].text == "boom"
    assert log.feed(json.dumps({"event": "warning", "message": "slow"})) == [] and log.warnings == ["slow"]


def test_the_single_molecule_api_is_a_batch_of_one(installed):
    job = JobSpec(Path("rec.pdb"), Ligand("aspirin", ASPIRIN), installed.tmp / "one", None, {"seed": 3, "n_samples": 1})
    ENGINE.prepare(job)
    cmd = ENGINE.build_command(job, installed.python)
    assert subprocess.run(cmd, capture_output=True, text=True, timeout=120).returncode == 0
    result = ENGINE.parse(job, "")
    assert result.ligand == "aspirin" and result.error is None and result.score > 0


# ---- the planner ---------------------------------------------------------------------------------------------------------------------
class FakeDock(Engine):
    """A docking-like engine for a mixed plan: it reads the protein and holds it rigid."""
    id, name, component, capabilities = "fakedock", "Fake dock", "fakedock", frozenset()

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        return [str(executable), "-c", "print('SCORE -1')"]

    def parse(self, job, stdout):
        return Result(job.ligand.name, self.id, score=-1.0)


@pytest.fixture
def planner(installed, monkeypatch):
    register(FakeDock())
    (installed.tmp / "rec.pdb").write_text("ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\n")
    yield installed
    REGISTRY.pop("fakedock", None)


def plan_for(planner, engines, ligands=None, **extra):
    from ligandry.plan.models import Draft
    from ligandry.plan.plan import PlanContext, compute_plan

    ligands = ligands or [Ligand("aspirin", ASPIRIN), Ligand("caffeine", CAFFEINE), Ligand("ibuprofen", "CC(C)Cc1ccc(cc1)C(C)C(=O)O")]
    draft = Draft(**{"name": "t", "target": {"path": str(planner.tmp / "rec.pdb")}, "molecules": {"library_id": "0123456789ab"}, "engines": engines, **extra})
    ctx = PlanContext(prefix=planner.prefix, data_dir=planner.tmp / "data", start_jobs=False, load_library=lambda _: (ligands, "sha", "Three drugs"))
    return compute_plan(draft, ctx)[0]


def test_a_cell_response_screen_plans_without_a_pocket_and_says_it_does_not_dock(planner):
    plan = plan_for(planner, [{"id": "cellgemma"}])
    assert plan.valid and plan.can_start and not plan.blockers and plan.box is None
    assert plan.sentence_plain.startswith("Predicting how cells respond to 3 molecules with CellGemma (Balanced).") and "Docking" not in plan.sentence_plain
    assert "The protein is not used." in plan.sentence_plain and "pocket" not in plan.sentence_plain and "rigid" not in plan.sentence_plain
    assert plan.sentence_past.startswith("Predicted how cells responded to 3 molecules") and plan.target.sentence == "The protein is not used."
    codes = {n.code for n in plan.notices}
    assert "X-REC-RIGID" not in codes and "X-NOT-VERIFIED" in codes and "E_ENGINE_PARAMS" not in codes
    assert plan.readiness["target"].text.endswith("not used by the chosen engines.") and plan.readiness["pocket"].status == "note"
    engine = plan.engines[0]
    assert (engine.id, engine.status, engine.reads_file, engine.protein, engine.evidence) == ("cellgemma", "ready", "smiles", "The protein is not used.", "unverified")
    assert engine.molecule.startswith("The molecule is read as a SMILES string") and engine.estimate.seconds is None and engine.estimate.evidence == "unverified"
    assert engine.command[0] == "<cellgemma>" and engine.command[-1] == "<prefix>/components/cellgemma/model" and engine.preset.id == "balanced"
    assert engine.params["n_samples"] == 1 and engine.effective_params["n_samples"].provenance == "preset" and engine.limits is None
    assert "predicted how a cell's gene expression responds to each molecule" in plan.methods and "Docking used" not in plan.methods
    assert "given to the model as its SMILES string" in plan.methods and "held rigid" not in plan.methods and "Meeko" not in plan.methods
    assert plan.estimates.seconds is None and plan.estimates.evidence == "unverified"


def test_a_preset_alone_sets_the_number_of_samples_the_card_promises(planner):
    plan = plan_for(planner, [{"id": "cellgemma", "preset": "max_accuracy"}])
    assert plan.engines[0].preset.id == "max_accuracy" and plan.engines[0].params["n_samples"] == 5
    assert plan.engines[0].effective_params["n_samples"].provenance == "preset"
    custom = plan_for(planner, [{"id": "cellgemma", "preset": "max_accuracy", "params": {"n_samples": 2}}])
    assert custom.engines[0].params["n_samples"] == 2 and custom.engines[0].preset.diff == [{"key": "n_samples", "preset": 5, "value": 2}]


def test_settings_the_engine_cannot_run_with_block_the_plan_with_a_reason(planner):
    plan = plan_for(planner, [{"id": "cellgemma", "params": {"readout": "signature"}}])
    # the rule of the engine says it, with its fix (back to the response strength), and the engine's own check does not say it twice
    assert not plan.can_start and [b.code for b in plan.blockers] == ["CG-NO-SIGNATURE"] and "at least one gene" in plan.blockers[0].title
    assert plan.blockers[0].subject.id == "cellgemma" and plan.blockers[0].fixes and plan.engines[0].status == "blocked"
    assert plan.start_label.startswith("Start blocked: ") and "at least one gene" in plan.start_label
    fixed = plan_for(planner, [{"id": "cellgemma", "params": {"readout": "signature", "up_genes": "TP53"}}])
    assert fixed.can_start and not fixed.blockers
    missing = plan_for(planner, [{"id": "cellgemma", "params": {"baseline_file": str(planner.tmp / "nope.csv")}}])
    assert not missing.can_start and "was not found" in missing.blockers[0].title
    both = plan_for(planner, [{"id": "cellgemma", "params": {"readout": "signature", "n_samples": 0}}])
    # the signature is said once, by the rule; an out-of-range number is said by the engine's own check (the schema's minimum says it too, in its own words)
    assert sorted({b.code for b in both.blockers}) == ["CG-NO-SIGNATURE", "E_ENGINE_PARAMS", "E_PARAM_INVALID"]
    assert "must be 1 or more" in next(b.title for b in both.blockers if b.code == "E_ENGINE_PARAMS")


def test_a_plan_that_mixes_docking_and_cell_response_keeps_each_engines_own_wording(planner):
    plan = plan_for(planner, [{"id": "fakedock"}, {"id": "cellgemma"}])
    assert plan.sentence_plain.startswith("Docking 3 molecules") and "The protein is held rigid." in plan.sentence_plain
    assert "X-REC-RIGID" in {n.code for n in plan.notices} and plan.target.sentence == "The protein is held rigid."
    # the Methods name an engine with the version of its build when it is known (`engine_label`): "CellGemma e4b-6212145 predicted how ..."
    assert "Docking used Fake dock" in plan.methods and re.search(r"CellGemma( \S+)? predicted how a cell's gene expression responds", plan.methods)
    assert plan.readiness["target"].text.endswith("held rigid.")
    assert {e.id: e.protein for e in plan.engines}["cellgemma"] == "The protein is not used." and {e.id: e.protein for e in plan.engines}["fakedock"] == "The protein is held rigid."


def test_planning_without_the_environment_blocks_with_an_install_fix(planner):
    (planner.python).unlink()
    plan = plan_for(planner, [{"id": "cellgemma"}])
    assert not plan.can_start and plan.blockers[0].code == "E_ENGINE_NOT_INSTALLED" and plan.blockers[0].fixes[0].component == "cellgemma"
    assert plan.engines[0].status == "not_installed"


# ---- a whole screen through the API ------------------------------------------------------------------------------------------------------
def wait_done(c, rid, timeout=90):
    t0 = time.time()
    while time.time() - t0 < timeout:
        run = c.get(f"/api/runs/{rid}").json()
        if run["status"] in ("done", "failed", "stopped"):
            return run
        time.sleep(0.1)
    raise AssertionError("the run did not finish")


@pytest.fixture
def finished(installed):
    c = make_client(app)
    (installed.tmp / "rec.pdb").write_text("ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\nEND\n")
    body = {"name": "cells", "receptor": str(installed.tmp / "rec.pdb"), "engines": [{"engine_id": "cellgemma", "params": {"n_samples": 2, "seed": 5}}],
            "ligands": [{"name": "aspirin", "smiles": ASPIRIN}, {"name": "caffeine", "smiles": CAFFEINE}, {"name": "broken", "smiles": "CC O"}]}
    r = c.post("/api/runs", json=body)
    assert r.status_code == 201, r.text
    rid = r.json()["id"]
    return SimpleNamespace(client=c, rid=rid, doc=wait_done(c, rid), tmp=installed.tmp)


def test_a_screen_started_from_a_plan_keeps_the_plans_words_through_the_run_and_its_record(installed):
    c = make_client(app)
    (installed.tmp / "rec.pdb").write_text("ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\nEND\n")
    draft = {"name": "cells", "target": {"path": str(installed.tmp / "rec.pdb")}, "engines": [{"id": "cellgemma", "params": {"n_samples": 2}}],
             "molecules": {"ligands": [{"name": "aspirin", "smiles": ASPIRIN}, {"name": "caffeine", "smiles": CAFFEINE}]}}
    answer = c.post("/api/plan", json={"draft": draft, "wait": True})
    assert answer.status_code == 200, answer.text
    plan = answer.json()
    assert plan["can_start"] is True, plan["start_label"]
    assert plan["sentence_plain"].startswith("Predicting how cells respond to 2 molecules with CellGemma") and plan["engines"][0]["protein"] == "The protein is not used."
    started = c.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert started.status_code == 201, started.text
    rid = started.json()["id"]
    doc = wait_done(c, rid)
    assert doc["status"] == "done" and doc["counts"] == {"done": 2, "failed": 0, "skipped": 0}
    # a run started from a plan keeps the sentence the person approved (future tense), exactly as a docking run does
    assert doc["sentence_plain"] == plan["sentence_plain"] and doc["banner"]["protein"] == "Protein not used"
    rows = {r["ligand"]: r for r in c.get(f"/api/runs/{rid}/results?limit=10").json()["rows"]}
    assert all(r["engines"]["cellgemma"]["extras"]["n_samples"]["value"] == 2.0 for r in rows.values())
    record = c.get(f"/api/runs/{rid}/record").json()
    assert record["sentence_plain"].startswith("Predicted how cells responded to 2 molecules with CellGemma") and record["sentence_as_approved_plain"] == plan["sentence_plain"]
    methods = (record.get("plan") or {}).get("methods") or ""
    assert "predicted how a cell's gene expression responds to each molecule" in methods and "Docking used" not in methods and "held rigid" not in methods
    assert [e["id"] for e in record["plan"]["engines"]] == ["cellgemma"] and record["plan"]["engines"][0]["evidence"] == "unverified"


def test_the_run_document_describes_a_screen_that_predicted_cells_and_docked_nothing(finished):
    doc, c, rid = finished.doc, finished.client, finished.rid
    assert doc["status"] == "done" and doc["counts"] == {"done": 2, "failed": 1, "skipped": 0}
    assert doc["sentence_plain"] == "Predicted how cells responded to 3 molecules with CellGemma." and doc["banner"]["protein"] == "Protein not used"
    lane = doc["engines_by_id"]["cellgemma"]
    assert lane["state"] == "done" and doc["engines"][0]["source"] == "engine_log" and doc["engines"][0]["done"] == 2 and doc["engines"][0]["failed"] == 1
    assert doc["problems"] == 1 and doc["record_hash"] and len(doc["record_hash"]) == 64
    assert c.get(f"/api/runs/{rid}/ledger").status_code == 200


def test_results_rows_have_scores_extras_and_no_pose(finished):
    c, rid = finished.client, finished.rid
    page = c.get(f"/api/runs/{rid}/results?limit=10").json()
    rows = {r["ligand"]: r for r in page["rows"]}
    assert set(rows) == {"aspirin", "caffeine", "broken"}
    cell = rows["aspirin"]["engines"]["cellgemma"]
    assert cell["status"] == "done" and cell["score"]["state"] == "value" and cell["score"]["unit"] == "log-fold change" and cell["score"]["direction"] == "higher_better"
    assert cell["best_pose_id"] is None and cell["receptor_mode"] == "not_used" and cell["cofactors_excluded"] is False
    assert cell["extras"]["n_samples"]["value"] == 2.0 and cell["extras"]["response_strength"]["value"] == cell["score"]["value"]
    assert cell["extras"]["n_up"]["unit"] == "genes" and cell["extras"]["seconds"]["unit"] == "s" and "precision_used" not in cell["extras"]
    broken = rows["broken"]["engines"]["cellgemma"]
    assert broken["status"] == "failed" and "must not contain spaces" in broken["message"] and broken["score"]["state"] == "failed"
    ranks = {n: r["rank"] for n, r in rows.items() if r["rank"] is not None}
    assert set(ranks) == {"aspirin", "caffeine"} and sorted(ranks.values()) == [1, 2]
    envelope = c.get(f"/api/runs/{rid}/results").json()
    flat = {r["ligand"]: r for r in envelope["results"]}
    assert flat["aspirin"]["pose_path"] is None and flat["aspirin"]["pose"] is None and flat["aspirin"]["poses_url"] is None
    assert flat["aspirin"]["score_figure"]["unit"] == "log-fold change" and flat["aspirin"]["receptor_mode"] == "not_used"
    assert flat["aspirin"]["extras"]["n_samples"] == 2.0


def test_the_molecule_page_the_pose_list_and_the_validity_report_say_there_is_no_pose(finished):
    c, rid = finished.client, finished.rid
    detail = c.get(f"/api/runs/{rid}/results/aspirin")
    assert detail.status_code == 200
    one = detail.json()["engines"]["cellgemma"]
    assert one["status"] == "done" and one["score"]["value"] > 0 and one["receptor_mode"] == "not_used" and one.get("best_pose_id") is None
    poses = c.get(f"/api/runs/{rid}/results/aspirin/poses")
    assert poses.status_code == 200 and poses.json()["engines"]["cellgemma"]["available"] is False
    assert "no pose" in poses.json()["engines"]["cellgemma"]["reason"] and poses.json()["engines"]["cellgemma"]["native_format"] == "none"
    validity = c.get(f"/api/runs/{rid}/results/aspirin/validity")
    assert validity.status_code == 200 and validity.json()["engines"]["cellgemma"]["state"] == "not_applicable"
    assert validity.json()["engines"]["cellgemma"]["code"] == "VAL-NO-POSES"
    explain = c.get(f"/api/runs/{rid}/results/aspirin/explain?field=cellgemma.score")
    assert explain.status_code == 200 and explain.json()["figure"]["value"] == one["score"]["value"]
    for pose_only in ("energy", "contacts"):                                        # pose questions get an answer in words, never a server error
        reply = c.get(f"/api/runs/{rid}/results/aspirin/{pose_only}")
        assert reply.status_code in (200, 404, 409, 422), (pose_only, reply.status_code, reply.text[:200])
    assert c.get(f"/api/runs/{rid}/poses/{one.get('best_pose_id') or 'nothing-1'}").status_code in (404, 409, 422)
    listing = next(r for r in c.get("/api/runs").json() if r["id"] == rid)
    assert listing["engines"] == ["cellgemma"] and listing["molecules"] == 3 and c.get(f"/api/runs/{rid}/log").status_code == 200


def test_summary_aggregates_ranking_and_tables_cope_with_an_engine_that_has_no_poses(finished):
    c, rid = finished.client, finished.rid
    summary = c.get(f"/api/runs/{rid}/results/summary")
    assert summary.status_code == 200
    per_engine = summary.json()["per_engine"]["cellgemma"]
    assert per_engine["receptor_mode"] == "not_used" and summary.json()["cofactor_warnings"] == []
    assert c.get(f"/api/runs/{rid}/results/aggregates").status_code == 200
    assert c.get(f"/api/runs/{rid}/ranking").status_code == 200
    csv = c.get(f"/api/runs/{rid}/results.csv")
    assert csv.status_code == 200 and "cellgemma.score" in csv.text.splitlines()[0] and "aspirin" in csv.text
    xlsx = c.get(f"/api/runs/{rid}/results.xlsx")
    assert xlsx.status_code == 200 and xlsx.content[:2] == b"PK"


def test_the_report_the_record_and_the_export_bundle_cite_the_model_and_claim_no_docking(finished):
    c, rid = finished.client, finished.rid
    report = c.get(f"/api/runs/{rid}/report")
    assert report.status_code == 200 and "Predicted how cells responded to 3 molecules" in report.text and "Protein not used" in report.text
    assert "log-fold change" in report.text and "Docked 3" not in report.text
    record = c.get(f"/api/runs/{rid}/record").json()
    assert record["observed"]["counts"] == {"done": 2, "failed": 1, "skipped": 0} and "cellgemma" in json.dumps(record)
    created = c.post(f"/api/runs/{rid}/exports", json={"include": {"citations_bibtex": True}})
    assert created.status_code == 202, created.text
    eid = created.json()["export_id"]
    for _ in range(600):
        state = c.get(f"/api/exports/{eid}").json()
        if state["status"] in ("ready", "failed"):
            break
        time.sleep(0.05)
    assert state["status"] == "ready", state
    z = zipfile.ZipFile(io.BytesIO(c.get(state["download_url"]).content))
    names = z.namelist()
    prefix = names[0].split("/")[0]
    assert f"{prefix}/table.csv" in names and f"{prefix}/record.json" in names and f"{prefix}/citations.bib" in names
    assert "googledeepmind2026cellgemma" in z.read(f"{prefix}/citations.bib").decode()
    assert "cellgemma.score" in z.read(f"{prefix}/table.csv").decode().splitlines()[0]
    assert not [n for n in names if n.endswith((".pdbqt", ".sdf", ".pdb", "load.pml"))], names       # no pose, so no structure files travel


def test_the_worker_files_of_every_molecule_stay_in_the_run_folder(finished):
    from ligandry.api.runstate import run_dir
    batch = next((run_dir(finished.rid) / "cellgemma").glob("batch_*"))
    assert (batch / "request.json").is_file() and (batch / "aspirin" / "predicted_lfc.csv").is_file() and (batch / "broken" / "error.json").is_file()
    doc = json.loads((batch / "aspirin" / "response.json").read_text())
    assert doc["stub"] is True and doc["ligand"] == "aspirin" and len(doc["samples"]) == 2 and doc["samples"][0]["seed"] == cg.derive_seed(5, "aspirin", 0)
    assert json.loads((batch / "request.json").read_text())["n_samples"] == 2


# ---- every generic path that used to assume a pose or a receptor -----------------------------------------------------------------------------------
def test_a_result_without_a_receptor_use_or_a_pose_is_described_honestly_by_the_shared_helpers():
    from ligandry import poses
    prov = poses.engine_receptor_provenance("cellgemma", receptor_text="HETATM 1 ZN ZN A 1 0 0 0")
    assert prov == {"receptor_mode": "not_used", "cofactors_excluded": False, "excluded_cofactors": [], "waters_excluded": False}
    assert poses.engine_receptor_provenance("boltz2")["receptor_mode"] == "sequence_only" and poses.engine_receptor_provenance("gnina")["receptor_mode"] == "holo"
    listing = poses.list_poses({"engine": "cellgemma", "status": "done", "ligand": "a", "pose_path": None})
    assert listing["available"] is False and listing["poses"] == [] and "no pose" in listing["reason"] and poses.NATIVE_FORMAT["cellgemma"] == "none"
    assert poses.list_poses({"engine": "cellgemma", "status": "failed", "ligand": "a", "error": "x"})["available"] is False


def test_the_score_is_named_after_the_readout_that_was_chosen():
    from ligandry.results import SCORE_META, ResultsTable, score_metadata
    assert SCORE_META["cellgemma"]["unit"] == "log-fold change" and score_metadata("cellgemma")["label"] == "CellGemma response strength"
    run = {"status": "done", "config": {"engines": [{"engine_id": "cellgemma", "params": {"readout": "signature"}}]}}
    assert score_metadata("cellgemma", run)["label"] == "CellGemma signature match"
    assert score_metadata("cellgemma", {}, {"meta": {"readout": "signature"}})["label"] == "CellGemma signature match"
    row = {"ligand": "a", "engine": "cellgemma", "status": "done", "score": 0.4, "direction": "higher_better", "extras": {"n_up": 12.0}, "pose_path": None, "meta": {}}
    table = ResultsTable({"status": "done", "config": {"engines": ["cellgemma"]}}, [row])
    cell = table.rows[0]["engines"]["cellgemma"]
    assert cell["has_pose"] is False and cell["pose_id"] is None and cell["score"]["value"] == 0.4 and table.rows[0]["has_pose"] is False
    assert cell["extras"]["n_up"]["unit"] == "genes" and cell["receptor_mode"] == "not_used"


def test_rescoring_refuses_a_cell_response_result_in_words():
    from ligandry.rescore import UNSUPPORTED_RESCORE_REASONS
    assert "no pose" in UNSUPPORTED_RESCORE_REASONS["cellgemma"] and "rescore" in UNSUPPORTED_RESCORE_REASONS["cellgemma"]


def test_a_campaign_collapses_water_treatments_for_an_engine_that_never_reads_the_protein():
    from ligandry.campaigns import ENGINE_WATER_SENSITIVITY, applicability_matrix
    treatments = [{"id": "dry", "waters": "remove"}, {"id": "wet", "waters": "keep"}]
    cells = applicability_matrix(treatments, ["autodock-gpu", "cellgemma"])
    assert ENGINE_WATER_SENSITIVITY["cellgemma"]["mode"] == "not_used"
    by = {(c["treatment_id"], c["engine_id"]): c for c in cells}
    assert by[("dry", "cellgemma")]["active"] and not by[("wet", "cellgemma")]["active"] and by[("wet", "cellgemma")]["deduplicated_to"] == "dry__cellgemma"
    assert by[("wet", "cellgemma")]["sensitivity_mode"] == "not_used" and "never reads the protein" in by[("wet", "cellgemma")]["rationale"]
    assert by[("wet", "autodock-gpu")]["active"] and by[("dry", "autodock-gpu")]["active"]


def test_the_citations_of_every_export_path_name_the_model_card_and_invent_no_paper():
    from ligandry import exports, record
    for text, bibtex in (exports.CITATIONS["cellgemma"], (record.CITATIONS["cellgemma"]["text"], record.CITATIONS["cellgemma"]["bibtex"])):
        assert "Google DeepMind" in text and "huggingface.co/google/cellgemma-e4b" in text and "huggingface.co/google/cellgemma-e4b" in bibtex
        assert "cites no paper" in text and bibtex.startswith("@misc{") and "doi" not in bibtex.lower() and "journal" not in bibtex
    assert record.CITATIONS["cellgemma"]["engine"] == "CellGemma"


def test_consensus_recipes_stay_docking_only_while_the_words_for_a_chosen_term_exist():
    from ligandry.engines.presets import RECIPES, TERM_LABELS, formula, Recipe
    from ligandry.consensus import Term
    assert not any(t.source.startswith("cellgemma.") for r in RECIPES for t in r.terms)
    assert "cellgemma.score" in TERM_LABELS and "log-fold change" in TERM_LABELS["cellgemma.response_strength"][1]
    assert "CellGemma response strength" in formula(Recipe("x", "x", (Term("cellgemma.response_strength", 1.0, higher_better=True),)))


def test_the_html_methods_fallback_says_the_protein_was_not_used():
    from ligandry import report
    table = SimpleNamespace(engines=["cellgemma"])
    text = report._methods({"sentence_plain": "S.", "versions": {}}, table, {"config": {}})
    assert text.endswith("The protein was not used.") and "held rigid" not in text
    mixed = report._methods({"sentence_plain": "S.", "versions": {}}, SimpleNamespace(engines=["gnina", "cellgemma"]), {"config": {}})
    assert "The protein was held rigid. cellgemma did not use the protein" in mixed


# ---- install side -----------------------------------------------------------------------------------------------------------------------------
def test_the_goal_card_and_the_full_profile_include_the_component():
    assert PROFILES["cellgemma"] == ["core", "rdkit-meeko", "cellgemma"] and "cellgemma" in PROFILES["full"] and "cellgemma" not in PROFILES["hpc-worker"]
    assert PROFILE_ENGINE["cellgemma"] == "cellgemma" and "does not dock" in PROFILE_TITLES["cellgemma"][1]
    catalog = Catalog.load()
    assert [c.id for c in catalog.resolve(["cellgemma"])] == ["core", "cellgemma"]
    from ligandry.system import GPU, SystemInfo
    laptop = SystemInfo(os="linux", distro="ubuntu", arch="x86_64", wsl=True, python="3.12.0", cpu_count=24, gpus=[GPU("RTX 5070", 8151, "592.02", "12.0")], tools={})
    resolved = resolve_profile("cellgemma", catalog, laptop)
    assert "cellgemma" in resolved.components and "rdkit-meeko" in resolved.components and not [d for d in resolved.dropped if d["id"] == "cellgemma"]
    old = SystemInfo(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12.0", cpu_count=8, gpus=[GPU("GTX 1080", 8192, "470.0", "6.1")], tools={})
    dropped = resolve_profile("cellgemma", catalog, old).dropped
    assert dropped and dropped[0]["id"] == "cellgemma" and "compute capability 7.5" in dropped[0]["reason"]
    arm = SystemInfo(os="linux", distro="ubuntu", arch="aarch64", wsl=False, python="3.12.0", cpu_count=8, gpus=[], tools={})
    assert resolve_profile("cellgemma", catalog, arm).dropped[0]["id"] == "cellgemma"


def test_the_installer_and_the_self_test_know_the_engine():
    from ligandry.api.install import EngineIds
    from ligandry.engines import describe, selftest
    from ligandry.installer.doctor import ENGINE_COMPONENTS
    from ligandry.installer.engine import SMOKE_TITLES
    assert "cellgemma" in EngineIds and ENGINE_COMPONENTS["cellgemma"] == "cellgemma" and SMOKE_TITLES["cellgemma"].startswith("Check that PyTorch")
    assert describe.ORDER[-1] == "cellgemma" and describe.SMOKE_IDS["cellgemma"] == "cellgemma-kernels" and selftest._TORCH_ENV["cellgemma"] == "cellgemma"
