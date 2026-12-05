"""The Plan and the ledger (cluster B4 of the December 2026 review). Fixtures and fake engines are those of tests/test_plan.py."""

import pytest

from ligandry.messages import load as catalogue
from ligandry.plan import copy as plan_copy, presets as plan_presets
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, compute_plan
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


# ---- F062: the time of AutoDock-GPU is not one rate for every molecule ------------------------------------------------------------
class FakeAdg(FakePdbqt):
    """An installed engine with AutoDock-GPU's id, the one the preset tables and the rates are keyed on; it reads PDBQT like the real one."""
    id, name, component = "autodock-gpu", "AutoDock-GPU", "autodock-gpu"


def adg_plan(home, tmp_path, counts, preset="balanced", replicates=1):
    doc = draft_doc(tmp_path, supplied(tmp_path, counts), ("autodock-gpu",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    doc["engines"][0].update(preset=preset, replicates=replicates)
    return compute_plan(Draft(**doc), PlanContext(prefix=home, data_dir=home, wait=True, engines={"autodock-gpu": FakeAdg()}))[0]


def test_drug_like_molecules_keep_the_measured_rate_and_its_evidence(home, tmp_path):
    plan = adg_plan(home, tmp_path, {"a": 5, "b": 8})
    estimate = plan.engines[0].estimate
    assert (estimate.per_ligand_s.low, estimate.per_ligand_s.high, estimate.evidence) == (1.0, 2.0, "estimate")
    assert (estimate.seconds.low, estimate.seconds.high) == (2.0, 4.0)
    assert plan.estimates.evidence == "estimate" and "(estimate, measured on similar)" in plan.sentence_plain
    assert plan.can_start and "not verified" not in plan.start_label and "about" in plan.start_label
    assert estimate.basis.startswith("measured on 31 drug-like molecules")
    three = adg_plan(home, tmp_path / "r", {"a": 5, "b": 8}, replicates=3)
    assert (three.engines[0].estimate.seconds.low, three.engines[0].estimate.seconds.high) == (6.0, 12.0)


def test_a_peptide_plan_is_timed_by_the_molecule_and_says_it_is_not_verified(home, tmp_path):
    """One rate per molecule said '1 to 2 s' and 'estimate, measured on similar' for a 30-bond peptide next to the notice that says 20 to 100 s."""
    plan = adg_plan(home, tmp_path, {"pep": 30})
    estimate = plan.engines[0].estimate
    low, high = plan_presets.ADG_SLOW_SECONDS[3]
    assert (estimate.per_ligand_s.low, estimate.per_ligand_s.high) == (low, high) and low >= 20 and high >= 100
    assert (estimate.seconds.low, estimate.seconds.high) == (low, high) and estimate.evidence == "unverified"
    assert plan.estimates.evidence == "unverified" and plan.estimates.seconds.high >= high
    assert "measured on similar" not in plan.sentence_plain and "(not verified)" in plan.sentence_plain
    assert plan.can_start and plan.start_label.endswith("(not verified)") and "about" in plan.start_label
    assert [s.evidence for s in plan.steps if s.id == "dock"] == ["unverified"]
    assert "16 or more free bonds" in estimate.basis and "not verified" in estimate.basis and estimate.basis.startswith("measured on 31 drug-like molecules")
    assert [b.evidence for b in plan.engines[0].buckets] == ["estimate", "estimate", "unverified", "unverified"]


def test_a_mixed_library_is_the_average_of_its_buckets_and_as_weak_as_the_weakest(home, tmp_path):
    plan = adg_plan(home, tmp_path, {"a": 5, "b": 30})
    estimate = plan.engines[0].estimate
    (low, high), (slow_low, slow_high) = (1.0, 2.0), plan_presets.ADG_SLOW_SECONDS[3]
    assert estimate.per_ligand_s.low == pytest.approx((low + slow_low) / 2) and estimate.per_ligand_s.high == pytest.approx((high + slow_high) / 2)
    assert estimate.seconds.low == pytest.approx(low + slow_low) and estimate.seconds.high == pytest.approx(high + slow_high)    # two molecules
    assert estimate.evidence == "unverified" and plan.estimates.evidence == "unverified"
    middle = adg_plan(home, tmp_path / "m", {"a": 5, "b": 20})                                          # 16 to 24 free bonds: slower than drug-like, not measured either
    assert middle.engines[0].estimate.per_ligand_s.high == pytest.approx((2.0 + plan_presets.ADG_SLOW_SECONDS[2][1]) / 2)
    assert middle.engines[0].estimate.evidence == "unverified"
    assert adg_plan(home, tmp_path / "n", {"a": 5, "b": 12}).engines[0].estimate.evidence == "estimate"   # 9 to 15 free bonds are inside what was measured


def test_the_notice_and_the_estimate_quote_the_same_seconds():
    low, high = plan_presets.ADG_SLOW_SECONDS[3]
    quoted = f"{low:g} to {high:g} s per molecule"
    assert quoted in plan_copy.FLAGS["ADG-TORS-UNRELIABLE"][1] and quoted in catalogue().text("plan.ADG-TORS-UNRELIABLE.title")


def test_the_rate_of_a_preset_is_averaged_over_the_free_bonds_of_the_molecules_that_will_dock():
    rate = plan_presets.seconds_per_molecule
    assert rate("autodock-gpu", "balanced", []) == plan_presets.RATES["autodock-gpu"]["balanced"]       # nothing is known yet: the preset rate, as before
    assert rate("autodock-gpu", "balanced", [3, 8, 12]) == plan_presets.RATES["autodock-gpu"]["balanced"]
    assert rate("gnina", "balanced", [40]) == plan_presets.RATES["gnina"]["balanced"] and rate("vina-gpu", "balanced", [40]) is None
    low, high, evidence = rate("autodock-gpu", "max_accuracy", [5, 30])
    assert (low, high, evidence) == (pytest.approx((1.8 + 20.0) / 2), pytest.approx((3.0 + 100.0) / 2), "unverified")
    assert rate("autodock-gpu", "custom", [30]) == plan_presets.RATES["autodock-gpu"]["custom"]        # no buckets: the person's own values
