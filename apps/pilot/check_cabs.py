#!/usr/bin/env python3
"""Exercise one CABS-flex study through the same isolation as a hosted station.

Use a disposable state directory and the full workbench runtime as described
in README.md. Reserve account 0 for this check and remove only folders created
by this invocation. Exit zero only after observing a supervisor-built result.
"""
import asyncio
import os
import shutil
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "pilot.settings")
sys.path.insert(0, str(HERE.parents[1]))
sys.path.insert(0, str(HERE))

import django

django.setup()

from django.conf import settings

from pilot import workspaces

ACCOUNT = 0
STUDY = {"kind": "peptide", "peptide": {"sequence": "HKLVQLLTTT", "secondary_structure": "CHHHHHHHCC"}, "seed": 5, "models": 3,
         "sampling": {"annealing": 5, "cycles": 20}, "name": "Workstation check"}


def say(line):
    print(line, flush=True)


async def check():
    async with workspaces.acquire(ACCOUNT) as station:
        client = station.client
        caps = (await client.get("/api/cabs/capabilities")).json()
        say(f"capabilities: installed={caps['installed']} ready={caps['ready']} engine={caps['engine']} hosted={caps['hosted']}")
        if not caps["ready"]:
            reason = caps.get("reason") or {}
            say(f"CABS-flex is not ready here: {reason.get('title')} {reason.get('cause') or ''}".strip())
            return 1
        if caps["engine"] != "supervisor":
            say("The supervisor's engine build is not wired: a confined process cannot compile, so a study would fail. Is cabs-flex in the runtime prefix (LIGANDRY_HOME)?")
            return 1
        started = await client.post("/api/cabs/studies", json=STUDY)
        if started.status_code != 202:
            say(f"The study was refused: {started.status_code} {started.text[:300]}")
            return 1
        job, study = started.json()["job_id"], started.json()["study_id"]
        began = time.monotonic()
        while True:
            state = (await client.get(f"/api/jobs/{job}")).json()
            if state["status"] in ("finished", "failed", "cancelled"):
                break
            await asyncio.sleep(1.0)
        doc = (await client.get(f"/api/cabs/studies/{study}")).json()
        say(f"study: {doc['status']} in {time.monotonic() - began:.0f} s")
        if doc["status"] != "done":
            error = doc.get("error") or {}
            say(f"{error.get('title')} {error.get('cause') or ''}".strip()[-1500:])
            return 1
        result = (await client.get(f"/api/cabs/studies/{study}/result")).json()
        say(f"result: {len(result['models'])} models; engine built by the supervisor: {result['versions'].get('engine_prebuilt')}; stages (s): {result['timings_s']}")
        return 0 if result["models"] and result["versions"].get("engine_prebuilt") else 1


async def main():
    claimed = []
    try:
        for group in ("workspaces", "sockets"):
            parent = settings.STATE / group
            folder = parent / str(ACCOUNT)
            if parent.is_symlink():
                say(f"Cannot use a redirected {group} folder.")
                return 1
            try:
                folder.mkdir(parents=True, mode=0o700)
            except FileExistsError:
                say(f"Account 0 already has a {group} folder. Use fresh test state.")
                return 1
            claimed.append(folder)
        return await asyncio.wait_for(check(), timeout=300)
    except asyncio.TimeoutError:
        say("The five-minute workstation check timed out.")
        return 1
    except workspaces.Unavailable:
        say("The station did not start. Run the preflight for Landlock and the GPU first (see Workstation setup).")
        return 1
    finally:
        if len(claimed) == 2:
            station = workspaces.pool.pop(ACCOUNT, None)
            if station is not None:
                await station.close()
        for folder in claimed:
            shutil.rmtree(folder, ignore_errors=True)


if __name__ == "__main__":
    code = asyncio.run(main())
    say("CABS-flex works here." if code == 0 else "CABS-flex does not work here yet.")
    sys.exit(code)
