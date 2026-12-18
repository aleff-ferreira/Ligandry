"""What a job will cost the computer, in one shape: time, hardware and the evidence behind both.

A person who approves a job (or starts one) needs to see, before it runs, how long it will take, what it will occupy (a GPU and how much of
its memory, how many CPU cores, memory, disk) and how much of that is measured on this computer and how much is a guess. Every kind of job
builds its estimate with `build` and the pieces below, so a page can show any of them the same way.

The shape (API_CONTRACT 8.18):

    {"kind": "cabs.flex", "title": "...", "summary": "76 residues, 1 replica, 1,000 snapshots",
     "seconds": {"low": 180, "typical": 255, "high": 420},
     "evidence": "calibrated" | "measured" | "estimated",
     "stages": [{"id": "sampling", "label": "...", "seconds": 129, "resource": "cpu", "threads": 1}, ...],
     "hardware": {"gpu": {"needed": false, "device": null, "vram_mib": null, "gpu_seconds": 0},
                  "cpu": {"threads": 2, "core_seconds": 330}, "memory_mib": 600, "disk_mib": 40},
     "cost": {"gpu_hours": 0.0, "cpu_core_hours": 0.09, "energy_kwh": 0.0012, "money": null},
     "notes": ["..."], "warnings": ["..."]}

`evidence` is the weakest piece: `measured` when the numbers come from runs on this computer for this kind of job, `calibrated` when a model fitted
to such runs was applied to this input, `estimated` when only a rule of thumb stands behind them. Nothing here is a promise; the range is how far
the guess may be off.
"""

from __future__ import annotations

import copy
import math
import os
from typing import Any, Dict, List, Mapping, Optional, Sequence

EVIDENCE = ("measured", "calibrated", "estimated")
RANK = {name: i for i, name in enumerate(EVIDENCE)}
# What one busy core and the card draw, to turn seconds into energy, and what the owner pays: nothing is priced until the owner says what a
# kilowatt-hour, a GPU hour or a core hour costs (the environment variables below), so `cost.money` is `null` rather than a guess.
DEFAULT_RATES: Dict[str, Any] = {"cpu_core_watts": 9.0, "gpu_watts": 300.0, "price_per_kwh": None, "gpu_hour": None, "core_hour": None, "currency": None}
ENVIRONMENT = {"LIGANDRY_COST_CORE_WATTS": "cpu_core_watts", "LIGANDRY_COST_GPU_WATTS": "gpu_watts", "LIGANDRY_COST_KWH": "price_per_kwh",
               "LIGANDRY_COST_GPU_HOUR": "gpu_hour", "LIGANDRY_COST_CORE_HOUR": "core_hour", "LIGANDRY_COST_CURRENCY": "currency"}


def weakest(*evidence: str) -> str:
    """The least certain of the given evidence labels."""
    known = [e for e in evidence if e in RANK]
    return max(known, key=lambda e: RANK[e]) if known else "estimated"


def stage(stage_id: str, label: str, seconds: float, resource: str = "cpu", threads: int = 1, **extra: Any) -> Dict[str, Any]:
    return {"id": stage_id, "label": label, "seconds": round(float(seconds), 1), "resource": resource, "threads": int(threads), **extra}


def rates(extra: Optional[Mapping[str, Any]] = None, environ: Optional[Mapping[str, str]] = None) -> Dict[str, Any]:
    """The rates in force: the defaults, then `LIGANDRY_COST_*` from the environment (a value that is not a non-negative number is ignored),
    then `extra`. Read on every call, so a change of the environment of a running server shows in the next estimate."""
    env = os.environ if environ is None else environ
    out = dict(DEFAULT_RATES)
    for name, key in ENVIRONMENT.items():
        raw = (env.get(name) or "").strip()
        if not raw:
            continue
        if key == "currency":
            out[key] = raw[:8]
            continue
        try:
            value = float(raw)
        except ValueError:
            continue
        if math.isfinite(value) and value >= 0:
            out[key] = value
    for key, value in (extra or {}).items():
        if key in out and value is not None:
            out[key] = value
    return out


def cost_of(gpu_seconds: float, core_seconds: float, rate: Mapping[str, Any]) -> Dict[str, Any]:
    """Hours, energy and, when the owner priced anything, money. The energy is the seconds times the nominal draw of what they occupy (an order of
    magnitude, never a reading). Money adds what is priced: energy at a price per kWh, GPU hours at a rate, core hours at a rate; `basis` says which."""
    gpu_hours, core_hours = gpu_seconds / 3600.0, core_seconds / 3600.0
    energy_kwh = (core_seconds * float(rate["cpu_core_watts"]) + gpu_seconds * float(rate["gpu_watts"])) / 3_600_000.0
    total, basis = 0.0, []
    for amount, key, unit in ((energy_kwh, "price_per_kwh", "kWh"), (gpu_hours, "gpu_hour", "GPU hour"), (core_hours, "core_hour", "core hour")):
        if rate.get(key) is not None:
            total += amount * float(rate[key])
            basis.append(f"{float(rate[key]):g} per {unit}")
    money = {"amount": round(total, 4), "currency": rate.get("currency") or "", "basis": " + ".join(basis)} if basis else None
    return {"gpu_hours": round(gpu_hours, 4), "cpu_core_hours": round(core_hours, 4), "energy_kwh": round(energy_kwh, 5), "money": money}


def priced(doc: Mapping[str, Any], rate: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    """A copy of an estimate with its `cost` worked out again from the hardware it records, at the rates in force now (the owner's, not those of
    the process that made the estimate). Used by whoever approves a job: the stored estimate keeps the hours, the price is today's."""
    out = copy.deepcopy(dict(doc))
    hardware = out.get("hardware") or {}
    gpu = float((hardware.get("gpu") or {}).get("gpu_seconds") or 0)
    core = float((hardware.get("cpu") or {}).get("core_seconds") or 0)
    out["cost"] = cost_of(gpu, core, rates() if rate is None else rate)
    return out


def build(kind: str, title: str, summary: str, stages: Sequence[Dict[str, Any]], *, evidence: str, spread: float = 0.35,
          gpu_device: Optional[str] = None, gpu_vram_mib: Optional[int] = None, memory_mib: Optional[int] = None, disk_mib: Optional[int] = None,
          notes: Optional[List[str]] = None, warnings: Optional[List[str]] = None, price: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """An estimate document from its stages. Stages run one after another, so the typical time is their sum; `spread` is the fraction the
    guess may be off either way (the low end is `typical * (1 - spread)`, the high end `typical * (1 + 1.5 * spread)`: jobs run long more
    often than short). The cost follows from the stages: a stage with `resource: "gpu"` holds the card for its seconds, any other stage
    occupies `threads` cores."""
    typical = sum(float(s["seconds"]) for s in stages)
    # Missing timing evidence does not remove a device requirement.
    gpu_needed = any(s.get("resource") == "gpu" for s in stages)
    gpu_seconds = sum(float(s["seconds"]) for s in stages if s.get("resource") == "gpu")
    core_seconds = sum(float(s["seconds"]) * max(1, int(s.get("threads", 1))) for s in stages if s.get("resource") != "gpu")
    threads = max([int(s.get("threads", 1)) for s in stages if s.get("resource") != "gpu"] or [0])
    rate = rates(price)
    doc: Dict[str, Any] = {
        "kind": kind, "title": title, "summary": summary,
        "seconds": {"low": round(typical * (1 - spread), 1), "typical": round(typical, 1), "high": round(typical * (1 + 1.5 * spread), 1)},
        "evidence": evidence if evidence in RANK else "estimated",
        "stages": [dict(s) for s in stages],
        "hardware": {"gpu": {"needed": gpu_needed, "device": gpu_device if gpu_needed else None,
                             "vram_mib": gpu_vram_mib if gpu_needed else None, "gpu_seconds": round(gpu_seconds, 1)},
                     "cpu": {"threads": threads, "core_seconds": round(core_seconds, 1)},
                     "memory_mib": memory_mib, "disk_mib": disk_mib},
        "cost": cost_of(gpu_seconds, core_seconds, rate),
        "notes": list(notes or []), "warnings": list(warnings or []),
    }
    return doc


def duration_words(seconds: float) -> str:
    """`3 min`, `1 h 20 min`, `45 s`: for a log line or a sentence; the pages format the number themselves."""
    seconds = int(round(max(0.0, seconds)))
    if seconds < 90:
        return f"{seconds} s"
    minutes = seconds // 60
    if minutes < 90:
        return f"{minutes} min"
    hours, minutes = divmod(minutes, 60)
    return f"{hours} h {minutes:02d} min" if minutes else f"{hours} h"
