"""Opt-in integration checks using the pinned local predictor component."""

import json
import os
import subprocess
from pathlib import Path

import pytest

PYTHON = os.getenv("LIGANDRY_TEST_PROTONATION_PYTHON")
pytestmark = pytest.mark.skipif(
    not PYTHON, reason="Set LIGANDRY_TEST_PROTONATION_PYTHON to the component interpreter."
)
WORKER = Path(__file__).parents[1] / "ligandry/prep/protonation_worker.py"


def predict(tmp_path, smiles, points, basis="auto", conditional_ph=7.5):
    target = tmp_path / ("case_" + str(len(list(tmp_path.iterdir()))))
    target.mkdir()
    payload = json.dumps({"structure": smiles, "format": "smiles", "points": points,
                          "population_basis": basis, "conditional_ph": conditional_ph})
    subprocess.run(
        [PYTHON, "-B", str(WORKER), str(target)], input=payload, text=True, check=True, timeout=150
    )
    return json.loads((target / "result.json").read_text())


def test_stereo_and_charge_are_preserved_together(tmp_path):
    left = predict(tmp_path, "C[C@@H](C(=O)O)N", [7.5])
    right = predict(tmp_path, "C[C@H](C(=O)O)N", [7.5])
    top = [max(doc["states"], key=lambda s: s["populations"][0] or 0) for doc in (left, right)]
    assert top[0]["smiles"] != top[1]["smiles"]
    assert all("@" in s["smiles"] and "[NH3+]" in s["smiles"] and "[O-]" in s["smiles"] for s in top)
    assert all(d["rejected"] == 0 and d["coverage"][0] > 0.999 for d in (left, right))


def test_quercetin_sites_and_pka_are_independent_of_display_range(tmp_path):
    s = "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12"
    a, b = [predict(tmp_path, s, grid) for grid in ([7.5], [2, 5.3, 7.5, 12])]
    neutral = next(row for row in a["states"] if row["supplied"])
    single = [c["site"] for row in a["states"] if row["charge"] == -1 for c in row["changes"]]
    assert neutral["charge"] == 0 and len(a["states"]) == 32
    assert sorted(single) == sorted(["3-O", "5-O", "7-O", "3′-O", "4′-O"])
    assert sorted(s["site"] for s in a["site_pkas"]) == sorted(single)
    assert a["reference"]["pka"] == 7.08
    assert [m["pka"] for m in a["macro"]] == pytest.approx([m["pka"] for m in b["macro"]], abs=1e-5)


def test_charge_ratios_follow_independent_measurements_without_relabeling_the_model(tmp_path):
    import math

    neutral = "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12"
    charged = neutral.replace("cc(O)cc", "cc([O-])cc")
    points = [6.5, 7.08, 7.4, 7.5, 8.0]
    raw = predict(tmp_path, neutral, points, "model")
    raw_first = raw["macro"][0]["pka"]
    assert raw_first == pytest.approx(5.334, abs=0.003)
    for mode, first, n_measured in [("auto", 7.08, 1), ("titration25", 7.24, 5)]:
        doc = predict(tmp_path, charged, points, mode)
        assert doc["reference"]["pka"] == first
        assert doc["method"]["population_basis"]["raw_macro"][0]["pka"] == pytest.approx(raw_first)
        assert sum(m["source"] == "measurement" for m in doc["macro"]) == n_measured
        assert {s["smiles"] for s in doc["states"]} == {s["smiles"] for s in raw["states"]}
        assert doc["coverage"] == pytest.approx([1] * len(points))
        for j, ph in enumerate(points):
            totals = {q: sum(s["populations"][j] for s in doc["states"] if s["charge"] == q) for q in range(-5, 1)}
            for row in doc["macro"]:
                apparent = ph + math.log10(totals[row["from_charge"]] / totals[row["to_charge"]])
                assert apparent == pytest.approx(row["pka"], abs=1e-10)


def test_reference_does_not_match_a_related_graph(tmp_path):
    for smiles in ["O=c1c(O)c(-c2ccc(O)cc2)oc2cc(O)cc(O)c12", "O=[13c]1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12"]:
        doc = predict(tmp_path, smiles, [7.5])
        assert doc["reference"] is None
        assert doc["method"]["population_basis"]["id"] == "model"


def test_site_sensitivity_preserves_measured_charge_totals(tmp_path):
    neutral = "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12"
    main, alternative = [predict(tmp_path, neutral, [7.5], conditional_ph=ph) for ph in (7.5, 7.08)]
    assert alternative["method"]["population_basis"]["conditional_ph"] == 7.08
    for charge in range(-5, 1):
        totals = [sum(s["populations"][0] for s in d["states"] if s["charge"] == charge)
                  for d in (main, alternative)]
        assert totals[0] == pytest.approx(totals[1], abs=1e-10)
    fractional = [next(s["populations"][0] for s in d["states"] if
                       {c["site"] for c in s["changes"]} == {"3-O", "3′-O"}) for d in (main, alternative)]
    assert fractional[0] < 0.01 < fractional[1]
