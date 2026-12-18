"""`describe()`, the annotated schemas and the engine rules (UX_SPEC 4.4, 5.8, 7.1; API_CONTRACT 4.16, 4.17).

Every fact the Engines step renders comes from these documents, never from the page (L2). The tests validate the
documents against the contract's response models, pin the final copy, the preset values (including AutoDock-GPU's
free-bond buckets), the device index bases, the file each engine reads, and that every rule notice carries both its
instance `id` and its stable `code`. No engine limit is written here as a literal: limits come from the engine.
"""

import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from ligandry.api import engines as api_engines
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY
from ligandry.engines import annotations, presets, rules
from ligandry.engines.describe import ORDER, STATES, build_doc, smoke_test
from ligandry.engines.records import now, write_record
from ligandry.messages import load, notice

ENGINE_IDS = ("autodock-gpu", "gnina", "vina-gpu", "boltz2", "dynamicbind", "cellgemma")


@pytest.fixture
def scratch(tmp_path, monkeypatch):
    """An empty software prefix and its own data folder: nothing is installed, nothing real is touched."""
    prefix, data = tmp_path / "prefix", tmp_path / "data"
    prefix.mkdir()
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv("LIGANDRY_DATA", str(data))
    return SimpleNamespace(prefix=prefix, data=data)


def fake_system(cc="12.0", opencl=False, wsl=True, gpus=1):
    """Host facts the way `describe()` reads them (`ligandry.system.SystemInfo`), for a Blackwell WSL2 laptop by default."""
    gpu_list = [SimpleNamespace(name=f"Fake GPU {i}", compute_cap=cc, index=i) for i in range(gpus)]
    return SimpleNamespace(gpus=gpu_list, opencl_available=opencl, wsl=wsl, cpu_count=24)


# ---- the document ---------------------------------------------------------------------------------------------------
def test_every_engine_document_validates_against_the_contract(scratch):
    for engine_id in ENGINE_IDS:
        doc = build_doc(REGISTRY[engine_id], scratch.prefix, fake_system(), scratch.data)
        model = api_engines.EngineDoc.model_validate(doc)
        assert model.id == engine_id and model.schema_url == f"/api/engines/{engine_id}/schema"
        assert set(doc) == set(api_engines.EngineDoc.model_fields), "exactly the contract's fields, nothing undocumented"
        assert model.state in STATES and model.installed is False
        assert model.usable is False
        assert model.has_selftest == (model.id != "vina-gpu")
        assert model.health.ok is False and model.health.code == "E_NOT_INSTALLED"
        assert model.health.fixes and model.health.fixes[0].kind == "install"
        assert model.selftest is None and model.selftest_stale is False
        assert model.score.primary.direction in ("lower_better", "higher_better") and model.score.primary.unit is not None
        assert model.citation.url.startswith("https://doi.org/") and model.citation.bibtex.startswith("@article{") or (
            engine_id == "cellgemma" and model.citation.url == "https://huggingface.co/google/cellgemma-e4b" and model.citation.bibtex.startswith("@misc{"))
        for n in model.notices:
            assert n.id and n.code and n.title


def test_the_api_lists_engines_in_the_fixed_card_order(scratch):
    c = make_client(app)
    docs = c.get("/api/engines").json()
    assert [d["id"] for d in docs] == list(ORDER)
    one = c.get("/api/engines/gnina").json()
    assert one["id"] == "gnina" and one["needs_box"] == "box_or_reference"
    missing = c.get("/api/engines/nope")
    assert missing.status_code == 404 and missing.json()["code"] == "E_NOT_FOUND" and missing.json()["error"]["code"] == "E_NOT_FOUND"
    assert c.get("/api/engines?refresh=1").status_code == 200


def test_card_sentences_are_the_final_copy(scratch):
    docs = {e: build_doc(REGISTRY[e], scratch.prefix, None, scratch.data) for e in ENGINE_IDS}
    assert docs["autodock-gpu"]["protein"] == {"treatment": "rigid", "sentence": "The protein is held rigid."}
    assert docs["autodock-gpu"]["molecule"]["sentence"] == "The molecule's free bonds are searched."
    assert docs["autodock-gpu"]["card"]["what"].startswith("Tries many positions and shapes of each molecule")
    assert "0.2983" in docs["autodock-gpu"]["card"]["score"] and docs["autodock-gpu"]["torsional_term_kcal_per_bond"] == 0.2983
    assert docs["gnina"]["protein"]["sentence"] == "The protein is held rigid (flexible side chains: none)."
    assert docs["gnina"]["protein"]["treatment"] == "rigid_unless_flexres"
    assert "Given an SDF, GNINA decides which bonds rotate." in docs["gnina"]["molecule"]["sentence"]
    assert docs["vina-gpu"]["protein"]["sentence"] == "The protein is held rigid."
    assert docs["boltz2"]["protein"]["sentence"].startswith("The protein and the molecule are both predicted from sequence and structure.")
    assert docs["boltz2"]["protein"]["treatment"] == "predicted" and docs["boltz2"]["molecule"]["treatment"] == "generated"
    assert docs["dynamicbind"]["protein"] == {"treatment": "moves", "sentence": "The protein is allowed to move."}
    assert docs["dynamicbind"]["molecule"]["sentence"].startswith("The molecule is placed anywhere on the protein (no box)")
    for doc in docs.values():
        for sentence in (*doc["card"].values(), doc["protein"]["sentence"], doc["molecule"]["sentence"]):
            assert "!" not in sentence and "VS_UI" not in sentence


def test_unverified_engines_carry_no_time_estimate(scratch):
    for engine_id in ("vina-gpu", "boltz2", "dynamicbind", "cellgemma"):
        doc = build_doc(REGISTRY[engine_id], scratch.prefix, None, scratch.data)
        assert doc["verified"] is False
        assert all("never run" not in p["basis"] for p in doc["presets"])
        assert doc["timing"]["per_ligand_s"] is None and doc["timing"]["evidence"] == "unverified"
        assert all(p["per_ligand_s"] is None and p["evidence"] == "unverified" for p in doc["presets"])
        assert doc["torsional_term_kcal_per_bond"] is None
    for engine_id in ("autodock-gpu", "gnina"):
        doc = build_doc(REGISTRY[engine_id], scratch.prefix, None, scratch.data)
        assert doc["verified"] is True and doc["timing"]["evidence"] == "estimate"
        assert doc["timing"]["per_ligand_s"]["low"] < doc["timing"]["per_ligand_s"]["high"]
        assert "measured on a similar computer" in doc["timing"]["basis"]


def test_reads_file_needs_box_pose_and_runtime_model(scratch):
    docs = {e: build_doc(REGISTRY[e], scratch.prefix, None, scratch.data) for e in ENGINE_IDS}
    assert [docs[e]["reads_file"] for e in ENGINE_IDS] == ["pdbqt", "sdf", "pdbqt", "smiles", "smiles", "smiles"]
    assert docs["gnina"]["reads_file_rule"].startswith("auto: the SDF on plain defaults; the prepared PDBQT when the flexibility settings differ")
    assert [docs[e]["needs_box"] for e in ENGINE_IDS] == ["required", "box_or_reference", "required", "optional_hint", "none", "none"]
    assert [docs[e]["runtime_model"] for e in ENGINE_IDS] == ["batch", "per_ligand", "per_ligand", "batch", "batch", "batch"]
    assert docs["cellgemma"]["pose"] == {"format": "none", "collected": False, "frame": "receptor",
                                         "note": "No pose: this engine predicts gene expression, not a position in the protein."}
    assert docs["dynamicbind"]["pose"] == {"format": "sdf", "collected": True, "frame": "prediction",
                                          "note": "The ligand pose and its predicted receptor are saved together."}
    assert docs["boltz2"]["pose"]["frame"] == "prediction" and docs["autodock-gpu"]["pose"] == {
        "format": "pdbqt", "collected": True, "frame": "receptor", "note": "The best pose of the best run, in the frame of your protein."}
    assert {n["code"] for n in docs["dynamicbind"]["notices"]} >= {"DB-BLIND", "DB-NO-RELAX", "DB-SCORE-DIR"}
    assert {n["code"] for n in docs["gnina"]["notices"]} >= {"GN-RANK", "X-REC-RIGID"}
    assert {n["code"] for n in docs["boltz2"]["notices"]} == {"B2-NOT-DOCKING"}
    assert {n["code"] for n in docs["cellgemma"]["notices"]} == {"CG-NOT-DOCKING", "CG-RESEARCH-ONLY"}


def test_device_index_bases_and_device_list(scratch):
    system = fake_system(gpus=2)
    docs = {e: build_doc(REGISTRY[e], scratch.prefix, system, scratch.data) for e in ENGINE_IDS}
    assert (docs["autodock-gpu"]["device_index_base"], docs["autodock-gpu"]["device_kind"]) == (1, "index")
    assert (docs["gnina"]["device_index_base"], docs["gnina"]["device_kind"]) == (0, "index")
    assert (docs["dynamicbind"]["device_index_base"], docs["dynamicbind"]["device_kind"]) == (0, "index")
    assert (docs["cellgemma"]["device_index_base"], docs["cellgemma"]["device_kind"]) == (0, "index")
    assert (docs["boltz2"]["device_index_base"], docs["boltz2"]["device_kind"]) == (None, "count")
    assert (docs["vina-gpu"]["device_index_base"], docs["vina-gpu"]["device_kind"]) == (None, "none")
    assert docs["autodock-gpu"]["devices"] == [{"id": "gpu-0", "index_for_engine": 1}, {"id": "gpu-1", "index_for_engine": 2}]
    assert docs["gnina"]["devices"] == [{"id": "gpu-0", "index_for_engine": 0}, {"id": "gpu-1", "index_for_engine": 1}]
    assert docs["boltz2"]["devices"] == [{"id": "gpu-0", "index_for_engine": None}, {"id": "gpu-1", "index_for_engine": None}]
    assert REGISTRY["autodock-gpu"].to_engine_index(0) == 1 and REGISTRY["gnina"].to_engine_index(0) == 0


def test_blocked_engines_on_a_blackwell_wsl_host(scratch):
    system = fake_system(cc="12.0", opencl=False, wsl=True)
    vg = build_doc(REGISTRY["vina-gpu"], scratch.prefix, system, scratch.data)
    db = build_doc(REGISTRY["dynamicbind"], scratch.prefix, system, scratch.data)
    assert vg["state"] == "not_available" and vg["blocked"]["code"] == "VG-NO-OPENCL"
    assert vg["notices"][0]["code"] == "VG-NO-OPENCL" and "On WSL2 the NVIDIA driver offers CUDA only." in vg["notices"][0]["cause"]
    assert db["state"] == "not_installed" and db["blocked"] is None
    older = fake_system(cc="8.9", opencl=True, wsl=False)
    assert build_doc(REGISTRY["vina-gpu"], scratch.prefix, older, scratch.data)["blocked"] is None
    assert build_doc(REGISTRY["dynamicbind"], scratch.prefix, older, scratch.data)["blocked"] is None


def test_limits_without_an_installed_engine_are_unknown_never_guessed(scratch):
    adg = build_doc(REGISTRY["autodock-gpu"], scratch.prefix, None, scratch.data)["limits"]
    assert adg["source"] == "unknown" and adg["evidence"] == "unverified"
    assert all(adg[k] is None for k in ("max_torsions", "max_atoms", "max_atom_types", "max_grid_points", "max_edge_A", "checked_at"))
    assert build_doc(REGISTRY["autodock-gpu"], scratch.prefix, None, scratch.data)["quality_bands"] == {
        "caution_torsions": 15, "unreliable_torsions": 25, "evidence": "estimate",
        "source": build_doc(REGISTRY["autodock-gpu"], scratch.prefix, None, scratch.data)["quality_bands"]["source"]}
    assert build_doc(REGISTRY["gnina"], scratch.prefix, None, scratch.data)["quality_bands"] is None


def test_documented_limits_of_the_unverified_engines(scratch):
    """Boltz-2's affinity atoms and Vina-GPU's box ceilings come from their documentation, tagged as such (not literals of the page)."""
    import ligandry.engines.boltz2 as b2
    import ligandry.engines.vina_gpu as vg

    (scratch.prefix / "envs" / "boltz2" / "bin").mkdir(parents=True)
    (scratch.prefix / "envs" / "boltz2" / "bin" / "boltz").write_text("#!/bin/sh\necho boltz 2.0\n")
    (scratch.prefix / "envs" / "boltz2" / "bin" / "boltz").chmod(0o755)
    b2_doc = build_doc(REGISTRY["boltz2"], scratch.prefix, None, scratch.data)
    assert b2_doc["limits"]["max_atoms"] == b2.MAX_AFFINITY_LIGAND_ATOMS and b2_doc["limits"]["source"] == "engine_docs"
    assert b2_doc["limits"]["max_torsions"] is None
    exe = scratch.prefix / "components" / "vina-gpu" / "Vina-GPU-2.1" / "AutoDock-Vina-GPU-2.1" / "AutoDock-Vina-GPU-2-1"
    exe.parent.mkdir(parents=True)
    exe.write_text("#!/bin/sh\necho vina-gpu\n")
    exe.chmod(0o755)
    vg_doc = build_doc(REGISTRY["vina-gpu"], scratch.prefix, fake_system(opencl=True), scratch.data)
    assert vg_doc["limits"]["max_edge_A"] == vg.BOX_LIMIT_A and vg_doc["limits"]["evidence"] == "unverified"
    assert vg_doc["limits"]["source"] == "engine_docs"


# ---- presets ----------------------------------------------------------------------------------------------------------
def test_presets_hold_the_exact_values_of_the_specification(scratch):
    adg = {p["id"]: p for p in presets.describe_presets("autodock-gpu")}
    assert [p["title"] for p in presets.describe_presets("autodock-gpu")] == ["Fast triage", "Balanced", "Max accuracy"]
    # The card reads the planner's table (F077): Fast triage's evaluation limit is the `heurmax` the command carries, not a `nev` the form hides
    # while the automatic budget is on, and Max accuracy's stopstd 0.05 is only the smallest band's (see by_free_bonds), not the headline's.
    assert adg["fast_triage"]["values"] == {"nrun": 10, "heurmax": 1_000_000, "lsit": 100}
    assert adg["balanced"]["values"] == {"nrun": 50}
    assert adg["max_accuracy"]["values"] == {"nrun": 200, "heurmax": 50_000_000}
    edges = [b["max_free_bonds"] for b in adg["balanced"]["by_free_bonds"]]
    assert edges == [8, 15, 24, None]
    assert [b["values"] for b in adg["balanced"]["by_free_bonds"]] == [
        {"nrun": 20}, {"nrun": 50}, {"nrun": 100, "heurmax": 50_000_000}, {"nrun": 100, "heurmax": 50_000_000}]
    assert [b["values"] for b in adg["max_accuracy"]["by_free_bonds"]] == [
        {"nrun": 100, "stopstd": 0.05, "heuristics": False, "nev": 2_500_000}, {"nrun": 200, "heurmax": 50_000_000},
        {"nrun": 300, "heurmax": 50_000_000}, {"nrun": 300, "heurmax": 50_000_000}]
    assert all(b["values"] == adg["fast_triage"]["values"] for b in adg["fast_triage"]["by_free_bonds"])
    assert [b["warn"] for b in adg["balanced"]["by_free_bonds"]] == [None, None, "ADG-TORS-QUALITY", "ADG-TORS-UNRELIABLE"]
    assert adg["fast_triage"]["per_ligand_s"] == {"low": 0.33, "high": 0.36} and adg["fast_triage"]["evidence"] == "estimate"
    assert "+0.20 kcal/mol against Max accuracy" in adg["fast_triage"]["accuracy_note"]
    assert adg["balanced"]["per_ligand_s"] == {"low": 1.38, "high": 1.5} and adg["max_accuracy"]["per_ligand_s"] == {"low": 2.17, "high": 2.17}
    gn = {p["id"]: p for p in presets.describe_presets("gnina")}
    assert gn["fast_triage"]["values"] == {"exhaustiveness": 4, "num_modes": 3, "cnn_scoring": "rescore"}
    assert gn["balanced"]["values"] == {"exhaustiveness": 8, "num_modes": 9, "cnn_scoring": "rescore"}
    assert gn["max_accuracy"]["values"] == {"exhaustiveness": 64, "num_modes": 9, "cnn_scoring": "rescore"}
    assert gn["balanced"]["per_ligand_s"] == {"low": 6.7, "high": 14.8} and gn["fast_triage"]["by_free_bonds"] is None
    assert all("refinement" not in str(p["values"].get("cnn_scoring")) for p in gn.values())
    for engine_id in ENGINE_IDS:
        for p in presets.describe_presets(engine_id):
            api_engines.PresetOut.model_validate(p)
    assert presets.expand("autodock-gpu", "balanced", free_bonds=20) == {"nrun": 100, "heurmax": 50_000_000}
    assert presets.match("autodock-gpu", {"nrun": 50}, REGISTRY["autodock-gpu"].defaults()) == "balanced"
    assert presets.match("autodock-gpu", {"nrun": 51}, REGISTRY["autodock-gpu"].defaults()) is None


# ---- the schema -------------------------------------------------------------------------------------------------------
def test_schema_annotations_are_complete_and_shaped_by_the_contract(scratch):
    c = make_client(app)
    for engine_id in ENGINE_IDS:
        body = c.get(f"/api/engines/{engine_id}/schema").json()
        schema = api_engines.SchemaOut.model_validate(body)
        for key, prop in body["properties"].items():
            x = prop["x-ligandry"]
            assert x["label"] and x["help"] and x["level"] in annotations.LEVELS and x["kind"] in annotations.KINDS, key
            assert x["group"] in annotations.GROUP_IDS, (engine_id, key, x["group"])
            if x["recommended"] is not None:
                assert set(x["recommended"]) == {"low", "high"} and x["recommended"]["low"] <= x["recommended"]["high"]
            assert isinstance(x["requires"], list) and all(isinstance(r, str) for r in x["requires"])
            if x["cost_hint"] is not None:
                assert x["cost_hint"]["kind"] in annotations.COST_KINDS and x["cost_hint"]["text"]
            if prop.get("enum"):
                assert set(x["option_labels"]) == set(prop["enum"]), key
        root = body["x-ligandry"]
        assert [p["id"] for p in root["presets"]] == (["balanced", "max_accuracy"] if engine_id == "cellgemma" else ["fast_triage", "balanced", "max_accuracy"])
        assert [g["order"] for g in root["groups"]] == sorted(g["order"] for g in root["groups"])
        assert set(root["managed"]) == {k for k, p in body["properties"].items() if p["x-ligandry"]["level"] == "managed"}
        assert all(r["id"] in rules.RULE_META and r["text"] for r in root["rules"])
        assert schema.required == [] or all(k not in root["managed"] for k in schema.required)


def test_schema_fixes_of_the_contract(scratch):
    adg = REGISTRY["autodock-gpu"].schema()
    assert "maps_fld" not in adg["required"] and adg["properties"]["maps_fld"]["x-ligandry"]["level"] == "managed"
    assert "maps_fld" in adg["x-ligandry"]["managed"] and adg["properties"]["gbest"]["x-ligandry"]["engine_default"] is False
    assert adg["properties"]["lsmet"]["x-ligandry"]["requires"] == ["lsmet in ['ad', 'sw'] or heuristics == false"]
    assert adg["properties"]["heuristics"]["x-ligandry"]["level"] == "basic"
    assert adg["properties"]["heuristics"]["x-ligandry"]["group"] == "Search effort"
    assert adg["properties"]["nev"]["x-ligandry"]["level"] == "basic"
    assert adg["properties"]["nev"]["x-ligandry"]["visible_if"] == "heuristics == false"
    assert adg["properties"]["nrun"]["x-ligandry"]["recommended"] == {"low": 20, "high": 100}
    assert adg["properties"]["nrun"]["x-ligandry"]["presets"] == {"fast_triage": 10, "balanced": 50, "max_accuracy": 200}
    assert adg["properties"]["device"]["x-ligandry"]["index_base"] == 1 and adg["properties"]["device"]["x-ligandry"]["kind"] == "device"
    assert adg["properties"]["seed"]["x-ligandry"]["kind"] == "seed"
    assert adg["properties"]["flexres"]["x-ligandry"]["visible_if"] == "features.receptor_flex == true"
    gn = REGISTRY["gnina"].schema()
    assert gn["properties"]["cnn_scoring"]["enum"] == ["none", "rescore", "refinement", "metrorescore", "metrorefine", "all"]
    assert "metrics_rescore" not in gn["properties"]["cnn_scoring"]["enum"]
    assert gn["properties"]["flexdist"]["x-ligandry"]["requires"] == ["flexdist_ligand != null"]
    assert gn["properties"]["flexdist_ligand"]["x-ligandry"]["requires"] == ["flexdist != null"]
    assert "GN-CNN-SLOW" in gn["properties"]["cnn_scoring"]["x-ligandry"]["warnings"]
    assert {r["id"] for r in gn["x-ligandry"]["rules"]} >= {"GN-FLEX-PAIR", "GN-CNN-SLOW", "GN-CNN-INVALID", "GN-CPU-OVERSUB", "GN-EXH-BOX"}
    vg = REGISTRY["vina-gpu"].schema()
    assert vg["properties"]["variant"]["x-ligandry"]["honoured"] is False and vg["properties"]["variant"]["x-ligandry"]["group"] == "Algorithm"
    db = REGISTRY["dynamicbind"].schema()
    for key in ("no_relax", "num_workers"):
        x = db["properties"][key]["x-ligandry"]
        assert x["level"] == "managed" and x["visible_if"] == "mode != 'hts'" and x["honoured"] is False
    adg_rule = next(r for r in adg["x-ligandry"]["rules"] if r["id"] == "ADG-LS-HEUR")
    assert adg_rule["severity"] == "blocker" and adg_rule["fields"] == ["lsmet", "heuristics", "nev"]
    assert adg_rule["fix"]["label"] == "Switch the automatic budget off and set 2,500,000 evaluations"


def test_the_expression_language_of_requires_and_visible_if():
    values = {"heuristics": False, "lsmet": "sd", "flexdist_ligand": None, "flexdist": 3.5, "mode": "hts",
              "features": {"receptor_flex": False}, "exhaustiveness": 8}
    assert annotations.holds("heuristics == false", values) is True
    assert annotations.holds("flexdist_ligand != null", values) is False
    assert annotations.holds("flexdist != null", values) is True
    assert annotations.holds("mode != 'hts'", values) is False
    assert annotations.holds("lsmet in ['ad', 'sw'] or heuristics == false", values) is True
    assert annotations.holds("lsmet in ['ad', 'sw'] or heuristics == false", {**values, "heuristics": True}) is False
    assert annotations.holds("features.receptor_flex == true", values) is False
    assert annotations.holds("flexdist", values) is True and annotations.holds("flexdist_ligand", values) is False
    assert annotations.holds("exhaustiveness >= 8 and not (mode == 'hts')", values) is False
    assert annotations.evaluate("[1, 2, 3]", {}) == [1, 2, 3] and annotations.evaluate("'a'", {}) == "a"
    with pytest.raises(annotations.ExpressionError):
        annotations.evaluate("heuristics ==", values)
    with pytest.raises(annotations.ExpressionError):
        annotations.evaluate("a ~ b", values)


# ---- rules ------------------------------------------------------------------------------------------------------------
def test_every_rule_notice_carries_an_id_and_a_code():
    fired = {}

    def take(engine_id, ctx):
        for n in rules.check(engine_id, ctx):
            fired.setdefault(n["code"], n)

    take("autodock-gpu", rules.Context(params={"lsmet": "sd", "heuristics": True, "nrun": 20}, free_bonds=[12, 3]))
    take("gnina", rules.Context(params={"flexdist": 3.5, "cnn_scoring": "refinement", "cpu": 24, "exhaustiveness": 4},
                                n_molecules=1198, workers=4, cpu_count=24, box_size=(40.0, 40.0, 40.0)))
    take("gnina", rules.Context(params={"cnn_scoring": "metrics_rescore"}))
    take("vina-gpu", rules.Context(params={}, opencl_available=False, wsl=True, box_size=(100.0, 20.0, 20.0)))
    take("boltz2", rules.Context(params={}, receptor_chains=2, ligand_atoms=[20, 130]))
    take("dynamicbind", rules.Context(gpu_compute_capabilities=["12.0"]))
    take("cellgemma", rules.Context(params={"readout": "signature"}, gpu_memory_gb=8.0))
    for code in rules.CARD_NOTICE_CODES:
        assert code in fired, f"{code} never fired"
        n = fired[code]
        assert n["code"] == code and n["id"].startswith(code), n
        assert n["title"] and n["severity"] in ("info", "heads_up", "decision", "blocker", "failure", "invalid")
        api_engines.NoticeOut.model_validate(n)
    assert fired["ADG-LS-HEUR"]["severity"] == "blocker"
    patch = fired["ADG-LS-HEUR"]["fixes"][0]
    assert patch["label"] == "Switch the automatic budget off and set 2,500,000 evaluations"
    assert patch["patch"] == [{"op": "replace", "path": "/heuristics", "value": False}, {"op": "replace", "path": "/nev", "value": 2_500_000}]
    assert fired["ADG-LS-NOT-DOCKING"]["title"] == "Refinement only: finds poses about 2.5 kcal/mol worse on average than docking"
    assert fired["GN-CNN-INVALID"]["severity"] == "blocker" and "metrics_rescore" in fired["GN-CNN-INVALID"]["title"]
    assert "about 64 times slower here: 1,198 molecules would take about" in fired["GN-CNN-SLOW"]["cause"]
    assert fired["GN-CPU-OVERSUB"]["fixes"][0]["patch"] == [{"op": "replace", "path": "/cpu", "value": 6}]
    assert fired["ADG-RUNS-LOW"]["fixes"][0]["patch"] == [{"op": "replace", "path": "/nrun", "value": 50}]
    assert fired["GN-EXH-BOX"]["fixes"][0]["patch"] == [{"op": "replace", "path": "/exhaustiveness", "value": 16}]
    assert fired["VG-BOX"]["severity"] == "blocker" and fired["B2-LIG-SIZE"]["severity"] == "blocker"
    assert fired["GN-FLEX-PAIR"]["id"] == "GN-FLEX-PAIR:gnina"
    assert fired["GN-RANK"]["persistent"] is True and fired["DB-SCORE-DIR"]["severity"] == "info"


def test_rules_stay_silent_without_their_inputs():
    quiet = rules.Context()
    assert {n["code"] for n in rules.check("autodock-gpu", quiet)} == {"X-REC-RIGID"}
    assert {n["code"] for n in rules.check("gnina", quiet)} == {"GN-RANK", "X-REC-RIGID"}
    assert {n["code"] for n in rules.check("vina-gpu", quiet)} == {"X-REC-RIGID"}
    assert {n["code"] for n in rules.check("boltz2", quiet)} == {"B2-NOT-DOCKING"}
    assert rules.blockers("dynamicbind", quiet) == [] and rules.decisions("boltz2", rules.Context(msa_choice="server")) == []
    decision = rules.decisions("boltz2", rules.Context(online=False))[0]
    assert decision["kind"] == "msa_server" and [o["id"] for o in decision["options"]] == ["server", "file", "empty"]
    assert decision["options"][0]["available"] is False and all(o["recommended"] is False for o in decision["options"])


# ---- honours and the file an engine reads (UX_SPEC 5.8) ------------------------------------------------------------------
def test_honours_table_per_engine():
    assert all(REGISTRY["autodock-gpu"].honours(k)["status"] == "honoured" for k in rules.__dict__.get("HONOUR_KINDS", ()) or
               ("free_bonds", "opened_ring", "frozen_bonds", "rigid_body", "protein"))
    assert REGISTRY["gnina"].honours("opened_ring")["status"] == "changed"
    assert REGISTRY["gnina"].honours("free_bonds", reads_file="pdbqt")["basis"] == "engine"
    assert REGISTRY["gnina"].honours("free_bonds", reads_file="sdf")["basis"] == "estimated"
    assert REGISTRY["vina-gpu"].honours("free_bonds")["evidence"] == "unverified"
    for engine_id in ("boltz2", "dynamicbind", "cellgemma"):
        assert all(REGISTRY[engine_id].honours(k)["status"] == "not_applicable"
                   for k in ("free_bonds", "opened_ring", "frozen_bonds", "rigid_body", "protein"))
    with pytest.raises(ValueError):
        REGISTRY["gnina"].honours("colour")


def test_gnina_reads_the_pdbqt_when_settings_differ_from_defaults():
    gnina = REGISTRY["gnina"]
    plain = gnina.input_file_for({"mode": "flexible", "options": {}, "counts": {"cut": 0}}, {})
    assert plain["format"] == "sdf" and plain["basis"] == "estimated"
    rigid = gnina.input_file_for({"mode": "rigid", "options": {}, "counts": {}}, {})
    assert rigid["format"] == "pdbqt" and rigid["basis"] == "engine" and "rigid body (your choice)" in rigid["reason"]
    amides = gnina.input_file_for({"mode": "flexible", "options": {"flexible_amides": True}, "counts": {}}, {})
    assert amides["format"] == "pdbqt" and "amides released" in amides["reason"]
    frozen = gnina.input_file_for({"mode": "custom", "options": {}, "counts": {"user_frozen": 2}}, {})
    assert frozen["format"] == "pdbqt" and "bonds frozen by you" in frozen["reason"]
    ring = gnina.input_file_for({"mode": "rigid", "options": {}, "counts": {"cut": 1}}, {})
    assert ring["format"] == "sdf" and "opened ring" in ring["reason"]
    chosen = gnina.input_file_for({"mode": "flexible", "options": {}, "counts": {}}, {"reads_file": "pdbqt"})
    assert chosen["format"] == "pdbqt" and chosen["basis"] == "engine"
    assert gnina.input_file_for(None, {})["format"] == "sdf"
    assert REGISTRY["autodock-gpu"].input_file_for({"mode": "flexible"}, {})["format"] == "pdbqt"
    assert REGISTRY["boltz2"].input_file_for(None, {}) == {"format": "smiles", "basis": "engine",
                                                            "reason": "Boltz-2 reads the SMILES and generates the molecule itself."}


# ---- state from records -----------------------------------------------------------------------------------------------
def install_stub(prefix: Path, body: str) -> Path:
    exe = prefix / "components" / "gnina" / "gnina"
    exe.parent.mkdir(parents=True, exist_ok=True)
    exe.write_text("#!/bin/sh\n" + body + "\n")
    exe.chmod(0o755)
    return exe


def test_state_follows_health_and_the_recorded_selftest(scratch):
    gnina = REGISTRY["gnina"]
    exe = install_stub(scratch.prefix, "echo 'gnina v9.9 master:abc'")
    doc = build_doc(gnina, scratch.prefix, fake_system(), scratch.data)
    assert doc["installed"] is True and doc["state"] == "check_again" and doc["version"] == "v9.9"
    assert doc["usable"] is True and doc["has_selftest"] is True
    assert doc["health"]["ok"] is True and doc["health"]["code"] is None and doc["health"]["version"] == "gnina v9.9 master:abc"
    write_record("gnina", "selftest", {"engine": "gnina", "ok": True, "finished_at": now(), "seconds": 4.1, "sentence": "Docked.",
                                       "device": {"name": "Fake GPU 0"}, "docking": {"seconds": 3.9}, "log_tail": []}, scratch.data)
    doc = build_doc(gnina, scratch.prefix, fake_system(), scratch.data)
    assert doc["state"] == "ready" and doc["selftest"]["status"] == "ok" and doc["selftest"]["seconds"] == 3.9
    assert doc["selftest"]["id"] == "gnina-dock" and doc["selftest"]["gpu"] == "Fake GPU 0" and doc["selftest_stale"] is False
    api_engines.SmokeTestOut.model_validate(doc["selftest"])
    # A week-old test of a program that has not changed since is stale. (This record used to be dated 2020 while the program was
    # written today; a record older than its program is not read at all since F075, so the program is made older than the record.)
    long_ago = time.time() - 30 * 86400
    os.utime(exe, (long_ago, long_ago))
    eight_days = (datetime.now(timezone.utc) - timedelta(days=8)).replace(microsecond=0).isoformat()
    write_record("gnina", "selftest", {"engine": "gnina", "ok": True, "finished_at": eight_days, "seconds": 4.1,
                                       "sentence": "Docked.", "device": {"name": "Fake GPU 0"}}, scratch.data)
    doc = build_doc(gnina, scratch.prefix, fake_system(), scratch.data)
    assert doc["state"] == "check_again" and doc["selftest_stale"] is True
    assert doc["usable"] is True
    write_record("gnina", "selftest", {"engine": "gnina", "ok": True, "finished_at": now(), "seconds": 4.1, "sentence": "Docked.",
                                       "device": {"name": "Another GPU"}}, scratch.data)
    assert build_doc(gnina, scratch.prefix, fake_system(), scratch.data)["selftest_stale"] is True       # the GPU changed
    failed = notice("E_SELFTEST_FAILED", "failure", subject={"kind": "engine", "id": "gnina"}, engine="GNINA", step="docking")
    write_record("gnina", "selftest", {"engine": "gnina", "ok": False, "finished_at": now(), "seconds": 1.0, "error": failed,
                                       "sentence": failed["title"], "log_tail": ["boom"]}, scratch.data)
    doc = build_doc(gnina, scratch.prefix, fake_system(), scratch.data)
    assert doc["usable"] is False
    assert doc["state"] == "needs_repair" and doc["selftest"]["status"] == "failed" and doc["selftest"]["detail"] == "GNINA failed its self-test"
    install_stub(scratch.prefix, "echo 'gnina: error while loading shared libraries: libcudnn.so.9: cannot open shared object file' >&2; exit 127")
    doc = build_doc(gnina, scratch.prefix, fake_system(), scratch.data, refresh=True)
    assert doc["state"] == "needs_repair" and doc["health"]["code"] == "E_LIB_MISSING"
    assert doc["health"]["decoded"] == {"need": None, "have": None, "library": "libcudnn.so.9", "provided_by": "cuda-dnn"}


def test_smoke_test_is_none_without_a_record_and_not_run_for_the_probe():
    from ligandry.engines.describe import not_run_smoke_test

    assert smoke_test(REGISTRY["autodock-gpu"], None) is None
    probe = not_run_smoke_test(REGISTRY["gnina"])
    assert probe["status"] == "not_run" and probe["id"] == "gnina-dock" and probe["title"] == "Self-test of GNINA"
    api_engines.SmokeTestOut.model_validate(probe)


def test_no_engine_limit_is_written_as_a_literal_outside_the_probe_fixtures():
    """L2 / HT02: the limits travel in fields read from the engine; the describing modules hold no such number.
    Numeric literals are checked with the AST (a string that quotes the engine's own refusal is evidence, L7)."""
    import ast

    forbidden = {57, 256, 32}
    not_limits = {"GNINA_EXHAUSTIVENESS_BY_VOLUME"}       # upstream's exhaustiveness examples (4, 8, 16, 32, 64), not a ceiling
    for path in Path("ligandry/engines").glob("*.py"):
        tree = ast.parse(path.read_text(), filename=str(path))
        skip = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in not_limits for t in node.targets):
                skip.update(id(n) for n in ast.walk(node))
        for node in ast.walk(tree):
            if id(node) in skip:
                continue
            if isinstance(node, ast.Constant) and type(node.value) is int and node.value in forbidden:
                raise AssertionError(f"{path}:{node.lineno}: engine limit {node.value} written as a literal")
    catalogue = json.dumps(load().domain("engines"))
    assert not re.search(r"\b57 free bonds\b|\b256 atoms\b|\b32 atom types\b", catalogue), "the engines copy carries no probed number as a constant"


def test_vina_gpu_is_not_blocked_on_a_host_with_no_opencl_when_its_component_brought_its_own_runtime(scratch):
    """WSL2 has CUDA but no OpenCL; Ligandry's component adds PoCL (which runs on the card through CUDA) to its own environment, and that is enough."""
    system = fake_system(cc="12.0", opencl=False, wsl=True)
    assert build_doc(REGISTRY["vina-gpu"], scratch.prefix, system, scratch.data)["blocked"]["code"] == "VG-NO-OPENCL"
    vendors = scratch.prefix / "envs" / "vina-gpu" / "etc" / "OpenCL" / "vendors"
    vendors.mkdir(parents=True)
    (vendors / "pocl.icd").write_text("libpocl.so\n")
    doc = build_doc(REGISTRY["vina-gpu"], scratch.prefix, system, scratch.data)
    assert doc["blocked"] is None and all(n["code"] != "VG-NO-OPENCL" for n in doc["notices"])
    assert build_doc(REGISTRY["dynamicbind"], scratch.prefix, system, scratch.data)["blocked"] is None
