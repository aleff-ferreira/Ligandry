from ligandry.consensus import PRESETS, Term, combine, describe_presets, minmax, normalised_columns, preset_id, rank_normalize, recipe_terms


def test_minmax_direction():
    assert minmax([-9.0, -5.0], higher_better=False) == [1.0, 0.0]
    assert minmax([0.2, 0.8], higher_better=True) == [0.0, 1.0]
    assert minmax([3, 3], higher_better=True) == [0.5, 0.5]


def test_rank_normalize():
    assert rank_normalize([10, 30, 20], higher_better=True) == [0.0, 1.0, 0.5]


TABLE = {"A": {"dynamicbind.score": 1.0, "dynamicbind.lddt": 0.9},
         "B": {"dynamicbind.score": 3.0, "dynamicbind.lddt": 0.5},
         "C": {"dynamicbind.score": 2.0, "dynamicbind.lddt": 0.7}}


def test_dbsa_legacy_reproduces_original_formula():
    # Original DBSA: 0.5 * (1 - minmax(affinity)) + 0.5 * minmax(lddt)
    ranked = combine(TABLE, PRESETS["dbsa-legacy"])
    assert [r["ligand"] for r in ranked] == ["A", "C", "B"]
    assert ranked[0]["combined_score"] == 1.0 and ranked[-1]["combined_score"] == 0.0
    assert abs(ranked[1]["combined_score"] - 0.5) < 1e-9


def test_dbsa_preset_treats_pkd_as_higher_better():
    # Ligand B has the highest predicted pKd (strongest binder) but the worst LDDT.
    ranked = combine({"A": {"dynamicbind.score": 5.0, "dynamicbind.lddt": 0.8},
                      "B": {"dynamicbind.score": 9.0, "dynamicbind.lddt": 0.8}}, PRESETS["dbsa"])
    assert ranked[0]["ligand"] == "B"          # the legacy preset would have ranked A first
    legacy = combine({"A": {"dynamicbind.score": 5.0, "dynamicbind.lddt": 0.8},
                      "B": {"dynamicbind.score": 9.0, "dynamicbind.lddt": 0.8}}, PRESETS["dbsa-legacy"])
    assert legacy[0]["ligand"] == "A"


def test_incomplete_ligands_are_flagged_not_scored():
    table = {"A": {"e.score": -8.0}, "B": {"e.score": None}}
    ranked = combine(table, [Term("e.score", 1.0)])
    assert ranked[0]["ligand"] == "A"
    assert ranked[1] == {"ligand": "B", "combined_score": None, "complete": False, "missing": ["e.score"]}


def test_preset_ids_are_url_safe_with_legacy_aliases_and_a_compatibility_marker():
    assert preset_id("vina+cnn") == "vina_cnn" and preset_id("dbsa-legacy") == "dbsa_legacy" and preset_id("nope") is None
    assert PRESETS["vina_cnn"] == PRESETS["vina+cnn"] and recipe_terms("vina_cnn") == recipe_terms("vina+cnn")
    assert recipe_terms("nope") is None
    presets = {p["id"]: p for p in describe_presets()}
    assert {"vina_cnn", "dbsa", "dbsa_legacy"} <= set(presets) and all("+" not in pid and "-" not in pid for pid in presets)
    assert presets["dbsa_legacy"]["compatibility"] is True and presets["dbsa_legacy"]["compatibility_notice"] == "DB-SCORE-DIR"
    assert presets["dbsa"]["compatibility"] is False and "formula" in presets["dbsa"]
    assert all(t["direction"] in ("lower_better", "higher_better") for p in presets.values() for t in p["terms"])


def test_normalised_columns_feed_the_browser_preview():
    table = {"A": {"e.score": -9.0, "f.cnn": 0.2}, "B": {"e.score": -5.0, "f.cnn": 0.8}, "C": {"e.score": -7.0, "f.cnn": None}}
    cols = normalised_columns(table, [Term("e.score", 0.5), Term("f.cnn", 0.5, higher_better=True)])
    assert cols["ligands"] == ["A", "B"] and cols["columns"] == {"e.score": [1.0, 0.0], "f.cnn": [0.0, 1.0]}
    assert cols["incomplete"] == [{"ligand": "C", "missing": ["f.cnn"]}]
    # the preview's weighted sum equals the server ranking for the same weights (AC-CONSENSUS-01)
    ranked = combine(table, [Term("e.score", 0.5), Term("f.cnn", 0.5, higher_better=True)])
    preview = {l: 0.5 * cols["columns"]["e.score"][i] + 0.5 * cols["columns"]["f.cnn"][i] for i, l in enumerate(cols["ligands"])}
    assert {r["ligand"]: r["combined_score"] for r in ranked if r["complete"]} == preview
