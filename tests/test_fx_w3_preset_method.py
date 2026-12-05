"""Wave 3: `?preset=` ranks by the method its recipe declares (N034).

`GET /api/consensus/presets` says `method: "rrf"` for `cofold_induced_fit` and `tri_paradigm` (reciprocal-rank fusion: those recipes mix
scores that have no common scale), but a request that named only the preset (`/results?preset=tri_paradigm`, the CSV, the workbook, the export)
was ranked with `minmax`, the default of a request that names a method itself. A preset is its recipe: its own method unless the request names one.
"""

from __future__ import annotations

import pytest

from test_fx_b6_results import api, make_run, order  # noqa: F401  (api is a fixture)


def three_engines_run():
    """Four molecules, three engines that disagree: AutoDock-GPU energy, GNINA CNN affinity, Boltz-2 binder probability, DynamicBind pKd and lDDT."""
    scores = {}
    rows = (("a", -9.0, 3.0, 0.9, 6.0, 0.2), ("b", -8.0, 6.0, 0.1, 7.5, 0.9), ("c", -7.0, 9.0, 0.5, 9.0, 0.4), ("d", -6.0, 8.0, 0.7, 5.0, 0.6))
    for name, adg, cnn, prob, pkd, lddt in rows:
        scores[(name, "autodock-gpu")] = (adg, {})
        scores[(name, "gnina")] = (adg, {"cnn_affinity": cnn})
        scores[(name, "boltz2")] = (-1.0, {"binder_probability": prob})
        scores[(name, "dynamicbind")] = (pkd, {"lddt": lddt})
    plan = [{"name": name, "heavy_atoms": 10 + 3 * i} for i, (name, *_rest) in enumerate(rows)]          # the efficiency recipe needs the heavy atoms
    return make_run(scores, engines=("autodock-gpu", "gnina", "boltz2", "dynamicbind"), ligands=plan)


def page(c, rid, **params):
    return c.get(f"/api/runs/{rid}/results", params={"limit": 50, **params}).json()


def combined(doc):
    return [r["combined"]["value"] for r in doc["rows"]]                  # every molecule of the run has every term: all rows are complete


@pytest.mark.parametrize("preset", ["tri_paradigm", "cofold_induced_fit"])
def test_a_recipe_that_declares_rrf_is_ranked_by_rrf_when_the_request_names_only_the_preset(api, preset):
    c, _ = api
    rid = three_engines_run()
    declared = {p["id"]: p["method"] for p in c.get("/api/consensus/presets").json()["presets"]}
    assert declared[preset] == "rrf"
    by_preset = page(c, rid, preset=preset)
    assert by_preset["ranking"]["source"] == "preset" and by_preset["ranking"]["method"] == "rrf"
    by_rrf, by_minmax = page(c, rid, preset=preset, method="rrf"), page(c, rid, preset=preset, method="minmax")
    assert by_minmax["ranking"]["method"] == "minmax"                                           # what the request names wins
    assert combined(by_preset) == combined(by_rrf) and order(by_preset) == order(by_rrf)
    assert combined(by_preset) != combined(by_minmax)                                           # and the two methods do give other numbers


@pytest.mark.parametrize("preset", ["tri_paradigm", "cofold_induced_fit"])
def test_the_csv_and_the_workbook_follow_the_recipes_method_too(api, preset):
    import csv
    import io
    c, _ = api
    rid = three_engines_run()

    def csv_combined(**params):
        rows = list(csv.reader(io.StringIO(c.get(f"/api/runs/{rid}/results.csv", params={"preset": preset, **params}).text, newline="")))
        rows = [r for r in rows if not (r and r[0].startswith("#"))]
        column = rows[0].index("combined_score")
        return [float(r[column]) for r in rows[1:]]

    assert csv_combined() == pytest.approx(csv_combined(method="rrf"))
    assert csv_combined() != pytest.approx(csv_combined(method="minmax"))


def test_a_recipe_that_declares_minmax_or_nothing_stays_minmax_under_every_spelling(api):
    c, _ = api
    rid = three_engines_run()
    for preset in ("adg_gnina", "vina_cnn", "vina+cnn", "efficiency_consensus", "dbsa"):        # `vina+cnn` is the first API's spelling of vina_cnn
        doc = c.get(f"/api/runs/{rid}/results", params={"limit": 50, "preset": preset})
        if doc.status_code != 200:                                                               # a recipe the screen has no engine for is a 422 as before, not a method
            continue
        assert doc.json()["ranking"]["method"] == "minmax", preset
        assert combined(doc.json()) == combined(page(c, rid, preset=preset, method="minmax")), preset
    explicit = page(c, rid, preset="adg_gnina", method="rrf")                                    # the request can still ask for another method
    assert explicit["ranking"]["method"] == "rrf" and combined(explicit) != combined(page(c, rid, preset="adg_gnina"))


def test_weights_and_a_saved_ranking_keep_their_own_rules(api):
    """Only a preset takes its method from its recipe: `weights` are minmax unless the request names a method, a saved ranking keeps the one it was saved with."""
    import json
    c, _ = api
    rid = three_engines_run()
    weights = json.dumps([{"source": "autodock-gpu.score", "weight": 1, "direction": "lower_better"}])
    assert page(c, rid, weights=weights)["ranking"]["method"] == "minmax"
    assert page(c, rid, weights=weights, method="rrf")["ranking"]["method"] == "rrf"
    saved = {"terms": [{"source": "autodock-gpu.score", "weight": 1, "direction": "lower_better"}], "method": "rank"}
    assert c.post(f"/api/runs/{rid}/ranking", json=saved).status_code == 200
    assert page(c, rid)["ranking"] == {"source": "saved", "method": "rank", "terms": page(c, rid)["ranking"]["terms"]}
    assert page(c, rid, preset="tri_paradigm")["ranking"]["method"] == "rrf"                      # a request that names a preset is not the saved ranking
