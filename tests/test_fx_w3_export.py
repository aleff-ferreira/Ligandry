"""What an export says and carries (wave 3: N001, N002, N003, N006, N033).

The scripts are run here like in tests/test_fx_b7_scripts.py (fake programs on PATH, the script and the shell are real), and the zips are
built by `ligandry.exports.build` over a screen in the test's own data folder.
"""

from __future__ import annotations

import csv
import io
import json
import shlex
import shutil
import subprocess
from pathlib import Path

import pytest

from ligandry.api.app import app
from ligandry.api.runstate import data_dir
from ligandry.api.session import make_client
from ligandry.export import generate_bash_script, generate_run_script
from test_fx_b7_scripts import (ADG, GNINA, PEPTIDES, Tools, build_zip, home, make_screen, run_doc, run_script, runner_adg_argv,   # noqa: F401  (home, tools: fixtures)
                                stage_inputs, tools, unpack, written)

pytestmark = pytest.mark.skipif(shutil.which("bash") is None, reason="the exported scripts are bash")

DANGEROUS = ("=", "+", "-", "@", "\t", "\r")                 # what a spreadsheet reads as the start of a formula

CONFIG = {"workdir": "/w", "receptor": "/r.pdb", "library": "/l.smi", "grid_center": "1,2,3", "grid_size": "20,20,20"}


def assignment(script: str, name: str) -> str:
    line = next(l for l in script.splitlines() if l.startswith(f"{name}="))
    return shlex.split(line)[0].split("=", 1)[1]


def job_seed(folder: Path) -> int:
    """The seed the script gave the Meeko worker (`prep/job.json` is what the script wrote for it)."""
    return json.loads((folder / "work" / "prep" / "job.json").read_text())["seed"]


# ---- N001: the ligands are prepared with the seed the run prepared them with ------------------------------------------------------
def test_the_script_prepares_the_ligands_with_the_conformer_seed_of_the_run_not_the_engines(home, tools):
    run = run_doc([ADG], "rec.pdbqt", meta={"seeds": {"autodock-gpu": {"value": 7}}}, conformer_seed=1234)
    written(home / "run", run, tools)
    script = (home / "run" / "run.sh").read_text()
    assert assignment(script, "CONFORMER_SEED") == "1234" and assignment(script, "SEED") == "7"
    assert job_seed(home / "run") == 1234                                           # what `prepare_inputs(seed=...)` got in the run
    assert tools.calls("autodock_gpu")[0]["argv"] == runner_adg_argv({"nrun": 10}, 7)    # AutoDock-GPU still gets its own seed


def test_a_conformer_seed_of_zero_is_the_seed(home, tools):
    written(home / "zero", run_doc([ADG], "rec.pdbqt", conformer_seed=0), tools)
    assert assignment((home / "zero" / "run.sh").read_text(), "CONFORMER_SEED") == "0" and job_seed(home / "zero") == 0


def test_a_run_that_recorded_no_conformer_seed_gets_the_runners_default_not_the_engines(home, tools):
    written(home / "none", run_doc([ADG], "rec.pdbqt"), tools)                       # no `conformer_seed` in the config: the runner used 42
    assert assignment((home / "none" / "run.sh").read_text(), "SEED") == "7" and job_seed(home / "none") == 42


def test_the_seed_of_the_molecule_shape_is_the_fallback_the_runner_has(home, tools):
    run = {**run_doc([ADG], "rec.pdbqt"), "record": {"plan": {"molecules": {"shape_seed": 99}}}}
    written(home / "shape", run, tools)
    assert job_seed(home / "shape") == 99


def test_a_gnina_only_script_has_no_engine_seed_to_confuse_with_the_conformer_seed(home, tools):
    written(home / "gnina", run_doc([GNINA], "rec.pdbqt", conformer_seed=5), tools)
    script = (home / "gnina" / "run.sh").read_text()
    assert assignment(script, "CONFORMER_SEED") == "5" and not any(l.startswith("SEED=") for l in script.splitlines())
    assert job_seed(home / "gnina") == 5


def test_the_script_of_a_stored_plan_carries_the_plans_conformer_seed(home):
    plan = {"plan_hash": "a" * 64, "name": "from plan", "engines": [{"id": "autodock-gpu", "use": True, "params": {"nrun": 3}, "seeds": [7]}],
            "box": {"center": [1.0, 2.0, 3.0], "size": [20.0, 20.0, 20.0], "spacing": 0.5}, "target": {"ph": 7.4}, "molecules": {"shape_seed": 99}}
    folder = data_dir() / "plans" / "bbbbbbbbbbbb"
    folder.mkdir(parents=True)
    (folder / "plan.json").write_text(json.dumps({"plan_id": "bbbbbbbbbbbb", **plan}))
    (folder / "private.json").write_text(json.dumps({"receptor_path": str(home / "rec.pdb"), "seed": 555, "reads_file": {}}))
    client = make_client(app)
    text = client.post("/api/export/script", json={"plan_id": "bbbbbbbbbbbb"}).text
    assert assignment(text, "CONFORMER_SEED") == "555" and assignment(text, "SEED") == "7"       # the plan's own seed first, then the shape's
    (folder / "private.json").write_text(json.dumps({"receptor_path": str(home / "rec.pdb"), "reads_file": {}}))
    assert assignment(client.post("/api/export/script", json={"plan_id": "bbbbbbbbbbbb"}).text, "CONFORMER_SEED") == "99"


def test_the_config_door_keeps_a_seed_given_the_old_way_for_the_preparation():
    assert assignment(generate_bash_script({**CONFIG, "seed": 31}), "CONFORMER_SEED") == "31"
    both = generate_bash_script({**CONFIG, "seed": 31, "conformer_seed": 8})
    assert assignment(both, "CONFORMER_SEED") == "8" and assignment(both, "SEED") == "31"


def test_the_record_names_the_conformer_seed(home):
    from ligandry import record as R

    plan = {"plan_id": "abc123abc123", "plan_hash": "f" * 64, "engines": [], "molecules": {"shape_seed": 99}}
    assert R.seal(plan, "r1", {"conformer_seed": 17}, run_folder=home / "r1")["conformer_seed"] == 17
    assert R.seal(plan, "r2", {}, run_folder=home / "r2")["conformer_seed"] == 99               # the runner's own rule, in one place
    assert R.seal(None, "r3", {}, run_folder=home / "r3")["conformer_seed"] == 42


# ---- N033: a spreadsheet must not run a name from a user's file, in any export ---------------------------------------------------------
def test_one_helper_guards_every_text_cell():
    from ligandry import results
    from ligandry.csvtext import csv_text_cell

    assert results.csv_text_cell is csv_text_cell                                          # the helper results.csv already used is this one
    for lead in DANGEROUS:
        assert csv_text_cell(lead + "x") == "'" + lead + "x", repr(lead)
    assert [csv_text_cell(t) for t in ("plain", "L-1", "", "a=b", "'=x")] == ["plain", "L-1", "", "a=b", "'=x"]
    assert csv_text_cell(-8.0) == -8.0 and csv_text_cell(None) is None                      # only text is touched: a number stays a number


def read_rows(text):
    return list(csv.reader(io.StringIO(text)))


def test_the_problems_list_of_a_molecule_set_does_not_run_a_name_or_a_line(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    client = make_client(app)
    files = [("files", (f"{lead}f.smi", f"{lead}B(( n\nCCO ok\n".encode())) for lead in "=+-@"]       # the name of the file and the line that is wrong
    created = client.post("/api/libraries", files=files)
    assert created.status_code == 201, created.text
    rows = read_rows(client.get(f"/api/libraries/{created.json()['id']}/problems?format=csv").text)
    assert rows[0] == ["file", "line", "text", "code", "reason"] and len(rows) == 5
    for (file, line, text, code, reason), lead in zip(rows[1:], "=+-@"):
        assert (file, line, text) == (f"'{lead}f.smi", "1", f"'{lead}B((")                  # quoted, the number untouched
        assert code == "INVALID" and reason == "the brackets do not match"
    plain = client.post("/api/libraries", files=[("files", ("a-b.smi", b"B(( n\nCCO ok\n"))]).json()["id"]
    assert read_rows(client.get(f"/api/libraries/{plain}/problems?format=csv").text)[1][:3] == ["a-b.smi", "1", "B(("]     # a name that does not start with one is as it was


def test_the_populations_of_a_protonation_analysis_do_not_run_what_the_person_typed(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    from ligandry.paths import get_data

    key = "0123456789abcdef01234567"
    folder = get_data() / "protonation" / key
    folder.mkdir(parents=True)
    states = [{"id": f"{lead}s{i}", "smiles": f"{lead}CC(=O)O", "charge": -1 if i % 2 else 0, "supplied": i == 0, "changes": [], "populations": [0.25, 0.75]}
              for i, lead in enumerate(DANGEROUS)]
    doc = {"id": key, "name": "x", "ph": 7.0, "range": {"lower": 0, "upper": 14, "step": 0.5}, "parent_smiles": "CC(=O)O", "points": [7.0, 7.5],
           "states": states, "coverage": [1.0, 1.0], "rejected": 0, "state_cap": 32, "reference": None, "site_pkas": [], "macro": [], "source": None,
           "method": {"population_basis": {"id": "custom", "source": '=HYPERLINK("http://evil","x")', "conditions": "+1+1 at 25 C"}}}
    (folder / "result.json").write_text(json.dumps(doc))
    client = make_client(app)
    by_state = list(csv.DictReader(io.StringIO(client.get(f"/api/protonation/analyses/{key}/populations.csv").text)))
    assert len(by_state) == 2 * len(DANGEROUS)
    for row, lead in zip(by_state[::2], DANGEROUS):
        assert row["state"] == "'" + lead + f"s{DANGEROUS.index(lead)}" and row["smiles"] == "'" + lead + "CC(=O)O"
        assert row["measurement_source"] == "'=HYPERLINK(\"http://evil\",\"x\")" and row["measurement_conditions"] == "'+1+1 at 25 C"
        assert row["supplied"] in ("True", "False") and row["pH"] in ("7.0", "7.5") and row["predicted_fraction"] in ("0.25", "0.75")   # the rest is as it was
    by_charge = list(csv.DictReader(io.StringIO(client.get(f"/api/protonation/analyses/{key}/populations.csv?group=charge").text)))
    assert by_charge and all(r["measurement_source"].startswith("'=HYPERLINK") and r["measurement_conditions"].startswith("'+1+1") for r in by_charge)
    assert all(r["formal_charge"] in ("0", "-1") for r in by_charge)


FAKE_AUTODOCK_GPU = r'''#!@PYTHON@
import gzip, json, os, pathlib, shutil, sys

with open(os.environ["FAKE_LOG"], "a") as fh:
    fh.write(json.dumps({"tool": "autodock_gpu", "argv": sys.argv[1:], "cwd": os.getcwd()}) + "\n")
names = pathlib.Path("filelist.txt").read_text().splitlines()[2::2]          # the maps file, then a molecule file and its name, over and over
sample = gzip.open("@SAMPLE@", "rt").read().splitlines()
for name in names:                                                           # the sample DLG of a real run, named as the molecule is
    lines = ["Ligand name:                               ligands/" + name if l.startswith("Ligand name:") else l for l in sample]
    pathlib.Path(name + ".dlg").write_text("\n".join(lines) + "\n")
'''


def test_the_results_file_of_the_script_does_not_run_a_molecule_name(home, tools):
    """The script's own results.csv: the stand-in AutoDock-GPU writes a real DLG per molecule, the script's parser reads them."""
    sample = Path(__file__).parent / "data" / "dlg" / "benznidazole_v16.dlg.gz"
    import sys
    Tools._install(tools.bin / "autodock_gpu", FAKE_AUTODOCK_GPU.replace("@PYTHON@", sys.executable).replace("@SAMPLE@", str(sample)))
    folder = home / "csv"
    paths = stage_inputs(folder, library="CCO -2+3\nc1ccccc1 plain\nCCN a-b\n")
    script = folder / "run.sh"
    script.write_text(generate_run_script(run_doc([ADG], "rec.pdbqt"), library=paths["library"], workdir=paths["workdir"], receptor=paths["receptor"]))
    proc = run_script(script, folder, tools)
    assert proc.returncode == 0, proc.stdout[-1500:] + proc.stderr[-1500:]
    rows = read_rows((folder / "work" / "results.csv").read_text())
    assert rows[0][0] == "ligand" and sorted(r[0] for r in rows[1:]) == ["'-2_3", "a-b", "plain"]          # the leading `-` is quoted; the others are not
    assert all(float(r[1]) < 0 for r in rows[1:])                                                           # the energy is still a number
    assert "-2_3" in proc.stdout and "'-2_3" not in proc.stdout                                              # what the person reads on the screen is the name


# ---- N002: the thesis script reads the receptor the zip carries ---------------------------------------------------------------------------
def thesis_zip(home, receptor_name):
    rid = make_screen(home, [ADG], receptor_name=receptor_name, ligands=PEPTIDES)
    return unpack(build_zip(rid, home, {"format": "bash", "flavor": "thesis"}), home / "unzipped")


def pythonsh_calls(tools):
    return [(Path(c["argv"][0]).name, c["argv"]) for c in tools.calls("pythonsh")]


def test_the_thesis_script_uses_the_prepared_receptor_the_zip_carries(home, tools):
    """A screen of Ligandry docks against its prepared receptor, a PDBQT, and that is the file the zip carries: MGLTools prepares a PDB, so the
    script takes the PDBQT as it is (its own receptor stage was run on the file it was given, and named its output after a `.pdb`)."""
    folder = thesis_zip(home, "3shi_h.pdbqt")
    assert (folder / "inputs" / "3shi_h.pdbqt").is_file() and (folder / "inputs" / "library.fasta").is_file()
    assert assignment((folder / "run.sh").read_text(), "RECEPTOR") == "inputs/3shi_h.pdbqt"
    proc = run_script(folder / "run.sh", folder, tools)
    assert proc.returncode == 0, proc.stdout[-1500:] + proc.stderr[-1500:]
    names = [name for name, _ in pythonsh_calls(tools)]
    assert "prepare_receptor4.py" not in names and names.count("prepare_gpf4.py") == 1 and names.count("prepare_ligand4.py") == 2
    (gpf,) = [argv for name, argv in pythonsh_calls(tools) if name == "prepare_gpf4.py"]
    given = gpf[gpf.index("-r") + 1]
    assert given == "3shi_h.pdbqt" and (folder / "ligandry_run" / "receptor" / given).is_file()                # the file the grid step is given is there
    listed = (folder / "ligandry_run" / "ligands" / "vslist.txt").read_text().split()
    assert listed[0] == "3shi_h.maps.fld" and "3shi_h.pdbqt" not in listed[1:] and len(listed) == 3          # the receptor is not docked as a molecule


def test_the_thesis_script_still_prepares_a_pdb_receptor_with_mgltools(home, tools):
    folder = thesis_zip(home, "3shi.pdb")
    proc = run_script(folder / "run.sh", folder, tools)
    assert proc.returncode == 0, proc.stdout[-1500:] + proc.stderr[-1500:]
    calls = pythonsh_calls(tools)
    (prepare,) = [argv for name, argv in calls if name == "prepare_receptor4.py"]
    assert prepare[prepare.index("-r") + 1].endswith("inputs/3shi.pdb")
    (gpf,) = [argv for name, argv in calls if name == "prepare_gpf4.py"]
    assert gpf[gpf.index("-r") + 1] == "3shi.pdbqt"


def test_every_file_the_scripts_of_a_zip_read_is_in_the_zip(home, tools):
    """The inputs a script names are the zip's own, for both flavours and both receptor kinds (a receptor that is gone is said in a file, not left out)."""
    import zipfile

    for flavor, receptor in (("thesis", "3shi_h.pdbqt"), ("thesis", "3shi.pdb"), ("ligandry", "3shi_h.pdbqt"), ("ligandry", "3shi.pdb")):
        rid = make_screen(home, [ADG], receptor_name=receptor, ligands=PEPTIDES)
        out = build_zip(rid, home, {"format": "bash", "flavor": flavor})
        with zipfile.ZipFile(out) as zf:
            names = set(zf.namelist())
            script = zf.read(next(n for n in names if n.endswith("/run.sh"))).decode()
            top = next(iter(names)).split("/")[0]
        for variable in ("RECEPTOR", "LIBRARY") if flavor == "ligandry" else ("RECEPTOR", "FASTA_PEPTIDES"):
            assert f"{top}/{assignment(script, variable)}" in names, (flavor, receptor, variable)


# ---- N003: the config door does not paste what it is given into a script ------------------------------------------------------------------
HOSTILE_LINES = ["echo a\nrm -rf ~", "echo a\rrm -rf ~", "echo 'x'", 'echo "x"', "echo `id`", "echo $HOME", "echo $(id)", "echo a; rm -rf ~", "echo a && id",
                 "echo a | sh", "echo a > /etc/passwd", "cat < /etc/passwd", "echo a\\", "echo a # b", "ls *", "ls ?", "echo {a,b}", "echo [a]", "echo !!", "echo ~",
                 "echo a\tb", "echo \x00", "x" * 201, "", "   ", "écho"]


@pytest.mark.parametrize("line", HOSTILE_LINES, ids=[repr(l)[:30] for l in HOSTILE_LINES])
def test_a_stage_that_is_not_one_plain_command_is_refused_with_a_422(line):
    client = make_client(app)
    refused = client.post("/api/export/script", json={"config": {**CONFIG, "extra_stages": [line]}})
    assert refused.status_code == 422, repr(line)
    assert refused.json()["code"] == "E_VALIDATION" and "extra_stages" in refused.json()["title"]
    assert line.strip() == "" or line.strip()[:20] not in refused.text            # what was refused is not sent back
    with pytest.raises(ValueError, match="extra_stages"):
        generate_bash_script({**CONFIG, "extra_stages": [line]})                  # the generator refuses it too (both flavours)
    with pytest.raises(ValueError, match="extra_stages"):
        generate_bash_script({**CONFIG, "extra_stages": [line]}, "thesis")


def test_extra_stages_is_a_short_list_and_not_a_piece_of_script():
    client = make_client(app)
    for bad in ("echo done", {"a": "echo done"}, 7, ["echo ok"] * 21, ["echo ok", 7], [["echo ok"]]):
        refused = client.post("/api/export/script", json={"config": {**CONFIG, "extra_stages": bad}})
        assert refused.status_code == 422 and refused.json()["code"] == "E_VALIDATION", repr(bad)


def test_plain_stages_are_added_to_the_script_one_line_each(tmp_path):
    client = make_client(app)
    stages = ["echo extra stage one", "ls -l ./docking/gnina", "python3 postprocess.py --top=10 --out results/top.csv", "echo 100%"]
    ok = client.post("/api/export/script", json={"config": {**CONFIG, "extra_stages": stages}})
    assert ok.status_code == 200, ok.text
    script = ok.text
    lines = script.splitlines()
    assert all(stage in lines for stage in stages) and lines.index(stages[0]) < lines.index(stages[3])
    assert lines.index(stages[0]) > next(i for i, l in enumerate(lines) if l.startswith("echo \"[5/5] Results\""))            # after the stages the script has of its own
    (tmp_path / "script.sh").write_text(script)
    assert subprocess.run(["bash", "-n", str(tmp_path / "script.sh")], capture_output=True).returncode == 0
    assert generate_bash_script({**CONFIG, "extra_stages": []}) == generate_bash_script(CONFIG) == generate_bash_script({**CONFIG, "extra_stages": None})


def test_a_screens_own_stages_still_reach_its_script(home, tools):
    """The code the server generates for a screen (GNINA's stage) does not come through `extra_stages`: it is not the caller's to give."""
    run = run_doc([ADG, GNINA], "rec.pdbqt")
    script = generate_run_script(run, library="/x/l.smi", workdir="/x/w", receptor="/x/rec.pdbqt")
    assert "[6] GNINA" in script and '"$GNINA"' in script
    asked_for = generate_bash_script({**CONFIG, "stage_code": "echo smuggled"})                 # a key of the generator's own is not read from a config
    assert "smuggled" not in asked_for


# ---- N006: the zip's references include the tools that prepared the protein ----------------------------------------------------------
def bibliography(home, preparation):
    """The `citations.bib` of an export of a screen whose Record says `preparation` of its protein (None: a receptor the Record knows nothing of)."""
    from ligandry.api.runstate import store

    rid = make_screen(home, [ADG])
    receptor = {"filename": "3shi_h.pdbqt", "sha256": "a" * 64}
    store().set_record(rid, {"schema": 1, "run_id": rid, "plan_hash": "a" * 64, "citations": [],
                             "inputs": {"receptor": {**receptor, **({"preparation": preparation} if preparation is not None else {})}}})
    folder = unpack(build_zip(rid, home, None, citations_bibtex=True), home / f"unzipped-{rid}")
    return (folder / "citations.bib").read_text()


def keys_of(bib):
    import re

    return re.findall(r"^@\w+\{([^,]+),", bib, flags=re.M)


def test_the_references_name_pdb2pqr_and_propka_when_the_record_says_they_added_the_hydrogens(home):
    bib = bibliography(home, {"hydrogens_added": True, "ph": 7.4, "tool_versions": {"pdb2pqr": "3.6.1", "propka": "3.5.0"}, "metal_warnings": []})
    keys = keys_of(bib)
    assert keys == ["santosmartins2021autodockgpu", "morris2009autodock4", "jurrus2018pdb2pqr", "olsson2011propka3", "meeko", "rdkit"]
    assert all(entry.count("{") == entry.count("}") for entry in bib.split("\n\n"))                  # every entry is whole
    assert "10.1021/ct100578z" in bib                                                                # the PROPKA3 paper the Record itself cites


def test_the_references_do_not_name_what_the_record_does_not_say_was_used(home):
    for preparation in (None, {"hydrogens_added": False, "ph": None, "tool_versions": {}, "metal_warnings": []}):
        keys = keys_of(bibliography(home, preparation))
        assert keys == ["santosmartins2021autodockgpu", "morris2009autodock4", "meeko", "rdkit"], preparation


def test_the_zip_and_the_record_agree_on_what_prepared_the_protein(home):
    """The Record's own list (`record.citations`) and the zip's bibliography are two tables; a tool one names, the other does not leave out."""
    from ligandry import exports, record as R

    plan = {"plan_id": "abc123abc123", "plan_hash": "f" * 64, "engines": [{"id": "autodock-gpu"}], "reproducibility": {"versions": {"meeko": "0.8.0"}}}
    preparation = {"hydrogens_added": True, "ph": 7.4, "tool_versions": {"pdb2pqr": "3.6.1"}, "metal_warnings": []}
    in_the_record = {c["engine"] for c in R._citations(plan, preparation=preparation)}
    assert {"PDB2PQR", "PROPKA"} <= in_the_record
    in_the_zip = exports._citations(["autodock-gpu"], None, exports.preparation_tools({"record": {"inputs": {"receptor": {"preparation": preparation}}}}))
    assert {"jurrus2018pdb2pqr", "olsson2011propka3"} <= set(keys_of(in_the_zip))
