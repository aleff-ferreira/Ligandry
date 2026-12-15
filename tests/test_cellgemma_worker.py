"""The CellGemma worker: the whole batch loop in test mode, the real loader and generator against fake torch and transformers,
and the worker as a process under a Python that cannot import `ligandry`."""

import csv
import json
import os
import subprocess
import sys
import time
import types
from pathlib import Path

import numpy as np
import pytest

from cellgemma_data import DATASET, make_model_dir, write_request
from ligandry import cellgemma as cg
from ligandry.engines import cellgemma_worker as worker

LIGANDS = [{"name": "aspirin", "smiles": "CC(=O)Oc1ccccc1C(=O)O"}, {"name": "caffeine", "smiles": "Cn1cnc2c1c(=O)n(C)c(=O)n2C"},
           {"name": "bad one", "smiles": "CC O"}]                                    # a SMILES with a space cannot go into the prompt


class Collect:
    def __init__(self):
        self.events = []

    def __call__(self, event, **fields):
        self.events.append({"event": event, **fields})

    def of(self, kind):
        return [e for e in self.events if e["event"] == kind]


@pytest.fixture
def stub(monkeypatch):
    monkeypatch.setenv(cg.STUB_ENV, "1")


def run_stub(tmp_path, ligands=LIGANDS, **settings):
    model = make_model_dir(tmp_path)
    request = json.loads(write_request(tmp_path / "work", model, ligands, **settings).read_text())
    events = Collect()
    code = worker.run(request, tmp_path / "work", events)
    return code, events, tmp_path / "work", model


def read_csv(path):
    with open(path, newline="") as fh:
        return list(csv.DictReader(fh))


# ---- the batch loop in test mode --------------------------------------------------------------------------------------------------
def test_a_batch_writes_a_response_and_a_table_per_molecule_and_a_failing_molecule_does_not_stop_it(tmp_path, stub):
    code, events, work, _ = run_stub(tmp_path)
    assert code == 0
    folders = cg.ligand_dirnames([l["name"] for l in LIGANDS])
    for folder in folders[:2]:
        doc = json.loads((work / folder / cg.RESPONSE_FILE).read_text())
        assert doc["schema"] == 1 and doc["dataset"] == DATASET and doc["stub"] is True and doc["precision"] == "stub"
        assert doc["model"] == {"repo": cg.REPO, "revision": cg.REVISION} and doc["generation"]["temperature"] == 0.7
        assert doc["concentration"] == 0.5 and doc["cell"]["source"] == "controls_sample" and doc["cell"]["index"] == 0
        sample = doc["samples"][0]
        assert sample["seed"] == cg.derive_seed(7, doc["ligand"], 0) and 12 <= len(sample["up"]) <= 40 and 8 <= len(sample["down"]) <= 30
        assert doc["readouts"]["n_samples"] == 1 and doc["readouts"]["response_strength"] > 0 and doc["readouts"]["signature_score"] is None
        assert doc["readouts"]["n_up"] == len(sample["up"]) and doc["seconds"] >= 0
        rows = read_csv(work / folder / cg.LFC_FILE)
        assert len(rows) == 40 and list(rows[0]) == ["gene", "baseline", "predicted_expression", "lfc"] and rows[0]["gene"] == "G00"
        assert not (work / folder / cg.ERROR_FILE).exists()
    failed = json.loads((work / folders[2] / cg.ERROR_FILE).read_text())
    assert failed["ligand"] == "bad one" and failed["code"] == "E_CELLGEMMA_REQUEST" and "must not contain spaces" in failed["error"]
    assert not (work / folders[2] / cg.RESPONSE_FILE).exists()
    kinds = [e["event"] for e in events.events]
    assert kinds[0] == "loaded" and kinds[-1] == "done" and events.of("loaded")[0]["stub"] is True
    assert [e["ligand"] for e in events.of("ligand_start")] == ["aspirin", "caffeine", "bad one"]
    assert [e["ligand"] for e in events.of("ligand_done")] == ["aspirin", "caffeine"] and events.of("ligand_error")[0]["ligand"] == "bad one"
    assert events.events[-1] == {"event": "done", "done": 2, "failed": 1, "total": 3}


def test_the_predicted_table_holds_the_baseline_the_prediction_and_their_difference(tmp_path, stub):
    code, _, work, model = run_stub(tmp_path, LIGANDS[:1])
    bundle = cg.load_bundle(model, DATASET)
    rows = read_csv(work / "aspirin" / cg.LFC_FILE)
    doc = json.loads((work / "aspirin" / cg.RESPONSE_FILE).read_text())
    sample = doc["samples"][0]
    expr, lfc = cg.reconstruct(sample["up"], sample["down"], bundle.genes, bundle.ctrl_expr, bundle.baseline, bundle.decoder)
    assert [r["gene"] for r in rows] == bundle.genes
    assert np.allclose([float(r["baseline"]) for r in rows], bundle.baseline, rtol=1e-6)
    assert np.allclose([float(r["predicted_expression"]) for r in rows], expr, rtol=1e-6, atol=1e-7)
    assert np.allclose([float(r["lfc"]) for r in rows], lfc, rtol=1e-5, atol=1e-6)
    assert doc["readouts"]["response_strength"] == pytest.approx(cg.response_strength(lfc), rel=1e-6)
    assert all(float(r["predicted_expression"]) >= -1e-6 for r in rows)                  # the decoder keeps expression at or above zero (float32 rounding aside)


def test_several_samples_are_averaged_and_each_is_recorded(tmp_path, stub):
    code, events, work, model = run_stub(tmp_path, LIGANDS[:1], n_samples=3)
    doc = json.loads((work / "aspirin" / cg.RESPONSE_FILE).read_text())
    assert [s["index"] for s in doc["samples"]] == [0, 1, 2] and len({s["seed"] for s in doc["samples"]}) == 3
    assert doc["readouts"]["n_samples"] == 3 and len(events.of("sample")) == 3
    bundle = cg.load_bundle(model, DATASET)
    lfcs = [cg.reconstruct(s["up"], s["down"], bundle.genes, bundle.ctrl_expr, bundle.baseline, bundle.decoder)[1].astype(np.float64) for s in doc["samples"]]
    mean = np.mean(lfcs, axis=0)
    rows = read_csv(work / "aspirin" / cg.LFC_FILE)
    assert np.allclose([float(r["lfc"]) for r in rows], mean, rtol=1e-5, atol=1e-6)
    assert doc["readouts"]["response_strength"] == pytest.approx(cg.response_strength(mean), rel=1e-6)       # of the mean, not the mean of the strengths
    assert doc["readouts"]["n_up"] == pytest.approx(sum(len(s["up"]) for s in doc["samples"]) / 3)
    assert not np.isclose(doc["readouts"]["response_strength"], np.mean([s["response_strength"] for s in doc["samples"]]), rtol=1e-9)


def test_the_same_request_gives_the_same_answer_and_another_seed_or_molecule_another(tmp_path, stub):
    def answer(sub, seed, name="aspirin"):
        _, _, work, _ = run_stub(tmp_path / sub, [{"name": name, "smiles": "CCO"}], seed=seed)
        doc = json.loads((work / name / cg.RESPONSE_FILE).read_text())
        return doc["samples"][0]["up"], doc["samples"][0]["down"], (work / name / cg.LFC_FILE).read_text()
    first = answer("a", 7)
    assert answer("b", 7) == first
    assert answer("c", 8)[:2] != first[:2] and answer("d", 7, name="ibuprofen")[:2] != first[:2]


def test_a_signature_readout_scores_the_wanted_genes_and_is_checked_before_anything_is_generated(tmp_path, stub):
    code, events, work, model = run_stub(tmp_path, LIGANDS[:1], readout="signature", up_genes="g01, g02", down_genes=["G03"])
    assert code == 0
    doc = json.loads((work / "aspirin" / cg.RESPONSE_FILE).read_text())
    bundle = cg.load_bundle(model, DATASET)
    sample = doc["samples"][0]
    lfc = cg.reconstruct(sample["up"], sample["down"], bundle.genes, bundle.ctrl_expr, bundle.baseline, bundle.decoder)[1]
    assert doc["readouts"]["signature_score"] == pytest.approx(cg.signature_score(lfc, bundle.genes, ["G01", "G02"], ["G03"]), rel=1e-5, abs=1e-6)
    assert doc["readout_lists"] == {"up_genes": ["G01", "G02"], "down_genes": ["G03"]}
    for n, (kwargs, message) in enumerate((({"readout": "signature"}, "at least one gene"), ({"up_genes": "ZZZ1"}, "none of the up genes"))):
        code, events, work, _ = run_stub(tmp_path / f"bad{n}", LIGANDS[:1], **kwargs)
        assert code == 2 and events.of("error")[0]["code"] == "E_CELLGEMMA_REQUEST" and message in events.of("error")[0]["message"]
        assert not events.of("ligand_start") and not any(work.glob("*/response.json"))


def test_save_expression_false_writes_the_response_only(tmp_path, stub):
    code, _, work, _ = run_stub(tmp_path, LIGANDS[:1], save_expression=False)
    assert (work / "aspirin" / cg.RESPONSE_FILE).is_file() and not (work / "aspirin" / cg.LFC_FILE).exists()


def test_a_baseline_file_replaces_the_example_cell_and_is_recorded(tmp_path, stub):
    model = make_model_dir(tmp_path)
    baseline = tmp_path / "baseline.csv"
    baseline.write_text("gene,expression\n" + "\n".join(f"g{i:02d},{0.5 + i / 10}" for i in range(0, 30)) + "\n")
    request = json.loads(write_request(tmp_path / "work", model, LIGANDS[:1], baseline_file=str(baseline)).read_text())
    events = Collect()
    assert worker.run(request, tmp_path / "work", events) == 0
    doc = json.loads((tmp_path / "work" / "aspirin" / cg.RESPONSE_FILE).read_text())
    assert doc["cell"]["source"] == "baseline_file" and doc["cell"]["file"] == "baseline.csv" and doc["cell"]["genes_matched"] == 30
    rows = read_csv(tmp_path / "work" / "aspirin" / cg.LFC_FILE)
    assert float(rows[0]["baseline"]) == pytest.approx(0.5, abs=0.11)                    # the person's value (plus the dataset's mean shift)


def test_the_test_mode_runs_without_any_model_file_on_a_synthetic_dataset_and_says_so(tmp_path, stub):
    request = json.loads(write_request(tmp_path / "work", tmp_path / "nothing", LIGANDS[:2]).read_text())
    events = Collect()
    assert worker.run(request, tmp_path / "work", events) == 0
    assert events.of("loaded")[0]["synthetic_dataset"] is True
    doc = json.loads((tmp_path / "work" / "aspirin" / cg.RESPONSE_FILE).read_text())
    assert doc["stub"] is True and doc["cell"]["source"] == "synthetic" and len(read_csv(tmp_path / "work" / "aspirin" / cg.LFC_FILE)) == 300


def test_requests_that_cannot_be_served_end_the_worker_with_a_reason_and_exit_code_two(tmp_path, stub):
    model = make_model_dir(tmp_path)
    bad = {"ligands": [], "dataset": DATASET, "model_dir": str(model)}
    cases = [(bad, "no molecules"), ({**bad, "ligands": LIGANDS[:1], "dataset": "k562"}, "is not available"),
             ({**bad, "ligands": LIGANDS[:1], "n_samples": 0}, "n_samples"), ({**bad, "ligands": LIGANDS[:1], "temperature": 0}, "temperature"),
             ({**bad, "ligands": LIGANDS[:1], "max_new_tokens": 0}, "max_new_tokens"), ({**bad, "ligands": LIGANDS[:1], "model_dir": ""}, "model_dir"),
             ({**bad, "ligands": LIGANDS[:1], "cell_index": 9}, "control cells")]
    for n, (request, message) in enumerate(cases):
        events = Collect()
        assert worker.run(request, tmp_path / f"w{n}", events) == 2
        assert message in events.of("error")[0]["message"] and events.of("error")[0]["code"].startswith("E_CELLGEMMA")


def test_without_the_test_mode_the_worker_needs_the_real_files_and_the_real_libraries(tmp_path, monkeypatch):
    monkeypatch.delenv(cg.STUB_ENV, raising=False)
    events = Collect()
    request = json.loads(write_request(tmp_path / "w1", tmp_path / "nothing", LIGANDS[:1]).read_text())
    assert worker.run(request, tmp_path / "w1", events) == 2
    assert "example control cells cannot be read" in events.of("error")[0]["message"]            # a real run never invents a dataset
    model = make_model_dir(tmp_path)
    monkeypatch.setitem(sys.modules, "torch", None)                                                 # as if torch were not installed
    events = Collect()
    request = json.loads(write_request(tmp_path / "w2", model, LIGANDS[:1]).read_text())
    assert worker.run(request, tmp_path / "w2", events) == 2
    assert events.of("error")[0]["code"] == "E_CELLGEMMA_LOAD" and "reinstall the component" in events.of("error")[0]["message"]


def test_nothing_in_the_worker_reads_the_wall_clock(tmp_path, stub, monkeypatch):
    def boom():
        raise AssertionError("the wall clock was read")
    monkeypatch.setattr(worker, "time", types.SimpleNamespace(monotonic=time.monotonic, time=boom, perf_counter=boom))
    code, events, work, _ = run_stub(tmp_path, LIGANDS[:2])
    assert code == 0 and events.of("ligand_done")[0]["seconds"] >= 0
    source = Path(worker.__file__).read_text()
    assert "time.time(" not in source and "datetime" not in source


# ---- a replaced generator: what the loop asks of the model ---------------------------------------------------------------------------------
class FakeGenerator:
    stub = False
    precision = "4bit"

    def __init__(self, answers):
        self.answers, self.calls, self.recovered = answers, [], 0

    def generate(self, prompt, seed, temperature, max_new_tokens, ligand="", sample=0):
        self.calls.append({"prompt": prompt, "seed": seed, "temperature": temperature, "max_new_tokens": max_new_tokens, "ligand": ligand, "sample": sample})
        answer = self.answers[ligand]
        if isinstance(answer, Exception):
            raise answer
        return answer, {"prompt_tokens": 100, "new_tokens": 9, "finish": "eos"}

    def recover(self):
        self.recovered += 1


def test_the_loop_gives_the_model_the_cards_prompt_and_settings_and_records_what_came_back(tmp_path):
    model = make_model_dir(tmp_path)
    ligands = [LIGANDS[0], LIGANDS[1], {"name": "empty one", "smiles": "CCO"}]
    fake = FakeGenerator({"aspirin": "+G01 +G02 -G03 -NOPE", "caffeine": RuntimeError("CUDA out of memory"), "empty one": "no genes here"})
    request = json.loads(write_request(tmp_path / "w", model, ligands, temperature=0.5, max_new_tokens=100, seed=3, concentration=2.5,
                                       cell_index=1).read_text())
    events = Collect()
    assert worker.run(request, tmp_path / "w", events, generator_factory=lambda core, settings, bundle, emit: fake) == 0
    bundle = cg.load_bundle(model, DATASET, cell_index=1)
    prompt = cg.build_prompt(cg.drug_perturbation_text("aspirin", LIGANDS[0]["smiles"], 2.5), bundle.genes, bundle.ctrl_expr, bundle.baseline)
    assert fake.calls[0] == {"prompt": prompt, "seed": cg.derive_seed(3, "aspirin", 0), "temperature": 0.5, "max_new_tokens": 100,
                             "ligand": "aspirin", "sample": 0}
    doc = json.loads((tmp_path / "w" / "aspirin" / cg.RESPONSE_FILE).read_text())
    assert doc["precision"] == "4bit" and doc["stub"] is False and doc["samples"][0]["up"] == ["G01", "G02"] and doc["samples"][0]["down"] == ["G03"]
    assert doc["samples"][0]["parse"] == {"tokens": 4, "signed": 4, "kept_up": 2, "kept_down": 1, "unknown": 1} and doc["samples"][0]["new_tokens"] == 9
    assert doc["cell"]["index"] == 1 and doc["concentration"] == 2.5
    crashed = json.loads((tmp_path / "w" / "caffeine" / cg.ERROR_FILE).read_text())
    assert crashed["type"] == "RuntimeError" and "out of memory" in crashed["error"] and crashed["code"] == "E_CELLGEMMA_MOLECULE"
    empty = json.loads((tmp_path / "w" / "empty_one" / cg.ERROR_FILE).read_text())
    assert empty["code"] == "E_CELLGEMMA_DATA" and "none of the 1 sampled answers" in empty["error"] and "no genes here" in empty["error"]
    assert fake.recovered == 2 and events.events[-1]["done"] == 1 and events.events[-1]["failed"] == 2


# ---- the real loader and generator, against stand-ins for torch and transformers ----------------------------------------------------------------
class Dev:
    def __init__(self, text):
        self.type = text.split(":")[0]

    def __repr__(self):
        return "device"


class Ids:
    """A row of token ids standing in for a tensor."""

    def __init__(self, ids):
        self.ids = list(ids)

    @property
    def shape(self):
        return (len(self.ids),)

    def __len__(self):
        return len(self.ids)

    def __getitem__(self, i):
        return self.ids[i]


class Batch(dict):
    def to(self, device):
        self["device"] = device
        return self


class Out:
    def __init__(self, ids):
        self.ids = ids

    def __getitem__(self, key):
        row, window = key
        assert row == 0
        return Ids(self.ids[window])


def fake_libraries(monkeypatch, free_gib, total_gib=8.0, bnb=True, fail_load=False, answer_ids=(5, 6, 7, 1), memory=None):
    seen = {"manual_seed": [], "from_pretrained": [], "generate": [], "decode": [], "tokenizer_calls": []}

    class Tokenizer:
        eos_token_id, pad_token_id = 1, 0

        @classmethod
        def from_pretrained(cls, path):
            seen["tokenizer_path"] = path
            return cls()

        def __call__(self, text, return_tensors, add_special_tokens):
            seen["tokenizer_calls"].append((text, return_tensors, add_special_tokens))
            return Batch(input_ids=types.SimpleNamespace(shape=(1, 11)))

        def convert_tokens_to_ids(self, token):
            return {"<turn|>": 106}[token]

        def decode(self, ids, skip_special_tokens):
            seen["decode"].append((list(ids.ids), skip_special_tokens))
            return "  +G01 -G02 \n"

    class Model:
        device = Dev("cuda:0")
        generation_config = types.SimpleNamespace(top_k=64, top_p=0.95, temperature=1.0)

        def eval(self):
            return self

        def generate(self, **kwargs):
            seen["generate"].append(kwargs)
            return Out(list(range(11)) + list(answer_ids))

        def named_modules(self):
            return []

        def get_input_embeddings(self):
            return types.SimpleNamespace(weight=types.SimpleNamespace(device=Dev("cuda:0")))

    class AutoModel:
        @staticmethod
        def from_pretrained(path, **kwargs):
            seen["from_pretrained"].append((path, kwargs))
            if fail_load:
                raise OSError("CUDA out of memory while loading")
            return Model()

    class BitsAndBytesConfig:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

    class NoGrad:
        def __enter__(self):
            return None

        def __exit__(self, *exc):
            return False

    cuda = types.SimpleNamespace(is_available=lambda: True, mem_get_info=lambda i: (int(free_gib * 1024 ** 3), int(total_gib * 1024 ** 3)),
                                 memory_allocated=lambda i: int((memory or 3.1) * 1024 ** 3), reset_peak_memory_stats=lambda: None,
                                 max_memory_allocated=lambda i: int(4.25 * 1024 ** 3), empty_cache=lambda: seen.setdefault("emptied", True))
    torch = types.ModuleType("torch")
    torch.cuda, torch.bfloat16 = cuda, "bf16-dtype"
    torch.manual_seed, torch.no_grad = (lambda s: seen["manual_seed"].append(s)), NoGrad
    transformers = types.ModuleType("transformers")
    transformers.AutoTokenizer, transformers.AutoModelForCausalLM, transformers.BitsAndBytesConfig = Tokenizer, AutoModel, BitsAndBytesConfig
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setitem(sys.modules, "transformers", transformers)
    real_find_spec = worker.importlib.util.find_spec
    monkeypatch.setattr(worker.importlib.util, "find_spec", lambda name, *a: (object() if bnb else None) if name == "bitsandbytes" else real_find_spec(name, *a))
    return seen


def model_with_index(tmp_path):
    model = make_model_dir(tmp_path)
    names = ["model.embed_tokens.weight", "model.embed_tokens_per_layer.weight", "model.norm.weight"]
    names += [f"model.layers.{i}.mlp.up_proj.weight" for i in range(42)]
    (model / "model.safetensors.index.json").write_text(json.dumps({"metadata": {"total_size": 1}, "weight_map": {n: "shard" for n in names}}))
    return model


def load(core, model, precision, emit=None, cap=None):
    return worker.TorchGenerator(core, model, precision, cap, emit or Collect())


def test_a_big_card_loads_the_whole_model_in_bf16_the_way_the_card_does(tmp_path, monkeypatch):
    seen = fake_libraries(monkeypatch, free_gib=24.0, total_gib=24.0)
    events = Collect()
    generator = load(cg, model_with_index(tmp_path), "auto", events)
    path, kwargs = seen["from_pretrained"][0]
    assert kwargs == {"dtype": "bf16-dtype", "use_kernels": False, "device_map": {"": 0}} and generator.precision == "bf16" and path == seen["tokenizer_path"]
    assert [e["event"] for e in events.events] == ["loading", "loaded"] and events.of("loading")[0]["precision"] == "bf16"
    loaded = events.of("loaded")[0]
    assert loaded["gpu_allocated_gib"] == 3.1 and loaded["generation_defaults"] == {"top_k": 64, "top_p": 0.95, "temperature": 1.0}
    assert "cpu_peak_rss_gib" in loaded and loaded["seconds"] >= 0


def test_a_small_card_loads_four_bit_with_the_per_layer_tables_on_the_processor(tmp_path, monkeypatch):
    seen = fake_libraries(monkeypatch, free_gib=5.0)
    events = Collect()
    generator = load(cg, model_with_index(tmp_path), "auto", events)
    _, kwargs = seen["from_pretrained"][0]
    quant = kwargs["quantization_config"].kwargs
    assert quant == {"load_in_4bit": True, "bnb_4bit_quant_type": "nf4", "bnb_4bit_compute_dtype": "bf16-dtype", "bnb_4bit_use_double_quant": True,
                     "llm_int8_enable_fp32_cpu_offload": True}
    device_map = kwargs["device_map"]
    assert device_map["model.embed_tokens_per_layer"] == "cpu" and device_map["model.embed_tokens"] == 0 and device_map["lm_head"] == 0
    assert all(device_map[f"model.layers.{i}"] == 0 for i in range(42)) and generator.precision == "4bit"
    assert events.of("loading")[0]["per_layer_tables_on_cpu"] is True and events.of("loading")[0]["estimated_gpu_gib"] == 4.3
    assert "5.0 GiB" in events.of("loading")[0]["why"] and events.of("loading")[0]["free_gpu_gib"] == 5.0


def test_eight_bit_and_the_spill_to_ram_are_configured_as_asked(tmp_path, monkeypatch):
    seen = fake_libraries(monkeypatch, free_gib=7.0)
    load(cg, model_with_index(tmp_path), "8bit")
    quant = seen["from_pretrained"][0][1]["quantization_config"].kwargs
    assert quant == {"load_in_8bit": True, "llm_int8_enable_fp32_cpu_offload": True}
    seen = fake_libraries(monkeypatch, free_gib=6.0, bnb=False)
    events = Collect()
    load(cg, model_with_index(tmp_path), "auto", events)
    kwargs = seen["from_pretrained"][0][1]
    assert "quantization_config" not in kwargs and kwargs["dtype"] == "bf16-dtype"
    on_card = [i for i in range(42) if kwargs["device_map"][f"model.layers.{i}"] == 0]
    assert 0 < len(on_card) < 42 and on_card == list(range(len(on_card))) and kwargs["device_map"]["model.embed_tokens_per_layer"] == "cpu"
    assert "spill to RAM" in events.of("loading")[0]["why"]


def test_a_failed_load_names_the_precision_and_what_to_try(tmp_path, monkeypatch):
    fake_libraries(monkeypatch, free_gib=5.0, fail_load=True)
    with pytest.raises(cg.LoadError, match=r"loaded as 4bit \(OSError: CUDA out of memory.*Try precision bf16"):
        load(cg, model_with_index(tmp_path), "auto")
    fake_libraries(monkeypatch, free_gib=24.0, fail_load=True)
    with pytest.raises(cg.LoadError, match=r"as bf16.*Try precision 4bit"):
        load(cg, model_with_index(tmp_path), "auto")
    fake_libraries(monkeypatch, free_gib=3.0)
    with pytest.raises(cg.LoadError, match="4bit needs about 4.3 GiB"):
        load(cg, model_with_index(tmp_path), "auto")
    fake_libraries(monkeypatch, free_gib=24.0, bnb=False)
    with pytest.raises(cg.LoadError, match="bitsandbytes"):
        load(cg, model_with_index(tmp_path), "4bit")
    fake_libraries(monkeypatch, free_gib=40.0)
    assert load(cg, model_with_index(tmp_path), "auto", cap=6.0).plan.placement == "split"          # the person's cap on memory


def test_generation_is_the_cards_call_and_only_the_new_tokens_are_decoded(tmp_path, monkeypatch):
    seen = fake_libraries(monkeypatch, free_gib=24.0, answer_ids=(5, 6, 7, 1))
    generator = load(cg, model_with_index(tmp_path), "auto")
    text, info = generator.generate("PROMPT", seed=123, temperature=0.7, max_new_tokens=8192, ligand="aspirin", sample=0)
    assert seen["tokenizer_calls"] == [("<bos><|turn>user\nPROMPT<turn|>\n<|turn>model\n", "pt", False)]      # the turn format, no second <bos>
    call = seen["generate"][0]
    assert {k: v for k, v in call.items() if k not in ("input_ids", "device")} == {"max_new_tokens": 8192, "do_sample": True, "temperature": 0.7,
                                                                                   "pad_token_id": 0, "eos_token_id": [1, 106]}
    assert "top_k" not in call and "top_p" not in call and seen["manual_seed"] == [123]            # the model's own generation_config governs top-k and top-p
    assert seen["decode"] == [([5, 6, 7, 1], True)] and text == "+G01 -G02"                         # new tokens only, special tokens skipped, stripped
    assert info == {"prompt_tokens": 11, "new_tokens": 4, "finish": "eos", "gpu_peak_gib": 4.25}
    seen = fake_libraries(monkeypatch, free_gib=24.0, answer_ids=(5, 6, 7, 8))
    assert load(cg, model_with_index(tmp_path), "auto").generate("P", 1, 0.7, 4)[1]["finish"] == "length"


# ---- keeping the per-layer table on the processor -----------------------------------------------------------------------------------------------
class Tensor:
    def __init__(self, device="meta"):
        self.device = types.SimpleNamespace(type=device)

    def to(self, device):
        return Tensor(device if isinstance(device, str) else device.type)


class TableModule:
    """The per-layer embedding as accelerate leaves it when it was placed on the processor: a placeholder weight and a hook."""

    def __init__(self, offloaded=True, table="TABLE"):
        self.weight = Tensor("meta" if offloaded else "cpu")
        self._hf_hook = types.SimpleNamespace(weights_map={"weight": Tensor("cpu")} if table else {}) if offloaded else None
        self.pre, self.post, self.moved = [], [], []

    def to(self, device):
        self.moved.append(device)
        return self

    def register_forward_pre_hook(self, fn):
        self.pre.append(fn)

    def register_forward_hook(self, fn):
        self.post.append(fn)


class FakeModelWithTable:
    def __init__(self, table):
        self.table = table

    def named_modules(self):
        return [("", self), ("model", object()), ("model.embed_tokens_per_layer", self.table)] if self.table is not None else [("", self)]

    def get_input_embeddings(self):
        return types.SimpleNamespace(weight=types.SimpleNamespace(device=Dev("cuda:0")))


def fake_accelerate(monkeypatch, removed):
    hooks = types.ModuleType("accelerate.hooks")
    hooks.remove_hook_from_module = lambda module, recurse=False: (removed.append(module), setattr(module, "_hf_hook", None))
    monkeypatch.setitem(sys.modules, "accelerate", types.ModuleType("accelerate"))
    monkeypatch.setitem(sys.modules, "accelerate.hooks", hooks)


def test_an_offloaded_table_gets_its_weights_back_and_a_lookup_that_runs_on_the_processor_and_answers_to_the_card(monkeypatch):
    removed = []
    fake_accelerate(monkeypatch, removed)
    torch = types.SimpleNamespace(nn=types.SimpleNamespace(Parameter=lambda tensor, requires_grad: tensor))
    table = TableModule(offloaded=True)
    events = Collect()
    assert worker.keep_per_layer_embeddings_on_cpu(FakeModelWithTable(table), torch, events) is True
    assert removed == [table] and table.weight.device.type == "cpu" and table.moved == ["cpu"] and not events.events
    ids = types.SimpleNamespace(to=lambda device: f"ids on {device}")
    assert table.pre[0](table, (ids,)) == ("ids on cpu",)                                  # the token ids go to the table
    assert table.post[0](table, (ids,), Tensor("cpu")).device.type == "cuda"               # the answer comes back to the card


def test_a_table_that_cannot_be_recovered_is_reported_not_hidden(monkeypatch):
    removed = []
    fake_accelerate(monkeypatch, removed)
    torch = types.SimpleNamespace(nn=types.SimpleNamespace(Parameter=lambda tensor, requires_grad: tensor))
    events = Collect()
    unrecoverable = TableModule(offloaded=True, table=None)
    assert worker.keep_per_layer_embeddings_on_cpu(FakeModelWithTable(unrecoverable), torch, events) is False
    assert events.of("warning")[0]["code"] == "CG-PLE-OFFLOADED" and removed == [] and unrecoverable._hf_hook is not None      # accelerate's hook stays
    events = Collect()
    assert worker.keep_per_layer_embeddings_on_cpu(FakeModelWithTable(None), torch, events) is False and events.of("warning")[0]["code"] == "CG-PLE-NOT-FOUND"
    plain = TableModule(offloaded=False)
    events = Collect()
    assert worker.keep_per_layer_embeddings_on_cpu(FakeModelWithTable(plain), torch, events) is True and plain.moved == ["cpu"] and len(plain.pre) == 1


# ---- the worker as a process ----------------------------------------------------------------------------------------------------------------
def test_the_worker_runs_as_a_process_that_cannot_import_ligandry_and_prints_one_json_event_per_line(tmp_path):
    model = make_model_dir(tmp_path)
    request = write_request(tmp_path / "work", model, LIGANDS[:2], n_samples=2)
    script = Path(worker.__file__)
    env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
    env[cg.STUB_ENV] = "1"
    done = subprocess.run([sys.executable, "-I", str(script), "--request", str(request), "--workdir", str(tmp_path / "work")],
                          capture_output=True, text=True, env=env, cwd=str(tmp_path), timeout=120)
    assert done.returncode == 0, done.stderr
    events = [json.loads(line) for line in done.stdout.splitlines()]
    assert [e["event"] for e in events] == ["loaded", "ligand_start", "sample", "sample", "ligand_done", "ligand_start", "sample", "sample", "ligand_done", "done"]
    assert all(isinstance(e["t"], float) for e in events) and [e["t"] for e in events] == sorted(e["t"] for e in events)
    assert json.loads((tmp_path / "work" / "aspirin" / cg.RESPONSE_FILE).read_text())["readouts"]["n_samples"] == 2


def test_the_process_exits_with_two_and_says_why_when_the_request_cannot_be_read_or_served(tmp_path):
    script = Path(worker.__file__)
    env = {**os.environ, cg.STUB_ENV: "1"}
    done = subprocess.run([sys.executable, "-I", str(script), "--request", str(tmp_path / "missing.json"), "--workdir", str(tmp_path / "w")],
                          capture_output=True, text=True, env=env, cwd=str(tmp_path), timeout=60)
    assert done.returncode == 2 and json.loads(done.stdout.splitlines()[-1])["code"] == "E_CELLGEMMA_REQUEST" and "cannot be read" in done.stderr
    request = write_request(tmp_path / "w", make_model_dir(tmp_path), LIGANDS[:1], dataset="k562")
    done = subprocess.run([sys.executable, "-I", str(script), "--request", str(request), "--workdir", str(tmp_path / "w")],
                          capture_output=True, text=True, env=env, cwd=str(tmp_path), timeout=60)
    assert done.returncode == 2 and "is not available" in json.loads(done.stdout.splitlines()[-1])["message"]


def test_the_plain_logic_is_loaded_by_path_when_the_package_cannot_be_imported(monkeypatch):
    import ligandry
    monkeypatch.delattr(ligandry, "cellgemma")
    monkeypatch.setitem(sys.modules, "ligandry.cellgemma", None)
    monkeypatch.delitem(sys.modules, "ligandry_cellgemma_core", raising=False)
    core = worker.load_core()
    assert core is not cg and core.__name__ == "ligandry_cellgemma_core" and core.PREAMBLE == cg.PREAMBLE and sys.modules["ligandry_cellgemma_core"] is core
    assert worker.load_core() is core                                                       # loaded once
    assert core.top_genes([1.0, 2.0], ["A", "B"]) == "B A" and core.DatasetBundle.__name__ == "DatasetBundle"
    sys.modules.pop("ligandry_cellgemma_core", None)
