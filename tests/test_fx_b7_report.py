"""F283: the ROC figure of the report is a ROC curve whose area is the ROC-AUC in its title."""

from __future__ import annotations

import re

import pytest

from ligandry import report
from ligandry.results import ResultsTable, summary


def table_of(rows):
    """`rows` is [(name, score, role)] with role binder / nonbinder / None; lower scores are better."""
    run = {"id": "runroc", "name": "roc", "status": "done", "meta": {}, "config": {"engines": [{"engine_id": "autodock-gpu"}]}}
    raw = [{"ligand": n, "engine": "autodock-gpu", "status": "done", "score": s, "direction": "lower_better", "extras": {},
            "flex": {"mode": "flexible", "free_bonds": 3, "valid": True, "flags": []}, "meta": {}, "key": f"k_{n}"} for n, s, _ in rows]
    info = {n: {"smiles": "CCO", **({"role": f"control_{role}"} if role else {})} for n, _, role in rows}
    return ResultsTable(run, raw, (), info)


def drawn_curve(svg: str):
    """The polyline of the figure back in (x, y) = (FPR, TPR) in 0..1, from its pixel coordinates (the plot area is fixed by the function)."""
    pad_l, pad_t, width, height = 44, 24, 440, 240
    plot_w, plot_h = width - pad_l - 18, height - pad_t - 34
    (points,) = re.findall(r'<polyline[^>]* points="([^"]+)"', svg)
    xy = [tuple(float(v) for v in p.split(",")) for p in points.split()]
    return [((x - pad_l) / plot_w, (pad_t + plot_h - y) / plot_h) for x, y in xy]


def area(curve) -> float:
    return sum((x1 - x0) * (y0 + y1) / 2 for (x0, y0), (x1, y1) in zip(curve, curve[1:]))


CASES = {
    "perfect ranking": [("b1", -9, "binder"), ("b2", -8, "binder"), ("b3", -7, "binder"), ("n1", -6, "nonbinder"), ("n2", -5, "nonbinder"), ("n3", -4, "nonbinder")],
    "worst ranking": [("n1", -9, "nonbinder"), ("n2", -8, "nonbinder"), ("b1", -7, "binder"), ("b2", -6, "binder")],
    "mixed ranking": [("b1", -9, "binder"), ("n1", -8, "nonbinder"), ("b2", -7, "binder"), ("n2", -6, "nonbinder"), ("b3", -5, "binder"), ("n3", -4, "nonbinder"),
                      ("d1", -3, None), ("d2", -2, None)],
    "a binder and a non-binder share a score": [("b1", -9, "binder"), ("b2", -7, "binder"), ("n1", -7, "nonbinder"), ("n2", -5, "nonbinder"), ("b3", -4, "binder")],
    "every score is the same": [("b1", -5, "binder"), ("n1", -5, "nonbinder"), ("n2", -5, "nonbinder")],
}


@pytest.mark.parametrize("label", list(CASES))
def test_the_area_under_the_drawn_curve_is_the_roc_auc_in_the_title(label):
    table = table_of(CASES[label])
    enrichment = summary(table)["enrichment"]
    auc = enrichment["roc_auc"]["value"]
    svg = report.enrichment_svg(table, enrichment)
    curve = drawn_curve(svg)
    assert curve[0] == pytest.approx((0.0, 0.0), abs=0.01) and curve[-1] == pytest.approx((1.0, 1.0), abs=0.01)
    assert area(curve) == pytest.approx(auc, abs=0.01), label
    assert f"AUC = {auc:.3f}" in svg


def test_the_recall_curve_is_not_drawn_as_a_roc_curve():
    """The enrichment curve of `enrichment_metrics` (fraction of actives found against fraction of the list screened) has area 0.75 for a
    perfect ranking of 3 actives among 6; it was drawn under FPR labels next to ROC-AUC 1.0."""
    table = table_of(CASES["perfect ranking"])
    enrichment = summary(table)["enrichment"]
    recall = [(p["x"], p["y"]) for p in enrichment["curve"]]
    assert area(recall) == pytest.approx(0.75, abs=0.01)
    assert area(drawn_curve(report.enrichment_svg(table, enrichment))) == pytest.approx(1.0, abs=0.01)


def test_the_figure_says_what_its_axes_are():
    svg = report.enrichment_svg(table_of(CASES["mixed ranking"]))
    assert 'aria-label="Enrichment ROC curve"' in svg and "FPR 0.0" in svg and "FPR 1.0" in svg and "TPR 1.0" in svg and "TPR 0.0" in svg


def test_a_long_ranking_is_drawn_with_few_points():
    rows = [(f"n{i}", -1.0 - i / 1000, "nonbinder") for i in range(3000)] + [(f"b{i}", -9.0 + i / 100, "binder") for i in range(3)]
    svg = report.enrichment_svg(table_of(rows))
    curve = drawn_curve(svg)
    assert len(curve) < 20 and area(curve) == pytest.approx(summary(table_of(rows))["enrichment"]["roc_auc"]["value"], abs=0.01)
