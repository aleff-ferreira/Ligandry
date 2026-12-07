"""Cluster B1 regression tests: the compare page's rank shift (F200)."""

from __future__ import annotations

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines.base import Result


# ---- F200: the rank shift of a molecule reads the same in the table and in the biggest movers --------------------------------
def test_compare_rank_change_is_rank_in_b_minus_rank_in_a_in_every_row_and_mover(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    from ligandry.api.runstate import store as get_store

    st = get_store()
    rec = tmp_path / "rec.pdb"
    rec.write_text("ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N\nEND\n")

    def screen(name, scores):
        rid = st.create_run(name, {"receptor": str(rec), "engines": [{"engine_id": "apifake"}]})
        for ligand, score in scores.items():
            st.save_result(rid, Result(ligand, "apifake", score=score))
        st.set_status(rid, "done")
        return rid

    a = screen("A", {"ddddddddd": -9.0, "bb": -8.0, "cc": -7.0, "aa": -1.0})        # lower is better: ddddddddd 1st, aa 4th
    b = screen("B", {"aa": -9.0, "bb": -8.0, "cc": -7.0, "ddddddddd": -1.0})        # aa 1st, ddddddddd 4th
    doc = make_client(app).get(f"/api/compare?a={a}&b={b}").json()
    rows = {r["ligand"]: r for r in doc["rows"]["rows"]}
    assert (rows["ddddddddd"]["rank_a"], rows["ddddddddd"]["rank_b"]) == (1, 4)
    assert rows["ddddddddd"]["rank_change"] == 3                                      # B minus A: it fell three places in B
    assert rows["aa"]["rank_change"] == -3 and rows["bb"]["rank_change"] == 0
    movers = {m["ligand"]: m["rank_change"] for m in doc["movers"]}
    assert movers["ddddddddd"] == 3 and movers["aa"] == -3                            # the chips use the table's own sign
    assert all(movers[name] == rows[name]["rank_change"] for name in movers)
