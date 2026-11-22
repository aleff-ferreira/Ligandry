import os

import pytest

from ligandry.components import Catalog, Component
from ligandry.installer import STEP_TYPES, InstallError, Prefix, component_paths, install, uninstall
from ligandry.system import GPU, SystemInfo

HOST = SystemInfo(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12.0", cpu_count=4)
GROUPS = {"core", "runtime", "engine", "prep", "backend", "extra"}


def tool(*steps):
    return Catalog([Component(id="tool", name="Tool", group="extra", description="", install=list(steps))])


def py(code, *args):
    return {"type": "run", "cmd": ["{python}", "-c", code, *args]}


MAKE_AUX_ENV = py("import os,sys; os.makedirs(sys.argv[1])", "{env:aux}")


def test_failed_install_is_rolled_back_so_a_retry_starts_clean(tmp_path):
    flag = tmp_path / "ready"
    cat = tool(MAKE_AUX_ENV, py("import os,sys; sys.exit(0 if os.path.exists(sys.argv[1]) else 3)", str(flag)))
    prefix, logs = Prefix(tmp_path / "prefix"), []
    with pytest.raises(InstallError):
        install(cat, ["tool"], prefix, log=logs.append, system=HOST)
    assert not any(p.exists() for p in component_paths(prefix, cat.get("tool")))
    assert prefix.installed() == [] and any("rollback" in line for line in logs)
    flag.write_text("")
    install(cat, ["tool"], prefix, log=logs.append, system=HOST)   # would fail on a leftover aux env if not rolled back
    assert prefix.installed() == ["tool"] and prefix.env_dir("tool", "aux").is_dir()


def test_dry_run_leaves_nothing_behind(tmp_path):
    prefix = Prefix(tmp_path / "prefix")
    install(tool(MAKE_AUX_ENV), ["tool"], prefix, log=lambda _: None, dry_run=True, system=HOST)
    assert not (tmp_path / "prefix").exists()


def test_uninstall_removes_named_envs_too(tmp_path):
    cat, prefix = tool(MAKE_AUX_ENV), Prefix(tmp_path / "prefix")
    install(cat, ["tool"], prefix, log=lambda _: None, system=HOST)
    assert prefix.env_dir("tool", "aux").is_dir()
    uninstall(cat, "tool", prefix, log=lambda _: None)
    assert prefix.installed() == [] and not any(p.exists() for p in component_paths(prefix, cat.get("tool")))


def test_other_components_survive_a_rollback(tmp_path):
    prefix = Prefix(tmp_path / "prefix")
    good = Component(id="good", name="Good", group="extra", description="", install=[py("pass")])
    bad = Component(id="bad", name="Bad", group="extra", description="", requires=["good"],
                    install=[py("import sys; sys.exit(1)")])
    with pytest.raises(InstallError):
        install(Catalog([good, bad]), ["bad"], prefix, log=lambda _: None, system=HOST)
    assert prefix.installed() == ["good"] and prefix.component_dir("good").is_dir()


def test_every_manifest_is_well_formed():
    cat = Catalog.load()
    for comp in cat.components.values():
        assert comp.group in GROUPS, f"{comp.id}: unknown group {comp.group}"
        for dep in comp.requires:
            assert dep in cat.components, f"{comp.id} requires unknown component {dep}"
        for step in comp.install + comp.uninstall:
            assert step["type"] in STEP_TYPES, f"{comp.id}: unknown step type {step['type']}"
            for key in ("when", "unless"):
                assert all(isinstance(t, str) for t in step.get(key, [])), f"{comp.id}: bad {key} list"


def test_copy_step_and_host_tokens(tmp_path):
    (tmp_path / "built").mkdir()
    (tmp_path / "built" / "tool.bin").write_text("binary")
    host = SystemInfo(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12.0", cpu_count=6,
                      gpus=[GPU("RTX 5070", 8151, "592.02", "12.0")])
    cat = tool(py("import sys; open(sys.argv[1], 'w').write(sys.argv[2])", str(tmp_path / "tokens.txt"),
                  "{cuda_targets}|{cpus}"),
               {"type": "copy", "src": "tool.bin", "cwd": str(tmp_path / "built"), "dest": "{component_dir}/tool",
                "executable": True})
    prefix = Prefix(tmp_path / "prefix")
    install(cat, ["tool"], prefix, log=lambda _: None, system=host)
    assert (tmp_path / "tokens.txt").read_text() == "120|6"                  # build targets and CPU count reach the steps
    exe = prefix.component_dir("tool") / "tool"
    assert exe.read_text() == "binary" and os.access(exe, os.X_OK)


def test_a_progress_parser_may_name_the_phase_it_saw_without_crashing_the_output_pump(tmp_path):
    """uv and git lines are parsed into {"phase": ..., ...}; passing that on next to the step's own phase raised TypeError in the output pump thread,
    which silently ended the install's live progress (found installing the pose-validity component into a scratch prefix)."""
    from ligandry.installer.steps import StepContext, _parse_uv
    seen = []
    ctx = StepContext(prefix=Prefix(tmp_path / "prefix"), comp=Component(id="tool", name="Tool", group="extra", description=""), system=HOST,
                      log=lambda _line: None, on_progress=seen.append)
    ctx.run(["{python}".replace("{python}", os.sys.executable), "-c", "print('Downloading rdkit (29.6MiB)'); print('Resolved 4 packages in 3ms')"],
            phase="running", parse=_parse_uv)
    phases = [(e["phase"], e.get("item") or e.get("items_done")) for e in seen]
    assert ("downloading", "rdkit") in phases and ("resolving", 4) in phases, phases


def test_the_opencl_row_says_the_vina_gpu_component_brings_its_own_runtime_on_an_nvidia_host_with_none(tmp_path):
    """HF02 is WSL2 with an NVIDIA card and no OpenCL (the NVIDIA driver there has CUDA only): Vina-GPU's component installs PoCL, which runs on the card through
    CUDA, and the row says so instead of claiming OpenCL is not needed. A host with an OpenCL platform of its own reads as before."""
    from ligandry._testing.simulate import simulated_probes, simulated_system
    from ligandry.components import Catalog
    from ligandry.installer.preflight import Context, check_p15
    from ligandry.installer.state import Prefix

    def row(host: str, ids):
        system = simulated_system(host, tmp_path / host)
        return check_p15(Context(system, simulated_probes(host, system), Prefix(tmp_path / host), Catalog.load(), for_ids=ids))

    own = row("HF02", ["vina-gpu"])
    assert own["status"] == "ok" and own["title"] == "OpenCL: Ligandry adds its own" and "PoCL" in own["detail"]
    assert row("HF02", ["gnina"])["title"] == "OpenCL not needed"                                    # a part that does not need OpenCL is not told it does
    assert row("HF14", ["vina-gpu"])["title"].startswith("OpenCL: ") and "adds its own" not in row("HF14", ["vina-gpu"])["title"]
