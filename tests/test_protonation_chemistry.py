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


def predict(tmp_path, smiles, points, basis="auto", conditional_ph=7.5, extra=None):
    target = tmp_path / ("case_" + str(len(list(tmp_path.iterdir()))))
    target.mkdir()
    payload = json.dumps({"structure": smiles, "format": "smiles", "points": points,
                          "population_basis": basis, "conditional_ph": conditional_ph, **(extra or {})})
    proc = subprocess.run(
        [PYTHON, "-B", str(WORKER), str(target)], input=payload, text=True, capture_output=True, timeout=150
    )
    if proc.returncode != 0:
        err_file = target / "error.json"
        detail = err_file.read_text() if err_file.is_file() else proc.stderr
        raise AssertionError(f"worker failed ({proc.returncode}): {detail}")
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


def test_the_hydroxyl_hydrogen_bonded_to_a_carbonyl_is_flagged_and_no_other(tmp_path):
    """The 5-OH of a 5-hydroxyflavone is the least acidic hydroxyl (chrysin: 7-OH 7.15, 5-OH 12.04), yet the predictor ranks it first:
    the report flags it so that its share is read as a guess. Phenol, a para hydroxyl and an anion are never flagged."""
    quercetin = predict(tmp_path, "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12", [7.5])
    flagged = sorted(row["site"] for row in quercetin["site_pkas"] if row["hbond"])
    assert flagged == ["5-O"]
    assert all(row["hbond"] is False for row in quercetin["site_pkas"] if row["site"] != "5-O")
    phenol = predict(tmp_path, "Oc1ccccc1", [7.5])
    assert not any(row["hbond"] for row in phenol["site_pkas"])


def test_the_flag_follows_the_structure_not_the_atom_order():
    """Six-membered-ring hydrogen bonds only, on hydroxyls: checked on the SMARTS itself in the component interpreter."""
    script = (
        "import sys; sys.path.insert(0, sys.argv[1]); import protonation_worker as w; from rdkit import Chem; import json;"
        "cases = {'quercetin': 'O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12', 'kaempferol': 'O=c1c(O)c(-c2ccc(O)cc2)oc2cc(O)cc(O)c12',"
        "'7-hydroxyflavone': 'O=c1cc(-c2ccccc2)oc2cc(O)ccc12', 'o-hydroxyacetophenone': 'CC(=O)c1ccccc1O',"
        "'p-hydroxyacetophenone': 'CC(=O)c1ccc(O)cc1', 'phenol': 'Oc1ccccc1', 'quercetin 5-O anion': 'O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc([O-])c12'};"
        "print(json.dumps({k: len(w.hbonded_hydroxyls(Chem.MolFromSmiles(v))) for k, v in cases.items()}))"
    )
    out = subprocess.run([PYTHON, "-B", "-c", script, str(WORKER.parent)], capture_output=True, text=True, check=True, timeout=60).stdout
    assert json.loads(out) == {"quercetin": 1, "kaempferol": 1, "7-hydroxyflavone": 0, "o-hydroxyacetophenone": 1,
                               "p-hydroxyacetophenone": 0, "phenol": 0, "quercetin 5-O anion": 0}


def test_generic_molecule_custom_measured_pka_calibration(tmp_path):
    """Any ionisable molecule (not just quercetin) supports custom measured pKas and mixed-scale detection."""
    import math

    # Salicylic acid: COOH (0 -> -1) and phenolic OH (-1 -> -2); supply only pKa1 = 2.97 -> mixed_scale=True
    doc = predict(
        tmp_path,
        "O=C(O)c1ccccc1O",
        [2.97, 7.4],
        basis="custom",
        conditional_ph=7.4,
        extra={
            "name": "Salicylic acid",
            "measured_pkas": [{"from_charge": 0, "to_charge": -1, "pka": 2.97, "sd": 0.02}],
            "measurement_conditions": "25 C, aqueous",
            "measurement_source": "https://example.org/salicylate",
            "site_order": [3, 10],
        },
    )
    basis = doc["method"]["population_basis"]
    assert basis["id"] == "custom"
    assert basis["mixed_scale"] is True
    assert basis["conditions"] == "25 C, aqueous"
    assert basis["site_order"] == [3, 10]
    assert doc["reference"]["pka"] == 2.97
    assert doc["macro"][0]["source"] == "measurement"
    assert doc["macro"][1]["source"] == "model"
    totals_at_297 = {c["charge"]: c["populations"][0] for c in doc["charge_totals"]}
    assert totals_at_297[0] == pytest.approx(totals_at_297[-1], abs=1e-8)
    assert math.log10(totals_at_297[-1] / totals_at_297[0]) == pytest.approx(0.0, abs=1e-8)
