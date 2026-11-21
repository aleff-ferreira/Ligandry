"""`GET /api/runs/{id}/results/aggregates` (UX_SPEC 6.3; API_CONTRACT 8.10): one shape, computed on the server, section by section."""

import pytest

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, register
from ligandry.results import AGGREGATE_SECTIONS, ResultsTable, aggregates
from test_api_runs import Broken, Fake, Slow, body, wait_done

NAMES = ["a", "b", "c", "d", "e", "f"]
AD = [-9, -8, -7.5, -7, -6, -5]          # lower is better: a, b, c are the best three
GN = [6.5, 6.9, 5.0, 6.0, 5.5, 4.0]      # the table treats gnina's score as lower is better too: f, c, e are the best three


def table(engines=("autodock-gpu", "gnina")) -> ResultsTable:
    run = {"status": "done", "config": {"engines": list(engines), "controls": ["c"]}, "meta": {}}
    rows = []
    for i, name in enumerate(NAMES):
        for engine, scores in (("autodock-gpu", AD), ("gnina", GN)):
            if engine in engines:
                rows.append({"ligand": name, "engine": engine, "status": "done", "score": scores[i], "extras": {},
                             "flex": {"free_bonds": i + 1, "valid": True, "flags": []}})
    return ResultsTable(run, rows)


def test_every_section_has_the_contract_shape():
    doc = aggregates(table(), top_n=3)
    assert set(doc) == {"engines", "n", "top_n", "row_cap", *AGGREGATE_SECTIONS}
    assert doc["engines"] == ["autodock-gpu", "gnina"] and doc["n"] == 6 and doc["top_n"] == 3 and doc["row_cap"] == 20000
    assert doc["profile"] == {} and doc["stability"] is None                   # reserved: never an invented table


def test_distribution_is_one_lane_per_engine_with_unit_direction_and_the_control():
    lanes = aggregates(table(), charts=["distribution"])["distribution"]
    assert set(lanes) == {"autodock-gpu", "gnina"}
    lane = lanes["autodock-gpu"]
    assert len(lane["counts"]) == len(lane["edges"]) - 1 and sum(lane["counts"]) == lane["n"] == 6
    assert lane["unit"] == "kcal/mol" and lane["direction"] == "lower_better"
    assert lane["control"] == -7.5 and lane["control_band"] is None            # c is the control; no replicates, so no band
    assert lane["edges"][0] == -9 and lane["edges"][-1] == -5


def test_size_points_carry_their_names_and_only_autodock_has_the_torsion_slope():
    size = aggregates(table(), charts=["size"])["size"]
    ad = size["autodock-gpu"]
    assert ad["n"] == 6 and ad["bins2d"] is None
    assert ad["points"][0] == [1.0, -9.0] and ad["names"] == NAMES and len(ad["points"]) == len(ad["names"])
    assert ad["slope_per_bond"]["value"] == 0.2983 and "0.2983" in ad["slope_per_bond"]["basis"]       # a number names its basis (L3)
    assert size["gnina"]["slope_per_bond"] is None


def test_a_scatter_over_the_row_cap_becomes_bins_and_says_so():
    doc = aggregates(table(), point_limit=3, charts=["size", "agreement"])
    ad = doc["size"]["autodock-gpu"]
    assert ad["points"] is None and ad["names"] is None and ad["n"] == 6
    assert sum(sum(row) for row in ad["bins2d"]["counts"]) == 6
    pair = doc["agreement"][0]
    assert pair["rank_points"] is None and pair["names"] is None and pair["bins2d"]["n"] == 6 and doc["row_cap"] == 3


def test_agreement_lists_each_pair_once_with_ranks_and_names_in_step():
    pairs = aggregates(table(), charts=["agreement"])["agreement"]
    assert len(pairs) == 1
    pair = pairs[0]
    assert (pair["x"], pair["y"], pair["n"]) == ("autodock-gpu", "gnina", 6)
    assert pair["names"] == NAMES and len(pair["rank_points"]) == 6
    assert pair["rank_points"][0] == [1.0, 5.0]            # a is the best on autodock (rank 1) and gnina scores it 6.5 (rank 5 of 6)
    assert -1 <= pair["spearman"] <= 1


def test_the_matrix_is_square_symmetric_and_agrees_with_the_pairs():
    doc = aggregates(table(), charts=["matrix", "agreement"])
    m = doc["matrix"]
    assert m["engines"] == ["autodock-gpu", "gnina"] and len(m["spearman"]) == 2 and all(len(r) == 2 for r in m["spearman"])
    assert m["spearman"][0][0] == m["spearman"][1][1] == 1.0 and m["n"][0][0] == m["n"][1][1] == 6
    assert m["spearman"][0][1] == m["spearman"][1][0] == doc["agreement"][0]["spearman"] and m["n"][0][1] == m["n"][1][0] == 6


def test_a_rank_correlation_of_fewer_than_three_molecules_is_null_not_a_number():
    run = {"status": "done", "config": {"engines": ["autodock-gpu", "gnina"]}, "meta": {}}
    rows = [{"ligand": n, "engine": e, "status": "done", "score": s, "extras": {}, "flex": {"valid": True, "flags": []}}
            for n, s in (("x", 1.0), ("y", 2.0)) for e in ("autodock-gpu", "gnina")]
    m = aggregates(ResultsTable(run, rows), charts=["matrix"])["matrix"]
    assert m["spearman"] == [[None, None], [None, None]] and m["n"] == [[2, 2], [2, 2]]


def test_overlap_counts_each_molecule_in_exactly_one_combination_of_the_top_lists():
    o = aggregates(table(), top_n=3, charts=["overlap"])["overlap"]
    # autodock top 3: a, b, c; gnina (lower is better here) top 3: f, c, e
    assert o["n"] == 3
    assert o["members"] == {"autodock-gpu": ["a", "b"], "autodock-gpu&gnina": ["c"], "gnina": ["e", "f"]}
    assert o["sets"] == {"autodock-gpu": 2, "autodock-gpu&gnina": 1, "gnina": 2}
    assert sum(o["sets"].values()) == len(set("abc") | set("cef"))               # exclusive: nothing is counted twice


def test_one_engine_has_one_set_and_a_section_that_was_not_asked_for_is_absent():
    doc = aggregates(table(engines=("autodock-gpu",)), top_n=2, charts=["overlap", "agreement", "matrix"])
    assert doc["overlap"]["sets"] == {"autodock-gpu": 2} and doc["agreement"] == []
    assert doc["matrix"]["spearman"] == [[1.0]] and "distribution" not in doc and "size" not in doc


# ---- the route ---------------------------------------------------------------------------------------------------------------
@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    for engine in (Fake(), Slow(), Broken()):
        register(engine)
    (tmp_path / "rec.pdb").write_text("ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\nEND\n")
    yield make_client(app), tmp_path
    for eid in ("apifake", "apislow", "apibroken"):
        REGISTRY.pop(eid, None)


def test_the_route_serves_the_same_document_and_selects_sections(client):
    c, tmp = client
    created = c.post("/api/runs", json=body(tmp, engines=[{"engine_id": "apifake"}, {"engine_id": "apibroken"}]))
    assert created.status_code == 201, created.text
    rid = created.json()["id"]
    wait_done(c, rid)
    full = c.get(f"/api/runs/{rid}/results/aggregates").json()
    assert set(full) >= {"engines", "n", "top_n", "row_cap", "distribution", "size", "agreement", "matrix", "overlap", "profile"}
    assert full["profile"] == {} and full["stability"] is None
    some = c.get(f"/api/runs/{rid}/results/aggregates?charts=distribution,overlap&top_n=1&bins=5").json()
    assert set(some) == {"engines", "n", "top_n", "row_cap", "distribution", "overlap"} and some["top_n"] == 1
    assert all(len(lane["counts"]) <= 5 for lane in some["distribution"].values())
    bad = c.get(f"/api/runs/{rid}/results/aggregates?charts=distribution,pie")
    assert bad.status_code == 422 and "pie" in bad.text
    assert c.get("/api/runs/nope/results/aggregates").status_code == 404
