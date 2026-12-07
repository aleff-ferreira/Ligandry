"""The card's AutoDock-GPU presets are the planner's table (cluster B5: F077).

`engines/presets.py` (the engine card, the preset chips and the `presets` of every schema property) and `plan/presets.py` (what
the planner expands into the command and the runner runs) each held their own copy of AutoDock-GPU's values, and they had drifted:
Fast triage was `nev 1,000,000` on the card and `heurmax 1,000,000` in the command; Max accuracy's `stopstd 0.05` was on the card for
every molecule and in the plan for the molecules of up to 8 free bonds only. The card now reads the planner's table, so what it
shows is what runs, and a change to the table reaches both.
"""

import pytest

from ligandry.engines import REGISTRY, presets
from ligandry.plan import presets as run_table

ADG = REGISTRY["autodock-gpu"]
PRESET_IDS = ("fast_triage", "balanced", "max_accuracy")


def card(preset_id):
    return next(p for p in presets.PRESETS["autodock-gpu"] if p.id == preset_id)


@pytest.mark.parametrize("preset_id", PRESET_IDS)
def test_every_bucket_of_every_preset_is_the_one_the_planner_expands(preset_id):
    shown = card(preset_id).buckets
    ran = run_table.ADG_BUCKETS[preset_id]
    assert len(shown) == len(ran) == 4
    for bucket, (upper, values, evidence) in zip(shown, ran):
        assert bucket.max_free_bonds == upper and bucket.values == values and bucket.evidence == evidence
    assert [b.min_free_bonds for b in shown] == [0, 9, 16, 25]               # the bands are contiguous: each starts where the last one ended


@pytest.mark.parametrize("preset_id", PRESET_IDS)
def test_the_card_gives_each_molecule_the_values_the_planner_gives_it(preset_id):
    for free_bonds in range(0, 40):
        assert presets.expand("autodock-gpu", preset_id, free_bonds=free_bonds) == run_table.preset_values(
            "autodock-gpu", preset_id, [free_bonds])


def test_the_headline_of_a_preset_is_the_drug_like_class_and_says_only_what_holds_for_it():
    """The line the chip lists first is the planner's values for 9 to 15 free bonds: Max accuracy's stopstd 0.05 holds for up to 8."""
    assert card("fast_triage").values == {"nrun": 10, "heurmax": 1_000_000, "lsit": 100}
    assert card("balanced").values == {"nrun": 50}
    assert card("max_accuracy").values == {"nrun": 200, "heurmax": 50_000_000}
    assert card("max_accuracy").buckets[0].values["stopstd"] == 0.05 and "stopstd" not in card("max_accuracy").buckets[1].values
    for preset_id in PRESET_IDS:
        assert card(preset_id).values == run_table.ADG_BUCKETS[preset_id][1][1]


def test_fast_triage_no_longer_names_a_limit_the_form_hides_and_the_command_does_not_carry():
    props = ADG.schema()["properties"]
    assert props["nev"]["x-ligandry"]["visible_if"] == "heuristics == false"                # hidden while the automatic budget is on
    assert props["heurmax"]["x-ligandry"]["presets"]["fast_triage"] == 1_000_000
    assert "fast_triage" not in props["nev"]["x-ligandry"]["presets"]
    assert all("nev" not in b.values for b in card("fast_triage").buckets)


def test_the_unmeasured_classes_say_so_on_the_card():
    """The planner marks the values for 16 or more free bonds `unverified` (inferences); the card used to call every band `estimate`."""
    shown = {b.min_free_bonds: b.evidence for b in card("balanced").buckets}
    assert shown == {0: "estimate", 9: "estimate", 16: "unverified", 25: "unverified"}
    # Fast triage was never run on molecules of 16 or more free bonds either (N042): its two last bands are no more measured than the other presets'
    assert [b["evidence"] for b in presets.describe_presets("autodock-gpu")[0]["by_free_bonds"]] == ["estimate", "estimate", "unverified", "unverified"]
    assert {b.min_free_bonds: b.evidence for b in card("fast_triage").buckets} == {0: "estimate", 9: "estimate", 16: "unverified", 25: "unverified"}
