"""DLG parser tests on real AutoDock-GPU output (v1.5.3 thesis data into trypanothione reductase; v1.6 on this host)."""

import gzip
import math
import re
from pathlib import Path

import pytest

from ligandry.dlg import (benchmark, estimate_ki, extract_pose, format_ki, is_dlg_complete, ki_range, parse_dlg,
                          scan_directory)

DATA = Path(__file__).parent / "data" / "dlg"


def real(name: str) -> str:
    return gzip.open(DATA / f"{name}.dlg.gz", "rt").read()


def test_rigid_ligand_single_cluster():
    r = parse_dlg(real("KKFW"))
    assert (r.name, r.best_energy, r.best_run, r.n_runs) == ("KKFW", -10.66, 9, 20)
    assert [(c.rank, c.lowest_energy, c.run, c.mean_energy, c.size) for c in r.clusters] == [(1, -10.66, 9, -10.66, 20)]
    assert r.rotatable_bonds == 0 and r.n_atoms == 44                     # docked as a rigid body
    assert r.breakdown["torsional"] == 0.0 and r.energies[9] == -10.66
    assert r.run_time_s == pytest.approx(0.364)
    assert r.grid_center == (58.99, 58.47, 49.19) and r.grid_size == (30.0, 26.25, 26.25)   # angstrom, not grid points
    assert r.top_cluster_size == 20
    assert r.version == "v1.6" and r.seeds == [1789858570, 1109653] and r.complete
    assert (r.evals_set, r.generations_max, r.evals_performed, r.generations_used) == (1132076, 42000, 595038, 30)
    assert r.stop_reason()["reason"] == "autostop"                       # 595,038 of 1,132,076 evaluations, 30 of 42,000 generations


def test_flexible_ligand_clusters_in_rank_order():
    r = parse_dlg(real("b36mers_1"))
    assert (r.best_energy, r.best_run, r.rotatable_bonds) == (-6.18, 10, 26)
    assert [(c.lowest_energy, c.run, c.mean_energy, c.size) for c in r.clusters] == [
        (-6.18, 10, -5.03, 3), (-5.85, 4, -4.74, 4), (-5.85, 5, -5.63, 2), (-5.55, 18, -5.55, 1),
        (-5.38, 19, -5.38, 1), (-5.21, 3, -4.89, 4), (-4.37, 17, -4.22, 3), (-4.26, 16, -4.22, 2)]
    assert sum(c.size for c in r.clusters) == r.n_runs == 20 and len(r.energies) == 20
    assert r.version.startswith("v1.5.3") and r.model_order == list(range(1, 21))


def test_control_energy_terms_and_pose_extraction():
    text = real("ts2")
    r = parse_dlg(text)
    assert (r.name, r.best_energy, r.best_run, r.rotatable_bonds) == ("ts2", -8.39, 8, 14)
    assert r.breakdown["torsional"] == 4.18 and r.breakdown["intermolecular"] == -12.57
    # (1) + (2) + (3) - (4): the DLG's own definition of the estimated free energy
    b = r.breakdown
    assert b["intermolecular"] + b["internal"] + b["torsional"] - b["unbound"] == pytest.approx(r.best_energy, abs=0.02)
    assert r.breakdowns[8] == b and len(r.breakdowns) == 20          # every run keeps its terms, for the pose list
    pose = extract_pose(text, r.best_run)
    lines = pose.splitlines()
    assert lines[0].split() == ["MODEL", "8"] and lines[-1] == "ENDMDL"
    assert "ROOT" in lines and any(ln.startswith("BRANCH") for ln in lines) and not any("USER" in ln for ln in lines)
    assert sum(ln.startswith("ATOM") for ln in lines) == r.n_atoms
    assert extract_pose(text, 99) is None


def test_budget_capped_v16_dlg_positive_energies_and_rmsd_table():
    """pep9 (39 free bonds, 5 runs, seed 1) on this host: the budget cap was hit and four of five energies are positive."""
    r = parse_dlg(real("pep9_capped"))
    assert (r.name, r.best_energy, r.best_run, r.n_runs, r.rotatable_bonds) == ("pep9", -1.56, 1, 5, 39)
    assert [(c.rank, c.lowest_energy, c.run, c.size) for c in r.clusters] == [
        (1, -1.56, 1, 1), (2, -0.04, 3, 1), (3, 3.17, 2, 1), (4, 4.06, 4, 1), (5, 5.79, 5, 1)]   # `+3.17` parsed
    assert r.energies == {1: -1.56, 2: 3.17, 3: -0.04, 4: 4.06, 5: 5.79} and r.seeds == [1]
    assert r.breakdown["torsional"] == 11.63                               # 39 x 0.2983
    assert [(x.rank, x.run, x.energy, x.cluster_rmsd) for x in r.rmsd_table] == [
        (1, 1, -1.56, 0.0), (2, 3, -0.04, 0.0), (3, 2, 3.17, 0.0), (4, 4, 4.06, 0.0), (5, 5, 5.79, 0.0)]
    assert r.rmsd_table[0].reference_rmsd == 144.55 and r.run_time_s == pytest.approx(29.147)
    stop = r.stop_reason()
    assert stop["reason"] == "evaluation_cap" and "not converged" in stop["text"]
    assert (stop["evals_performed"], stop["evals_set"]) == (11991942, 11989191) and "derived" in stop["basis"]


def test_flexible_residue_header_lines_and_ligand_torsions():
    text = real("KKFW").replace("Number of rotatable bonds:                 0",
                                "Number of ligand rotatable bonds:          4\n"
                                "Number of flexres rotatable bonds:         6\n"
                                "Number of rotatable bonds:                 10")
    r = parse_dlg(text)
    assert (r.rotatable_bonds, r.ligand_rotatable_bonds, r.flexres_rotatable_bonds, r.ligand_torsions) == (10, 4, 6, 4)
    assert parse_dlg(real("KKFW")).ligand_torsions == 0                   # no flexres lines: the total is the ligand's


def test_ki_estimate_range_and_formatting():
    assert estimate_ki(-8.39) == pytest.approx(7.08e-7, rel=0.01)          # exp(dG / RT) at 298.15 K
    assert estimate_ki(None) is None and estimate_ki(float("nan")) is None
    assert estimate_ki(1e9) == math.inf
    lo, mid, hi = ki_range(-8.39)
    assert lo < mid < hi and hi / lo == pytest.approx(math.exp(4 / (1.98719e-3 * 298.15)), rel=1e-6)   # +/- 2 kcal/mol
    assert ki_range(None) is None
    assert [format_ki(v) for v in (2e-12, 3e-8, 4e-5, 5e-2, 7.0, None)] == [
        "2 pM", "30 nM", "40 µM", "50 mM", "> 1 M (non-binder)", "N/A"]


def test_ki_is_printed_with_two_significant_digits_and_the_unit_its_rounded_number_needs():
    """696.22 nM from a score good to about 2 kcal/mol claims a precision the number does not have (UX_SPEC 8.11)."""
    assert [format_ki(v) for v in (6.9622e-7, 6.2e-6, 3.5e-13, 1.2e-4, 8.4e-3)] == ["700 nM", "6.2 µM", "0.35 pM", "120 µM", "8.4 mM"]
    assert format_ki(9.996e-7) == "1 µM" and format_ki(9.996e-4) == "1 mM" and format_ki(9.996e-10) == "1 nM"   # never "1000 nM"
    assert format_ki(0.9996) == "1000 mM"                                                                           # there is no larger unit below 1 M


def test_without_a_clustering_section_the_lowest_run_wins():
    text = ("Number of runs:                            2\n"
            "DOCKED: MODEL        1\nDOCKED: USER    Run = 1\n"
            "DOCKED: USER    Estimated Free Energy of Binding    =  -5.00 kcal/mol  [=(1)+(2)+(3)-(4)]\n"
            "DOCKED: ENDMDL\nDOCKED: MODEL        2\nDOCKED: USER    Run = 2\n"
            "DOCKED: USER    Estimated Free Energy of Binding    =  -7.25 kcal/mol  [=(1)+(2)+(3)-(4)]\n"
            "DOCKED: ENDMDL\n")
    r = parse_dlg(text)
    assert (r.best_energy, r.best_run, r.clusters, r.name) == (-7.25, 2, [], "ligand")
    assert not r.complete and r.stop_reason()["reason"] == "unknown"      # no closing line, no counters


def test_truncated_dlg_is_not_complete():
    text = real("KKFW")
    cut = text[: text.index("CLUSTERING HISTOGRAM")]
    assert is_dlg_complete(text) and not is_dlg_complete(cut)
    assert parse_dlg(cut) is not None and not parse_dlg(cut).complete    # energies exist but the engine never finished


def test_a_negative_run_time_is_still_the_engines_closing_line():
    """Run 3534a646c4d9 (28 Nov 2026): AutoDock-GPU times a job with the wall clock, a step of the clock during the job made it write
    `Run time -0.034 sec`, and the DLG, complete since 14 s before the batch ended, was flagged ADG-DLG-TRUNCATED."""
    text = real("KKFW")
    negative = re.sub(r"^Run time \S+ sec", "Run time -0.034 sec", text, flags=re.M)
    assert "Run time -0.034 sec" in negative and negative != text
    assert is_dlg_complete(negative)
    r = parse_dlg(negative)
    assert r.complete and r.run_time_s == pytest.approx(-0.034)                  # the number as the engine wrote it
    assert (r.best_energy, r.best_run, r.n_runs) == (-10.66, 9, 20) and r.stop_reason()["reason"] == "autostop"
    for written, value in (("Run time 5. sec", 5.0), ("Run time +0.5 sec", 0.5), ("Run time .25 sec", 0.25), ("Run time -12.345 sec", -12.345)):
        assert parse_dlg(re.sub(r"^Run time \S+ sec", written, text, flags=re.M)).run_time_s == pytest.approx(value)


def test_a_dlg_the_engine_is_still_writing_is_a_result_only_once_its_closing_line_is_there(tmp_path):
    """The check reads what is on disk and keeps no state: a file cut before the closing line is incomplete, the same file is
    complete as soon as the engine has written it, and a closing line that only carries a strange number does not make a cut file whole."""
    text = real("KKFW")
    cut = text[: text.index("CLUSTERING HISTOGRAM")]
    path = tmp_path / "live.dlg"
    path.write_text(cut)                                         # the runs are written, the summary is not
    assert not is_dlg_complete(path) and not parse_dlg(path).complete
    with path.open("a") as out:                                  # the engine finishes the file
        out.write(text[len(cut):])
    assert is_dlg_complete(path) and parse_dlg(path).complete
    assert not is_dlg_complete(cut + "\nRun time soon sec\n") and not is_dlg_complete(cut + "\nRun time -sec\n")


def test_not_a_docking_result():
    assert parse_dlg("hello\nworld\n") is None
    assert parse_dlg("AutoDock-GPU version: v1.6\nNumber of runs: 20\n") is None


def test_benchmark_and_scan_directory(tmp_path):
    for name in ("KKFW", "b36mers_1", "ts2"):
        (tmp_path / f"{name}.dlg").write_text(real(name))
    (tmp_path / "broken.dlg").write_text("not a dlg\n")
    scan = scan_directory(tmp_path, control="ts2")
    assert scan["control"].best_energy == -8.39 and scan["total"] == 2 and scan["hits_beating_control"] == 1
    first, second = scan["results"]
    assert (first["rank"], first["name"], first["delta_delta_g"], first["beats_control"]) == (1, "KKFW", -2.27, True)
    assert (second["name"], second["beats_control"], second["rotatable_bonds"]) == ("b36mers_1", False, 26)
    assert "delta_delta_g" not in benchmark([parse_dlg(real("KKFW"))])[0]      # no control, no comparison
