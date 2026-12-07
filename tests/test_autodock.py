import gzip
import os
import re
import shutil
import stat
import sys
from pathlib import Path

import pytest

from ligandry.engines import REGISTRY, BatchSpec, JobSpec, Ligand, adg_log
from ligandry.engines.autodock_gpu import BatchLog, best_pose_pdbqt, count_branches, fld_map_files
from ligandry.runner import Campaign, EngineRun
from ligandry.runstore import RunStore

DATA = Path(__file__).parent / "data" / "dlg"
STDOUT = Path(__file__).parent / "data" / "adg_batch_stdout.log"      # real v1.6 batch: 4 ligands, one over the limit
FLD = """# AVS field file
ndim=3
coord 1 file=rec.maps.xyz filetype=ascii offset=0
label=A-affinity	# component label for variable 1
variable 1 file=rec.A.map filetype=ascii skip=6
variable 2 file=rec.e.map filetype=ascii skip=6
"""


@pytest.fixture
def engine():
    return REGISTRY["autodock-gpu"]


@pytest.fixture
def maps(tmp_path):
    d = tmp_path / "grid"
    d.mkdir()
    (d / "rec.maps.fld").write_text(FLD)
    for name in ("rec.maps.xyz", "rec.A.map", "rec.e.map"):
        (d / name).write_text(name)
    return d / "rec.maps.fld"


def ligands(tmp_path, *names):
    out = []
    for n in names:
        p = tmp_path / "in" / f"{n}.pdbqt"
        p.parent.mkdir(exist_ok=True)
        p.write_text("ROOT\nENDROOT\nTORSDOF 0\n")
        out.append(Ligand(n, path=p))
    return out


def test_fld_lists_every_file_the_maps_need(maps):
    assert fld_map_files(maps) == ["rec.maps.xyz", "rec.A.map", "rec.e.map"]


def test_count_branches_reads_the_written_torsion_tree():
    assert count_branches(Path(__file__).parent / "data" / "benznidazole_prepared.pdbqt") == 5
    assert count_branches(DATA / "benznidazole_v16-best.pdbqt") == 5


def test_prepare_batch_builds_a_self_contained_workdir(engine, maps, tmp_path):
    wd = tmp_path / "work"
    batch = BatchSpec(Path("rec.pdb"), ligands(tmp_path, "l1", "l2"), wd, params={"maps_fld": str(maps)})
    engine.prepare_batch(batch)
    assert sorted(p.name for p in (wd / "maps").iterdir()) == ["rec.A.map", "rec.e.map", "rec.maps.fld", "rec.maps.xyz"]
    assert (wd / "filelist.txt").read_text().splitlines() == [
        "maps/rec.maps.fld", "ligands/l1.pdbqt", "l1", "ligands/l2.pdbqt", "l2"]
    assert (wd / "ligands" / "l2.pdbqt").read_text().startswith("ROOT")
    assert engine.working_directory(JobSpec(Path("r"), batch.ligands[0], wd), Path("x")) == wd


def test_prepare_batch_validates_inputs(engine, maps, tmp_path):
    wd = tmp_path / "work"
    with pytest.raises(ValueError, match="maps_fld"):
        engine.prepare_batch(BatchSpec(Path("r"), ligands(tmp_path, "a"), wd))
    with pytest.raises(ValueError, match="not found"):
        engine.prepare_batch(BatchSpec(Path("r"), ligands(tmp_path, "a"), wd, params={"maps_fld": "/no/such.fld"}))
    with pytest.raises(ValueError, match="PDBQT"):
        engine.prepare_batch(BatchSpec(Path("r"), [Ligand("smiles-only", smiles="CC")], wd, params={"maps_fld": str(maps)}))
    (maps.parent / "rec.A.map").unlink()
    with pytest.raises(ValueError, match="rec.A.map"):
        engine.prepare_batch(BatchSpec(Path("r"), ligands(tmp_path, "a"), wd, params={"maps_fld": str(maps)}))


def cmd(engine, **params):
    return engine.build_batch_command(BatchSpec(Path("r"), [Ligand("a")], Path("w"), params=params), Path("/x/ad"))


def test_command_uses_real_v16_flags(engine):
    c = cmd(engine)
    assert c[:3] == ["/x/ad", "--filelist", "filelist.txt"]
    pairs = dict(zip(c[1::2], c[2::2]))
    assert pairs["--nrun"] == "20" and pairs["--lsmet"] == "ad" and pairs["--devnum"] == "1"
    assert pairs["--heuristics"] == "1" and pairs["--autostop"] == "1" and pairs["--gbest"] == "1"
    assert "--nev" not in c and "--flexres" not in c


def test_command_options(engine):
    c = cmd(engine, nrun=50, lsmet="sw", all_devices=True, flexres="flex.pdbqt", seed=7, rmstol=1.5, heurmax=3000000)
    pairs = dict(zip(c[1::2], c[2::2]))
    assert (pairs["--nrun"], pairs["--lsmet"], pairs["--devnum"], pairs["--flexres"]) == ("50", "sw", "all", "flex.pdbqt")
    assert (pairs["--seed"], pairs["--rmstol"], pairs["--heurmax"]) == ("7", "1.5", "3000000")
    assert cmd(engine, device=2)[cmd(engine, device=2).index("--devnum") + 1] == "2"
    fixed = dict(zip(*[iter(cmd(engine, heuristics=False)[1:])] * 2))
    assert fixed["--heuristics"] == "0" and fixed["--nev"] == "2500000"        # explicit budget without heuristics
    with pytest.raises(ValueError, match="lsmet"):
        cmd(engine, lsmet="lga")


def test_parse_batch_reads_real_dlgs(engine, tmp_path):
    wd = tmp_path / "work"
    wd.mkdir()
    (wd / "KKFW.dlg").write_text(gzip.open(DATA / "KKFW.dlg.gz", "rt").read())
    (wd / "KKFW-best.pdbqt").write_text("ATOM\n")
    (wd / "ts2.dlg").write_text(gzip.open(DATA / "ts2.dlg.gz", "rt").read())
    (wd / "broken.dlg").write_text("nothing here\n")
    batch = BatchSpec(Path("r"), [Ligand("KKFW"), Ligand("ts2"), Ligand("broken"), Ligand("ghost")], wd)
    kkfw, ts2, broken, ghost = engine.parse_batch(batch, "")
    assert kkfw.score == -10.66 and kkfw.score_direction == "lower_better" and kkfw.pose_path == wd / "KKFW-best.pdbqt"
    assert kkfw.extras["ki_uM"] == pytest.approx(0.01535, rel=0.01) and kkfw.extras["top_cluster_size"] == 20
    assert kkfw.extras["rotatable_bonds"] == 0 and kkfw.extras["n_poses"] == 20
    assert kkfw.extras["torsional_term_kcal"] == 0.0 and kkfw.extras["score_without_torsional_term"] == -10.66
    assert ts2.score == -8.39 and ts2.pose_path == wd / "ts2.dlg" and ts2.extras["rotatable_bonds"] == 14
    assert ts2.extras["torsional_term_kcal"] == 4.18 and ts2.extras["score_without_torsional_term"] == pytest.approx(-12.57)
    assert ts2.extras["run_energy_min"] == -8.39 and ts2.extras["run_energy_max"] > -8.39
    details = kkfw.extras["_details"]
    assert details["engine_version"] == "v1.6" and details["seeds"] == [1789858570, 1109653]
    assert details["stop"]["reason"] == "autostop" and details["best_run"] == 9
    assert "no docking result" in broken.error and "no DLG produced" in ghost.error
    assert best_pose_pdbqt(wd / "ts2.dlg").startswith("MODEL        8")


def test_batch_log_reads_the_real_v16_stdout():
    """The engine refused pep15 (62 free bonds) with exit 0; pep9 got 0.09% of its budget; each job reports its time."""
    log = BatchLog()
    events = [e for line in STDOUT.read_text().splitlines() for e in log.feed(line)]
    assert log.jobs == {4: "adamantane", 3: "pep15", 1: "benznidazole", 2: "pep9"}
    assert log.errors["pep15"] == ["Error: Ligand includes too many rotatable bonds (more than 57).",
                                   "Error in parse_liganddata, stopped job."]
    assert log.unsuccessful == ["pep15"] and "adamantane" not in log.errors   # the interleaved error did not leak
    assert {k: round(v, 3) for k, v in log.finished.items()} == {"adamantane": 0.1, "benznidazole": 0.228, "pep9": 29.147}
    assert log.evals_set == {"adamantane": 3529412, "benznidazole": 3529412, "pep9": 11989191}
    (notice,) = log.notices["pep9"]
    assert notice["id"] == "ADG-BUDGET-CAP" and notice["percent"] == 0.09 and notice["uncapped_estimate"] == 13309895680
    assert notice["subject"] == {"kind": "ligand", "id": "pep9"} and "0.09%" in notice["title"]
    assert notice["autostop"].startswith("AutoStop will not stop before 100.00%") and "Local-search" not in notice["raw"]
    assert "pep9" not in log.errors and "benznidazole" not in log.notices
    kinds = [(e.kind, e.ligand) for e in events]
    assert kinds.index(("error", "pep15")) < kinds.index(("finished", "adamantane"))
    assert kinds.count(("started", "pep9")) == 1 and ("notice", "pep9") in kinds


def test_parse_batch_quotes_the_engines_refusal_and_keeps_notices(engine, tmp_path):
    wd = tmp_path / "work"
    wd.mkdir()
    (wd / "pep9.dlg").write_text(gzip.open(DATA / "pep9_capped.dlg.gz", "rt").read())
    (wd / "benznidazole.dlg").write_text(gzip.open(DATA / "benznidazole_v16.dlg.gz", "rt").read())
    batch = BatchSpec(Path("r"), [Ligand("benznidazole"), Ligand("pep9"), Ligand("pep15"), Ligand("adamantane")], wd)
    benz, pep9, pep15, adam = engine.parse_batch(batch, STDOUT.read_text())      # stdout read once, no reader given
    assert pep15.error == ("Error: Ligand includes too many rotatable bonds (more than 57).\n"
                           "Error in parse_liganddata, stopped job.")
    assert pep15.extras["_details"]["code"] == "ADG-REFUSED"
    assert pep9.score == -1.56 and pep9.extras["_details"]["notices"][0]["id"] == "ADG-BUDGET-CAP"
    assert pep9.extras["_details"]["stop"]["reason"] == "evaluation_cap" and pep9.extras["rotatable_bonds"] == 39
    assert benz.score == -4.92 and "notices" not in benz.extras["_details"]
    assert "no DLG produced" in adam.error                                     # no file and no engine line: say so
    log = engine.log_reader()
    for line in STDOUT.read_text().splitlines():
        log.feed(line)
    assert engine.parse_batch(batch, "", log=log)[2].error == pep15.error     # a reader fed by the runner is equivalent


def test_parse_partial_keeps_only_complete_dlgs(engine, tmp_path):
    wd = tmp_path / "work"
    wd.mkdir()
    full = gzip.open(DATA / "KKFW.dlg.gz", "rt").read()
    (wd / "done.dlg").write_text(full)
    (wd / "cut.dlg").write_text(full[: full.index("CLUSTERING HISTOGRAM")])
    batch = BatchSpec(Path("r"), [Ligand("done"), Ligand("cut"), Ligand("never")], wd)
    partial = engine.parse_partial(batch)
    assert [r.ligand for r in partial] == ["done"] and partial[0].score == -10.66
    assert engine.stop_keeps_partial is True and engine.device_index_base == 1
    truncated = engine.parse_batch(batch, "")[1]
    assert "incomplete" in truncated.error and truncated.extras["_details"]["code"] == "ADG-DLG-TRUNCATED"


NEGATIVE_RUN_TIME = "Run time -0.034 sec"


def negative_dlg() -> str:
    """KKFW as the engine wrote it, except for the closing line: run 3534a646c4d9 had `Run time -0.034 sec` on a complete DLG."""
    return re.sub(r"^Run time \S+ sec", NEGATIVE_RUN_TIME, gzip.open(DATA / "KKFW.dlg.gz", "rt").read(), flags=re.M)


def test_a_job_the_engine_timed_backwards_is_counted_and_its_complete_dlg_is_a_result(engine, tmp_path):
    """The engine times a job with the wall clock (`gettimeofday`). On 28 Nov 2026 a step of the clock during job 5 made the console say
    `Job #5 took -0.034 sec` and close its DLG with `Run time -0.034 sec`; the DLG was complete and the molecule was flagged ADG-DLG-TRUNCATED."""
    wd = tmp_path / "work"
    wd.mkdir()
    (wd / "KKFW.dlg").write_text(negative_dlg())
    log = engine.log_reader()
    console = ["Running Job #5:", "    Ligand file: ligands/KKFW.pdbqt", "Job #5 took -0.034 sec after waiting 0.000 sec for setup"]
    events = [e for line in console for e in log.feed(line)]
    assert [(e.kind, e.ligand) for e in events] == [("started", "KKFW"), ("finished", "KKFW")]      # the molecule is counted as done
    assert log.finished == {"KKFW": pytest.approx(-0.034)}
    (result,) = engine.parse_batch(BatchSpec(Path("r"), [Ligand("KKFW")], wd), "", log=log)
    assert result.error is None and result.score == -10.66
    details = result.extras["_details"]
    assert "code" not in details and details["run_time_s"] == pytest.approx(-0.034)               # what the engine wrote, not a verdict on it
    assert adg_log.job_seconds("Job #5 took -0.034 sec after waiting 0.000 sec for setup\nJob #6 took 1.784 sec") == {5: -0.034, 6: 1.784}


def test_single_ligand_api_is_a_batch_of_one(engine, maps, tmp_path):
    job = JobSpec(Path("r"), ligands(tmp_path, "solo")[0], tmp_path / "w", params={"maps_fld": str(maps), "nrun": 5})
    engine.prepare(job)
    assert (tmp_path / "w" / "filelist.txt").read_text().splitlines()[1:] == ["ligands/solo.pdbqt", "solo"]
    assert engine.build_command(job, Path("/x/ad"))[1:3] == ["--filelist", "filelist.txt"]
    assert engine.parse(job, "").error == "no DLG produced for solo"


STAND_IN = """#!{python}
import os, shutil, sys
args = sys.argv[1:]
if "--version" in args:
    print("AutoDock-GPU version: v1.6")
    raise SystemExit(0)
lines = [l.strip() for l in open(args[args.index("--filelist") + 1]) if l.strip()]
assert lines[0].endswith(".fld") and os.path.isfile(lines[0]), lines[0]
for n, (lig, resnam) in enumerate(zip(lines[1::2], lines[2::2]), 1):
    assert os.path.isfile(lig), lig
    print("Running Job #%d:" % n)
    print("    Ligand file: " + lig)
    shutil.copy({dlg!r}, resnam + ".dlg")
    open(resnam + "-best.pdbqt", "w").write("ATOM\\n")
    print("Job #%d took 0.100 sec after waiting 0.000 sec for setup" % n)
print("LD_LIBRARY_PATH=" + os.environ.get("LD_LIBRARY_PATH", ""))
"""


def test_campaign_docks_a_library_in_batches_with_a_stand_in_binary(engine, maps, tmp_path):
    """Whole path: Campaign -> prepare_batch -> command + cwd + CUDA environment -> DLG -> Result -> store."""
    prefix = tmp_path / "prefix"
    exe = prefix / "components" / "autodock-gpu" / "autodock_gpu"
    exe.parent.mkdir(parents=True)
    dlg = tmp_path / "KKFW.dlg"
    dlg.write_text(gzip.open(DATA / "KKFW.dlg.gz", "rt").read())
    exe.write_text(STAND_IN.format(python=sys.executable, dlg=str(dlg)))
    exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    cuda_lib = prefix / "envs" / "cuda-runtime" / "lib" / "python3.12" / "site-packages" / "nvidia" / "curand" / "lib"
    cuda_lib.mkdir(parents=True)

    store = RunStore(tmp_path / "db.sqlite")
    rid = store.create_run("t", {})
    events = []
    ligs = ligands(tmp_path, "l1", "l2", "l3")
    camp = Campaign(store, rid, tmp_path / "rec.pdb", ligs,
                    [EngineRun("autodock-gpu", {"maps_fld": str(maps), "nrun": 3}, batch_size=2)],
                    prefix, tmp_path / "work", on_event=events.append)
    assert camp.run() == "done"
    res = {r["ligand"]: r for r in store.results(rid)}
    assert set(res) == {"l1", "l2", "l3"} and all(r["status"] == "done" and r["score"] == -10.66 for r in res.values())
    assert res["l3"]["pose_path"].endswith("batch_00001/l3-best.pdbqt")        # chunks of two: l1+l2, then l3
    assert (tmp_path / "work" / "autodock-gpu" / "batch_00000" / "l1.dlg").is_file()
    logs = [e["line"] for e in events if e["type"] == "log"]
    assert any("nvidia/curand/lib" in line for line in logs)                  # the engine environment reached the process
    progress = [e for e in events if e["type"] == "engine.progress"]
    assert max(e["done"] for e in progress) == 3
    assert any(e["source"] == "engine_log" for e in progress)                 # per-molecule counts from `Job #N took`
    assert res["l1"]["meta"]["engine_version"] == "v1.6" and res["l1"]["meta"]["seeds"] == [1789858570, 1109653]


def test_campaign_keeps_the_molecules_of_a_batch_whose_engine_timed_a_job_backwards(engine, maps, tmp_path):
    """Whole path with the console and the DLGs of run 3534a646c4d9: every DLG closes with `Run time -0.034 sec` and job 2 of the first
    batch prints `took -0.034 sec`. No molecule is failed as truncated, and each one is counted when its job finishes."""
    prefix = tmp_path / "prefix"
    exe = prefix / "components" / "autodock-gpu" / "autodock_gpu"
    exe.parent.mkdir(parents=True)
    dlg = tmp_path / "KKFW.dlg"
    dlg.write_text(negative_dlg())
    script = STAND_IN.replace('print("Job #%d took 0.100 sec after waiting 0.000 sec for setup" % n)',
                              'print("Job #%d took %s sec after waiting 0.000 sec for setup" % (n, "-0.034" if n == 2 else "0.100"))')
    assert script != STAND_IN
    exe.write_text(script.format(python=sys.executable, dlg=str(dlg)))
    exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    (prefix / "envs" / "cuda-runtime" / "lib" / "python3.12" / "site-packages" / "nvidia" / "curand" / "lib").mkdir(parents=True)

    store = RunStore(tmp_path / "db.sqlite")
    rid = store.create_run("t", {})
    events = []
    camp = Campaign(store, rid, tmp_path / "rec.pdb", ligands(tmp_path, "l1", "l2", "l3"),
                    [EngineRun("autodock-gpu", {"maps_fld": str(maps), "nrun": 3}, batch_size=2)],
                    prefix, tmp_path / "work", on_event=events.append)
    assert camp.run() == "done"
    res = {r["ligand"]: r for r in store.results(rid)}
    assert {name: (r["status"], r["score"]) for name, r in res.items()} == {name: ("done", -10.66) for name in ("l1", "l2", "l3")}
    assert res["l2"]["meta"]["run_time_s"] == pytest.approx(-0.034)
    counted = [e for e in events if e["type"] == "engine.progress" and e["source"] == "engine_log"]
    assert len(counted) == 3                                                   # one per finished job, the backwards-timed one included
