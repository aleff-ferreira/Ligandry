"""What a screen will cost the computer: the plan's own per-engine time and the hardware each engine occupies.

The Plan already estimates the seconds each engine needs for the molecules it will dock (`plan.engines[].estimate`, from the rates that were
measured: `ligandry.plan.presets.RATES`) and carries the evidence of each. This turns those into the one estimate document every job has
(`ligandry.estimate`): the time as a range, the stages in order, what each engine holds (the GPU, and how much of its memory, or the processor),
and what the rest of the computer needs.

What is measured is the time. The memory an engine asks of the GPU is what the workstation waits for before it starts the engine
(`apps/pilot/compute.py`, `MINIMUM`); the memory of the host and the disk are rules of thumb, and the document says so in `notes`.
"""

from __future__ import annotations

import os
import subprocess
from functools import lru_cache
from typing import Any, Dict, List, Optional

from . import estimate as est

# MiB of free GPU memory each engine needs before it is started: the same numbers the workstation's supervisor waits for.
GPU_MIB = {"autodock-gpu": 512, "gnina": 640, "vina-gpu": 2560, "boltz2": 12288, "dynamicbind": 9216, "cellgemma": 19456}
HOST_MIB = {"autodock-gpu": 1500, "gnina": 3000, "vina-gpu": 2500, "boltz2": 12000, "dynamicbind": 10000, "cellgemma": 20000}        # [I] rules of thumb
DISK_MIB_PER_MOLECULE = {"autodock-gpu": 0.2, "gnina": 0.3, "vina-gpu": 0.1, "boltz2": 8.0, "dynamicbind": 12.0, "cellgemma": 0.5}      # [I]
THREADS = {"autodock-gpu": 1, "gnina": 4, "vina-gpu": 1, "boltz2": 2, "dynamicbind": 2, "cellgemma": 2}
NAMES = {"autodock-gpu": "AutoDock-GPU", "gnina": "GNINA", "vina-gpu": "Vina-GPU", "boltz2": "Boltz-2", "dynamicbind": "DynamicBind", "cellgemma": "CellGemma"}
BASE_DISK_MIB = 60


@lru_cache(maxsize=1)
def gpu_name() -> Optional[str]:
    """The first GPU's name, from the driver's own tool (a fixed command, no input); None when there is none."""
    try:
        out = subprocess.run(["nvidia-smi", "-i", "0", "--query-gpu=name", "--format=csv,noheader"], capture_output=True, text=True, timeout=4,
                             stdin=subprocess.DEVNULL, env={"PATH": "/usr/bin:/bin", "LANG": "C"})
        return out.stdout.strip().splitlines()[0] if out.returncode == 0 and out.stdout.strip() else None
    except (OSError, subprocess.SubprocessError, IndexError):
        return None


def screen(config: Dict[str, Any], plan: Optional[Dict[str, Any]], molecules: int, name: Optional[str] = None) -> Dict[str, Any]:
    """The estimate of a screen started with `config` (what `_through_gate` built) from `plan` (the stored plan, or None for a legacy body)."""
    plan_engines = {e.get("id") or e.get("engine_id"): e for e in ((plan or {}).get("engines") or [])}
    engines = [e["engine_id"] for e in config.get("engines", [])]
    # Use the saved Plan's preparation (including cache hits) and ranking
    # ranges. Only a legacy request without plan steps needs a fallback.
    steps = [s for s in ((plan or {}).get("steps") or []) if s.get("id") != "dock" and s.get("seconds")]
    stages: List[Dict[str, Any]] = []
    tail: List[Dict[str, Any]] = []
    low = high = 0.0
    evidence = "measured"
    if steps:
        preparation = [s for s in steps if s["id"] != "rank"]
        if preparation:
            # Keep the estimate API's single CPU preparation stage, including
            # grid generation and the benefit of any cache hits in the Plan.
            low = sum(float(s["seconds"]["low"]) for s in preparation)
            high = sum(float(s["seconds"]["high"]) for s in preparation)
            stages.append(est.stage("prepare", "Prepare inputs", (low + high) / 2, low=low, high=high, threads=2))
        for step in steps:
            if step.get("evidence") not in ("measured", "verified", "measured_here"):
                evidence = "estimated"
            if step["id"] == "rank":
                seconds = step["seconds"]
                lo, hi = float(seconds["low"]), float(seconds["high"])
                low += lo
                high += hi
                tail.append(est.stage("rank", step["title"], (lo + hi) / 2, low=lo, high=hi))
    else:
        low = high = 6.0 + 0.35 * molecules
        stages.append(est.stage("prepare", "Preparing the protein and the molecules", low, threads=2))
    warnings: List[str] = []
    for entry in config.get("engines", []):
        key = entry["engine_id"]
        planned = (plan_engines.get(key) or {}).get("estimate") or {}
        seconds = planned.get("seconds") or None
        fallback = entry.get("seconds_per_ligand")
        if isinstance(seconds, dict) and seconds.get("low") is not None and seconds.get("high") is not None:
            lo, hi = float(seconds["low"]), float(seconds["high"])
            evidence = est.weakest(evidence, "measured" if planned.get("evidence") in ("measured", "verified") else "estimated")
        elif fallback:
            lo = hi = float(fallback) * molecules
            evidence = est.weakest(evidence, "estimated")
        else:
            lo = hi = 0.0
            evidence = "estimated"
            warnings.append(f"No time estimate exists for {NAMES.get(key, key)}: it has not been timed on this kind of job.")
        mid = (lo + hi) / 2
        low += lo
        high += hi
        gpu = key in GPU_MIB
        stages.append(est.stage(key, NAMES.get(key, key), mid, resource="gpu" if gpu else "cpu", threads=THREADS.get(key, 1), vram_mib=GPU_MIB.get(key),
                                low=round(lo, 1), high=round(hi, 1)))
    stages.extend(tail)
    typical = (low + high) / 2
    pooled = os.environ.get("LIGANDRY_HOSTED") == "1" and bool(os.environ.get("LIGANDRY_POOL_SOCKET"))
    notes = ["The time range uses the plan’s rates and assumptions. GPU memory is the minimum free memory for admission. "
             "Host memory and disk include a working allowance for temporary files."]
    if not steps:
        notes.append("Preparation time uses a default allowance. The evidence rating covers engine times only.")
    if warnings:
        notes.append("Totals exclude untimed stages. They may understate the time and cost of this job.")
    if pooled:
        notes.append("The pool assigns a GPU at dispatch. Actual times can vary by device. The record identifies each assignment.")
    doc = est.build("screen", f"Screen: {name}" if name else "Screen", f"{molecules:,} molecule{'s' if molecules != 1 else ''}, {', '.join(NAMES.get(k, k) for k in engines)}",
                    stages, evidence=evidence, spread=0.35, gpu_device="Compute pool" if pooled else gpu_name(), gpu_vram_mib=max([GPU_MIB.get(k, 0) for k in engines] or [0]) or None,
                    memory_mib=max([HOST_MIB.get(k, 1000) for k in engines] or [1000]),
                    disk_mib=int(BASE_DISK_MIB + sum(DISK_MIB_PER_MOLECULE.get(k, 0.3) for k in engines) * molecules),
                    warnings=warnings, notes=notes)
    if typical > 0:
        doc["seconds"] = {"low": round(low, 1), "typical": round(typical, 1), "high": round(max(high, typical), 1)}
    return doc
