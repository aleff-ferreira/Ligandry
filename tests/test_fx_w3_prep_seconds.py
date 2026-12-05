"""Wave 3: the seconds of `prep.receptor` and `prep.maps` are measured around the work, not read off file times (N026).

`Campaign._emit_receptor_and_maps` used to say how long the receptor and the maps took as `mtime of the file - wall-clock mark`: a wall
clock that steps back (this WSL2 host re-syncs its clock by seconds) or a file system on another clock turned that into 0 or into a
figure that had nothing to do with the work, and whether the maps were built or came from the cache was told from the mtime of their folder,
which a cache hit moves (`ensure_grid` touches it, F126), so a hit was announced as a build. `prepare_inputs` now measures the work with a
monotonic clock (`Prepared.receptor_seconds`, `maps_seconds`, `maps_built`) and the runner reports those.

Nothing here asserts a real duration: the work is a stand-in that moves a fake clock by an amount the test chose.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import pytest

from ligandry import runner
from ligandry.engines import REGISTRY, Engine, EngineStatus, register
from ligandry.engines.base import Box
from ligandry.prep import stage
from ligandry.prep.grid import GridMaps
from ligandry.prep.stage import EngineInputs, Prepared
from ligandry.prep.tools import PrepError
from ligandry.runner import EngineRun
from ligandry.engines.base import Ligand
from test_runner import FakeEngine, make


class MapsEngine(FakeEngine):
    """An engine that reads a PDBQT receptor and the AutoGrid maps, like AutoDock-GPU."""
    id, name, component = "mapsfake", "MapsFake", "mapsfake"
    capabilities = frozenset({"needs_grid_maps"})
    receptor_format = "pdbqt"


@pytest.fixture
def maps_engine():
    register(MapsEngine())
    yield MapsEngine
    REGISTRY.pop("mapsfake", None)


class FakeTime:
    """`time` for a module: the real one, except the monotonic clock a test moves by hand and, when asked, a wall clock that steps back."""

    def __init__(self, now=500.0, step_back=0.0):
        self.now, self.wall, self.step_back = now, 1_000_000.0, step_back

    def monotonic(self):
        return self.now

    def time(self):
        self.wall -= self.step_back                                    # every reading is earlier than the last
        return self.wall

    def __getattr__(self, name):
        return getattr(time, name)


# ---- the runner reports what `prepare_inputs` measured ---------------------------------------------------------------------------------
def prepare_with(tmp_path, monkeypatch, measured, leaves_receptor=True, **errors):
    """Run `Campaign._prepare` with a `prepare_inputs` that hands back `measured` (the receptor, the maps) after writing the files they leave."""
    store, rid, c, events = make(tmp_path, [Ligand("m0")], [EngineRun("mapsfake")])
    key_dir = tmp_path / "cache" / "grids" / "key123"

    def fake_prepare_inputs(*args, **kwargs):
        if leaves_receptor:
            (tmp_path / "work" / "prep" / "receptor").mkdir(parents=True, exist_ok=True)
            (tmp_path / "work" / "prep" / "receptor" / "rec.pdbqt").write_text("ATOM      1  C   LIG A   1       0.000   0.000   0.000  1.00  0.00    +0.000 C\n")
        key_dir.mkdir(parents=True, exist_ok=True)
        (key_dir / "rec.maps.fld").write_text("# fld\n")
        prepared = Prepared([Ligand("m0")], engine_errors=dict(errors))
        prepared.engine_inputs = {"mapsfake": EngineInputs(Path("rec.pdbqt"), {"maps_fld": str(key_dir / "rec.maps.fld")})}
        for name, value in measured.items():
            setattr(prepared, name, value)                              # set as attributes, so the stand-in is the same on any version of `Prepared`
        return prepared

    monkeypatch.setattr(runner, "prepare_inputs", fake_prepare_inputs)
    c._prepare()
    return {e["type"]: e for e in events if e["type"] in ("prep.receptor", "prep.maps")}


def test_the_seconds_of_the_receptor_and_the_maps_are_the_measured_ones_whatever_the_wall_clock_says(tmp_path, maps_engine, monkeypatch):
    monkeypatch.setattr(runner, "time", FakeTime(step_back=40.0))       # every reading of the wall clock is 40 s before the last
    got = prepare_with(tmp_path, monkeypatch, {"receptor_seconds": 7.5, "maps_seconds": 12.25, "maps_built": True})
    assert got["prep.receptor"]["seconds"] == 7.5 and got["prep.receptor"]["status"] == "done"
    assert got["prep.maps"]["seconds"] == 12.25 and got["prep.maps"]["status"] == "built" and got["prep.maps"]["bytes"] > 0


def test_maps_found_in_the_cache_are_cached_and_an_adopted_receptor_took_no_time(tmp_path, maps_engine, monkeypatch):
    got = prepare_with(tmp_path, monkeypatch, {"receptor_seconds": 0.0, "maps_seconds": 0.25, "maps_built": False})
    assert got["prep.receptor"]["seconds"] == 0.0
    assert got["prep.maps"]["status"] == "cached" and got["prep.maps"]["seconds"] == 0.25      # was announced as "built": the folder's mtime moves on a hit


def test_a_failure_says_how_long_it_took_to_give_up(tmp_path, maps_engine, monkeypatch):
    monkeypatch.setattr(runner, "time", FakeTime(step_back=40.0))
    got = prepare_with(tmp_path, monkeypatch, {"receptor_seconds": 3.25, "maps_seconds": 0.0}, leaves_receptor=False,
                       mapsfake="receptor preparation failed: boom")
    assert got["prep.receptor"]["status"] == "failed" and got["prep.receptor"]["seconds"] == 3.25
    failed_maps = prepare_with(tmp_path / "again", monkeypatch, {"receptor_seconds": 2.0, "maps_seconds": 1.5}, mapsfake="grid maps failed: boom")
    assert failed_maps["prep.maps"]["status"] == "failed" and failed_maps["prep.maps"]["seconds"] == 1.5
    assert failed_maps["prep.receptor"]["status"] == "done" and failed_maps["prep.receptor"]["seconds"] == 2.0


# ---- `prepare_inputs` measures the work with a monotonic clock -------------------------------------------------------------------------
@pytest.fixture
def work(tmp_path, monkeypatch):
    """`prepare_inputs` for one engine that needs the receptor and the maps, with stand-ins for the three tools: each moves the fake clock by
    the amount the test sets (`took`) and leaves what the real one leaves."""
    clock = FakeTime(step_back=40.0)
    monkeypatch.setattr(stage, "time", clock)
    took = {"receptor": 7.5, "maps": 12.25, "maps_built": True, "receptor_error": None, "maps_error": None}
    rec = tmp_path / "rec.pdb"
    rec.write_text("ATOM      1  C   ALA A   1       0.000   0.000   0.000  1.00  0.00           C\n")

    def prepare_receptor(source, outdir, prefix, **kwargs):
        clock.now += took["receptor"]
        if took["receptor_error"]:
            raise PrepError(took["receptor_error"])
        outdir.mkdir(parents=True, exist_ok=True)
        out = outdir / f"{Path(source).stem}.pdbqt"
        out.write_text("ATOM      1  C   LIG A   1       0.000   0.000   0.000  1.00  0.00    +0.000 C\n")
        return out

    def ensure_grid(receptor, grid, cache, autogrid, **kwargs):
        clock.now += took["maps"]
        if took["maps_error"]:
            raise PrepError(took["maps_error"])
        return GridMaps(Path(cache) / "key" / "rec.maps.fld", (), grid, built=took["maps_built"])

    monkeypatch.setattr(stage, "prepare_receptor", prepare_receptor)
    monkeypatch.setattr(stage, "ensure_grid", ensure_grid)
    monkeypatch.setattr(stage, "find_tool", lambda prefix, name: Path(name))

    def run():
        return stage.prepare_inputs([(MapsEngine(), {})], rec, [], Box((0.0, 0.0, 0.0), (10.0, 10.0, 10.0)), tmp_path / "prefix", tmp_path / "work")

    return run, took


def test_the_receptor_and_the_maps_are_timed_around_the_work(work):
    run, took = work
    first = run()
    assert first.receptor_seconds == 7.5 and first.maps_seconds == 12.25 and first.maps_built is True and first.engine_errors == {}
    took.update(maps=0.5, maps_built=False)                              # the receptor file is there now (adopted) and the maps are in the cache
    again = run()
    assert again.receptor_seconds == 0.0 and again.maps_seconds == 0.5 and again.maps_built is False


def test_the_time_until_a_tool_gave_up_is_measured_too(work):
    run, took = work
    took.update(receptor=3.25, receptor_error="boom")
    failed = run()
    assert failed.receptor_seconds == 3.25 and "receptor preparation failed" in failed.engine_errors["mapsfake"] and failed.maps_seconds == 0.0
    took.update(receptor=1.0, receptor_error=None, maps=1.5, maps_error="boom")
    failed = run()
    assert failed.maps_seconds == 1.5 and "grid maps failed" in failed.engine_errors["mapsfake"] and failed.maps_built is False
