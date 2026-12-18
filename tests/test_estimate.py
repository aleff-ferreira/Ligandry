"""What a job would cost the computer, in one shape (`ligandry/estimate.py`), and what a screen's estimate is made of (`ligandry/estimate_run.py`)."""

import pytest

from ligandry import estimate as est


GPU_HOUR = [est.stage("dock", "Docking", 3600.0, resource="gpu", vram_mib=512)]
CPU_HOUR = [est.stage("prepare", "Preparing", 1800.0, threads=4)]                                    # 30 min on 4 cores: 2 core hours


def test_nothing_is_priced_until_the_owner_says_what_things_cost(monkeypatch):
    for name in est.ENVIRONMENT:
        monkeypatch.delenv(name, raising=False)
    doc = est.build("screen", "Screen", "x", GPU_HOUR + CPU_HOUR, evidence="measured")
    assert doc["cost"]["gpu_hours"] == 1.0 and doc["cost"]["cpu_core_hours"] == 2.0
    assert doc["cost"]["energy_kwh"] == pytest.approx((3600 * 300 + 1800 * 4 * 9) / 3_600_000, abs=1e-5)
    assert doc["cost"]["money"] is None                                                               # a missing price is `null`, never a number made up
    assert doc["hardware"]["gpu"] == {"needed": True, "device": None, "vram_mib": None, "gpu_seconds": 3600.0}
    assert doc["hardware"]["cpu"] == {"threads": 4, "core_seconds": 7200.0}


def test_money_adds_what_is_priced_and_says_what_it_added(monkeypatch):
    monkeypatch.setenv("LIGANDRY_COST_KWH", "0.20")
    monkeypatch.setenv("LIGANDRY_COST_GPU_HOUR", "1.50")
    monkeypatch.setenv("LIGANDRY_COST_CORE_HOUR", "0.02")
    monkeypatch.setenv("LIGANDRY_COST_CURRENCY", "EUR")
    doc = est.build("screen", "Screen", "x", GPU_HOUR + CPU_HOUR, evidence="measured")
    energy = (3600 * 300 + 1800 * 4 * 9) / 3_600_000
    assert doc["cost"]["money"]["amount"] == pytest.approx(energy * 0.20 + 1 * 1.50 + 2 * 0.02, abs=1e-4)
    assert doc["cost"]["money"]["currency"] == "EUR"
    assert doc["cost"]["money"]["basis"] == "0.2 per kWh + 1.5 per GPU hour + 0.02 per core hour"


def test_a_rate_that_is_not_a_number_or_is_negative_is_ignored(monkeypatch):
    monkeypatch.setenv("LIGANDRY_COST_KWH", "cheap")
    monkeypatch.setenv("LIGANDRY_COST_GPU_HOUR", "-3")
    monkeypatch.setenv("LIGANDRY_COST_CORE_HOUR", "nan")
    monkeypatch.setenv("LIGANDRY_COST_GPU_WATTS", "450")
    out = est.rates()
    assert (out["price_per_kwh"], out["gpu_hour"], out["core_hour"], out["gpu_watts"]) == (None, None, None, 450.0)


def test_the_approver_sees_todays_prices_on_an_estimate_made_yesterday(monkeypatch):
    for name in est.ENVIRONMENT:
        monkeypatch.delenv(name, raising=False)
    stored = est.build("cabs.flex", "Flexibility", "x", CPU_HOUR, evidence="calibrated")
    assert stored["cost"]["money"] is None
    monkeypatch.setenv("LIGANDRY_COST_CORE_HOUR", "0.05")
    shown = est.priced(stored)
    assert shown["cost"]["money"]["amount"] == pytest.approx(0.1) and stored["cost"]["money"] is None   # the stored estimate is not changed
    assert shown["seconds"] == stored["seconds"] and shown["stages"] == stored["stages"]
    assert est.priced({"kind": "x"})["cost"]["money"]["amount"] == 0.0                                  # an estimate that records no hardware costs nothing


def test_the_weakest_evidence_stands_for_the_whole():
    assert est.weakest("measured", "calibrated") == "calibrated" and est.weakest("measured", "estimated", "calibrated") == "estimated"
    assert est.weakest("measured") == "measured" and est.weakest() == "estimated" and est.weakest("nonsense") == "estimated"


def test_a_stage_on_the_card_holds_it_and_a_stage_elsewhere_holds_its_cores():
    doc = est.build("screen", "Screen", "x", [est.stage("a", "A", 100.0, resource="gpu", vram_mib=2560), est.stage("b", "B", 50.0, threads=3)],
                    evidence="measured", gpu_device="RTX 4090", gpu_vram_mib=2560, memory_mib=900, disk_mib=40)
    assert doc["hardware"] == {"gpu": {"needed": True, "device": "RTX 4090", "vram_mib": 2560, "gpu_seconds": 100.0},
                               "cpu": {"threads": 3, "core_seconds": 150.0}, "memory_mib": 900, "disk_mib": 40}
    assert doc["seconds"]["typical"] == 150.0 and doc["seconds"]["low"] == pytest.approx(97.5) and doc["seconds"]["high"] == pytest.approx(150 * 1.525, abs=0.1)
    cpu_only = est.build("x", "x", "x", [est.stage("a", "A", 10.0)], evidence="estimated", gpu_device="RTX 4090", gpu_vram_mib=512)
    assert cpu_only["hardware"]["gpu"] == {"needed": False, "device": None, "vram_mib": None, "gpu_seconds": 0.0}      # a device is named only when it is used


@pytest.mark.parametrize("seconds, words", [(45, "45 s"), (125, "2 min"), (3600, "60 min"), (5400, "1 h 30 min"), (7200, "2 h")])
def test_a_duration_in_words(seconds, words):
    assert est.duration_words(seconds) == words
