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
