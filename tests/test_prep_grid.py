import json
import stat
import sys
from pathlib import Path

import pytest

import real_env
from ligandry.engines.base import Box
from ligandry.prep.grid import (BSI_PARAMS, DEFAULT_LIGAND_TYPES, GridSpec, build_grid, ensure_grid, grid_key,
                                pdbqt_atom_types, supplied_grid_hash, write_gpf)
from ligandry.prep.tools import PrepError, find_tool

DATA = Path(__file__).parent / "data"
RECEPTOR = DATA / "receptor_fragment.pdbqt"          # residues 1-10 of the thesis receptor, prepared with Meeko


def centroid(pdbqt: Path):
    xyz = [(float(l[30:38]), float(l[38:46]), float(l[46:54])) for l in pdbqt.read_text().splitlines()
           if l.startswith(("ATOM", "HETATM"))]
    return tuple(round(sum(c) / len(xyz), 3) for c in zip(*xyz))


SMALL = GridSpec(center=centroid(RECEPTOR), npts=(16, 16, 16), spacing=0.5)


# ---- pure logic -----------------------------------------------------------------------------
def test_grid_spec_reproduces_the_thesis_box():
    spec = GridSpec.from_box(Box((58.99, 58.47, 49.19), (30.0, 26.25, 26.25)))
    assert (spec.npts, spec.spacing, spec.size) == ((80, 70, 70), 0.375, (30.0, 26.25, 26.25))   # intervals, not angstrom


def test_grid_spec_uses_even_point_counts():
    assert GridSpec.from_box(Box((0, 0, 0), (10.0, 10.1, 0.1))).npts == (28, 28, 2)       # 26.7 -> 28, 26.9 -> 28, floor of 2
    assert GridSpec.from_box(Box((1, 2, 3), (20, 20, 20)), spacing=0.5).size == (20.0, 20.0, 20.0)


def test_pdbqt_atom_types():
    assert pdbqt_atom_types(RECEPTOR) == ["A", "C", "HD", "N", "OA", "SA"]



def test_supplied_grid_fingerprint_covers_coordinates_and_affinity_maps(tmp_path):
    fld = tmp_path / "test.maps.fld"
    fld.write_text("#CENTER 1 2 3\n#NELEMENTS 16 16 16\n#SPACING 0.5\n"
                   "coord 1 file=test.xyz\nvariable 1 file=test.C.map\n")
    affinity = tmp_path / "test.C.map"
    affinity.write_text("original")
    (tmp_path / "test.xyz").write_text("coordinates")
    grid = GridSpec((1, 2, 3), (16, 16, 16), 0.5)
    original = supplied_grid_hash(fld, grid)
    affinity.write_text("changed")
    assert supplied_grid_hash(fld, grid) != original
    with pytest.raises(PrepError, match="must match the selected pocket"):
        supplied_grid_hash(fld, GridSpec((1, 2, 4), grid.npts, grid.spacing))
    fld.write_text(fld.read_text().replace("test.xyz", "../test.xyz"))
    with pytest.raises(PrepError, match="next to the descriptor"):
        supplied_grid_hash(fld, grid)


def test_gpf_follows_the_thesis_layout(tmp_path):
    write_gpf(tmp_path / "x.gpf", "x", GridSpec((1, 2, 3), (80, 70, 70)), ["A", "C"], ["A", "C", "HD"])
    assert (tmp_path / "x.gpf").read_text().splitlines() == [
        "npts 80 70 70", "gridfld x.maps.fld", "spacing 0.375", "receptor_types A C", "ligand_types A C HD",
        "receptor x.pdbqt", "gridcenter 1.000 2.000 3.000", "smooth 0.5", "map x.A.map", "map x.C.map",
        "map x.HD.map", "elecmap x.e.map", "dsolvmap x.d.map", "dielectric -0.1465"]
    assert not (tmp_path / BSI_PARAMS).exists()


def test_boron_and_silicon_need_their_parameter_file(tmp_path):
    write_gpf(tmp_path / "x.gpf", "x", SMALL, ["C"], ["C", "B", "Si"])
    assert (tmp_path / "x.gpf").read_text().splitlines()[0] == f"parameter_file {BSI_PARAMS}"
    assert "atom_par Si" in (tmp_path / BSI_PARAMS).read_text() and "atom_par B " in (tmp_path / BSI_PARAMS).read_text()


# ---- caching, with a stand-in AutoGrid -------------------------------------------------------
FAKE_AUTOGRID = """#!__PYTHON__
import os, pathlib, sys
a = sys.argv[1:]
gpf, glg = pathlib.Path(a[a.index("-p") + 1]), pathlib.Path(a[a.index("-l") + 1])
with open(os.environ["FAKE_AG_COUNTER"], "a") as f:
    f.write("run\\n")
if os.environ.get("FAKE_AG_FAIL"):
    glg.write_text("ERROR: boom\\n"); sys.exit(1)
lines = gpf.read_text().splitlines()
fld = next(l.split()[1] for l in lines if l.startswith("gridfld"))
maps = [l.split()[1] for l in lines if l.split()[0] in ("map", "elecmap", "dsolvmap")]
for i, m in enumerate(maps, 1):
    pathlib.Path(m).write_text("GRID_PARAMETER_FILE x\\n" * 6 + "0.0\\n")
pathlib.Path(fld).write_text("".join(f"variable {i} file={m} filetype=ascii skip=6\\n" for i, m in enumerate(maps, 1)))
glg.write_text("AutoGrid 4.2.7.x\\nCompilation parameters:  NUM_RECEPTOR_TYPES=20 NEINT=1024\\n\\nautogrid4: Successful Completion.\\n")
"""


class FakeAutoGrid:
    """Stand-in executable that records how often it ran; usable wherever the AutoGrid path is expected."""

    def __init__(self, exe: Path, counter: Path):
        self.exe, self.counter = exe, counter

    def __str__(self) -> str:
        return str(self.exe)

    def calls(self) -> int:
        return len(self.counter.read_text().splitlines())


@pytest.fixture
def fake_autogrid(tmp_path, monkeypatch):
    exe = tmp_path / "autogrid4"
    exe.write_text(FAKE_AUTOGRID.replace("__PYTHON__", sys.executable))
    exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    counter = tmp_path / "calls.txt"
    counter.write_text("")
    monkeypatch.setenv("FAKE_AG_COUNTER", str(counter))
    return FakeAutoGrid(exe, counter)


def test_ensure_grid_builds_once_and_reuses_the_cache(tmp_path, fake_autogrid):
    cache = tmp_path / "cache"
    first = ensure_grid(RECEPTOR, SMALL, cache, fake_autogrid)
    again = ensure_grid(RECEPTOR, SMALL, cache, fake_autogrid)
    assert fake_autogrid.calls() == 1 and again.fld == first.fld and first.fld.is_file()
    assert first.provenance == {"autogrid": "4.2.7.x", "neint": 1024, "vdw_cutoff_A": 8.0}
    assert again.provenance == first.provenance                     # survives the cache round trip
    assert first.ligand_types == tuple(sorted(DEFAULT_LIGAND_TYPES))
    assert sorted(p.name for p in cache.iterdir()) == [first.fld.parent.name]    # no temp dirs left behind
    assert json.loads((first.fld.parent / "meta.json").read_text())["npts"] == [16, 16, 16]


def test_anything_that_changes_the_maps_changes_the_key(tmp_path, fake_autogrid):
    cache = tmp_path / "cache"
    ensure_grid(RECEPTOR, SMALL, cache, fake_autogrid)
    ensure_grid(RECEPTOR, GridSpec(SMALL.center, (18, 16, 16), 0.5), cache, fake_autogrid)             # bigger box
    ensure_grid(RECEPTOR, GridSpec((1.0, 2.0, 3.0), SMALL.npts, 0.5), cache, fake_autogrid)           # moved box
    halogen = ensure_grid(RECEPTOR, SMALL, cache, fake_autogrid, extra_types=["Cl", "F"])             # new ligand types
    other = tmp_path / "other.pdbqt"
    other.write_text(RECEPTOR.read_text() + "REMARK changed\n")
    ensure_grid(other, SMALL, cache, fake_autogrid)                                                    # different receptor
    assert fake_autogrid.calls() == 5 and halogen.ligand_types == ("A", "C", "Cl", "F", "HD", "N", "NA", "OA", "S", "SA")
    ensure_grid(RECEPTOR, SMALL, cache, fake_autogrid, extra_types=["C"])                              # already covered
    assert fake_autogrid.calls() == 5
    assert grid_key(RECEPTOR, SMALL, ["A"]) != grid_key(RECEPTOR, SMALL, ["A", "C"])


def test_failed_autogrid_raises_and_leaves_no_cache_entry(tmp_path, fake_autogrid, monkeypatch):
    monkeypatch.setenv("FAKE_AG_FAIL", "1")
    cache = tmp_path / "cache"
    with pytest.raises(PrepError, match="autogrid4 failed"):
        ensure_grid(RECEPTOR, SMALL, cache, fake_autogrid)
    assert list(cache.iterdir()) == []


def test_missing_tool_message_says_how_to_install(tmp_path):
    with pytest.raises(PrepError, match="ligandry install --with autogrid4"):
        find_tool(tmp_path, "autogrid4")


# ---- the real AutoGrid4, when this host has it and `LIGANDRY_TEST_REAL=1` asks for it (tests/real_env.py) ----------------------------
def real(tool):
    real_env.require()
    try:
        return find_tool(Path.home() / ".ligandry", tool)
    except PrepError:
        pytest.skip(f"{tool} is not installed in ~/.ligandry")


def test_real_autogrid_writes_complete_maps(tmp_path):
    maps = build_grid(RECEPTOR, SMALL, tmp_path / "g", real("autogrid4"), ("A", "C", "HD", "OA"))
    points = (SMALL.npts[0] + 1) * (SMALL.npts[1] + 1) * (SMALL.npts[2] + 1)
    for name in ("A", "C", "HD", "OA", "e", "d"):
        lines = (maps.directory / f"{RECEPTOR.stem}.{name}.map").read_text().splitlines()
        assert len(lines) == 6 + points                                  # six header lines, then one value per point
    assert "CENTER" in (maps.directory / f"{RECEPTOR.stem}.A.map").read_text()
    assert maps.provenance["neint"] in (1024, 2048)
