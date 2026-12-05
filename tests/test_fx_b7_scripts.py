"""The reproduction script of an export is RUN here (F103, F104, F105, F106, F115), not only parsed.

Every engine program is a tiny fake placed on PATH that records its command line; what a fake received is compared with
what the runner passes, built by the runner's own command builders (`AutoDockGPU.build_batch_command`, `Gnina.build_command`),
so no flag list is written out a second time here. The fakes stand in for programs only: the script, its stages and the
shell are real.
"""

from __future__ import annotations

import hashlib
import json
import os
import shlex
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

import pytest

from ligandry import exports as zipper
from ligandry.api import results as results_api
from ligandry.api.runstate import store
from ligandry.engines import Result
from ligandry.engines.autodock_gpu import AutoDockGPU
from ligandry.engines.base import BatchSpec, Box, JobSpec, Ligand
from ligandry.engines.gnina import Gnina
from ligandry.export import generate_run_script
from ligandry.paths import get_data, get_home
from ligandry.prep.grid import GridSpec

pytestmark = pytest.mark.skipif(shutil.which("bash") is None, reason="the exported scripts are bash")

# One PDBQT atom line whose type column (78 onwards) the script's grid-map writer can read.
ATOM = "ATOM  %5d %-4s %3s %1s%4d    %8.3f%8.3f%8.3f%6.2f%6.2f    %+6.3f %-2s" % (1, " C  ", "LIG", "A", 1, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, "C")
assert ATOM[77:].strip() == "C"

FAKE_TOOL = r'''#!@PYTHON@
import json, os, pathlib, shlex, shutil, subprocess, sys

tool = pathlib.Path(sys.argv[0]).name
args = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "a") as fh:
    fh.write(json.dumps({"tool": tool, "argv": args, "cwd": os.getcwd()}) + "\n")


def value(flag):
    return args[args.index(flag) + 1]


def stem(path):
    return pathlib.Path(path).stem


ATOM = @ATOM@
if tool == "autogrid4":
    pathlib.Path(value("-l")).write_text("AutoGrid: Successful Completion\n")
elif tool == "gnina":
    pathlib.Path(value("-o")).write_bytes(b"")
elif tool == "seqkit" and args[0] == "rmdup":
    shutil.copy(args[args.index("-o") - 1], value("-o"))
    pathlib.Path(value("-D")).write_text("")
elif tool == "seqkit" and args[0] == "split":
    out = pathlib.Path(value("-O"))
    out.mkdir(parents=True, exist_ok=True)
    for line in pathlib.Path(value("-i")).read_text().splitlines():
        if line.startswith(">"):
            (out / (line[1:].split()[0] + ".fasta")).write_text(line + "\nAAA\n")
elif tool == "parallel":
    rest = args[args.index("--max-args") + 2:]
    for line in sys.stdin.read().splitlines():
        words = [w.replace("{/.}", stem(line)).replace("{}", line) for w in rest]
        subprocess.run(shlex.split(words[0]) + words[1:], check=True)
elif tool == "run_model.py":
    pathlib.Path(stem(args[0]) + ".ss2").write_text("")
elif tool == "modpep":
    pathlib.Path(args[1]).write_text("")
elif tool == "obabel":
    shutil.copy(args[0], value("-O"))
elif tool == "pythonsh":
    script = pathlib.Path(args[0]).name
    if script == "prepare_ligand4.py":
        pathlib.Path(stem(value("-l")) + ".pdbqt").write_text(ATOM + "\n")
    elif script == "prepare_receptor4.py":
        pathlib.Path(stem(value("-r")) + ".pdbqt").write_text(ATOM + "\n")
    elif script == "prepare_gpf4.py":
        pathlib.Path(value("-o")).write_text("")
'''

FAKE_WORKER = r'''import json, os, pathlib, sys

ATOM = @ATOM@
job = json.loads(pathlib.Path(sys.argv[2]).read_text())
with open(os.environ["FAKE_LOG"], "a") as fh:
    fh.write(json.dumps({"tool": "meeko_worker", "argv": sys.argv[1:], "cwd": os.getcwd(), "formats": job["formats"],
                         "items": [i["name"] for i in job["items"]]}) + "\n")
out = pathlib.Path(job["outdir"])
out.mkdir(parents=True, exist_ok=True)
for item in job["items"]:
    (out / (item["name"] + ".pdbqt")).write_text(ATOM + "\n")
    if "sdf" in job["formats"]:
        (out / (item["name"] + ".sdf")).write_text("x\n$$$$\n")
    print(json.dumps({"ok": True, "name": item["name"]}))
'''

PYTHON_WRAPPER = '''#!/bin/bash
# the Meeko worker needs RDKit and Meeko, which this test environment does not have: its fake writes the PDBQT files
if [ "${1:-}" = "prep/meeko_worker.py" ]; then
  exec "@PYTHON@" "@WORKER@" "$@"
fi
exec "@PYTHON@" "$@"
'''

TOOLS = ("autogrid4", "autodock_gpu", "gnina", "seqkit", "parallel", "modpep", "obabel")


class Tools:
    """A folder of fake programs, their shared log, and the environment that makes the script find them."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.bin = root / "bin"
        self.log = root / "fake.log"
        self.bin.mkdir(parents=True)
        self.log.write_text("")
        source = FAKE_TOOL.replace("@PYTHON@", sys.executable).replace("@ATOM@", repr(ATOM))
        for name in TOOLS:
            self._install(self.bin / name, source)
        (root / "mgl" / "bin").mkdir(parents=True)
        self._install(root / "mgl" / "bin" / "pythonsh", source)
        self._install(root / "s4pred" / "run_model.py", source)
        (root / "modpep_files").mkdir()
        worker = root / "fake_worker.py"
        worker.write_text(FAKE_WORKER.replace("@ATOM@", repr(ATOM)))
        self.python = self.bin / "python3-fake"
        self._install(self.python, PYTHON_WRAPPER.replace("@PYTHON@", sys.executable).replace("@WORKER@", str(worker)))

    @staticmethod
    def _install(path: Path, text: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        path.chmod(0o755)

    def env(self, **extra: str) -> Dict[str, str]:
        env = {**os.environ, "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}", "FAKE_LOG": str(self.log), "PYTHON": str(self.python),
               "MGLDIR": str(self.root / "mgl"), "S4PRED_PYTHON": sys.executable, "S4PRED_SCRIPT": str(self.root / "s4pred" / "run_model.py"),
               "MODPEP": str(self.bin / "modpep"), "MODPEP_FILES": str(self.root / "modpep_files")}
        env.pop("SLURM_SUBMIT_DIR", None)
        env.update(extra)
        return env

    def calls(self, tool: Optional[str] = None) -> List[Dict[str, Any]]:
        rows = [json.loads(line) for line in self.log.read_text().splitlines() if line.strip()]
        return [r for r in rows if tool is None or r["tool"] == tool]

    def clear(self) -> None:
        self.log.write_text("")


@pytest.fixture
def tools(tmp_path):
    return Tools(tmp_path / "fake_tools")


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return tmp_path


def run_script(script: Path, cwd: Path, tools: Tools, **env: str) -> subprocess.CompletedProcess:
    cwd.mkdir(parents=True, exist_ok=True)
    return subprocess.run(["bash", str(script)], cwd=cwd, env=tools.env(**env), capture_output=True, text=True, timeout=120)


def assignment(script: str, name: str) -> str:
    line = next(l for l in script.splitlines() if l.startswith(f"{name}="))
    return shlex.split(line)[0].split("=", 1)[1]


def without_files(argv: Sequence[str]) -> List[str]:
    """A command line without the three file arguments that differ between a run folder and a script folder."""
    out, skip = [], False
    for token in argv:
        if skip:
            skip = False
        elif token in ("-r", "-l", "-o"):
            skip = True
        else:
            out.append(token)
    return out


# ---- what the runner passes ------------------------------------------------------------------------------------------------------
def runner_adg_argv(params: Dict[str, Any], seed: int) -> List[str]:
    """AutoDock-GPU's command line as `Campaign._run_batch` builds it: the plan's parameters, the seed, the maps."""
    batch = BatchSpec(Path("rec.pdbqt"), [], Path("."), None, {**params, "seed": seed, "maps_fld": "receptor.maps.fld", "header": "batch_00000"})
    return AutoDockGPU().build_batch_command(batch, Path("autodock_gpu"))[1:]


def runner_gnina_argv(params: Dict[str, Any], box: Dict[str, Any]) -> List[str]:
    """GNINA's command line as `Campaign._run_one` builds it for one molecule."""
    job = JobSpec(Path("rec.pdbqt"), Ligand("L", path=Path("L.pdbqt")), Path("out"), Box(tuple(box["center"]), tuple(box["size"])), dict(params))
    return Gnina().build_command(job, Path("gnina"))[1:]


BOX = {"center": [9.5, -10.25, 38.0], "size": [24.0, 24.0, 24.0]}


def run_doc(engines: List[Dict[str, Any]], receptor: str, box: Optional[Dict[str, Any]] = None, meta: Optional[Dict[str, Any]] = None, **config: Any) -> Dict[str, Any]:
    return {"id": "r1", "name": "my screen", "plan_hash": "a" * 64, "meta": meta or {},
            "config": {"receptor": receptor, "box": box or BOX, "engines": engines, **config}}


def stage_inputs(folder: Path, library: str = "CCO ethanol\nc1ccccc1 benzene\n", receptor_name: str = "rec.pdbqt") -> Dict[str, str]:
    """The two input files of a script, written at absolute paths (these tests are about the flags, not about where files are)."""
    (folder / "inputs").mkdir(parents=True, exist_ok=True)
    (folder / "inputs" / "library.smi").write_text(library)
    (folder / "inputs" / receptor_name).write_text(ATOM + "\n")
    return {"library": str(folder / "inputs" / "library.smi"), "receptor": str(folder / "inputs" / receptor_name), "workdir": str(folder / "work")}


def written(folder: Path, run: Dict[str, Any], tools: Tools, **kw: Any) -> subprocess.CompletedProcess:
    paths = stage_inputs(folder, receptor_name=Path(run["config"]["receptor"]).name)
    script = folder / "run.sh"
    script.write_text(generate_run_script(run, library=paths["library"], workdir=paths["workdir"], receptor=paths["receptor"], **kw))
    proc = run_script(script, folder, tools)
    assert proc.returncode == 0, proc.stdout[-1500:] + proc.stderr[-1500:]
    return proc


# ---- a finished screen in the test's own data folder, exported as the API does ---------------------------------------------------
MOLECULES = [{"name": "ethanol", "smiles": "CCO"}, {"name": "benzene", "smiles": "c1ccccc1"}]
PEPTIDES = [{"name": "pep1", "sequence": "AAA"}, {"name": "pep2", "sequence": "GGG"}]


def make_screen(tmp_path: Path, engines: List[Dict[str, Any]], *, name: str = "my screen", receptor_name: str = "3shi_h.pdbqt",
                meta: Optional[Dict[str, Any]] = None, ligands: Optional[List[Dict[str, Any]]] = None, **config: Any) -> str:
    receptor = tmp_path / "targets" / "t1" / "prepared" / receptor_name
    receptor.parent.mkdir(parents=True, exist_ok=True)
    receptor.write_text(ATOM + "\n")
    ligands = ligands or MOLECULES
    cfg = {"name": name, "receptor": str(receptor), "box": BOX, "grid_spacing": 0.375, "ph": 7.4, "engines": engines, "ligands": ligands,
           "flexibility": None, **config}
    st = store()
    rid = st.create_run(name, cfg, plan_hash="a" * 64, meta=meta or {})
    for lig in ligands:
        for e in engines:
            st.save_result(rid, Result(lig["name"], e["engine_id"], score=-6.0))
    st.set_status(rid, "done")
    return rid


def build_zip(rid: str, tmp_path: Path, script: Optional[Dict[str, Any]], **include: Any) -> Path:
    request = {"include": {"table_csv": False, "record_json": False, "table_xlsx": False, "best_pose_sdf": False, "complexes_pdb": False,
                           "report_html": False, "flex_audit_json": False, "script": script, **include}}
    table = results_api.table_for(rid)
    names = zipper.selected_names(table, {"kind": "all"})
    out = tmp_path / "export" / f"{rid}.zip"
    zipper.build(rid, request, names, out)
    return out


def unpack(out: Path, into: Path) -> Path:
    with zipfile.ZipFile(out) as zf:
        zf.extractall(into)
        top = {n.split("/")[0] for n in zf.namelist()}
    assert len(top) == 1
    return into / next(iter(top))


ADG = {"engine_id": "autodock-gpu", "params": {"nrun": 10, "seed": 7}, "seeds": [7]}
GNINA = {"engine_id": "gnina", "params": {"exhaustiveness": 16, "num_modes": 5, "cnn_scoring": "rescore", "seed": 11}, "seeds": [11]}


# ---- F103: the inputs are read from the script's own folder, whatever the current directory is -------------------------------------
@pytest.mark.parametrize("fmt,name", [("bash", "run.sh"), ("slurm", "run.sbatch")])
def test_the_script_in_the_zip_finds_its_inputs_from_any_directory(home, tools, fmt, name):
    rid = make_screen(home, [ADG])
    folder = unpack(build_zip(rid, home, {"format": fmt, "flavor": "ligandry"}), home / "unzipped")
    for where in (folder, home / "somewhere else"):
        tools.clear()
        shutil.rmtree(folder / "ligandry_run", ignore_errors=True)
        extra = {"SLURM_SUBMIT_DIR": str(folder)} if fmt == "slurm" else {}
        proc = run_script(folder / name, where, tools, **extra)
        assert proc.returncode == 0, f"from {where}: " + proc.stdout[-1200:] + proc.stderr[-1200:]
        assert "prepared 2 ligand(s)" in proc.stdout and (folder / "ligandry_run" / "results.csv").is_file()
        assert [c["tool"] for c in tools.calls()].count("autodock_gpu") == 1
    if fmt == "slurm":                                       # a person trying the sbatch file with bash, outside SLURM: it still knows its own folder
        tools.clear()
        shutil.rmtree(folder / "ligandry_run", ignore_errors=True)
        proc = run_script(folder / name, home / "somewhere else", tools)
        assert proc.returncode == 0, proc.stdout[-1200:] + proc.stderr[-1200:]
        assert (folder / "ligandry_run" / "results.csv").is_file()


def test_a_missing_input_is_said_by_the_script_not_by_a_traceback(home, tools):
    rid = make_screen(home, [ADG])
    folder = unpack(build_zip(rid, home, {"format": "bash", "flavor": "ligandry"}), home / "unzipped")
    (folder / "inputs" / "library.smi").unlink()
    proc = run_script(folder / "run.sh", folder, tools)
    assert proc.returncode != 0 and "library.smi" in proc.stderr and "Traceback" not in proc.stderr


def test_the_thesis_script_finds_its_inputs_from_any_directory(home, tools):
    rid = make_screen(home, [ADG], receptor_name="rec.pdb", ligands=PEPTIDES)
    folder = unpack(build_zip(rid, home, {"format": "bash", "flavor": "thesis"}), home / "unzipped")
    assert (folder / "inputs" / "library.fasta").is_file() and (folder / "inputs" / "rec.pdb").is_file()
    for where in (folder, home / "cwd elsewhere"):
        tools.clear()
        shutil.rmtree(folder / "ligandry_run", ignore_errors=True)
        proc = run_script(folder / "run.sh", where, tools)
        assert proc.returncode == 0, f"from {where}: " + proc.stdout[-1500:] + proc.stderr[-1500:]
        assert len(tools.calls("autodock_gpu")) == 1 and (folder / "ligandry_run" / "summary.txt").is_file()


# ---- F104: nothing of the server's layout travels, and the receptor does -----------------------------------------------------------
def test_the_zip_carries_the_receptor_and_the_script_names_no_server_path(home, tools):
    commands = {"autodock-gpu": [str(get_home() / "components" / "autodock-gpu" / "autodock_gpu"), "--filelist", "filelist.txt", "--nrun", "10"]}
    rid = make_screen(home, [ADG], meta={"commands": commands, "seeds": {"autodock-gpu": {"value": 7}}})
    source = Path(store().get_run(rid)["config"]["receptor"])
    out = build_zip(rid, home, {"format": "bash", "flavor": "ligandry"})
    with zipfile.ZipFile(out) as zf:
        names = zf.namelist()
        script = zf.read(next(n for n in names if n.endswith("/run.sh"))).decode()
        manifest = json.loads(zf.read(next(n for n in names if n.endswith("/MANIFEST.json"))))
        member = next(n for n in names if n.endswith("/inputs/3shi_h.pdbqt"))
        assert zf.read(member) == source.read_bytes()
    listed = {f["path"]: f for f in manifest["files"]}
    assert listed[member]["sha256"] == hashlib.sha256(source.read_bytes()).hexdigest()
    assert assignment(script, "RECEPTOR") == "inputs/3shi_h.pdbqt" and assignment(script, "LIBRARY") == "inputs/library.smi"
    for private in (str(get_home()), str(get_data()), str(Path.home()), str(source.parent)):
        assert private not in script, private
    assert "<ligandry>/components/autodock-gpu/autodock_gpu" in script                  # the recorded command line is still there, redacted


def test_a_receptor_that_is_gone_is_said_in_the_zip_and_by_the_script(home, tools):
    rid = make_screen(home, [ADG])
    Path(store().get_run(rid)["config"]["receptor"]).unlink()
    out = build_zip(rid, home, {"format": "bash", "flavor": "ligandry"})
    folder = unpack(out, home / "unzipped")
    assert (folder / "run.sh").is_file() and any(p.name.startswith("RECEPTOR") for p in (folder / "inputs").iterdir())
    proc = run_script(folder / "run.sh", folder, tools)
    assert proc.returncode != 0 and "receptor" in proc.stderr.lower()


# ---- F105: a screen runs only the engines it used --------------------------------------------------------------------------------
def test_a_gnina_only_screen_does_not_run_autogrid_or_autodock_gpu(home, tools):
    run = run_doc([GNINA], "rec.pdbqt", meta={"seeds": {"gnina": {"value": 11}}})
    proc = written(home / "gnina_only", run, tools)
    script = (home / "gnina_only" / "run.sh").read_text()
    assert "[4/5]" not in script and "autogrid4" not in script.lower() and "AUTODOCK_GPU" not in script and "[6] GNINA" in script
    assert subprocess.run(["bash", "-n", str(home / "gnina_only" / "run.sh")]).returncode == 0
    assert [c["tool"] for c in tools.calls()].count("autogrid4") == 0 and tools.calls("autodock_gpu") == []
    assert len(tools.calls("gnina")) == 2 and "gnina failed" not in proc.stdout


def test_an_autodock_gpu_and_gnina_screen_keeps_both_stages(home, tools):
    run = run_doc([ADG, GNINA], "rec.pdbqt", meta={"seeds": {"autodock-gpu": {"value": 7}, "gnina": {"value": 11}}})
    written(home / "both", run, tools)
    assert len(tools.calls("autogrid4")) == 1 and len(tools.calls("autodock_gpu")) == 1 and len(tools.calls("gnina")) == 2
    assert tools.calls("meeko_worker")[0]["formats"] == ["pdbqt", "sdf"]                 # GNINA reads the SDF


def test_an_engine_that_is_neither_gets_the_documented_note_and_never_borrows_autodock_params(home, tools):
    other = {"engine_id": "vina-gpu", "params": {"nrun": 99, "device": 3, "thread": 8000, "seed": 5}, "seeds": [5]}
    written(home / "vina", run_doc([other], "rec.pdbqt"), tools)
    script = (home / "vina" / "run.sh").read_text()
    assert "NRUN=99" not in script and "[4/5]" not in script and tools.calls("autodock_gpu") == [] and tools.calls("gnina") == []
    assert "# engine vina-gpu: every effective parameter" in script and "not exported as a stage" in script
    assert len(tools.calls("meeko_worker")) == 1                                            # receptor and ligand preparation still run


def test_a_screen_with_no_engine_has_no_script():
    with pytest.raises(ValueError, match="no engine"):
        generate_run_script(run_doc([], "rec.pdbqt"))


# ---- F106: the flags are the runner's ---------------------------------------------------------------------------------------------
ADG_PARAM_SETS = {
    "defaults": {},
    "heuristics on with a generation cap (the recorded run)": {"heuristics": True, "nev": 2500000, "ngen": 42000, "xmloutput": True},
    "heuristics off, budget given": {"heuristics": False, "nev": 2500000, "ngen": 27000, "stopstd": 0.05},
    "heuristics off, no budget (the engine needs one)": {"heuristics": False},
    "heuristics off, no generation cap": {"heuristics": False, "nev": 1000000},
    "no best pose file, no xml, no autostop": {"gbest": False, "xmloutput": False, "autostop": False, "asfreq": 3},
    "local search and sizes": {"lsmet": "sw", "psize": 200, "lsit": 100, "rmstol": 1.5, "heurmax": 1000000},
    "every device": {"all_devices": True, "device": 2},
    "second device": {"device": 2},
}


@pytest.mark.parametrize("label", list(ADG_PARAM_SETS))
def test_autodock_gpu_gets_the_flags_the_runner_passes(home, tools, label):
    params = {"nrun": 30, **ADG_PARAM_SETS[label]}
    engine = {"engine_id": "autodock-gpu", "params": {**params, "seed": 7}, "seeds": [7]}
    written(home / "adg", run_doc([engine], "rec.pdbqt", meta={"seeds": {"autodock-gpu": {"value": 7}}}), tools)
    (call,) = tools.calls("autodock_gpu")
    assert call["argv"] == runner_adg_argv(params, 7), label
    assert call["cwd"].endswith("/work/docking")


def test_a_seed_of_zero_is_the_seed(home, tools):
    engine = {"engine_id": "autodock-gpu", "params": {"nrun": 5, "seed": 0}, "seeds": [0]}
    written(home / "zero", run_doc([engine], "rec.pdbqt", meta={"seeds": {"autodock-gpu": {"value": 0}}}), tools)
    assert tools.calls("autodock_gpu")[0]["argv"] == runner_adg_argv({"nrun": 5}, 0)


def test_the_script_keeps_nrun_device_and_seed_editable_at_the_top(home):
    engine = {"engine_id": "autodock-gpu", "params": {"nrun": 12, "device": 2, "seed": 9}, "seeds": [9]}
    script = generate_run_script(run_doc([engine], "/x/rec.pdbqt"), library="/x/l.smi", workdir="/x/w")
    assert assignment(script, "NRUN") == "12" and assignment(script, "DEVICE") == "2" and assignment(script, "SEED") == "9"
    assert '--nrun "$NRUN"' in script and '--devnum "$DEVICE"' in script and '--seed "$SEED"' in script


GNINA_PARAM_SETS = {
    "recorded": {"exhaustiveness": 16, "num_modes": 5, "cnn_scoring": "rescore", "seed": 11},
    "defaults": {"seed": 3},
    "refinement on the cpu": {"cnn_scoring": "refinement", "cpu": 4, "device": 1, "seed": 4},
    "minimise only": {"minimize": True, "seed": 6},
    "score only": {"score_only": True, "seed": 6},
}


@pytest.mark.parametrize("label", list(GNINA_PARAM_SETS))
def test_gnina_gets_the_flags_the_runner_passes(home, tools, label):
    params = GNINA_PARAM_SETS[label]
    engine = {"engine_id": "gnina", "params": params, "seeds": [params["seed"]]}
    written(home / "gn", run_doc([engine], "rec.pdbqt", meta={"seeds": {"gnina": {"value": params["seed"]}}}), tools)
    calls = tools.calls("gnina")
    assert len(calls) == 2
    for call in calls:
        assert without_files(call["argv"]) == without_files(runner_gnina_argv(params, BOX)), label


def test_gnina_reads_the_receptor_as_one_word_even_when_its_path_has_a_space(home, tools):
    engine = {"engine_id": "gnina", "params": {"seed": 3}, "seeds": [3]}
    folder = home / "a folder with spaces"
    run = run_doc([engine], "rec.pdbqt")
    written(folder, run, tools)
    for call in tools.calls("gnina"):
        assert call["argv"][call["argv"].index("-r") + 1] == str(folder / "inputs" / "rec.pdbqt")


@pytest.mark.parametrize("param", [{"engine_id": "autodock-gpu", "params": {"flexres": "/srv/flex.pdbqt", "nrun": 5, "seed": 1}},
                                   {"engine_id": "autodock-gpu", "params": {"maps_fld": "/srv/site.maps.fld", "seed": 1}},
                                   {"engine_id": "gnina", "params": {"autobox_ligand": "/srv/ref.sdf", "seed": 1}},
                                   {"engine_id": "gnina", "params": {"flexdist_ligand": "/srv/ref.sdf", "flexdist": 3.0, "seed": 1}}])
def test_a_screen_that_used_a_file_the_script_cannot_carry_has_no_script(param):
    with pytest.raises(ValueError, match="supplied|flexible|reference"):
        generate_run_script(run_doc([param], "/x/rec.pdbqt"), library="/x/l.smi", workdir="/x/w")


# ---- F115: the thesis flavour searches the stored box ----------------------------------------------------------------------------
@pytest.mark.parametrize("size,spacing", [([40.0, 40.0, 40.0], 0.375), ([24.0, 18.0, 30.0], 0.5), ([30.0, 26.25, 26.25], 0.375)])
def test_the_thesis_script_searches_the_box_the_screen_used(home, tools, size, spacing):
    box = {"center": [58.99, 58.47, 49.19], "size": size}
    run = run_doc([ADG], "rec.pdb", box=box, grid_spacing=spacing)
    folder = home / "thesis"
    paths = stage_inputs(folder, library=">pep1\nAAA\n", receptor_name="rec.pdb")
    script = folder / "run.sh"
    script.write_text(generate_run_script(run, flavor="thesis", library=paths["library"], workdir=paths["workdir"], receptor=paths["receptor"]))
    proc = run_script(script, folder, tools)
    assert proc.returncode == 0, proc.stdout[-1200:] + proc.stderr[-1200:]
    expected = GridSpec.from_box(Box(tuple(box["center"]), tuple(size)), spacing).npts                    # the runner's own grid sizing
    (gpf,) = [c for c in tools.calls("pythonsh") if Path(c["argv"][0]).name == "prepare_gpf4.py"]
    assert f"npts={','.join(str(n) for n in expected)}" in gpf["argv"] and f"spacing={spacing:g}" in gpf["argv"]
    assert f"gridcenter=58.99,58.47,49.19" in gpf["argv"]
