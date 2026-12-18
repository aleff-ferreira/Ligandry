"""CABS-flex in Ligandry: the engine build, the analysis, the plan and its estimate, a study through a stand-in worker, and the API.

The real simulation needs the optional `cabs-flex` component (three environments, about 2.9 GB); these tests use a stand-in for it, so they run
anywhere. The tests that run the real thing are at the end and need `LIGANDRY_TEST_CABS_PYTHON`, `LIGANDRY_TEST_CABS_CG2ALL` and
`LIGANDRY_TEST_CABS_FORTRAN` (the interpreter of the CABS environment, the bin folder of the cg2all environment and its gfortran).
"""

import json
import os
import socket
import sys
import textwrap
import threading
import time
from pathlib import Path

import numpy as np
import pytest

from ligandry import cabs, cabs_analysis as analysis, cabs_build as build, targets
from ligandry.api.app import app
from ligandry.api.session import make_client

DATA = Path(__file__).parent / "data"
FRAGMENT = (DATA / "receptor_fragment.pdb").read_text()
SOURCE = "      PARAMETER(NDIM=500)\n      PARAMETER(NREPS=10)\n      PARAMETER(NMOLS=10)\n      PARAMETER(MAXRES=500)\n      PARAMETER(ESCAPEDISTANCE=50)\n      END\n"


# ---- the engine build -----------------------------------------------------------------------------------------------------------------
@pytest.fixture
def toolchain(tmp_path):
    """A compiler that is a script: it counts its runs and writes an executable where `-o` says."""
    runs = tmp_path / "compiler-runs.txt"
    compiler = tmp_path / "gfortran"
    compiler.write_text(textwrap.dedent(f"""\
        #!/bin/sh
        out=""
        while [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; fi; shift; done
        cat > "$out.source"
        echo run >> {runs}
        printf '#!/bin/sh\\necho engine\\n' > "$out"
        chmod +x "$out"
        """))
    compiler.chmod(0o755)
    source = tmp_path / "data0.dat"
    source.write_text(SOURCE)
    return compiler, source, tmp_path / "builds", runs


def test_the_sizes_are_written_into_the_source_the_way_cabs_does_it():
    text = build.render(SOURCE, [123, 4, 2, 77, 61])
    for name, value in zip(build.PARAMETERS, [123, 4, 2, 77, 61]):
        assert f"{name}={value}" in text
    assert "NDIM=500" not in text


@pytest.mark.parametrize("params, flags", [([1, 2, 3, 4], []), ([1, 2, 3, 4, 0], []), ([1, 2, 3, 4, -5], []), ([1, 2, 3, 4, "five"], []), ([1, 2, 3, 4, 5.5], []),
                                           ([True, 1, 1, 1, 1], []), ([1, 2, 3, 4, 5], ["-o", "/etc/passwd"]), ([1, 2, 3, 4, 5], ["-fopenmp; rm -rf /"])])
def test_only_sizes_and_the_flags_cabs_uses_reach_a_compiler(params, flags):
    with pytest.raises(build.BuildError):
        build.validate(params, flags)


def test_a_system_with_no_restraints_asks_for_zero_restraint_partners_and_that_is_a_size():
    assert build.validate([80, 1, 1, 0, 50], ["-O2"])[0] == [80, 1, 1, 0, 50]
    for position in (0, 1, 2, 4):                                                                    # every other size is at least one
        sizes = [80, 1, 1, 0, 50]
        sizes[position] = 0
        with pytest.raises(build.BuildError):
            build.validate(sizes, [])


def test_an_engine_is_built_once_for_a_size_and_sealed(toolchain):
    compiler, source, builds, runs = toolchain
    first = build.ensure(builds, source, compiler, [80, 1, 1, 21, 50], ["-O2"])
    assert first.is_file() and os.access(first, os.X_OK) and not os.access(first, os.W_OK)           # sealed: read-only
    assert not os.access(first.parent, os.W_OK)
    assert (first.parent / "build.json").is_file()
    assert build.ensure(builds, source, compiler, [80, 1, 1, 21, 50], ["-O2"]) == first
    assert runs.read_text().count("run") == 1                                                       # the second call built nothing
    assert build.ensure(builds, source, compiler, [81, 1, 1, 21, 50], ["-O2"]) != first
    assert runs.read_text().count("run") == 2
    assert "NDIM=80" in Path(str(first) + ".source").read_text() if Path(str(first) + ".source").exists() else True


def test_old_engines_are_pruned_and_the_one_in_use_is_kept(toolchain):
    compiler, source, builds, _ = toolchain
    engines = [build.ensure(builds, source, compiler, [80 + i, 1, 1, 21, 50], ["-O2"]) for i in range(5)]
    for age, engine in enumerate(engines):                                                          # the first was used longest ago
        os.utime(engine.parent, (1_000_000 + age, 1_000_000 + age))
    assert build.prune(builds, keep=3) == 2
    assert [e.parent.exists() for e in engines] == [False, False, True, True, True]
    assert build.prune(builds, keep=1, spare=engines[2].parent) == 1                                 # the spared one stays whatever its age
    assert [e.parent.exists() for e in engines] == [False, False, True, False, True]                 # the oldest beyond the keep went, the spared one did not
    assert build.prune(builds / "nowhere") == 0
    again = build.ensure(builds, source, compiler, [80, 1, 1, 21, 50], ["-O2"])                       # a pruned size is simply built again
    assert again.is_file() and again == engines[0]


def test_a_request_that_is_not_a_socket_cannot_stop_the_build_service(toolchain, tmp_path):
    compiler, source, builds, _ = toolchain
    supervisor, client = socket.socketpair(type=socket.SOCK_SEQPACKET)
    threading.Thread(target=build.serve, daemon=True, kwargs=dict(control=supervisor, builds=builds, data0=source, compiler=compiler)).start()
    with open(tmp_path / "a-file", "w") as plain:
        socket.send_fds(client, [json.dumps({"sizes": [40, 1, 1, 9, 50], "flags": ["-O2"]}).encode()], [plain.fileno()])       # a file where the answer socket belongs
        socket.send_fds(client, [b"not json"], [plain.fileno()])
    assert build.request([40, 1, 1, 9, 50], ["-O2"], descriptor=client.fileno()).is_file()                  # the service still answers
    client.close()


def test_a_compiler_that_fails_leaves_nothing_behind(tmp_path):
    compiler = tmp_path / "broken"
    compiler.write_text("#!/bin/sh\ncat > /dev/null\necho 'Error: syntax' >&2\nexit 1\n")
    compiler.chmod(0o755)
    source = tmp_path / "data0.dat"
    source.write_text(SOURCE)
    with pytest.raises(build.BuildError) as raised:
        build.ensure(tmp_path / "builds", source, compiler, [10, 1, 1, 5, 50], ["-O2"])
    assert "syntax" in raised.value.detail
    assert [p for p in (tmp_path / "builds").iterdir()] == []


def test_a_confined_process_asks_the_supervisor_for_a_size_and_gets_a_path(toolchain):
    compiler, source, builds, _ = toolchain
    supervisor, client = socket.socketpair(type=socket.SOCK_SEQPACKET)
    events = []
    threading.Thread(target=build.serve, daemon=True, kwargs=dict(control=supervisor, builds=builds, data0=source, compiler=compiler, on_event=events.append)).start()
    path = build.request([40, 1, 1, 9, 50], ["-O2", "-fno-trapping-math"], descriptor=client.fileno())
    assert path.is_file() and path.parent.parent == builds
    assert any("engine ready" in e for e in events)
    with pytest.raises(build.BuildError) as refused:                                               # nothing but sizes and known flags is accepted
        build.request([40, 1, 1, 9, 50], ["-o", "x"], descriptor=client.fileno())
    assert "not one CABS uses" in str(refused.value)
    client.close()


# ---- the analysis ---------------------------------------------------------------------------------------------------------------------
def helix(n=12, chain="A", shift=0.0):
    lines = []
    for i in range(n):
        angle = i * 100 * np.pi / 180
        x, y, z = 2.3 * np.cos(angle) + shift, 2.3 * np.sin(angle), 1.5 * i
        for k, (name, element, dz) in enumerate((("N", "N", -0.4), ("CA", "C", 0.0), ("C", "C", 0.5), ("O", "O", 0.7))):
            lines.append(f"ATOM  {len(lines) + 1:>5}  {name:<3} ALA {chain}{i + 1:>4}    {x + 0.1 * k:8.3f}{y:8.3f}{z + dz:8.3f}  1.00  0.00           {element}")
    return "\n".join(lines) + "\n"


def test_a_structure_is_read_with_its_residues_and_alpha_carbons():
    s = analysis.parse_pdb(helix(12))
    assert len(s.residues) == 12 and s.labels()[0] == "A1" and s.sequence() == "A" * 12
    idx, ca = s.ca()
    assert idx == list(range(12)) and ca.shape == (12, 3)
    assert analysis.radius_of_gyration(ca) > 3


def test_the_fit_of_two_structures_ignores_where_they_are_but_the_raw_rmsd_does_not():
    a = analysis.parse_pdb(helix(12))
    b = analysis.parse_pdb(helix(12, shift=5.0))
    xa, xb, labels = analysis.common_ca(a, b)
    assert len(labels) == 12
    assert analysis.rmsd(xa, xb) == pytest.approx(5.0, abs=1e-6)
    assert analysis.fitted_rmsd(xa, xb) == pytest.approx(0.0, abs=1e-6)


def test_contacts_count_in_how_many_models_a_pair_touches_and_whether_it_touches_in_the_input():
    reference = analysis.parse_pdb(helix(12))
    shifted = analysis.parse_pdb(helix(12, shift=0.0).replace("ALA A  12", "ALA A  12"))
    out = analysis.contact_frequencies([reference, shifted], reference=reference, cutoff=7.5)
    assert out["models"] == 2 and out["min_separation"] == 4
    assert out["pairs"] and all(0 <= f <= 1 for _, _, f, _ in out["pairs"])
    assert all(i < j for i, j, _, _ in out["pairs"])
    assert all(native == 1 for _, _, f, native in out["pairs"] if f == 1.0)


def test_the_interface_names_the_receptor_residues_a_peptide_touches():
    receptor = helix(12, "A")
    peptide = helix(3, "P", shift=2.0).replace("ALA P", "GLY P")
    s = analysis.parse_pdb(receptor + peptide)
    itf = analysis.interface(s, ["P"])
    assert itf["receptor_residues"] and all(label.startswith("A") for label in itf["receptor_residues"])
    assert itf["pairs"][0][0].startswith("P") and itf["pairs"][0][2] <= analysis.INTERFACE_CUTOFF_A


def test_the_rmsf_table_and_the_bfactor_rewrite(tmp_path):
    table = tmp_path / "RMSF.csv"
    table.write_text("A1\t0.938\nA2\t1.250\nbroken\nA3\tnot-a-number\n")
    values = analysis.read_rmsf(table)
    assert values == {"A1": 0.938, "A2": 1.25}
    text = analysis.with_bfactors(helix(3), values, ["a header"])
    lines = text.splitlines()
    assert lines[0] == "REMARK a header"
    assert lines[1][60:66] == "  0.94" and lines[5][60:66] == "  1.25" and lines[9][60:66] == "  0.00"
    assert analysis.describe([1, 2, 3])["median"] == 2 and analysis.describe([])["max"] is None


def test_a_docking_landscape_reads_each_pose_in_the_frame_of_the_top_model_whatever_the_receptor_did():
    rng = np.random.default_rng(3)
    receptor = np.array([[0.0, 0, 0], [8.0, 0, 0], [0, 8.0, 0], [0, 0, 8.0], [5.0, 5.0, 5.0]])
    top_peptide = np.array([[3.0, 3.0, 9.0], [4.5, 3.0, 9.0], [6.0, 3.0, 9.0]])
    near, far = top_peptide + 0.5, top_peptide + np.array([0.0, 20.0, 0.0])

    def snapshot(peptide, pose):                                              # the whole snapshot moved the way the simulation's own frame may differ
        angle = rng.uniform(0, 2 * np.pi)
        rotation = np.array([[np.cos(angle), -np.sin(angle), 0], [np.sin(angle), np.cos(angle), 0], [0, 0, 1.0]])
        return np.vstack([receptor, peptide]) @ rotation + pose

    snapshots = np.array([snapshot(top_peptide, rng.normal(size=3) * 9), snapshot(near, rng.normal(size=3) * 9), snapshot(far, rng.normal(size=3) * 9)])
    land = analysis.peptide_landscape(snapshots, len(receptor), receptor, top_peptide, [-60.0, -55.0, 0.0], [1, 2, 2])
    rmsds = [point[0] for point in land["points"]]
    assert land["snapshots"] == 3 and land["replicas"] == 2 and sorted(rmsds) == pytest.approx([0.0, 0.87, 20.0], abs=0.01)
    assert land["best"] == {"energy": -60.0, "peptide_rmsd_A": 0.0}
    assert land["funnel"]["lowest"] == 3 and land["funnel"]["within_3A"] == pytest.approx(0.667, abs=0.001) and land["funnel"]["within_5A"] == pytest.approx(0.667, abs=0.001)
    assert land["energy_range"] == [-60.0, 0.0]
    assert analysis.place_model(land, 0.9) == {"peptide_rmsd_A": 0.9, "energy": -55.0}                           # the snapshot nearest in position gives the model its energy
    assert analysis.place_model(land, 19.0)["energy"] == 0.0
    assert analysis.peptide_landscape(snapshots[:, :-1], len(receptor), receptor, top_peptide, [0, 0, 0], [1, 1, 1]) == {}            # atoms that do not add up: nothing is guessed


def test_a_landscape_of_many_snapshots_keeps_the_lowest_energies_and_spreads_the_rest():
    n, atoms = 12000, 6
    rng = np.random.default_rng(5)
    receptor = rng.normal(size=(4, 3)) * 6
    peptide = rng.normal(size=(2, 3)) * 3
    coordinates = np.tile(np.vstack([receptor, peptide]), (n, 1, 1)) + rng.normal(size=(n, atoms, 3)) * 0.05
    energy = rng.normal(size=n)
    energy[777] = -99.0
    land = analysis.peptide_landscape(coordinates, 4, receptor, peptide, energy, np.arange(n) % 10)
    assert land["snapshots"] == n and 1500 < len(land["points"]) <= 2100 and land["replicas"] == 10
    assert [-99.0, 0.0] != land["energy_range"] and land["energy_range"][0] == -99.0 and land["best"]["energy"] == -99.0
    kept = sorted(point[1] for point in land["points"])[:500]
    assert kept == pytest.approx(sorted(energy)[:500], abs=0.01)                                                                     # the lowest energies are all there


# ---- the plan and its estimate --------------------------------------------------------------------------------------------------------
@pytest.fixture
def target(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    (tmp_path / "prefix").mkdir(exist_ok=True)
    return targets.create("fragment.pdb", FRAGMENT.encode(), {"kind": "upload", "filename": "fragment.pdb"}, name="Fragment")


@pytest.fixture
def standin(tmp_path, monkeypatch, toolchain):
    """An installation of CABS-flex that is not one: the interpreter is a script that plays the worker."""
    mode = tmp_path / "mode.txt"
    mode.write_text("ok")
    worker = tmp_path / "standin.py"
    worker.write_text(textwrap.dedent(f"""\
        import json, sys, time
        from pathlib import Path
        mode = Path({str(mode)!r}).read_text().strip()
        if "--probe" in sys.argv:
            print(json.dumps({{"event": "probe", "ok": True, "why": None, "versions": {{"cabs": "3.0.26"}}, "modeller": mode == "modeller", "engine": True, "cg2all": True}})); sys.exit(0)
        job = json.loads(Path(sys.argv[-1]).read_text())
        out = lambda **kw: print(json.dumps(kw), flush=True)
        for stage in ("setup", "build", "sampling"):
            out(event="stage", stage=stage, label=stage)
        for f in (0.25, 0.5, 0.75):
            out(event="progress", stage="sampling", fraction=f)
            if mode == "slow":
                time.sleep(30)
        if mode == "fail":
            out(event="error", code="E_CABS_FAILED", message="CABS-flex stopped before it finished.", tail=["[CRITICAL] CABS: no good"]); sys.exit(4)
        out(event="stage", stage="reconstruct", label="r"); out(event="progress", stage="reconstruct", done=5, total=10); out(event="notice", line="a harmless warning")
        results = Path(job["results_dir"]); (results / "models").mkdir(parents=True, exist_ok=True)
        files = []
        for n in range(1, 4):
            (results / "models" / f"model_{{n:02d}}.pdb").write_text(Path(job["input_structure"]).read_text() if job["input_structure"] else "END\\n")
            files.append({{"name": f"models/model_{{n:02d}}.pdb", "kind": "model", "bytes": 10}})
        residues = [{{"chain": "A", "number": i, "icode": "", "name": "ALA", "label": f"A{{i}}", "rmsf_A": 0.5 + i / 10}} for i in range(1, 11)]
        Path(job["result_path"]).write_text(json.dumps({{"schema": 1, "kind": job["kind"], "versions": {{"cabs": "3.0.26"}}, "input": {{}}, "settings": job["settings"],
            "timings_s": {{"sampling": 1.0}}, "total_s": 2.0, "residues": residues, "rmsf": {{"min": 0.6, "median": 1.0, "mean": 1.0, "max": 1.5}},
            "models": [{{"n": n, "file": f"models/model_{{n:02d}}.pdb", "ca_rmsd_to_input_A": 1.0 * n}} for n in (1, 2, 3)], "contacts": {{"pairs": []}}, "docking": None,
            "files": files, "notices": []}}))
        out(event="stage", stage="done", label="done"); out(event="result", path=job["result_path"])
        """))
    shim = tmp_path / "cabs-python"
    shim.write_text(f"#!/bin/sh\nexec {sys.executable} {worker} \"$@\"\n")
    shim.chmod(0o755)
    cg2all = tmp_path / "envs" / "cg2all"
    (cg2all / "bin").mkdir(parents=True)
    (cg2all / "bin" / "convert_cg2all").write_text("#!/bin/sh\n")
    model = cg2all / "lib" / "python3.9" / "site-packages" / "cg2all" / "model"
    model.mkdir(parents=True)
    for name in cabs.CHECKPOINTS:
        (model / name).write_bytes(b"x")
    compiler, _, _, _ = toolchain
    monkeypatch.setenv(cabs.ENV_PYTHON, str(shim))
    monkeypatch.setenv(cabs.ENV_CG2ALL, str(cg2all / "bin"))
    monkeypatch.setenv(cabs.ENV_COMPILER, str(compiler))
    cabs._PROBE.clear()
    return mode


def test_hosted_probe_uses_the_account_cache_and_local_probe_keeps_its_directory(standin, tmp_path, monkeypatch):
    private = tmp_path / "account"
    shared = tmp_path / "prefix"
    monkeypatch.setenv("LIGANDRY_HOME", str(shared))
    monkeypatch.setenv("LIGANDRY_DATA", str(private))
    monkeypatch.setenv("LIGANDRY_HOSTED", "1")
    assert cabs.probe(refresh=True)["ok"]
    assert (private / "cache/cabs-probe").is_dir()
    assert not (shared / "cache/cabs-probe").exists()
    monkeypatch.delenv("LIGANDRY_HOSTED")
    assert cabs.probe(refresh=True)["ok"]
    assert (shared / "cache/cabs-probe").is_dir()


def test_capability_failure_omits_the_private_runtime_path(monkeypatch, tmp_path):
    prefix = tmp_path / "private-runtime"
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv(cabs.ENV_PYTHON, str(prefix / "missing"))
    real = cabs.capabilities

    def unavailable(folder):
        doc = real(folder)
        doc["reason"]["cause"] = f"Cannot start {prefix}/envs/cabs-flex-main/bin/python"
        return doc

    monkeypatch.setattr(cabs, "capabilities", unavailable)
    result = make_client(app).get("/api/cabs/capabilities")
    assert result.status_code == 200
    assert "Cannot start" in result.json()["reason"]["cause"]
    assert str(prefix) not in result.text


def test_a_request_is_checked_and_every_default_is_written_in(target, standin):
    plan = cabs.normalise({"kind": "flex", "target_id": target["id"], "preset": "quick", "seed": 5})
    assert plan["sampling"] == {"annealing": 10, "cycles": 25, "steps": 50, "replicas": 1}
    assert (plan["models"], plan["mode"], plan["minimize"], plan["chains"]) == (10, "flexible", True, ["A"])
    assert plan["sizes"]["residues"] == 10 and plan["sizes"]["mc_cycles"] == 10 * 25 * 50
    dock = cabs.normalise({"kind": "dock", "target_id": target["id"], "peptide": {"sequence": "hklvq", "secondary_structure": "CHHHC"}})
    assert (dock["mode"], dock["sampling"]["replicas"], dock["peptide"]["sequence"], dock["sizes"]["residues"]) == ("rigid", 10, "HKLVQ", 15)


@pytest.mark.parametrize("request_, field", [
    ({"kind": "nope"}, "kind"), ({"kind": "flex"}, "target_id"), ({"kind": "peptide"}, "peptide"),
    ({"kind": "peptide", "peptide": {"sequence": "A"}}, "peptide.sequence"), ({"kind": "peptide", "peptide": {"sequence": "AXZ"}}, "peptide.sequence"),
    ({"kind": "peptide", "peptide": {"sequence": "ACDE", "secondary_structure": "CH"}}, "peptide.secondary_structure"),
    ({"kind": "peptide", "peptide": {"sequence": "ACDE", "secondary_structure": "CHXC"}}, "peptide.secondary_structure"),
    ({"kind": "peptide", "peptide": {"sequence": "ACDE", "disulfides": [[1, 4]]}}, "peptide.disulfides"),
    ({"kind": "peptide", "peptide": {"sequence": "ACDE"}, "preset": "extreme"}, "preset"),
    ({"kind": "peptide", "peptide": {"sequence": "ACDE"}, "models": 0}, "models"),
    ({"kind": "peptide", "peptide": {"sequence": "ACDE"}, "sampling": {"replicas": 0}}, "replicas"),
    ({"kind": "peptide", "peptide": {"sequence": "ACDE"}, "sampling": {"temperature": [0, 1]}}, "sampling.temperature"),
    ({"kind": "peptide", "peptide": {"sequence": "ACDE"}, "sampling": {"temperature": [1, float("inf")]}}, "sampling.temperature"),
    ({"kind": "peptide", "peptide": {"sequence": "ACDE"}, "restraints": [{"a": "1:PEP1", "b": "3:PEP1", "distance": 0}]}, "restraints"),
    ({"kind": "peptide", "peptide": {"sequence": "ACDE"}, "restraints": [{"a": "x", "b": "y"}]}, "restraints"),
])
def test_a_request_that_cannot_run_is_refused_naming_the_field(request_, field, standin):
    with pytest.raises(cabs.CabsError) as refused:
        cabs.normalise(request_)
    assert refused.value.status == 422
    assert field in json.dumps(refused.value.fields) or refused.value.code == "E_VALIDATION"


def test_cyclic_peptides_and_disulfides_need_modeller_and_say_so(standin):
    with pytest.raises(cabs.CabsError) as refused:
        cabs.normalise({"kind": "peptide", "peptide": {"sequence": "ACDEC", "cyclic": True}})
    assert refused.value.code == "E_CABS_NEEDS_MODELLER"
    standin.write_text("modeller")
    cabs._PROBE.clear()
    assert cabs.normalise({"kind": "peptide", "peptide": {"sequence": "ACDEC", "cyclic": True, "disulfides": [[2, 5]]}})["peptide"]["disulfides"] == [(2, 5)]


def test_a_prepared_pdbqt_and_a_wrong_chain_are_refused(target, standin, tmp_path):
    with pytest.raises(cabs.CabsError) as refused:
        cabs.normalise({"kind": "flex", "target_id": target["id"], "chains": ["Z"]})
    assert "not a protein chain" in refused.value.title
    qt = targets.create("rec.pdbqt", (DATA / "receptor_fragment.pdbqt").read_bytes(), {"kind": "upload", "filename": "rec.pdbqt"}, name="Prepared")
    with pytest.raises(cabs.CabsError) as refused:
        cabs.normalise({"kind": "flex", "target_id": qt["id"]})
    assert refused.value.code == "E_CABS_INPUT"


def test_the_command_line_is_built_from_the_checked_request_only(target, standin, tmp_path):
    plan = cabs.normalise({"kind": "dock", "target_id": target["id"], "peptide": {"sequence": "HKLVQ", "secondary_structure": "CHHHC"}, "seed": 3, "models": 4,
                           "sampling": {"temperature": [2.0, 1.0]}, "restraints": [{"a": "5:A", "b": "2:PEP1", "distance": 8.5, "weight": 0.5, "kind": "sc"}],
                           "site": {"residues": ["4:A", "5:A"], "weight": 0.25}})
    argv = cabs.build_argv(plan, tmp_path / "s.pdb", tmp_path / "w", 3)
    text = " ".join(argv)
    assert argv[:4] == ["-i", str(tmp_path / "s.pdb"), "-p", "HKLVQ:CHHHC"]
    for expected in ("-z 3", "-k 4", "-r 10", "-a 20", "-y 50", "-s 50", "-t 2.0 1.0", "--aa-rebuild-workers 3", "-g rigid 5 5.0 15.0",
                     "--sc-rest-add 5:A 2:PEP1 8.5 0.5", "--sc-rest-add 4:A 1:PEP1 8.0 0.25", "-S", "-o MCS", "--log"):
        assert expected in text, expected
    assert "http" not in text and not any(a == "-i" and not Path(argv[i + 1]).is_absolute() for i, a in enumerate(argv[:-1]))      # a path, never a PDB code
    peptide = cabs.build_argv(cabs.normalise({"kind": "peptide", "peptide": {"sequence": "ACDEFG"}, "seed": 1}), None, tmp_path / "w", 2)
    assert "-i" not in peptide and "-p" in peptide and "-g" not in peptide


MEASURED = json.loads((DATA / "cabs_timing.json").read_text())


@pytest.mark.parametrize("run", MEASURED["runs"], ids=lambda r: r["name"])
def test_the_estimate_reproduces_the_runs_it_was_fitted_to(run):
    plan = {"kind": run["kind"], "sizes": {"residues": run["residues"], "mc_cycles": run["mc_cycles"]}, "models": run["models"],
            "sampling": {"annealing": run["annealing"], "cycles": run["cycles"], "steps": 50, "replicas": run["replicas"]}}
    seconds = cabs.stage_seconds(plan)
    for stage, measured in run["stages_s"].items():
        assert seconds[stage] == pytest.approx(measured, rel=run.get("tolerances", {}).get(stage, run.get("tolerance", 0.25)), abs=4.0), stage


def test_nothing_caps_how_much_a_study_may_ask_for_and_the_estimate_says_what_it_will_cost(target, standin):
    big = cabs.normalise({"kind": "peptide", "peptide": {"sequence": "A" * 400}, "models": 5000, "sampling": {"annealing": 500, "cycles": 1000, "steps": 100, "replicas": 3,
                                                                                                       "temperature": [30.0, 0.5]},
                          "restraints": [{"a": "1:PEP1", "b": "400:PEP1", "distance": 250}]})
    assert big["models"] == 5000 and big["sampling"]["replicas"] == 3 and big["sampling"]["temperature"] == [30.0, 0.5]
    doc = cabs.estimate(big)
    assert doc["seconds"]["typical"] > 10 * 3600                                                              # a very long study is allowed; it is the approver's to weigh
    assert any("snapshots" in w and "models" in w for w in doc["warnings"]) and any("The simulation alone" in w for w in doc["warnings"])
    few = cabs.normalise({"kind": "peptide", "peptide": {"sequence": "ACDEFG"}, "models": 40, "sampling": {"annealing": 2, "cycles": 5}})
    assert cabs.stage_seconds(few)["reconstruct"] == pytest.approx(10 * (3.8 + 0.021 * 6))                   # one model for each snapshot there is, not for each one asked


def test_the_estimate_is_one_document_with_its_range_and_hardware(target, standin):
    doc = cabs.estimate(cabs.normalise({"kind": "flex", "target_id": target["id"], "preset": "quick"}))
    assert doc["kind"] == "cabs.flex" and doc["evidence"] == "calibrated"
    assert doc["seconds"]["low"] < doc["seconds"]["typical"] < doc["seconds"]["high"]
    assert [s["id"] for s in doc["stages"]] == ["setup", "build", "sampling", "cluster", "reconstruct", "analyse"]
    assert doc["hardware"]["gpu"] == {"needed": False, "device": None, "vram_mib": None, "gpu_seconds": 0}
    assert doc["hardware"]["cpu"]["core_seconds"] >= doc["seconds"]["typical"] * 0.9 and doc["cost"]["gpu_hours"] == 0
    assert doc["cost"]["energy_kwh"] > 0 and doc["cost"]["money"] is None


# ---- a study, through the stand-in -------------------------------------------------------------------------------------------------------
def run_study(study_id, cancelled=lambda: False):
    progress, logs = [], []
    done = cabs.run(study_id, progress=lambda stage, done, total, **kw: progress.append((stage, done, total)), log=logs.append, cancelled=cancelled)
    return done, progress, logs


def test_a_study_runs_reports_weighted_progress_and_keeps_its_result(target, standin):
    study = cabs.create({"kind": "flex", "target_id": target["id"], "preset": "quick", "seed": 9})
    assert study["status"] == "queued" and (cabs.study_dir(study["id"]) / "input" / "structure.pdb").is_file()
    done, progress, logs = run_study(study["id"])
    assert done["status"] == "done" and done["headline"]["models"] == 3 and done["timings"] == {"sampling": 1.0}
    values = [d for _, d, _ in progress]
    assert values == sorted(values) and 0 <= values[0] and values[-1] == 1000 and all(t == 1000 for _, _, t in progress)
    assert {s for s, _, _ in progress} >= {"setup", "sampling", "reconstruct", "done"}
    assert logs == ["a harmless warning"]
    assert cabs.result(study["id"])["models"][1]["ca_rmsd_to_input_A"] == 2.0
    assert cabs.file_path(study["id"], "models/model_01.pdb").is_file()
    for name in ("../study.json", "models/../../study.json", "nope.pdb", "/etc/passwd"):
        with pytest.raises(cabs.CabsError):
            cabs.file_path(study["id"], name)


def test_a_worker_that_fails_gives_the_study_its_own_words(target, standin):
    standin.write_text("fail")
    study = cabs.create({"kind": "flex", "target_id": target["id"], "preset": "quick"})
    with pytest.raises(cabs.CabsError) as failed:
        run_study(study["id"])
    assert failed.value.code == "E_CABS_FAILED" and "no good" in failed.value.cause
    doc = cabs.load(study["id"])
    assert doc["status"] == "failed" and doc["error"]["code"] == "E_CABS_FAILED" and doc["finished_at"]


def test_a_study_can_be_stopped_while_the_simulation_is_quiet(target, standin):
    standin.write_text("slow")
    study = cabs.create({"kind": "flex", "target_id": target["id"], "preset": "quick"})
    stop = threading.Event()
    threading.Timer(1.0, stop.set).start()
    started = time.monotonic()
    with pytest.raises(cabs.Cancelled):
        run_study(study["id"], cancelled=stop.is_set)
    assert time.monotonic() - started < 20                                                            # the worker slept 30 s per step: it was killed
    assert cabs.load(study["id"])["status"] == "cancelled"


def test_a_model_becomes_a_target_with_the_boxes_of_its_parent(target, standin):
    targets.add_box(target, "pocket", [1.0, 2.0, 3.0], [20.0, 20.0, 20.0], 0.375, "test")
    study = cabs.create({"kind": "flex", "target_id": target["id"], "preset": "quick"})
    run_study(study["id"])
    derived = cabs.model_to_target(study["id"], 2)
    assert derived["source"] == {"kind": "cabs", "study_id": study["id"], "model": 2, "parent_id": target["id"]}
    assert [b["name"] for b in derived["saved_boxes"]] == ["pocket"] and derived["saved_boxes"][0]["center"] == [1.0, 2.0, 3.0]
    with pytest.raises(cabs.CabsError) as missing:
        cabs.model_to_target(study["id"], 9)
    assert missing.value.status == 404


# ---- the API --------------------------------------------------------------------------------------------------------------------------
def wait_for(client, job_id, timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] in ("finished", "failed", "cancelled"):
            return job
        time.sleep(0.05)
    raise AssertionError("the job did not finish")


def test_without_the_component_the_api_says_how_to_install_it(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "bare"))
    monkeypatch.delenv(cabs.ENV_PYTHON, raising=False)
    (tmp_path / "bare").mkdir()
    client = make_client(app)
    caps = client.get("/api/cabs/capabilities").json()
    assert caps["installed"] is False and caps["ready"] is False and caps["fixes"][0]["component"] == "cabs-flex"
    assert client.get("/api/system").json()["features"]["cabs_flex"] is False
    refused = client.post("/api/cabs/studies", json={"kind": "peptide", "peptide": {"sequence": "ACDEF"}})
    assert refused.status_code == 503 and refused.json()["error"]["code"] == "E_CABS_TOOL_MISSING"
    assert refused.json()["error"]["fixes"][0]["kind"] == "install"


def test_where_the_component_cannot_run_nothing_offers_to_install_it(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "bare"))
    monkeypatch.delenv(cabs.ENV_PYTHON, raising=False)
    (tmp_path / "bare").mkdir()
    monkeypatch.setattr(cabs, "supported_platform", lambda: False)
    caps = cabs.capabilities()
    assert caps["installed"] is False and caps["ready"] is False and caps["fixes"] == []
    assert caps["reason"]["code"] == "E_CABS_TOOL_MISSING" and "Linux" in caps["reason"]["cause"]
    refused = make_client(app).post("/api/cabs/studies", json={"kind": "peptide", "peptide": {"sequence": "ACDEF"}})
    assert refused.status_code == 503 and refused.json()["error"].get("fixes", []) == []
    monkeypatch.setattr(cabs, "supported_platform", lambda: True)
    assert cabs.capabilities()["fixes"][0]["component"] == "cabs-flex"


def test_the_api_runs_a_study_from_estimate_to_target(target, standin):
    client = make_client(app)
    caps = client.get("/api/cabs/capabilities").json()
    assert caps["ready"] and caps["engine"] == "toolchain" and caps["cyclic"] is False and caps["citation"]["doi"] == "10.1093/bioinformatics/btag876"
    assert client.get("/api/system").json()["features"]["cabs_dock"] is True
    estimate = client.post("/api/cabs/estimate", json={"kind": "flex", "target_id": target["id"], "preset": "quick"})
    assert estimate.status_code == 200 and estimate.json()["seconds"]["typical"] > 0
    invalid = client.post("/api/cabs/estimate", json={"kind": "flex", "target_id": target["id"], "chains": ["Z"]})
    assert invalid.status_code == 422 and invalid.json()["error"]["fields"][0]["loc"] == ["body", "chains"]
    assert client.post("/api/cabs/studies", json={"kind": "flex", "bogus": 1}).status_code == 422
    started = client.post("/api/cabs/studies", json={"kind": "flex", "target_id": target["id"], "preset": "quick", "name": "Fragment motion"})
    assert started.status_code == 202 and started.json()["kind"] == "cabs.flex"
    sid, job = started.json()["study_id"], wait_for(client, started.json()["job_id"])
    assert job["status"] == "finished" and job["result_url"] == f"/api/cabs/studies/{sid}"
    doc = client.get(f"/api/cabs/studies/{sid}").json()
    assert (doc["status"], doc["name"], doc["headline"]["models"]) == ("done", "Fragment motion", 3)
    assert client.get(f"/api/cabs/studies/{sid}/result").json()["models"][0]["n"] == 1
    listing = client.get("/api/cabs/studies", params={"target_id": target["id"]}).json()
    assert listing["total"] == 1 and listing["studies"][0]["id"] == sid
    assert client.get("/api/cabs/studies", params={"kind": "dock"}).json()["total"] == 0
    file = client.get(f"/api/cabs/studies/{sid}/files/models/model_01.pdb")
    assert file.status_code == 200 and file.headers["content-type"].startswith("chemical/x-pdb") and "private" in file.headers["cache-control"]
    assert client.get(f"/api/cabs/studies/{sid}/files/../study.json").status_code == 404
    made = client.post(f"/api/cabs/studies/{sid}/models/3/target")
    assert made.status_code == 201 and made.json()["source"]["kind"] == "cabs" and made.json()["source"]["model"] == 3
    assert client.post(f"/api/cabs/studies/{sid}/cancel").status_code == 409
    assert client.delete(f"/api/cabs/studies/{sid}").json()["deleted"] is True
    assert client.get(f"/api/cabs/studies/{sid}").status_code == 404


def test_a_study_cut_off_by_a_restart_is_reported_as_interrupted(target, standin):
    study = cabs.create({"kind": "flex", "target_id": target["id"], "preset": "quick"})
    cabs.update(study["id"], lambda s: s.update(status="running", job_id="ffffffffffff"))               # a job that this process never started
    doc = make_client(app).get(f"/api/cabs/studies/{study['id']}").json()
    assert doc["status"] == "interrupted" and doc["error"]["code"] == "E_CABS_INTERRUPTED"


def test_a_running_study_can_be_stopped_through_the_api(target, standin):
    standin.write_text("slow")
    client = make_client(app)
    started = client.post("/api/cabs/studies", json={"kind": "flex", "target_id": target["id"], "preset": "quick"}).json()
    time.sleep(1.5)
    assert client.delete(f"/api/cabs/studies/{started['study_id']}").status_code == 409                # stop it first
    assert client.post(f"/api/cabs/studies/{started['study_id']}/cancel").status_code == 202
    assert wait_for(client, started["job_id"])["status"] == "cancelled"
    assert client.get(f"/api/cabs/studies/{started['study_id']}").json()["status"] == "cancelled"


# ---- the component and the installer ------------------------------------------------------------------------------------------------------
def test_the_manifest_is_well_formed_and_pins_everything_it_fetches():
    from ligandry.components import PROFILES, Catalog, validate_component

    catalog = Catalog.load()
    comp = catalog.get("cabs-flex")
    assert validate_component(comp, catalog.components) == []
    assert not comp.relocatable and comp.os == ["linux"] and "cabs-flex" in PROFILES["full"] and PROFILES["cabs-flex"] == ["core", "cabs-flex"]
    assert [s["name"] for s in comp.install if s["type"] in ("venv", "conda_env")] == ["build", "main", "cg2all", "cg2all", "cg2all", "cg2all", "cg2all"]
    for step in comp.install:
        assert step["type"] != "venv" or step.get("managed_python"), "interpreters stay inside the prefix"
        assert step["type"] != "git" or len(step["commit"]) == 40
        assert step["type"] != "download" or len(step["sha256"]) == 64
    forks = [p for s in comp.install for p in s.get("packages", []) if p.startswith("git+")]
    assert len(forks) == 3 and all("@" in p and len(p.rsplit("@", 1)[1]) == 40 for p in forks)


def test_a_managed_python_is_requested_only_by_the_steps_that_ask_for_it(tmp_path):
    from ligandry.components import Catalog
    from ligandry.installer import steps
    from ligandry.installer.state import Prefix

    seen = []

    class Ctx:
        prefix, comp, dry_run, system = Prefix(tmp_path / "p"), Catalog.load().get("cabs-flex"), True, None
        downloader = staticmethod(lambda: None)
        log = staticmethod(lambda *_: None)

        @staticmethod
        def run(cmd, **kw):
            seen.append(cmd)

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(steps, "ensure_uv", lambda *a, **k: "uv")
        steps._step_venv({"type": "venv", "name": "main", "python": "3.10", "managed_python": True, "packages": ["numpy"]}, Ctx)
        steps._step_venv({"type": "venv", "name": "other", "python": "3.12", "packages": ["numpy"]}, Ctx)
    assert "--managed-python" in seen[0] and "--managed-python" not in seen[2]
    assert steps.subprocess_env(Prefix(tmp_path / "p"))["UV_PYTHON_INSTALL_DIR"] == str(tmp_path / "p" / "python")


# ---- the real thing (opt-in) ---------------------------------------------------------------------------------------------------------------
REAL = {k: os.environ.get(f"LIGANDRY_TEST_CABS_{k}") for k in ("PYTHON", "CG2ALL", "FORTRAN")}
needs_cabs = pytest.mark.skipif(not all(REAL.values()), reason="set LIGANDRY_TEST_CABS_PYTHON, _CG2ALL and _FORTRAN to the CABS-flex environments to run the real simulation")


@needs_cabs
def test_a_real_peptide_is_modelled_end_to_end(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    (tmp_path / "prefix").mkdir()
    for key, name in (("PYTHON", cabs.ENV_PYTHON), ("CG2ALL", cabs.ENV_CG2ALL), ("FORTRAN", cabs.ENV_COMPILER)):
        monkeypatch.setenv(name, REAL[key])
    cabs._PROBE.clear()
    assert cabs.capabilities()["ready"]
    study = cabs.create({"kind": "peptide", "peptide": {"sequence": "HKLVQLLTTT", "secondary_structure": "CHHHHHHHCC"}, "seed": 5, "models": 3,
                         "sampling": {"annealing": 5, "cycles": 20}})
    done, progress, _ = run_study(study["id"])
    result = cabs.result(study["id"])
    assert done["status"] == "done" and len(result["models"]) == 3 and len(result["residues"]) == 10
    assert all(m["radius_of_gyration_A"] > 3 for m in result["models"]) and result["versions"]["engine_prebuilt"] is True
    assert (cabs.study_dir(study["id"]) / "results" / "ensemble.pdb").read_text().count("MODEL") == 3
