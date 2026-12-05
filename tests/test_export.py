import shlex
import subprocess
from pathlib import Path

import pytest

from ligandry.export import FLAVORS, generate_bash_script, generate_slurm_script

CONFIG = {"workdir": "/scratch/run 1", "receptor": "/data/tr.pdb", "library": "/data/drugs.smi",
          "grid_center": "58.99,58.47,49.19", "grid_size": "30,26.25,26.25", "nrun": 20}


def bash_ok(script: str, tmp_path: Path) -> None:
    f = tmp_path / "script.sh"
    f.write_text(script)
    proc = subprocess.run(["bash", "-n", str(f)], capture_output=True, text=True)
    assert proc.returncode == 0, proc.stderr


def assignment(script: str, name: str) -> str:
    line = next(l for l in script.splitlines() if l.startswith(f"{name}="))
    return shlex.split(line)[0].split("=", 1)[1]


@pytest.mark.parametrize("flavor", FLAVORS)
def test_scripts_are_valid_bash(flavor, tmp_path):
    bash_ok(generate_bash_script(CONFIG, flavor), tmp_path)
    bash_ok(generate_slurm_script(CONFIG, flavor), tmp_path)


def test_ligandry_script_grid_and_options():
    s = generate_bash_script({**CONFIG, "device": 2, "lsmet": "sw", "heuristics": False, "nev": 1000, "ngen": 10})
    assert 'GRID_NPTS="80 70 70"' in s and 'GRID_CENTER="58.99 58.47 49.19"' in s and "SPACING=0.375" in s
    # The flags are the ones AutoDockGPU.build_batch_command builds (their order too); tests/test_fx_b7_scripts.py runs the script to prove it.
    assert assignment(s, "DEVICE") == "2" and "--lsmet sw" in s and "--heuristics 0" in s and "--nev 1000 --ngen 10" in s
    assert "--devnum \"$DEVICE\"" in s and "--filelist filelist.txt" in s and "--gbest 1" in s
    assert 'DEVICE=all' in generate_bash_script(CONFIG)
    explicit = generate_bash_script({k: v for k, v in CONFIG.items() if k != "grid_size"} | {"grid_npts": "40,40,40"})
    assert 'GRID_NPTS="40 40 40"' in explicit


def test_embedded_code_is_the_tested_modules():
    s = generate_bash_script(CONFIG)
    assert "def parse_dlg" in s and "def prepare(item" in s and "LIGANDRY_MEEKO_WORKER" in s
    assert "@@" not in s


@pytest.mark.parametrize("flavor", FLAVORS)
def test_hostile_values_stay_inert(flavor, tmp_path):
    evil = "/x'; rm -rf ~ #$(touch /tmp/pwned)\n`id`"
    s = generate_bash_script({**CONFIG, "workdir": evil, "library": evil, "receptor": evil}, flavor)
    bash_ok(s, tmp_path)
    for name in ("WORKDIR" if flavor == "ligandry" else "WORKING", "RECEPTOR"):
        assert assignment(s, name) == evil.replace("\n", " ")             # one word, newline flattened, nothing expanded


def test_numbers_are_validated_not_pasted():
    for bad in ({"nrun": "20; reboot"}, {"device": "1 2"}, {"grid_center": "1,2"}, {"lsmet": "lga"}):
        with pytest.raises(ValueError):
            generate_bash_script({**CONFIG, **bad})
    with pytest.raises(ValueError, match="grid_center"):
        generate_bash_script({k: v for k, v in CONFIG.items() if k != "grid_center"})
    with pytest.raises(ValueError, match="flavor"):
        generate_bash_script(CONFIG, "nope")


def test_thesis_flavor_has_no_baked_in_machine_paths():
    s = generate_bash_script({**CONFIG, "library": "/data/peptides.fasta", "nev": 2500000}, "thesis")
    assert "/home/" not in s and "nexus" not in s and "obsidian" not in s
    assert 'MGLDIR="${MGLDIR:?' in s and "[Stage 7/7]" in s and "-D all -B vslist.txt --nrun \"$NRUN\"" in s
    assert assignment(s, "GRID_NPTS") == "80,70,70" and assignment(s, "GRID_CENTER") == "58.99,58.47,49.19"


def test_slurm_header_and_unsafe_values():
    s = generate_slurm_script({**CONFIG, "partition": "gpu-a100", "gres": "gpu:2", "time_limit": "02:30:00", "memory": "128G"})
    assert s.startswith("#!/bin/bash\n#SBATCH --job-name=ligandry_screen\n#SBATCH --partition=gpu-a100\n#SBATCH --gres=gpu:2")
    assert "#SBATCH --time=02:30:00" in s and "#SBATCH --mem=128G" in s and s.count("#!") == 1
    with pytest.raises(ValueError, match="unsafe"):
        generate_slurm_script({**CONFIG, "partition": "gpu; scancel -u me"})


def test_ligandry_script_filters_macrocycle_glue_atoms_and_verifies_autogrid():
    s = generate_bash_script(CONFIG)
    assert 're.compile(r"^(CG|G)\\d+$")' in s
    assert 'grep -q "Successful Completion" grid/receptor.glg' in s
    assert "r.ligand_torsions" in s

