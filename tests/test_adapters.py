import gzip
import json
import shutil
from pathlib import Path

import pytest

from ligandry.engines import REGISTRY, BatchSpec, Box, JobSpec, Ligand
from ligandry.seq import pdb_chain_sequences, sequence_from_pdb

PDB = """\
ATOM      1  N   MET A   1      0.0 0.0 0.0  1.00  0.00           N
ATOM      2  CA  MET A   1      0.0 0.0 0.0  1.00  0.00           C
ATOM      3  CA  GLY A   2      0.0 0.0 0.0  1.00  0.00           C
ATOM      4  CA  HIS B   1      0.0 0.0 0.0  1.00  0.00           C
ENDMDL
ATOM      5  CA  TRP A   9      0.0 0.0 0.0  1.00  0.00           C
"""
BOX = Box((1.0, 2.0, 3.0), (20.0, 20.0, 20.0))


@pytest.fixture
def receptor(tmp_path):
    p = tmp_path / "rec.pdb"
    p.write_text(PDB)
    return p


# ---- sequence helper -------------------------------------------------------------------------
def test_pdb_sequences_first_model_only():
    assert pdb_chain_sequences(PDB) == {"A": "MG", "B": "H"}


def test_sequence_chain_selection(receptor):
    assert sequence_from_pdb(receptor) == "MG"
    assert sequence_from_pdb(receptor, "B") == "H"
    with pytest.raises(ValueError, match="Chain 'Z'"):
        sequence_from_pdb(receptor, "Z")


# A residue written as HETATM is still a residue of the protein (selenomethionine mapped to methionine, a phosphoserine);
# the sequence Boltz-2 folds used to lose it (F028).
HETATM_PROTEIN = """\
HETATM    1  CA  MSE A   1      0.0 0.0 0.0  1.00  0.00          SE
ATOM      2  CA  PRO A   2      0.0 0.0 0.0  1.00  0.00           C
HETATM    3  CA  SEP A   3      0.0 0.0 0.0  1.00  0.00           C
ATOM      4  CA  ARG A   4      0.0 0.0 0.0  1.00  0.00           C
HETATM    5  CA  MET A   5      0.0 0.0 0.0  1.00  0.00           C
HETATM    6 CA    CA A 301      0.0 0.0 0.0  1.00  0.00          CA
HETATM    7  CA  HOH A 302      0.0 0.0 0.0  1.00  0.00           C
HETATM    8  CA  UNK A   6      0.0 0.0 0.0  1.00  0.00           C
"""


def test_sequence_includes_residues_written_as_hetatm_but_not_ions():
    assert pdb_chain_sequences(HETATM_PROTEIN) == {"A": "MPSRM"}          # MSE -> M, SEP -> S (its parent), a calcium ion is not a residue


def test_sequence_of_the_cleaned_cofactor_fixture_has_the_selenomethionine():
    from ligandry.prep import receptor_analysis as ra
    atoms, _, _, _ = ra.read_structure(Path(__file__).parent / "data" / "cofactor_fixture.pdb")
    lines, _ = ra.clean_atoms(atoms, {"chains": ["A"], "nonstandard": {"MSE": "MET"}, "hetero": {"FAD": "remove", "NDP": "remove", "ZN": "remove"}})
    cleaned = "\n".join(lines)
    assert any(l.startswith("HETATM") and l[17:20] == "MET" for l in lines)          # the converted residue keeps its record type
    assert pdb_chain_sequences(cleaned) == {"A": "MPRAYDLVVL"}                       # it used to start at P: "PRAYDLVVL"


def test_a_blank_chain_does_not_take_the_place_of_chain_a():
    text = ("ATOM      1  CA  ALA A   1      0.0 0.0 0.0  1.00  0.00           C\n"
            "ATOM      2  CA  GLY     1      0.0 0.0 0.0  1.00  0.00           C\n")
    seqs = pdb_chain_sequences(text)
    assert seqs["A"] == "A" and sorted(seqs.values()) == ["A", "G"] and len(seqs) == 2        # the two chains used to merge into "AG"
    only_blank = "ATOM      1  CA  GLY     1      0.0 0.0 0.0  1.00  0.00           C\n"
    assert pdb_chain_sequences(only_blank) == {"A": "G"}                                    # a chain without an id is still reachable as "A"


# ---- GNINA -----------------------------------------------------------------------------------
SDF = """mol
$$$$
x
> <minimizedAffinity>
-6.10

> <CNNscore>
0.40

> <CNNaffinity>
5.00

> <CNN_VS>
2.00

> <CNNaffinity_variance>
0.30

$$$$
x
> <minimizedAffinity>
-7.52

> <CNNscore>
0.93

> <CNNaffinity>
6.40

> <CNN_VS>
5.95

> <CNNaffinity_variance>
0.10

$$$$
"""


def test_gnina_command_box_and_flags(tmp_path, receptor):
    job = JobSpec(receptor, Ligand("l1", path=Path("l.sdf")), tmp_path, BOX,
                  {"cnn_scoring": "refinement", "exhaustiveness": 32, "cpu": 4})
    cmd = REGISTRY["gnina"].build_command(job, Path("/x/gnina"))
    assert cmd[:2] == ["/x/gnina", "-r"] and "--center_x" in cmd and "--autobox_ligand" not in cmd
    assert cmd[cmd.index("--cnn_scoring") + 1] == "refinement" and cmd[cmd.index("--cpu") + 1] == "4"


def test_gnina_autobox_overrides_box_and_validates(tmp_path, receptor):
    eng = REGISTRY["gnina"]
    job = JobSpec(receptor, Ligand("l1", path=Path("l.sdf")), tmp_path, BOX, {"autobox_ligand": "ref.sdf"})
    assert "--autobox_ligand" in eng.build_command(job, Path("g")) and "--center_x" not in eng.build_command(job, Path("g"))
    with pytest.raises(ValueError, match="docking box"):
        eng.build_command(JobSpec(receptor, Ligand("l", path=Path("l.sdf")), tmp_path), Path("g"))
    with pytest.raises(ValueError, match="cnn_scoring"):
        eng.build_command(JobSpec(receptor, Ligand("l", path=Path("l.sdf")), tmp_path, BOX,
                                  {"cnn_scoring": "bogus"}), Path("g"))


def test_gnina_parse_picks_best_vina_pose(tmp_path, receptor):
    (tmp_path / "l1.sdf.gz").write_bytes(gzip.compress(SDF.encode()))
    res = REGISTRY["gnina"].parse(JobSpec(receptor, Ligand("l1", path=Path("l.sdf")), tmp_path, BOX), "")
    assert res.score == -7.52 and res.extras["cnn_score"] == 0.93 and res.extras["cnn_affinity"] == 6.4
    assert res.extras["cnn_vs"] == 5.95 and res.extras["cnn_variance"] == 0.10
    assert res.extras["n_poses"] == 2


def test_gnina_parses_real_output(tmp_path, receptor):
    """gnina v1.3.3 docking benznidazole into trypanothione reductase: 9 poses, written in CNN-score order.

    Captured from the real binary; the adapter once looked for a `CNNvariance` tag that gnina never writes.
    """
    shutil.copy(Path(__file__).parent / "data" / "gnina_benznidazole_out.sdf.gz", tmp_path / "benznidazole.sdf.gz")
    res = REGISTRY["gnina"].parse(JobSpec(receptor, Ligand("benznidazole", path=Path("b.sdf")), tmp_path, BOX), "")
    assert res.score == pytest.approx(-7.37788)                       # best Vina pose is mode 4, not GNINA's first
    details = res.extras.pop("_details")                              # the non-numeric facts: since F088 the result says which pose it scored
    assert details == {"best_run": 4}
    assert res.extras == pytest.approx({"cnn_score": 0.6196968555, "cnn_affinity": 5.2275657654,
                                        "cnn_vs": 3.2395060062, "cnn_variance": 0.1268140823, "n_poses": 9.0})


# ---- Vina-GPU --------------------------------------------------------------------------------
def test_vina_gpu_command_and_parse(tmp_path, receptor):
    eng = REGISTRY["vina-gpu"]
    job = JobSpec(receptor, Ligand("l1", path=tmp_path / "l1.pdbqt"), tmp_path, BOX,
                  {"thread": 4000, "search_depth": 7})
    cmd = eng.build_command(job, Path("/x/vina"))
    assert cmd[cmd.index("--thread") + 1] == "4000" and cmd[cmd.index("--search_depth") + 1] == "7"
    (tmp_path / "l1_out.pdbqt").write_text("REMARK VINA RESULT:    -8.1      0.0      0.0\n"
                                           "REMARK VINA RESULT:    -7.3      1.2      2.0\n")
    assert eng.parse(job, "").score == -8.1
    with pytest.raises(ValueError, match="box"):
        eng.build_command(JobSpec(receptor, Ligand("l", path=Path("l.pdbqt")), tmp_path), Path("v"))


def test_vina_gpu_names_its_output_because_the_folder_option_is_for_virtual_screening_only(tmp_path, receptor):
    """Real Vina-GPU 2.1 on 2026-11-21: with one ligand it ignores `--output_directory` and writes next to the input file, in the folder of the prepared
    molecules, so the adapter used to look in the run folder for a file that was never there."""
    eng = REGISTRY["vina-gpu"]
    job = JobSpec(receptor, Ligand("l1", path=tmp_path / "prepared" / "l1.pdbqt"), tmp_path / "run", BOX, {})
    cmd = eng.build_command(job, Path("/x/vina"))
    assert "--output_directory" not in cmd and cmd[cmd.index("--out") + 1] == str(tmp_path / "run" / "l1_out.pdbqt")
    assert eng.output_file(job) == tmp_path / "run" / "l1_out.pdbqt"


def test_vina_gpu_runs_each_job_in_its_own_folder_that_links_the_kernels_it_reads_and_writes_beside(tmp_path, receptor):
    """The program reads `./OpenCL` and saves `Kernel1_Opt.bin` in its working directory: a folder per job keeps parallel jobs from overwriting each other's."""
    eng = REGISTRY["vina-gpu"]
    program = tmp_path / "component" / "AutoDock-Vina-GPU-2.1"
    (program / "OpenCL" / "src").mkdir(parents=True)
    exe = program / "AutoDock-Vina-GPU-2-1"
    job = JobSpec(receptor, Ligand("l1", path=tmp_path / "l1.pdbqt"), tmp_path / "run" / "l1", BOX, {})
    assert eng.working_directory(job, exe) == job.workdir and (job.workdir / "OpenCL").resolve() == (program / "OpenCL").resolve()
    assert eng.working_directory(job, exe) == job.workdir                                     # asking again changes nothing
    bare = JobSpec(receptor, Ligand("l2", path=tmp_path / "l2.pdbqt"), tmp_path / "run" / "l2", BOX, {})
    assert eng.working_directory(bare, tmp_path / "elsewhere" / "AutoDock-Vina-GPU-2-1") == bare.workdir and not (bare.workdir / "OpenCL").exists()


def test_vina_gpu_environment_is_pocls_only_when_the_component_brought_its_own_opencl_runtime(tmp_path):
    eng = REGISTRY["vina-gpu"]
    assert eng.environment(tmp_path) == {}                                                       # a host with an OpenCL runtime of its own: nothing is set
    vendors = tmp_path / "envs" / "vina-gpu" / "etc" / "OpenCL" / "vendors"
    vendors.mkdir(parents=True)
    (vendors / "pocl.icd").write_text("libpocl.so\n")
    assert eng.environment(tmp_path) == {"OCL_ICD_VENDORS": str(vendors), "POCL_CUDA_TOOLKIT_PATH": str(tmp_path / "envs" / "vina-gpu"),
                                         "POCL_CACHE_DIR": str(tmp_path / "cache" / "pocl")}      # the kernel cache stays inside the prefix


def test_vina_gpu_adapter_reads_real_vina_gpu_output(tmp_path, receptor):
    """Vina-GPU 2.1 on an RTX 5070 Laptop GPU (PoCL CUDA), the first time it ran here: one `REMARK VINA RESULT` per model, to one decimal."""
    out = tmp_path / "benznidazole_prepared_out.pdbqt"
    out.write_text(gzip.open(Path(__file__).parent / "data" / "vina_gpu_benznidazole_out.pdbqt.gz", "rt").read())
    res = REGISTRY["vina-gpu"].parse(JobSpec(receptor, Ligand("benznidazole", path=tmp_path / "benznidazole_prepared.pdbqt"), tmp_path, BOX), "")
    assert res.error is None and res.score == -4.8 and res.pose_path == out and res.extras["n_poses"] == 9.0


def test_vina_gpu_adapter_reads_real_vina_output(tmp_path, receptor):
    """The adapter's reader on a file real AutoDock Vina 1.2.7 (CPU) wrote: the best of nine modes, and the count of them. Vina-GPU itself has never run here."""
    out = tmp_path / "benznidazole_out.pdbqt"
    out.write_text(gzip.open(Path(__file__).parent / "data" / "vina_benznidazole_out.pdbqt.gz", "rt").read())
    res = REGISTRY["vina-gpu"].parse(JobSpec(receptor, Ligand("benznidazole", path=tmp_path / "benznidazole.pdbqt"), tmp_path, BOX), "")
    assert res.error is None and res.score == -5.136 and res.pose_path == out and res.extras["n_poses"] == 9.0


# ---- Boltz-2 ---------------------------------------------------------------------------------
def boltz_job(tmp_path, receptor, **params):
    return JobSpec(receptor, Ligand("lig", smiles="CC(=O)O#[N+]"), tmp_path, params=params)


def test_boltz_yaml_is_valid_and_quotes_smiles(tmp_path, receptor):
    yaml = REGISTRY["boltz2"].render_yaml(boltz_job(tmp_path, receptor, pocket_residues=[3, 5]))
    assert 'sequence: "MG"' in yaml and 'smiles: "CC(=O)O#[N+]"' in yaml
    assert "contacts: [[A, 3], [A, 5]]" in yaml and "binder: B" in yaml and "affinity" in yaml


def test_boltz_msa_modes_and_command(tmp_path, receptor):
    eng = REGISTRY["boltz2"]
    assert "msa: empty" in eng.render_yaml(boltz_job(tmp_path, receptor, msa="empty"))
    # the server gets the protein's sequence, so it is asked for only by `msa: server` (the answer to the alignment question or a setting); this asserted
    # the opposite for a job with no `msa` at all, which sent the sequence to api.colabfold.com whatever the person had answered
    cmd = eng.build_command(boltz_job(tmp_path, receptor, msa="server", no_kernels=True, seed=7), Path("/x/boltz"))
    assert cmd[1] == "predict" and "--use_msa_server" in cmd and "--no_kernels" in cmd and "--sampling_steps_affinity" in cmd
    assert "--use_msa_server" not in eng.build_command(boltz_job(tmp_path, receptor, no_kernels=True, seed=7), Path("/x/boltz"))
    local = eng.build_command(boltz_job(tmp_path, receptor, msa="empty"), Path("b"))
    assert "--use_msa_server" not in local


def test_boltz_parse_affinity_and_confidence(tmp_path, receptor):
    pred = tmp_path / "boltz_results_lig" / "predictions" / "lig"
    pred.mkdir(parents=True)
    (pred / "affinity_lig.json").write_text(json.dumps(
        {"affinity_pred_value": 0.84, "affinity_probability_binary": 0.91}))
    (pred / "confidence_lig_model_0.json").write_text(json.dumps({"confidence_score": 0.8, "iptm": 0.7}))
    (pred / "lig_model_0.pdb").write_text("")
    eng = REGISTRY["boltz2"]
    res = eng.parse(boltz_job(tmp_path, receptor), "")
    assert res.score == 0.91 and res.score_direction == "higher_better" and res.pose_path.name == "lig_model_0.pdb"
    assert res.extras["affinity_value"] == 0.84 and res.extras["iptm"] == 0.7
    alt = eng.parse(boltz_job(tmp_path, receptor, primary_score="affinity_value"), "")
    assert alt.score == 0.84 and alt.score_direction == "lower_better"


def test_boltz_missing_affinity_reports_error(tmp_path, receptor):
    assert "no affinity output" in REGISTRY["boltz2"].parse(boltz_job(tmp_path, receptor), "").error


def test_boltz_batch_associates_each_prediction_with_its_input(tmp_path, receptor):
    engine = REGISTRY["boltz2"]
    ligands = [Ligand("first", smiles="CCO"), Ligand("second", smiles="CCN")]
    batch = BatchSpec(receptor, ligands, tmp_path, params={"msa":"empty", "seed":7})
    engine.prepare_batch(batch)
    assert {p.name for p in (tmp_path / "inputs").glob("*.yaml")} == {"first.yaml","second.yaml"}
    cmd = engine.build_batch_command(batch, Path("/x/boltz"))
    assert cmd[2] == str(tmp_path / "inputs") and "--use_msa_server" not in cmd
    prediction = tmp_path / "boltz_results_inputs" / "predictions" / "second"
    prediction.mkdir(parents=True)
    (prediction / "affinity_second.json").write_text('{"affinity_probability_binary": 0.37}')
    (prediction / "second_model_0.pdb").write_text("END\n")
    first, second = engine.parse_batch(batch, "")
    assert first.error and first.pose_path is None
    assert second.score == 0.37 and second.pose_path.name == "second_model_0.pdb"


# ---- DynamicBind -----------------------------------------------------------------------------
def test_dynamicbind_batch_end_to_end(tmp_path, receptor):
    eng = REGISTRY["dynamicbind"]
    ligs = [Ligand("A", smiles="CCO"), Ligand("B", smiles="c1ccccc1")]
    batch = BatchSpec(receptor, ligs, tmp_path, params={"header": "my run!"})
    eng.prepare_batch(batch)
    assert (tmp_path / "ligands.csv").read_text().splitlines() == ["ligand", "CCO", "c1ccccc1"]
    exe = tmp_path / "prefix" / "components" / "dynamicbind" / "DynamicBind" / "run_single_protein_inference.py"
    cmd = eng.build_batch_command(batch, exe)
    assert "--hts" in cmd and cmd[cmd.index("--header") + 1] == "my_run_"
    assert cmd[cmd.index("--relax_python") + 1].endswith("envs/dynamicbind-relax/bin/python")
    out = tmp_path / "results" / "my_run_"
    out.mkdir(parents=True)
    (out / "affinity_prediction.csv").write_text("name,affinity\nindex0_idx_0,5.5\nindex1_idx_1,8.0\n")
    (out / "complete_affinity_prediction.csv").write_text(
        "name,lddt,affinity\nindex0_idx_0,0.6,5.0\nindex0_idx_0,0.8,6.0\nindex1_idx_1,0.5,8.0\n")
    a, b = eng.parse_batch(batch, "")
    assert a.score == 5.5 and a.score_direction == "higher_better" and a.pose_path is None
    assert a.extras["lddt"] == 0.8 and a.extras["affinity_best_pose"] == 6.0 and a.extras["n_poses"] == 2
    assert b.score == 8.0
    lig0_dir = out / "index0_idx_0"
    lig0_dir.mkdir()
    sdf_pose = lig0_dir / "rank1_ligand_lddt0.8_affinity6.0.sdf"
    sdf_pose.write_text("$$$$\n")
    a_with_pose, _ = eng.parse_batch(batch, "")
    assert a_with_pose.pose_path == sdf_pose


def test_dynamicbind_requires_smiles_and_reports_missing_output(tmp_path, receptor):
    eng = REGISTRY["dynamicbind"]
    with pytest.raises(ValueError, match="SMILES"):
        eng.prepare_batch(BatchSpec(receptor, [Ligand("A")], tmp_path))
    res = eng.parse_batch(BatchSpec(receptor, [Ligand("A", smiles="C")], tmp_path), "")
    assert "missing DynamicBind output" in res[0].error
