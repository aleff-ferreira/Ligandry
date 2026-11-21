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
    # Compatibility formula: 0.5 * (1 - minmax(affinity)) + 0.5 * minmax(lddt)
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


def test_rank_normalize_ties_are_permutation_invariant_and_constant_is_neutral():
    assert rank_normalize([5.0, 5.0, 5.0], higher_better=True) == [0.5, 0.5, 0.5]
    assert rank_normalize([5.0, 5.0, 5.0], higher_better=False) == [0.5, 0.5, 0.5]
    # Two tied top scores share the midrank of positions 0 and 1 (0.5 -> 1 - 0.5/3 = 5/6)
    normed = rank_normalize([10.0, 30.0, 30.0, 20.0], higher_better=True)
    assert normed[1] == normed[2] == 1.0 - 0.5 / 3
    assert normed[3] == 1.0 - 2.0 / 3 and normed[0] == 0.0
    # Reordering input dictionary keys does not alter rank-normalized consensus scores for tied ligands
    t1 = {"A": {"e.score": -8.4}, "B": {"e.score": -8.4}, "C": {"e.score": -6.0}}
    t2 = {"B": {"e.score": -8.4}, "A": {"e.score": -8.4}, "C": {"e.score": -6.0}}
    r1 = {r["ligand"]: r["combined_score"] for r in combine(t1, [Term("e.score", 1.0)], method="rank")}
    r2 = {r["ligand"]: r["combined_score"] for r in combine(t2, [Term("e.score", 1.0)], method="rank")}
    assert r1 == r2 and r1["A"] == r1["B"]


def test_nonfinite_scores_are_quarantined_as_incomplete_not_propagated():
    table = {"A": {"e.score": -9.0}, "B": {"e.score": -5.0}, "C": {"e.score": float("nan")}, "D": {"e.score": float("inf")}}
    ranked = combine(table, [Term("e.score", 1.0)])
    assert [r["ligand"] for r in ranked if r["complete"]] == ["A", "B"]
    assert ranked[0]["combined_score"] == 1.0 and ranked[1]["combined_score"] == 0.0
    assert [r["ligand"] for r in ranked if not r["complete"]] == ["C", "D"]


def test_cross_direction_spearman_and_ranks_preserve_sign():
    from ligandry.results import ResultsTable, aggregates, ranks, spearman
    # AutoDock-GPU (lower_better: -10, -8, -6) vs DynamicBind (higher_better: 9, 7, 5) agree 100% on ligand order
    adg = [-10.0, -8.0, -6.0]
    db = [9.0, 7.0, 5.0]
    assert ranks(adg, "lower_better") == [1.0, 2.0, 3.0]
    assert ranks(db, "higher_better") == [1.0, 2.0, 3.0]
    assert spearman(adg, db, "lower_better", "higher_better") == 1.0
    run = {"id": "r1", "status": "done", "config": {"engines": ["autodock-gpu", "dynamicbind"]}}
    rows = [
        {"ligand": "L1", "engine": "autodock-gpu", "status": "done", "score": -10.0},
        {"ligand": "L2", "engine": "autodock-gpu", "status": "done", "score": -8.0},
        {"ligand": "L3", "engine": "autodock-gpu", "status": "done", "score": -6.0},
        {"ligand": "L1", "engine": "dynamicbind", "status": "done", "score": 9.0},
        {"ligand": "L2", "engine": "dynamicbind", "status": "done", "score": 7.0},
        {"ligand": "L3", "engine": "dynamicbind", "status": "done", "score": 5.0},
    ]
    agg = aggregates(ResultsTable(run, rows))                      # the one shape of API_CONTRACT 8.10: a list of pairs, dots by rank
    pair = next(p for p in agg["agreement"] if (p["x"], p["y"]) == ("autodock-gpu", "dynamicbind"))
    assert pair["spearman"] == 1.0
    assert pair["rank_points"][0] == [1.0, 1.0] and pair["names"][0] == "L1"
    assert agg["matrix"]["spearman"][0][1] == 1.0                  # the matrix carries the same oriented ranks


def test_enrichment_metrics_roc_auc_bedroc_and_ef_invariants():
    from ligandry.results import ResultsTable, enrichment_metrics, summary
    # Perfect early enrichment: 2 actives ranked 1 and 2 out of 20
    perfect = [True, True] + [False] * 18
    m_perf = enrichment_metrics(perfect)
    assert m_perf["roc_auc"]["value"] == 1.0
    assert m_perf["bedroc_20"]["value"] == 1.0
    assert m_perf["ef_10pct"]["value"] == 10.0
    # Worst-case enrichment: 2 actives ranked 19 and 20 out of 20
    worst = [False] * 18 + [True, True]
    m_worst = enrichment_metrics(worst)
    assert m_worst["roc_auc"]["value"] == 0.0
    assert m_worst["bedroc_20"]["value"] == 0.0
    assert m_worst["ef_10pct"]["value"] == 0.0
    # Degenerate all-active or all-inactive returns None
    assert enrichment_metrics([True, True]) is None
    assert enrichment_metrics([False, False]) is None
    # Summary includes enrichment when a control/active is present alongside decoys
    run = {"id": "r1", "status": "done", "config": {"engines": ["autodock-gpu"], "controls": ["ctrl"]}}
    rows = [
        {"ligand": "ctrl", "engine": "autodock-gpu", "status": "done", "score": -10.5},
        {"ligand": "decoy1", "engine": "autodock-gpu", "status": "done", "score": -7.0},
        {"ligand": "decoy2", "engine": "autodock-gpu", "status": "done", "score": -6.0},
    ]
    s = summary(ResultsTable(run, rows))
    assert s["enrichment"]["roc_auc"]["value"] == 1.0
    assert s["enrichment"]["bedroc_20"]["value"] == 1.0


def test_rrf_normalize_and_pareto_optimal_front():
    from ligandry.consensus import pareto_optimal, rrf_normalize
    assert rrf_normalize([], higher_better=True) == []
    assert rrf_normalize([7.0], higher_better=True) == [0.5]
    assert rrf_normalize([4.0, 4.0, 4.0], higher_better=False) == [0.5, 0.5, 0.5]
    # RRF rewards top rank nonlinearly (convex in rank: gap from rank 1 to 2 exceeds gap from rank 2 to 3)
    rrf = rrf_normalize([-10.0, -8.0, -6.0], higher_better=False, k=1)
    assert rrf[0] == 1.0 and rrf[2] == 0.0 and abs(rrf[1] - 1.0 / 3.0) < 1e-9
    # Pareto optimal front identifies non-dominated ligands across heterogeneous engines
    table = {
        "L_strong_adg": {"autodock-gpu.score": -10.5, "gnina.cnn_affinity": 6.2},
        "L_strong_cnn": {"autodock-gpu.score": -8.2, "gnina.cnn_affinity": 8.4},
        "L_dominated": {"autodock-gpu.score": -7.5, "gnina.cnn_affinity": 5.9},
        "L_incomplete": {"autodock-gpu.score": -11.0, "gnina.cnn_affinity": None},
    }
    terms = [
        Term("autodock-gpu.score", 0.5, higher_better=False),
        Term("gnina.cnn_affinity", 0.5, higher_better=True),
    ]
    front = pareto_optimal(table, terms)
    assert set(front) == {"L_strong_adg", "L_strong_cnn"}
    ranked = combine(table, terms, method="rrf")
    complete_by_lig = {r["ligand"]: r for r in ranked if r["complete"]}
    assert complete_by_lig["L_strong_adg"]["pareto"] is True
    assert complete_by_lig["L_strong_cnn"]["pareto"] is True
    assert complete_by_lig["L_dominated"]["pareto"] is False
    # Multi-paradigm presets are exposed with URL-safe IDs
    presets = {p["id"]: p for p in describe_presets()}
    assert {"cofold_induced_fit", "tri_paradigm", "efficiency_consensus"} <= set(presets)
    assert presets["cofold_induced_fit"]["method"] == "rrf"
    assert presets["tri_paradigm"]["method"] == "rrf"

