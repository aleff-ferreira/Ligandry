from ligandry.consensus import PRESETS, Term, combine, minmax, rank_normalize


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
    assert ranked[0]["ligand"] == "A" and ranked[1] == {"ligand": "B", "combined_score": None, "complete": False}
