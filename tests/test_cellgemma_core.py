"""The CellGemma logic that needs no GPU and no torch (ligandry/cellgemma.py), against values worked out by hand and against the
model card's own code: the prompt, the parser, the decoder, the reconstruction, the readouts, the safetensors reader, the file
table and the choice of precision."""

import json
import math
import os
import random
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

from cellgemma_data import DATASET, HIDDEN, INPUT_DIM, make_model_dir, small_table
from ligandry import cellgemma as cg

CARD_PREAMBLE = ("Examine how the single-cell sample, captured in 'Source:', responds transcriptionally to the perturbation under the "
                 "stated experimental conditions. You are given the dataset-wide average prediction in 'Mean Global prediction:' and you "
                 "need to predict the residual from that mean to the true final expression.")


# ---- the prompt ---------------------------------------------------------------------------------------------------------------
def test_the_preamble_is_the_cards_sentence_word_for_word():
    assert cg.PREAMBLE == CARD_PREAMBLE


def test_the_prompt_is_the_cards_template_byte_for_byte():
    genes = ["TP53", "MYC", "EGFR", "GAPDH"]
    ctrl = np.array([0.0, 2.5, 1.0, 4.0], dtype=np.float32)
    baseline = np.array([0.25, 0.0, 1.5, 3.0], dtype=np.float32)
    text = cg.drug_perturbation_text("Panobinostat", "Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1", 0.5)
    expected = (CARD_PREAMBLE + "\n\n"
                "Drug name: Panobinostat\nDrug SMILES: Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1\nConcentration: 0.5 uM\n\n"
                "Source: GAPDH MYC EGFR\n\n"
                "Mean Global prediction: GAPDH EGFR TP53\n"
                "Target: ")
    assert cg.build_prompt(text, genes, ctrl, baseline) == expected
    assert cg.chat_text("X") == "<bos><|turn>user\nX<turn|>\n<|turn>model\n"
    assert cg.chat_text(expected).startswith("<bos><|turn>user\nExamine how") and cg.chat_text(expected).endswith("Target: <turn|>\n<|turn>model\n")


def test_top_genes_orders_by_value_keeps_only_positive_ones_and_breaks_ties_like_a_stable_argsort():
    genes = [f"G{i}" for i in range(7)]
    values = [1.0, 3.0, 3.0, 0.0, 2.0, -1.0, float("nan")]
    assert cg.top_genes(values, genes) == "G2 G1 G4 G0"             # the tie G1/G2: the later gene comes first
    assert cg.top_genes(values, genes, k=2) == "G2 G1"
    assert cg.top_genes([0.0, 0.0], ["A", "B"]) == "" and cg.top_genes([], []) == ""
    rng = np.random.default_rng(11)
    v = np.round(rng.uniform(-0.5, 3, 500), 1).astype(np.float32)     # many ties
    names = [f"X{i}" for i in range(500)]
    reference = [names[i] for i in np.argsort(v, kind="stable")[::-1] if v[i] > 0]
    assert cg.top_genes(v, names, k=1000) == " ".join(reference[:1000])
    assert cg.top_genes(v, names, k=7) == " ".join(reference[:7])
    assert len(cg.top_genes(np.ones(1500, dtype=np.float32), [f"Y{i}" for i in range(1500)]).split()) == 1000     # at most 1,000


def test_drug_text_formats_the_concentration_as_a_plain_decimal_with_its_unit():
    assert cg.drug_perturbation_text("a", "CCO") == "Drug name: a\nDrug SMILES: CCO\nConcentration: 0.5 uM"
    for value, shown in ((10, "10"), (10.0, "10"), (2.50, "2.5"), (1e-05, "0.00001"), (100.0, "100"), ("0.1", "0.1"), (np.float64(0.05), "0.05")):
        assert cg.drug_perturbation_text("a", "CCO", value).endswith(f"Concentration: {shown} uM")
    assert cg.drug_perturbation_text("a", "CCO", 5, unit="nM").endswith("Concentration: 5 nM")
    for bad in (0, -1, float("nan"), float("inf"), "abc", True, None):
        with pytest.raises(cg.RequestError):
            cg.drug_perturbation_text("a", "CCO", bad)
    with pytest.raises(cg.RequestError):
        cg.drug_perturbation_text("a", "CCO", 1, unit="mol/L")
    for name, smiles in (("", "CCO"), ("a\nb", "CCO"), ("a", ""), ("a", None), ("a", "CC O"), ("a", "CC\nO")):
        with pytest.raises(cg.RequestError):
            cg.drug_perturbation_text(name, smiles)


def test_the_other_perturbation_kinds_say_clearly_that_they_are_not_built():
    for build in (cg.genetic_perturbation_text, cg.cytokine_perturbation_text, cg.clinical_perturbation_text):
        with pytest.raises(NotImplementedError, match="small molecules"):
            build("MYC")


# ---- the answer ---------------------------------------------------------------------------------------------------------------------
def test_parse_keeps_known_genes_in_the_order_written_upper_cases_them_and_drops_the_rest():
    index = {"TP53": 0, "MYC": 1, "EGFR": 2}
    assert cg.parse_genes("+TP53 -MYC +egfr -XYZ +NOTAGENE + - foo --MYC", index) == (["TP53", "EGFR"], ["MYC"])
    assert cg.parse_genes("-MYC\n+TP53\t-EGFR  +MYC", index) == (["TP53", "MYC"], ["MYC", "EGFR"])      # a gene may be on both lists; lines and tabs separate tokens
    assert cg.parse_genes("", index) == ([], []) and cg.parse_genes("TP53 MYC", index) == ([], [])
    assert cg.parse_genes("+TP53 +TP53", index) == (["TP53", "TP53"], [])                                # repeats are kept, as the card's parser keeps them
    stats = cg.parse_stats("+TP53 -MYC +egfr -XYZ +NOTAGENE + - foo", index)
    assert stats == {"tokens": 8, "signed": 7, "kept_up": 2, "kept_down": 1, "unknown": 4}


def test_a_gene_list_typed_by_a_person_is_split_on_commas_semicolons_and_spaces():
    assert cg.parse_gene_list("tp53, MYC;egfr  tp53\nGAPDH") == ["TP53", "MYC", "EGFR", "GAPDH"]
    assert cg.parse_gene_list(None) == [] and cg.parse_gene_list("  ,; ") == [] and cg.parse_gene_list(["a", "A", "b"]) == ["A", "B"]


# ---- safetensors --------------------------------------------------------------------------------------------------------------------
def _bf16_file(path: Path) -> None:
    header = json.dumps({"w": {"dtype": "BF16", "shape": [2], "data_offsets": [0, 4]}, "__metadata__": {"format": "pt"}}).encode()
    path.write_bytes(struct.pack("<Q", len(header)) + header + struct.pack("<HH", 0x3F80, 0xC000))        # 1.0 and -2.0


def test_the_safetensors_reader_round_trips_every_type_it_may_meet_and_reads_bf16(tmp_path):
    tensors = {"a": np.arange(6, dtype=np.float32).reshape(2, 3), "b": np.array(7, dtype=np.int64), "c": np.array([True, False]),
               "d": np.arange(4, dtype=np.float16), "e": np.array([[1, 2]], dtype=np.uint8)}
    cg.write_safetensors(tmp_path / "t.safetensors", tensors)
    back = cg.read_safetensors(tmp_path / "t.safetensors")
    assert set(back) == set(tensors)
    for name, arr in tensors.items():
        assert back[name].shape == arr.shape and back[name].dtype == arr.dtype and np.array_equal(back[name], arr)
    _bf16_file(tmp_path / "bf.safetensors")
    assert cg.read_safetensors(tmp_path / "bf.safetensors")["w"].tolist() == [1.0, -2.0]


def test_a_damaged_safetensors_file_is_refused_with_a_reason(tmp_path):
    good = tmp_path / "g.safetensors"
    cg.write_safetensors(good, {"a": np.zeros(4, dtype=np.float32)})
    blob = good.read_bytes()
    cases = {"short": blob[:5], "header too long": struct.pack("<Q", 10 ** 6) + blob[8:], "cut data": blob[:-4],
             "not json": struct.pack("<Q", 4) + b"{{{{" + b"\0" * 16}
    for label, data in cases.items():
        path = tmp_path / f"{label.replace(' ', '_')}.safetensors"
        path.write_bytes(data)
        with pytest.raises(cg.DataError):
            cg.read_safetensors(path)
    header = json.dumps({"a": {"dtype": "C64", "shape": [1], "data_offsets": [0, 8]}}).encode()
    (tmp_path / "t.safetensors").write_bytes(struct.pack("<Q", len(header)) + header + b"\0" * 8)
    with pytest.raises(cg.DataError, match="unsupported"):
        cg.read_safetensors(tmp_path / "t.safetensors")


# ---- the decoder ---------------------------------------------------------------------------------------------------------------------
def _random_state(seed=7, input_dim=INPUT_DIM, hidden=HIDDEN, final_bias=-8.0):
    rng = np.random.default_rng(seed)
    width = input_dim + 1
    state = {}
    # statistics of the features `_inputs` makes (direction, rank, two list lengths, seven zeros, the task bit) and of the control value
    mean = [0.5, 250.0, 45.0, 45.0] + [0.0] * 7 + [1.0, 2.0]
    var = [0.25, 21000.0, 400.0, 400.0] + [1.0] * 7 + [1.0, 1.3]
    bn = {"weight": rng.uniform(0.8, 1.2, width), "bias": rng.normal(0, 0.1, width), "running_mean": np.array(mean) * rng.uniform(0.9, 1.1, width),
          "running_var": np.array(var) * rng.uniform(0.9, 1.1, width)}
    for prefix in ("bn0.", "mlp.0."):
        for k, v in bn.items():
            state[prefix + k] = v.astype(np.float32)
        state[prefix + "num_batches_tracked"] = np.array(5, dtype=np.int64)
    previous, index = width, 1
    for size in list(hidden) + [1]:
        state[f"mlp.{index}.weight"] = rng.normal(0, 0.5, (size, previous)).astype(np.float32)
        state[f"mlp.{index}.bias"] = rng.normal(0, 0.2, size).astype(np.float32)
        previous, index = size, index + 2
    state[f"mlp.{index - 2}.bias"] = np.array([final_bias], dtype=np.float32)
    return state


def _inputs(n=200, seed=3):
    rng = np.random.default_rng(seed)
    features = np.zeros((n, INPUT_DIM), dtype=np.float32)
    features[:, 0] = rng.integers(0, 2, n)
    features[:, 1] = rng.integers(0, 500, n)
    features[:, 2] = features[:, 3] = rng.integers(10, 80, n)
    features[:, 11] = 1.0
    ctrl = rng.uniform(0.0, 4.0, n).astype(np.float32)
    ctrl[:5] = 0.0                                                   # a gene that is not expressed in the baseline
    return features, ctrl


def reference_decoder(features, ctrl, state, hidden=HIDDEN):
    """The card's forward pass, one row at a time in float64 with math.exp: the straightforward reading of the formulas."""
    layers = []
    for i in range(1, 2 * len(hidden) + 2, 2):
        layers.append((state[f"mlp.{i}.weight"].astype(float).tolist(), state[f"mlp.{i}.bias"].astype(float).tolist()))
    bn = {k: state["bn0." + k].astype(float).tolist() for k in ("weight", "bias", "running_mean", "running_var")}
    outputs, raw = [], []
    for f, c in zip(features.astype(float).tolist(), ctrl.astype(float).tolist()):
        row = f + [c]
        row = [(v - m) / math.sqrt(var + 1e-5) * w + b for v, m, var, w, b in zip(row, bn["running_mean"], bn["running_var"], bn["weight"], bn["bias"])]
        for n, (w_rows, b_vec) in enumerate(layers):
            row = [sum(a * r for a, r in zip(w_row, row)) + bias for w_row, bias in zip(w_rows, b_vec)]
            if n < len(layers) - 1:
                row = [max(0.0, v) for v in row]
        x, eps = row[0], 1e-6
        safe = c - (eps if x >= 0 else -eps)
        negative = safe * (math.exp(min(x / safe, 88.0)) - 1.0)
        outputs.append((x if x > 0 else negative) + eps)
        raw.append(x)
    return np.array(outputs), np.array(raw)


def test_the_numpy_decoder_matches_a_plain_reading_of_the_cards_formulas_on_both_branches():
    state = _random_state()
    decoder = cg.decoder_from_state(state, INPUT_DIM, HIDDEN)
    features, ctrl = _inputs()
    got = decoder(features, ctrl)
    expected, raw = reference_decoder(features, ctrl, state)
    assert (raw > 0).sum() > 20 and (raw < 0).sum() > 20            # the positive branch (x) and the negative one (bounded by the control) are both exercised
    assert got.dtype == np.float32 and got.shape == (200,)
    assert np.allclose(got, expected, rtol=2e-4, atol=2e-5)
    negative = raw < 0
    assert (got[negative] > -ctrl[negative] - 1e-3).all()            # a negative change never takes the expression below zero
    assert (got[:5][raw[:5] < 0] <= 2e-6).all()                      # no baseline expression, nothing to take away


def test_the_hand_built_decoder_gives_the_numbers_worked_out_on_paper():
    decoder = cg.decoder_from_state(cg.synthetic_decoder_state(), INPUT_DIM, HIDDEN)
    def feats(is_up, rank, n_up=20, n_down=10):
        return [is_up, rank, n_up, n_down] + [0.0] * 7 + [1.0]
    up0, up100, down0, down100 = decoder(np.array([feats(1, 0), feats(1, 100), feats(0, 0), feats(0, 100)]), np.array([2.0, 2.0, 2.0, 2.0]))
    assert up0 == pytest.approx(0.5, abs=1e-5) and up100 == pytest.approx(0.498, abs=1e-5)        # 0.5 - 0.00002 * rank
    ratio = -0.5 / 2.000001
    assert down0 == pytest.approx(2.000001 * (math.exp(ratio) - 1) + 1e-6, abs=1e-5)                # -0.4424: bounded by the control of 2.0
    assert down100 == pytest.approx(2.000001 * (math.exp(-0.502 / 2.000001) - 1) + 1e-6, abs=1e-5)
    assert float(decoder(np.array([feats(0, 3)]), np.array([0.0]))[0]) == pytest.approx(0.0, abs=2e-6)


def test_a_decoder_that_does_not_fit_its_config_is_refused():
    state = cg.synthetic_decoder_state()
    with pytest.raises(cg.DataError, match="Linear layers"):
        cg.decoder_from_state(state, INPUT_DIM, (32, 32))
    with pytest.raises(cg.DataError, match="widths"):
        cg.decoder_from_state(state, INPUT_DIM, (32, 16, 32))
    with pytest.raises(cg.DataError, match="BatchNorm"):
        cg.decoder_from_state({k: v for k, v in state.items() if not k.startswith(("bn0.", "mlp.0."))}, INPUT_DIM, HIDDEN)
    with pytest.raises(cg.DataError):
        cg.decoder_from_state(state, INPUT_DIM + 1, HIDDEN)
    decoder = cg.decoder_from_state(state, INPUT_DIM, HIDDEN)
    with pytest.raises(cg.DataError, match="decoder input"):
        decoder(np.zeros((3, 5)), np.zeros(3))
    only_mlp0 = {k.replace("bn0.", "mlp.0."): v for k, v in state.items() if not k.startswith("bn0.")}
    assert cg.decoder_from_state(only_mlp0, INPUT_DIM, HIDDEN).input_dim == INPUT_DIM       # either name of the BatchNorm will do


def test_the_decoder_equals_the_cards_torch_class(tmp_path):
    """The model card's own ExpressionDecoder, in a Python that has torch, on random weights and on any real decoder files at
    LIGANDRY_TEST_CELLGEMMA_DECODERS (a folder with <dataset>/config.json and model.safetensors)."""
    python = os.environ.get("LIGANDRY_TEST_TORCH_PYTHON")
    if not python or not Path(python).is_file():
        pytest.skip("LIGANDRY_TEST_TORCH_PYTHON is not set (a Python with torch)")
    helper = Path(__file__).parent / "data" / "cellgemma_torch_reference.py"
    cases = [("random", _random_state(), INPUT_DIM, HIDDEN)]
    real = os.environ.get("LIGANDRY_TEST_CELLGEMMA_DECODERS")
    if real:
        for folder in sorted(Path(real).iterdir()):
            if (folder / "model.safetensors").is_file():
                config = json.loads((folder / "config.json").read_text())
                cases.append((folder.name, cg.read_safetensors(folder / "model.safetensors"), config["input_dim"], tuple(config["hidden_dims"])))
    features, ctrl = _inputs(400, seed=9)
    for label, state, input_dim, hidden in cases:
        np.savez(tmp_path / f"{label}-w.npz", **state)
        np.savez(tmp_path / f"{label}-i.npz", features=features, ctrl=ctrl)
        subprocess.run([python, "-B", str(helper), str(tmp_path / f"{label}-w.npz"), str(tmp_path / f"{label}-i.npz"), str(tmp_path / f"{label}.npy"),
                        str(input_dim), ",".join(map(str, hidden))], check=True, capture_output=True, timeout=300)
        theirs = np.load(tmp_path / f"{label}.npy")
        ours = cg.decoder_from_state(state, input_dim, hidden)(features, ctrl)
        assert np.allclose(ours, theirs, rtol=1e-4, atol=1e-5), f"{label}: largest difference {np.abs(ours - theirs).max():.3g}"


# ---- reconstruction ------------------------------------------------------------------------------------------------------------------
def test_reconstruct_gives_every_listed_gene_the_decoders_change_and_leaves_the_others_on_the_baseline():
    genes = ["A", "B", "C", "D", "E", "F"]
    ctrl = np.array([1.0, 2.0, 3.0, 0.0, 4.0, 0.5], dtype=np.float32)
    baseline = np.array([1.1, 2.0, 2.5, 0.0, 4.2, 0.4], dtype=np.float32)
    decoder = cg.decoder_from_state(cg.synthetic_decoder_state(), INPUT_DIM, HIDDEN)
    predicted, lfc = cg.reconstruct(["B", "E"], ["C"], genes, ctrl, baseline, decoder)
    assert predicted.dtype == np.float32
    assert predicted[1] == pytest.approx(2.0 + 0.5, abs=1e-4)                                   # B: up, rank 0
    assert predicted[4] == pytest.approx(4.2 + 0.5 - 0.00002, abs=1e-4)                          # E: up, rank 1
    assert predicted[2] == pytest.approx(2.5 + 2.500001 * (math.exp(-0.5 / 2.500001) - 1), abs=1e-4)        # C: down, rank 0, control 2.5
    for untouched in (0, 3, 5):
        assert predicted[untouched] == baseline[untouched]
    assert lfc.tolist() == pytest.approx((predicted - ctrl).tolist())
    assert lfc[0] == pytest.approx(0.1, abs=1e-6) and lfc[3] == 0.0                              # the mean-shift part alone
    nothing, same = cg.reconstruct([], [], genes, ctrl, baseline, decoder)
    assert nothing.tolist() == baseline.tolist() and same.tolist() == (baseline - ctrl).tolist()


def test_the_features_the_decoder_sees_are_direction_rank_and_both_list_lengths():
    seen = []

    class Spy:
        def __call__(self, features, ctrl):
            seen.append((np.array(features), np.array(ctrl)))
            return np.zeros(len(ctrl), dtype=np.float32)

    genes = list("ABCDE")
    base = np.arange(1, 6, dtype=np.float32)
    cg.reconstruct(["A", "C"], ["B"], genes, base, base, Spy())
    features, ctrl = seen[0]
    assert features.tolist() == [[1, 0, 2, 1] + cg.TASK_ONE_HOT, [1, 1, 2, 1] + cg.TASK_ONE_HOT, [0, 0, 2, 1] + cg.TASK_ONE_HOT]
    assert cg.TASK_ONE_HOT == [0, 0, 0, 0, 0, 0, 0, 1] and ctrl.tolist() == [1.0, 3.0, 2.0]       # the control is the baseline value of the gene


# ---- readouts ------------------------------------------------------------------------------------------------------------------------
def test_response_strength_is_the_root_mean_square_of_the_predicted_change():
    assert cg.response_strength([3.0, 4.0]) == pytest.approx(math.sqrt(12.5))
    assert cg.response_strength(np.array([-2.0, 2.0, 0.0, 0.0], dtype=np.float32)) == pytest.approx(math.sqrt(2.0))
    assert cg.response_strength([0.0, 0.0]) == 0.0
    with pytest.raises(cg.DataError):
        cg.response_strength([])


def test_signature_score_is_mean_up_minus_mean_down_and_refuses_what_it_cannot_score():
    genes = ["A", "B", "C", "D"]
    lfc = [1.0, 3.0, -2.0, 0.0]
    assert cg.signature_score(lfc, genes, ["A", "B"], ["C"]) == pytest.approx(4.0)          # (1 + 3) / 2 - (-2)
    assert cg.signature_score(lfc, genes, ["A", "B"], []) == pytest.approx(2.0)
    assert cg.signature_score(lfc, genes, [], ["C"]) == pytest.approx(2.0)                  # a down-only signature: the more it falls, the higher
    assert cg.signature_score(lfc, genes, ["A", "ZZZ"], ["D"]) == pytest.approx(1.0)        # a gene the dataset lacks is left out
    with pytest.raises(cg.RequestError, match="at least one gene"):
        cg.signature_score(lfc, genes, [], [])
    with pytest.raises(cg.RequestError, match="none of the up genes"):
        cg.signature_score(lfc, genes, ["ZZZ"], ["C"])
    assert cg.readouts(lfc, genes)["signature_score"] is None
    assert cg.readouts(lfc, genes, ["A"], ["C"])["signature_score"] == pytest.approx(3.0)


# ---- the baseline cell ---------------------------------------------------------------------------------------------------------------
def test_a_bundle_is_the_cards_load_control_cell_and_load_decoder_in_one(tmp_path):
    model = make_model_dir(tmp_path)
    controls = json.loads((model / "controls_sample.json").read_text())[DATASET]
    mean = json.loads((model / "decoders" / DATASET / "mean_delta_global.json").read_text())
    bundle = cg.load_bundle(model, DATASET, cell_index=1)
    assert bundle.genes == [g.upper() for g in controls["genes"]] and bundle.gene_to_idx["G05"] == 5 and not bundle.synthetic
    ctrl = np.array(controls["cells"][1]["expression"], dtype=np.float32)
    mean_vec = np.array([mean[g] for g in bundle.genes], dtype=np.float32)
    assert bundle.ctrl_expr.tolist() == ctrl.tolist() and bundle.ctrl_expr.dtype == np.float32
    assert bundle.baseline.tolist() == np.maximum(0.0, ctrl + mean_vec).tolist() and (bundle.baseline >= 0).all()
    assert bundle.cell == {"source": "controls_sample", "index": 1, "cells_available": 3, "genes": 40}
    assert bundle.decoder.input_dim == INPUT_DIM


def test_a_bundle_refuses_what_it_cannot_build_and_says_what_is_wrong(tmp_path):
    model = make_model_dir(tmp_path, datasets=(DATASET, "other"))
    with pytest.raises(cg.RequestError, match="3 control cells"):
        cg.load_bundle(model, DATASET, cell_index=3)
    with pytest.raises(cg.RequestError):
        cg.load_bundle(model, DATASET, cell_index=-1)
    with pytest.raises(cg.RequestError, match="unknown dataset"):
        cg.load_bundle(model, "nope")
    with pytest.raises(cg.DataError, match="no example cells for the dataset 'sciplex'"):
        cg.load_bundle(model, "sciplex")
    mean_path = model / "decoders" / DATASET / "mean_delta_global.json"
    mean = json.loads(mean_path.read_text())
    mean.pop("G03")
    mean_path.write_text(json.dumps(mean))
    with pytest.raises(cg.DataError, match="G03"):
        cg.load_bundle(model, DATASET)
    with pytest.raises(cg.DataError, match="cannot be read"):
        cg.load_bundle(tmp_path / "empty", DATASET)


def test_the_test_mode_builds_a_synthetic_dataset_when_the_files_are_missing_and_only_then(tmp_path):
    bundle = cg.load_bundle(tmp_path / "empty", DATASET, stub=True)
    assert bundle.synthetic and len(bundle.genes) == 300 and bundle.cell["source"] == "synthetic" and (bundle.baseline > 0).sum() > 200
    again = cg.load_bundle(tmp_path / "empty", DATASET, stub=True)
    assert again.baseline.tolist() == bundle.baseline.tolist()                                  # deterministic
    real = cg.load_bundle(make_model_dir(tmp_path), DATASET, stub=True)
    assert not real.synthetic and len(real.genes) == 40                                         # real files win
    with pytest.raises(cg.DataError):
        cg.load_bundle(tmp_path / "empty", DATASET, stub=False)                                 # a real run never falls back


def test_a_baseline_csv_is_read_upper_cased_with_unknown_genes_ignored_and_missing_ones_at_zero(tmp_path):
    genes = ["A", "B", "C", "D"]
    path = tmp_path / "b.csv"
    path.write_text("gene,expression\na,1.5\nB,0.25\nzzz,3\n")
    values, info = cg.read_baseline_csv(path, genes)
    assert values.tolist() == [1.5, 0.25, 0.0, 0.0] and values.dtype == np.float32
    assert info == {"genes_in_file": 3, "genes_matched": 2, "genes_ignored": 1, "genes_in_dataset": 4}
    path.write_text("A\t2\nC\t0\n\n")                                                            # no header, tab separated, a blank line
    assert cg.read_baseline_csv(path, genes)[0].tolist() == [2.0, 0.0, 0.0, 0.0]
    for text, message in (("A,1\nA,2\n", "twice"), ("A,-1\n", "finite number"), ("A,nan\n", "finite number"), ("A,x\nB,y\n", "not a number"),
                          ("A\n", "gene,expression"), ("ZZ,1\n", "none of the genes")):
        path.write_text(text)
        with pytest.raises(cg.DataError, match=message):
            cg.read_baseline_csv(path, genes)
    with pytest.raises(cg.DataError, match="cannot be read"):
        cg.read_baseline_csv(tmp_path / "missing.csv", genes)
    model = make_model_dir(tmp_path)
    path.write_text("g01,2.0\ng02,3.0\n")
    bundle = cg.load_bundle(model, DATASET, baseline_file=path)
    assert bundle.cell["source"] == "baseline_file" and bundle.ctrl_expr[1] == 2.0 and bundle.ctrl_expr[0] == 0.0


# ---- the files of the pinned commit --------------------------------------------------------------------------------------------------
def test_the_pinned_table_is_complete_consistent_and_about_the_commit_the_code_names():
    table = cg.load_table()
    assert table["revision"] == cg.REVISION and table["repo"] == cg.REPO and len(cg.REVISION) == 40
    files = {f["path"]: f for f in table["files"]}
    assert all(len(f["sha256"]) == 64 and set(f["sha256"]) <= set("0123456789abcdef") for f in files.values())
    assert len(files) == len(table["files"]) == 49 and all(f["size"] > 0 for f in files.values())
    decoders = {f["dataset"] for f in files.values() if f["role"] == "decoder"}
    assert decoders == set(cg.DATASETS)                                                           # a decoder for each of the 13 datasets
    shards = [files[f"model-0000{i}-of-00003.safetensors"]["size"] for i in (1, 2, 3)]
    assert shards == [4953075430, 6069289112, 4438775486]
    assert cg.PLE_BYTES + 152 == shards[1]                                                        # the per-layer tables are the whole second shard
    assert cg.EMBED_BYTES + cg.PLE_BYTES < cg.MODEL_BYTES_TOTAL <= sum(shards)
    wanted = cg.expected_files()
    assert len(wanted) == 21 and {f.dataset for f in wanted if f.role == "decoder"} == set(cg.SMALL_MOLECULE_DATASETS)
    assert not any(f.role == "kg" for f in wanted) and sum(f.size for f in wanted) == 15_569_445_125
    everything = cg.expected_files(cg.DATASETS)
    assert len(everything) == 49 and any(f.role == "kg" for f in everything)


def test_a_model_folder_is_checked_against_the_published_sizes(tmp_path):
    table = small_table()
    entries = cg.expected_files(["tahoe"], table)
    assert [f.path for f in entries] == ["config.json", "tokenizer.json", "controls_sample.json", "decoders/tahoe/model.safetensors"]
    assert len(cg.check_model_dir(tmp_path, entries)) == 4 and cg.check_model_dir(tmp_path, entries)[0] == "missing: config.json"
    for f in entries:
        (tmp_path / f.path).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / f.path).write_bytes(b"x" * f.size)
    assert cg.check_model_dir(tmp_path, entries) == []
    (tmp_path / "tokenizer.json").write_bytes(b"short")
    problems = cg.check_model_dir(tmp_path, entries)
    assert problems == ["wrong size: tokenizer.json (5 bytes, expected 10)"]
    assert cg.summarize_problems(["a", "b", "c", "d", "e"]) == "a; b; c (and 2 more)" and cg.summarize_problems(["a"]) == "a"
    assert len(cg.check_model_dir(tmp_path)) == 21                                               # the real table against an empty folder


def test_the_verify_command_reports_what_is_missing(tmp_path, capsys):
    assert cg.main(["verify", str(tmp_path)]) == 1
    out = capsys.readouterr().out
    assert "not complete" in out and "missing: model-00002-of-00003.safetensors" in out
    assert cg.main(["nonsense"]) == 2


# ---- names, seeds, the made-up answer -------------------------------------------------------------------------------------------------------
def test_folder_names_are_file_safe_unique_and_never_a_file_the_worker_uses():
    names = ["aspirin", "Aspirin", "a/b", "../x", "", "request.json", "Request.json", "a b", "a_b", "é"]
    folders = cg.ligand_dirnames(names)
    assert len(set(f.lower() for f in folders)) == len(names)
    assert all(f and "/" not in f and not f.startswith(".") and f.lower() not in {"request.json", "worker.log"} for f in folders)
    assert folders[0] == "aspirin" and folders[1] == "Aspirin-1" and folders[2] == "a_b" and cg.ligand_dirnames(names) == folders


def test_seeds_depend_on_the_run_the_molecule_and_the_sample_and_on_nothing_else():
    assert cg.derive_seed(7, "aa", 0) == cg.derive_seed(7, "aa", 0)
    assert len({cg.derive_seed(7, "aa", 0), cg.derive_seed(7, "aa", 1), cg.derive_seed(7, "bb", 0), cg.derive_seed(8, "aa", 0), cg.derive_seed(None, "aa", 0)}) == 5
    assert cg.derive_seed(None, "aa", 0) == cg.derive_seed(0, "aa", 0) and 0 <= cg.derive_seed(7, "aa", 0) < 2 ** 63


def test_the_made_up_answer_is_deterministic_parses_and_contains_a_gene_the_dataset_lacks():
    genes = [f"GENE{i:04d}" for i in range(1, 200)]
    text = cg.stub_generate("aspirin", genes, 7, 0)
    assert text == cg.stub_generate("aspirin", genes, 7, 0)
    assert text != cg.stub_generate("ibuprofen", genes, 7, 0) and text != cg.stub_generate("aspirin", genes, 7, 1)
    index = {g: i for i, g in enumerate(genes)}
    up, down = cg.parse_genes(text, index)
    assert 12 <= len(up) <= 40 and 8 <= len(down) <= 30 and not set(up) & set(down)
    assert cg.parse_stats(text, index)["unknown"] == 1 and "+NOTAGENE" in text.split()


# ---- precision -----------------------------------------------------------------------------------------------------------------------
def test_the_memory_estimates_follow_from_the_checkpoints_sizes():
    assert cg.estimate_gpu_gib("bf16", ple_on_cpu=False) == 15.4
    assert cg.estimate_gpu_gib("bf16", ple_on_cpu=True) == 9.7
    assert cg.estimate_gpu_gib("8bit", ple_on_cpu=True) == 6.1
    assert cg.estimate_gpu_gib("4bit", ple_on_cpu=True) == 4.3
    assert cg.estimate_gpu_gib("4bit", ple_on_cpu=False) > cg.estimate_gpu_gib("4bit", ple_on_cpu=True) + 5
    assert cg.BODY_BYTES == 7_946_704_980 and cg.BF16_MIN_FREE_GIB == 18.0


@pytest.mark.parametrize("requested,free,bnb,cap,name,placement,ple", [
    ("auto", 24.0, True, None, "bf16", "gpu", False),             # a big card: the model as published
    ("auto", 18.0, True, None, "bf16", "gpu", False),
    ("auto", 17.9, True, None, "4bit", "gpu", False),              # under 18: 4-bit; everything fits on the card, no table on the processor
    ("auto", 7.3, True, None, "4bit", "split", True),              # the owner's laptop card with the other program closed
    ("auto", 5.0, True, None, "4bit", "split", True),              # ... and with about 3 GB taken
    ("auto", 12.0, True, None, "4bit", "gpu", False),              # room for everything in 4 bits
    ("auto", 12.0, False, None, "bf16", "split", True),            # no bitsandbytes: bf16 without the tables on the card
    ("auto", 6.0, False, None, "bf16", "offload", True),           # ... and a small card: layers spill to RAM
    ("auto", 40.0, True, 6.0, "4bit", "split", True),              # a cap by the person wins over what is free
    ("bf16", 8.0, True, None, "bf16", "offload", True),            # an explicit choice is honoured, with a warning in the reasons
    ("bf16", 10.0, True, None, "bf16", "split", True),
    ("bf16", 30.0, True, None, "bf16", "gpu", False),
    ("8bit", 7.0, True, None, "8bit", "split", True),
    ("4bit", 5.0, True, None, "4bit", "split", True),
    ("4bit", 30.0, True, None, "4bit", "gpu", False),
])
def test_precision_is_chosen_from_the_free_graphics_memory(requested, free, bnb, cap, name, placement, ple):
    plan = cg.plan_precision(requested, free, bnb, cap)
    assert (plan.name, plan.placement, plan.ple_on_cpu) == (name, placement, ple)
    assert plan.reasons and plan.describe().startswith(name) and plan.estimated_gpu_gib > 0
    assert (plan.placement == "offload") == (plan.max_memory_gib is not None)
    if plan.placement != "offload":
        assert plan.estimated_gpu_gib <= min(free, cap or free) + 1e-9


def test_precision_failures_say_which_precision_how_much_is_free_and_what_to_do():
    with pytest.raises(cg.LoadError, match="no CUDA graphics card"):
        cg.plan_precision("auto", None, True)
    with pytest.raises(cg.LoadError, match=r"8bit needs about 6\.1 GiB"):
        cg.plan_precision("8bit", 5.0, True)
    with pytest.raises(cg.LoadError, match="4bit needs about 4.3 GiB.*Close other programs"):
        cg.plan_precision("auto", 3.0, True)
    with pytest.raises(cg.LoadError, match="bitsandbytes"):
        cg.plan_precision("4bit", 24.0, False)
    with pytest.raises(cg.RequestError, match="precision must be one of"):
        cg.plan_precision("fp8", 24.0, True)
    capped = cg.plan_precision("auto", 40.0, True, 6.0)
    assert "capped at 6 GiB by you" in capped.describe()


def test_the_device_map_places_every_module_the_checkpoint_names_with_the_per_layer_tables_on_the_processor():
    names = ["model.embed_tokens.weight", "model.embed_tokens_per_layer.weight", "model.per_layer_model_projection.weight",
             "model.per_layer_projection_norm.weight", "model.norm.weight"]
    for i in range(4):
        names += [f"model.layers.{i}.self_attn.q_proj.weight", f"model.layers.{i}.mlp.up_proj.weight", f"model.layers.{i}.layer_scalar"]
    full = cg.device_map_for(names, gpu=0)
    assert full["model.embed_tokens_per_layer"] == "cpu" and full["lm_head"] == 0 and full["model.embed_tokens"] == 0
    assert full["model.layers.3"] == 0 and full["model.norm"] == 0 and full["model.per_layer_model_projection"] == 0
    assert sum(1 for v in full.values() if v == "cpu") == 1 and len([k for k in full if k.startswith("model.layers.")]) == 4
    spill = cg.device_map_for(names, gpu=0, gpu_layers=2)
    assert [spill[f"model.layers.{i}"] for i in range(4)] == [0, 0, "cpu", "cpu"]
    assert cg.device_map_for(names, gpu=1, cpu_modules=())["model.embed_tokens_per_layer"] == 1


# ---- plumbing --------------------------------------------------------------------------------------------------------------------------
def test_the_module_does_not_import_numpy_until_a_function_needs_it():
    code = ("import sys; import ligandry.cellgemma as c; "
            "assert 'numpy' not in sys.modules, 'numpy was imported'; "
            "c.top_genes([1.0, 2.0], ['A', 'B']); c.parse_genes('+A', {'A': 0}); c.plan_precision('auto', 24.0, True); "
            "assert 'numpy' not in sys.modules, 'numpy was imported by pure functions'; print('ok')")
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parent.parent), "PYTHONDONTWRITEBYTECODE": "1"}
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, timeout=60)
    assert done.returncode == 0 and done.stdout.strip() == "ok", done.stderr


def test_every_dataset_is_described_and_exactly_four_are_small_molecule():
    assert len(cg.DATASETS) == 13 and cg.SMALL_MOLECULE_DATASETS == ("tahoe", "l1000", "emeraldbay", "sciplex") and cg.DEFAULT_DATASET == "tahoe"
    assert all(d.label and d.assay and d.kind in ("small_molecule", "genetic", "cytokine", "clinical") for d in cg.DATASETS.values())
    assert {d.kind for d in cg.DATASETS.values()} == {"small_molecule", "genetic", "cytokine", "clinical"}
