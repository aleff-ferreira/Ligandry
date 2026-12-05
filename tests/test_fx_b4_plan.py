"""The Plan and the ledger (cluster B4 of the December 2026 review). Fixtures and fake engines are those of tests/test_plan.py."""

import pytest

from test_plan import FakePdbqt, FakeSmiles, TEST_LIMIT, client, draft_doc, home, plan_of, supplied  # noqa: F401  (home and client are fixtures)


def sampled(tmp_path, **extra):
    return draft_doc(tmp_path, supplied(tmp_path, {f"m{i:02d}": 1 for i in range(12)}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}},
                     audit={"mode": "sample", "sample_size": 10, "seed": 7}, **extra)


# ---- F059: the second choice of the remainder radio is the one the screen follows -------------------------------------------------
def test_the_second_choice_of_the_remainder_is_what_the_plan_the_sentence_and_the_gate_use(client, tmp_path):
    draft = client.post("/api/drafts", json=sampled(tmp_path)).json()
    for option in ("skip_and_list", "fail_visibly"):
        r = client.patch(f"/api/drafts/{draft['id']}", json={"over_limit_remainder": option}, headers={"If-Match": draft["etag"]})
        assert r.status_code == 200, r.text
        draft = r.json()
    plan = client.post("/api/plan", json={"draft_id": draft["id"], "wait": True}).json()
    remainder = next(d for d in plan["decisions"] if d["kind"] == "over_limit_remainder")
    assert plan["audit"]["remaining_policy"] == "fail_visibly" and remainder["answered_by"]["option"] == "fail_visibly"
    assert "failed visibly" in plan["sentence_plain"] and "skipped and listed" not in plan["sentence_plain"] and plan["can_start"]
    r = client.patch(f"/api/drafts/{draft['id']}", json={"over_limit_remainder": None}, headers={"If-Match": draft["etag"]})
    plan = client.post("/api/plan", json={"draft_id": draft["id"], "wait": True}).json()
    assert plan["audit"]["remaining_policy"] is None and not plan["can_start"]                      # cleared: the person has to choose again


# ---- F167: a descending sort must not put the molecules without a count before the highest counts -------------------------------------
NUMERIC_SORTS = {"free": lambda r: r["free"], "atoms": lambda r: r["atoms"], "rdkit_strict": lambda r: r["rdkit_strict"],
                 "prep_seconds": lambda r: r["prep"]["seconds"]}


def test_a_descending_ledger_sort_lists_the_known_counts_first_and_the_unknown_last(client, tmp_path):
    counts = {f"m{i:02d}": i + 1 for i in range(12)}                                              # 1 to 12 free bonds
    doc = draft_doc(tmp_path, supplied(tmp_path, counts), decisions={"supplied_pdbqt": {"option": "dock_as_is"}}, audit={"mode": "sample", "sample_size": 10, "seed": 7})
    plan = plan_of(client, doc)
    url = f"/api/plan/{plan['plan_id']}/ligands"
    everything = client.get(url, params={"limit": 1000}).json()["rows"]
    unknown = [r["name"] for r in everything if r["free"] is None]
    assert len(unknown) == 2 and len(everything) == 12                                            # a sampled audit: two molecules have no count yet
    for key, value in NUMERIC_SORTS.items():
        for sign in ("", "-"):
            rows = client.get(url, params={"limit": 1000, "sort": sign + key}).json()["rows"]
            assert sorted(r["name"] for r in rows) == sorted(r["name"] for r in everything), (sign, key)
            known = [r for r in rows if value(r) is not None]
            missing = [r for r in rows if value(r) is None]
            assert rows == known + missing, (sign + key, "the molecules without a value are listed last in both directions")
            assert [value(r) for r in known] == sorted((value(r) for r in known), reverse=bool(sign)), (sign + key, "the known values are in order")
    top = client.get(url, params={"limit": 3, "sort": "-free"}).json()
    assert [r["free"] for r in top["rows"]] == [max(r["free"] for r in everything if r["free"] is not None)] + [r["free"] for r in top["rows"][1:]]
    assert all(r["free"] is not None for r in top["rows"])                                       # the highest counts, not the unknown ones
    low = client.get(url, params={"limit": 3, "sort": "free"}).json()
    assert [r["free"] for r in low["rows"]] == sorted(r["free"] for r in low["rows"]) and all(r["free"] is not None for r in low["rows"])


def test_a_descending_sort_pages_through_every_molecule_once(client, tmp_path):
    counts = {f"m{i:02d}": i + 1 for i in range(12)}
    doc = draft_doc(tmp_path, supplied(tmp_path, counts), decisions={"supplied_pdbqt": {"option": "dock_as_is"}}, audit={"mode": "sample", "sample_size": 10, "seed": 7})
    plan = plan_of(client, doc)
    url = f"/api/plan/{plan['plan_id']}/ligands"
    whole = [r["name"] for r in client.get(url, params={"limit": 1000, "sort": "-free"}).json()["rows"]]
    paged, cursor = [], None
    while True:
        page = client.get(url, params={"limit": 5, "sort": "-free", **({"cursor": cursor} if cursor else {})}).json()
        paged += [r["name"] for r in page["rows"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert paged == whole and len(set(paged)) == 12
    by_name = [r["name"] for r in client.get(url, params={"limit": 1000, "sort": "-name"}).json()["rows"]]
    assert by_name == sorted(by_name, key=str.lower, reverse=True)                                  # the name sort is a plain sort in both directions
