"""The repository's own checks (wave 2, cluster TOOLING): tests that cannot fail, the switch for the tests that need the owner's
installation, the skip budget, and the shape of the CI workflows.

Everything here reads files or runs a script; nothing needs a server, an engine or the network. The one test that starts another pytest
does it with an empty HOME and no LIGANDRY_* variable, so it cannot reach the owner's installation whatever it finds.
"""

import ast
import importlib.util
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

import real_env

ROOT = Path(__file__).resolve().parents[1]
TESTS = ROOT / "tests"


# ---- F306: an assertion that ends in `or True` can never fail ---------------------------------------------------------------------
def always_true(node: ast.expr) -> bool:
    """Whether an assertion's condition holds whatever the code does: a constant that is true, a non-empty tuple (the
    `assert (cond, "message")` slip), an `or` with such an operand, or an `and` whose operands all are."""
    if isinstance(node, ast.Constant):
        return bool(node.value)
    if isinstance(node, ast.Tuple):
        return bool(node.elts)
    if isinstance(node, ast.BoolOp):
        parts = [always_true(value) for value in node.values]
        return any(parts) if isinstance(node.op, ast.Or) else all(parts)
    return False


def tautologies(source: str, name: str = "<test>") -> list:
    return [node.lineno for node in ast.walk(ast.parse(source, filename=name)) if isinstance(node, ast.Assert) and always_true(node.test)]


def test_the_detector_finds_what_it_is_there_for_and_nothing_else():
    assert tautologies("assert a and b or True") == [1]
    assert tautologies("assert any(x for x in y) or True\nassert 1") == [1, 2]
    assert tautologies("assert (a, 'message')") == [1]
    assert tautologies("assert True") == [1]
    assert tautologies("assert a or b") == []
    assert tautologies("assert a and True") == []                   # redundant, but it can fail
    assert tautologies("assert (a or True) and b") == []            # the `and` can still fail
    assert tautologies("assert a, 'it must hold'") == []
    assert tautologies("callback = lambda url: opened.append(url) or True") == []      # not an assertion


def test_no_test_in_the_suite_asserts_something_that_cannot_fail():
    """`assert A and B or True` was written three times; one of them hid that a resume skipping its finished steps was never exercised (F306)."""
    found = []
    for path in sorted(TESTS.rglob("*.py")):
        if "__pycache__" in path.parts:
            continue
        found += [f"{path.relative_to(ROOT)}:{line}" for line in tautologies(path.read_text(encoding="utf-8"), str(path))]
    assert found == [], "assertions that can never fail: " + ", ".join(found)


# ---- F307: the tests that need the owner's installation run only when asked to ------------------------------------------------------
def test_the_switch_is_on_for_exactly_one(monkeypatch):
    monkeypatch.delenv("LIGANDRY_TEST_REAL", raising=False)
    assert not real_env.enabled()
    for off in ("", "0", "true", "yes", "2"):
        monkeypatch.setenv("LIGANDRY_TEST_REAL", off)
        assert not real_env.enabled(), off
    monkeypatch.setenv("LIGANDRY_TEST_REAL", "1")
    assert real_env.enabled()


def test_require_skips_with_the_reason_unless_the_switch_is_on(monkeypatch):
    monkeypatch.delenv("LIGANDRY_TEST_REAL", raising=False)
    with pytest.raises(pytest.skip.Exception) as skipped:
        real_env.require()
    assert "LIGANDRY_TEST_REAL=1" in str(skipped.value) and "~/.ligandry" in str(skipped.value)
    monkeypatch.setenv("LIGANDRY_TEST_REAL", "1")
    real_env.require()                                                              # on: it returns


OWNER = re.compile(r"""Path\.home\(\)\s*/\s*["']\.ligandry["']""")
SWITCHED = re.compile(r"^(import real_env|from real_env import)", re.M)
EXEMPT = {
    "tests/test_packaging.py": "looks for a wheel builder; the owner's uv is one candidate among several, and nothing installed is run",
    "tests/test_fx_isolation.py": "asserts that no test touches the owner's folders",
    "tests/test_fx_w2_tooling.py": "this file",
}


def test_every_test_module_that_names_the_owners_installation_goes_through_the_switch():
    """A module that reads `~/.ligandry` without importing tests/real_env.py would run on the owner's computer in a plain `pytest`, on the
    GPU if it docks. (The behaviour is checked below on the tests that exist; this catches the next module.)"""
    unguarded = []
    for path in sorted(TESTS.glob("*.py")):
        relative = path.relative_to(ROOT).as_posix()
        text = path.read_text(encoding="utf-8")
        if relative not in EXEMPT and path.name != "real_env.py" and OWNER.search(text) and not SWITCHED.search(text):
            unguarded.append(relative)
    assert unguarded == [], f"these read the owner's installation but do not import real_env: {unguarded}"


# One test of each kind that needs the installation: the real engines, the RDKit and Meeko worker, PDB2PQR and AutoGrid4 through the API and directly.
REAL_TESTS = [
    "tests/test_e2e_real.py",
    "tests/test_flex_audit.py::test_golden_counts_come_from_the_written_file",
    "tests/test_flex_audit.py::test_real_probe_finds_the_torsion_and_atom_ceilings_and_stores_them",
    "tests/test_selftest.py::test_real_selftests_dock_the_test_molecule_and_probe_the_limits",
    "tests/test_depict.py::test_ping_names_the_rdkit_version",
    "tests/test_prep_grid.py::test_real_autogrid_writes_complete_maps",
    "tests/test_prep_receptor.py::test_real_chain_protonates_and_assigns_autodock_types",
    "tests/test_prep_receptor.py::test_real_chain_keep_waters_with_zinc_and_hoh",
    "tests/test_receptors.py::test_real_preparation_of_the_thesis_protein",
    "tests/test_receptors.py::test_worker_env_and_in_process_analysis_agree",
    "tests/test_receptors.py::test_redock_multichain_cif_and_cif_gz_with_real_worker",
    "tests/test_receptors.py::test_the_prepared_structure_converts_to_mmcif_with_the_real_worker",
    "tests/test_plan.py::test_a_real_audit_streams_only_events_the_stream_documents",
    "tests/test_poses.py::test_the_measured_check_holds_every_pose_of_a_real_autodock_gpu_run_to_its_audit",
    "tests/test_poses.py::test_real_vina_gpu_output_goes_through_the_whole_pose_route_and_its_frozen_bonds_are_verified",
    "tests/test_fx_b2_identity.py::test_real_pdb2pqr_and_meeko_prepare_a_negatively_numbered_chain_and_apply_the_histidine_override",
    "tests/test_fx_b2_uploads.py::test_the_worker_reader_refuses_a_nan_coordinate_too",
    "tests/test_fx_b3_depict.py::test_the_two_alanines_are_drawn_differently",
    "tests/test_fx_b3_salts.py::test_the_worker_writes_the_largest_fragment_of_a_structure_file",
]


def test_with_the_switch_off_the_tests_that_need_the_owners_installation_skip_for_that_reason(tmp_path):
    """Another pytest runs these with the switch off, an empty HOME and no LIGANDRY_* variable, so it can reach neither the owner's installation
    nor a GPU whatever it finds: that is why the three tests that dock (test_e2e_real.py and the two real ones of test_flex_audit.py and
    test_selftest.py) can be in the list. Each one must be skipped with the switch's own reason: a test that skipped because "it is not
    installed" would have looked for the installation first, and on the owner's computer it would have found it."""
    home = tmp_path / "home"
    home.mkdir()
    junit = tmp_path / "junit.xml"
    env = {k: v for k, v in os.environ.items() if not k.startswith("LIGANDRY_")}
    env.update(HOME=str(home), PYTHONPATH=str(ROOT))
    done = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", f"--junitxml={junit}", *REAL_TESTS],
                          cwd=ROOT, env=env, capture_output=True, text=True, timeout=900)
    assert done.returncode == 0, done.stdout[-3000:] + done.stderr[-2000:]
    cases = list(ET.parse(junit).getroot().iter("testcase"))
    assert len(cases) >= len(REAL_TESTS)
    other = {}
    for case in cases:
        mark = case.find("skipped")
        if mark is None or mark.get("message") != real_env.REASON:
            other[f"{case.get('classname')}::{case.get('name')}"] = "ran" if mark is None else mark.get("message")
    assert other == {}, other


# ---- F307: a skip budget ----------------------------------------------------------------------------------------------------------
BUDGET_SCRIPT = ROOT / "scripts" / "check_skip_budget.py"


def budget_script():
    spec = importlib.util.spec_from_file_location("check_skip_budget", BUDGET_SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def junit_file(tmp_path, passed=0, skipped=(), kind="pytest.skip"):
    cases = [f'<testcase classname="tests.test_a" name="test_passes_{i}" time="0.01"/>' for i in range(passed)]
    cases += [f'<testcase classname="tests.test_b" name="test_skips_{i}" time="0"><skipped type="{kind}" message="{why}">x</skipped></testcase>'
              for i, why in enumerate(skipped)]
    path = tmp_path / "junit.xml"
    path.write_text(f'<?xml version="1.0"?><testsuites><testsuite name="pytest" tests="{len(cases)}">{"".join(cases)}</testsuite></testsuites>')
    return path


def test_the_skip_budget_passes_at_the_limit_and_fails_one_over(tmp_path, capsys):
    script = budget_script()
    junit = junit_file(tmp_path, passed=5, skipped=["needs the engine"] * 3)
    assert script.main([str(junit), "--budget", "3"]) == 0
    capsys.readouterr()
    assert script.main([str(junit), "--budget", "2"]) == 1
    seen = capsys.readouterr()
    assert "3 of 8 tests skipped" in seen.out and "needs the engine" in seen.out and "1 more skipped than the budget" in seen.err


def test_an_expected_failure_is_not_counted_as_a_skip(tmp_path):
    script = budget_script()
    total, skipped = script.skipped_tests(junit_file(tmp_path, passed=1, skipped=["known bug"], kind="pytest.xfail"))
    assert total == 2 and skipped == []


def test_the_skip_budget_refuses_a_file_that_proves_nothing(tmp_path, capsys):
    script = budget_script()
    assert script.main([str(tmp_path / "missing.xml")]) == 2                        # pytest was not run with --junitxml
    assert script.main([str(junit_file(tmp_path))]) == 2                            # a run that collected nothing is not a pass
    broken = tmp_path / "broken.xml"
    broken.write_text("<testsuites><testsuite")
    assert script.main([str(broken)]) == 2
    assert "not a junit file" in capsys.readouterr().err


def test_the_skip_budget_exits_with_its_verdict_as_a_script(tmp_path):
    junit = junit_file(tmp_path, passed=2, skipped=["a", "b"])
    ok = subprocess.run([sys.executable, str(BUDGET_SCRIPT), str(junit), "--budget", "2"], capture_output=True, text=True)
    over = subprocess.run([sys.executable, str(BUDGET_SCRIPT), str(junit), "--budget", "1"], capture_output=True, text=True)
    assert (ok.returncode, over.returncode) == (0, 1) and "FAIL" in over.stderr


# ---- the workflows (what a CI run would do cannot be run here; its shape can be kept) -------------------------------------------------
WORKFLOWS = ROOT / ".github" / "workflows"


def workflow(name):
    """A workflow file as data. PyYAML reads the key `on` as True (YAML 1.1), so the triggers are also under `triggers`."""
    import yaml
    document = yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))
    document["triggers"] = document.get("on", document.get(True))
    return document


def commands(job):
    """The shell text of every `run` step of a job, in order."""
    return "\n".join(step.get("run", "") for step in job.get("steps", []))


def test_the_python_workflow_runs_the_suite_on_every_declared_python_and_keeps_the_skips_visible():
    job = workflow("python.yml")["jobs"]["pytest"]
    versions = job["strategy"]["matrix"]["python"]
    declared = re.findall(r'"Programming Language :: Python :: (3\.\d+)"', (ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert versions == sorted(declared) and versions[0] == "3.10"                # every declared version, as strings ('3.10' is not 3.1)
    assert job["strategy"]["fail-fast"] is False                                 # one failing version does not hide the others
    assert "${{ matrix.python }}" in commands(job)
    shell = commands(job)
    assert "pytest -q -rs --junitxml=junit.xml" in shell                          # the skips are listed with their reasons
    assert shell.index("pytest") < shell.index("scripts/check_skip_budget.py junit.xml")    # and counted afterwards


# ---- F315: what runs when, and with which rights ------------------------------------------------------------------------------------
def test_the_python_workflow_runs_when_anything_pytest_reads_changes():
    """pytest reads apps/web (the message scan, the fake API's defaults and bond roles, the fix routes), packages/api-client (the contract) and
    setup.py (the wheel's provenance hook): a change to any of them used to skip the backend suite."""
    triggers = workflow("python.yml")["triggers"]
    for event in ("push", "pull_request"):
        paths = triggers[event]["paths"]
        for needed in ("ligandry/**", "tests/**", "scripts/**", "pyproject.toml", "setup.py", "apps/web/**", "packages/**", ".github/workflows/python.yml"):
            assert needed in paths, (event, needed)


@pytest.mark.parametrize("name", ["python.yml", "web.yml"])
def test_the_checking_workflows_get_the_read_only_token(name):
    """Nothing in them writes to the repository; without a `permissions` block they got whatever the repository's default is (release.yml
    is the one that publishes, and has its own)."""
    assert workflow(name)["permissions"] == {"contents": "read"}


def test_the_release_builds_the_tag_it_names_tests_it_and_publishes_from_a_job_that_alone_can_write():
    release = workflow("release.yml")
    assert release["permissions"] == {"contents": "read"}                         # the job that builds never holds a token that can write
    build, publish = release["jobs"]["build"], release["jobs"]["publish"]
    assert [name for name, job in release["jobs"].items() if (job.get("permissions") or {}).get("contents") == "write"] == ["publish"]
    assert publish["needs"] in ("build", ["build"])                                # nothing is published unless the build and its tests passed
    # The commit built is the tag's. A manual run with a tag used to build the branch it was started from and attach it to that tag's release.
    checkout = next(step for step in build["steps"] if str(step.get("uses", "")).startswith("actions/checkout"))
    assert checkout["with"]["ref"] == "${{ github.event.inputs.tag || github.ref }}"
    shell = commands(build)
    assert "git rev-parse HEAD" in shell and "git rev-list -n1" in shell          # and a step says so
    # The backend suite (with its skip budget) and `npm run check` run before anything is built, let alone published.
    assert "scripts/check_skip_budget.py" in shell
    assert shell.index("pytest") < shell.index("npm run check") < shell.index("uv build")
    published = [step for step in publish["steps"] if "action-gh-release" in str(step.get("uses", ""))]
    assert len(published) == 1 and not [step for step in build["steps"] if "action-gh-release" in str(step.get("uses", ""))]
    # One answer to "which tag": the build says it, the publish job and the release it fills in use that.
    assert published[0]["with"]["tag_name"] == "${{ needs.build.outputs.tag }}" and "needs.build.outputs.tag" in str(publish["if"])


def test_the_generated_files_check_sees_a_file_that_is_new_as_well_as_one_that_changed():
    """`git diff --exit-code -- <paths>` is blind to a generated file that is untracked and to any path the list forgot."""
    shell = commands(workflow("web.yml")["jobs"]["generated"])
    assert "git status --porcelain" in shell and "git diff --exit-code" not in shell
