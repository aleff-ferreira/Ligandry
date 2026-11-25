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


def predict(tmp_path, smiles, points):
    target = tmp_path / ("case_" + str(len(list(tmp_path.iterdir()))))
    target.mkdir()
    payload = json.dumps({"structure": smiles, "format": "smiles", "points": points})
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
