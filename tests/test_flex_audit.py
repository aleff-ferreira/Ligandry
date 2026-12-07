"""The flexibility audit against the real `rdkit-meeko` environment and the real AutoDock-GPU (UX_SPEC 5.12 golden tests).

The tests that use the worker or the binary run only with `LIGANDRY_TEST_REAL=1` (tests/real_env.py: they read `~/.ligandry`, and the
real probe docks on the GPU) and are skipped, with that reason, in a plain `pytest`; they are skipped too when the environment is not
installed (`~/.ligandry/envs/rdkit-meeko`). Every count is read from the worker's audit and checked against the written file (I2, I14),
never typed from memory: the golden values in `tests/data/flex/golden.json` are the note's measured ones, so a Meeko or RDKit upgrade
that moves a count fails here.
"""

import json
import os
import re
from pathlib import Path

import pytest

import real_env
from ligandry.engines import REGISTRY
from ligandry.prep.grid import map_types
from ligandry.prep.ligands import prepare_ligands, supplied_audit
from ligandry.prep.meeko_worker import DEFAULT_FLEXIBILITY, effective_flexibility, meeko_options, read_pdbqt
from ligandry.prep.stage import engine_file_formats
from ligandry.prep.tools import PrepError, find_tool
from ligandry.engines.base import Ligand

REAL = Path.home() / ".ligandry"
DATA = Path(__file__).parent / "data"
GOLDEN = json.loads((DATA / "flex" / "golden.json").read_text())
MOL = GOLDEN["molecules"]


def linked_prefix(tmp_path: Path) -> Path:
    prefix = tmp_path / "prefix"
    prefix.mkdir()
    for name in ("components", "envs", "bin"):
        if (REAL / name).exists():
            (prefix / name).symlink_to(REAL / name)
    return prefix


@pytest.fixture
def prefix(tmp_path):
    real_env.require()
    try:
        find_tool(REAL, "meeko-python")
    except PrepError as exc:
        pytest.skip(str(exc))
    return linked_prefix(tmp_path)


def ligand(name: str) -> Ligand:
    spec = MOL[name]
    return Ligand(name, smiles=spec.get("smiles"), sequence=spec.get("sequence"))


def prepare(prefix, tmp_path, names, flexibility=None, overrides=None, sub="out", **kw):
    return prepare_ligands([ligand(n) for n in names], tmp_path / sub, prefix, ("pdbqt",), flexibility=flexibility,
                           overrides=overrides, workers=1, **kw)


def branches(path: Path) -> int:
    return sum(1 for line in path.read_text().splitlines() if line.startswith("BRANCH"))


# ---- (a) the panel counts: written = parsed back = engine-run; every bond accounted for ------------------------------------
@pytest.mark.parametrize("name", ["benznidazole", "muscone", "adamantane", "estradiol", "tetrasalicylide", "cyclotetracontane",
                                  "pep9_KLVFFAEDV", "erythromycin_A"])
def test_golden_counts_come_from_the_written_file(prefix, tmp_path, name):
    result = prepare(prefix, tmp_path, [name])
    assert name not in result.errors, result.errors
    audit, lig = result.audits[name], result.ligands[0]
    counts, spec = audit["counts"], MOL[name]
    assert counts["free"] == spec["free"] and counts["rdkit_strict"] == spec["rdkit_strict"] and counts["torsdof"] == spec["torsdof"]
    assert sorted(audit["flags"]) == sorted(spec["flags"])
    assert branches(lig.files["pdbqt"]) == counts["free"] == result.torsions[name]              # FX-3, I2, I9: BRANCH lines, not TORSDOF
    assert counts["free"] + counts["frozen"] + counts["cut"] + counts["merged_h"] == counts["bonds"]   # I1: complete accounting
    assert counts["strict_not_written"] == sum(1 for b in audit["bonds"] if b["strict"] and b["state"] != "free")
    for bond in audit["bonds"]:                                                                 # I3: every unwritten strict rotor explained
        if bond["strict"] and bond["state"] != "free":
            assert bond["reason"] not in ("terminal", None), bond
    assert audit["drawing"]["atoms"] and audit["drawing"]["viewBox"] and audit["file"]["head"][0] == "ROOT"
    assert audit["options_hash"] and audit["options"]["meeko"] == GOLDEN["versions"]["meeko"]
    assert audit["penalty_kcal"]["per_free_bond"] * counts["free"] == pytest.approx(audit["penalty_kcal"]["total"], abs=0.01)
    if "penalty_kcal" in spec:
        assert audit["penalty_kcal"]["total"] == pytest.approx(spec["penalty_kcal"], abs=0.01)
    if "cut" in spec:
        assert counts["cut"] == spec["cut"] and audit["written"]["pseudo_atoms"] == 2 * spec["cut"]
    if "polar_h" in spec:
        assert counts["polar_h"] == spec["polar_h"]
    if "candidates" in spec:
        assert counts["candidates"] == spec["candidates"]                                      # rigid by chemistry: no flag
    if "macro_sub" in spec:
        assert any(b["reason"] == "macro_rigid" and b["sub"] == spec["macro_sub"] for b in audit["bonds"])
    assert (tmp_path / "out" / f"{name}.flex.json").is_file()
    assert json.loads((tmp_path / "out" / f"{name}.flex.json").read_text())["counts"]["free"] == counts["free"]


# ---- (a) rules of the whole set and per-molecule overrides -------------------------------------------------------------------
def test_polar_h_rule_takes_the_9mer_from_39_to_34_and_the_15mer_fits(prefix, tmp_path):
    result = prepare(prefix, tmp_path, ["pep9_KLVFFAEDV", "pep15_KLVFFAEDVRGSPWY"], flexibility={"polar_h_rotors": "frozen"})
    assert not result.errors, result.errors
    a9, a15 = result.audits["pep9_KLVFFAEDV"], result.audits["pep15_KLVFFAEDVRGSPWY"]
    assert a9["counts"]["free"] == MOL["pep9_KLVFFAEDV"]["polar_h_frozen_free"]
    assert a15["counts"]["free"] == MOL["pep15_KLVFFAEDVRGSPWY"]["polar_h_frozen_free"]
    assert a9["options"]["mode"] == "custom" and "FREEZE_NOOP" not in a9["flags"]
    frozen_by_rule = [b for b in a9["bonds"] if b["state"] == "frozen" and b["reason"] == "polar_h"]
    assert len(frozen_by_rule) == MOL["pep9_KLVFFAEDV"]["polar_h"] and all(b["overridable"] == "polar_h_rotors=flexible" for b in frozen_by_rule)
    assert a9["counts"]["candidates"] == MOL["pep9_KLVFFAEDV"]["free"]                       # what the molecule could do with defaults


def test_released_amides_are_flagged_and_rigid_mode_is_only_a_choice(prefix, tmp_path):
    amides = prepare(prefix, tmp_path, ["benznidazole"], flexibility={"amides": "flexible"}, sub="amides")
    audit = amides.audits["benznidazole"]
    assert audit["counts"]["free"] == MOL["benznidazole"]["free"] + 1 and "AMIDES_FLEXIBLE" in audit["flags"]
    assert any(b["state"] == "free" and b["reason"] == "released_amide" and b["sub"] == "amides_flexible" for b in audit["bonds"])
    rigid = prepare(prefix, tmp_path, ["benznidazole", "muscone"], flexibility={"mode": "rigid"}, sub="rigid")
    for name in ("benznidazole", "muscone"):
        audit = rigid.audits[name]
        assert audit["counts"]["free"] == 0 and audit["counts"]["torsdof"] == 0 and branches(rigid.ligands[[l.name for l in rigid.ligands].index(name)].files["pdbqt"]) == 0
        assert "RIGID_BODY" not in audit["flags"]                                                  # chosen, not silent (I5)
        assert audit["counts"]["candidates"] == MOL[name]["free"]
        user = [b for b in audit["bonds"] if b["state"] == "frozen" and b["reason"] == "user"]
        assert len(user) >= MOL[name]["free"] and all(b["sub"] == "rigid_mode" and b["overridable"] == "mode=flexible" for b in user)
    kwargs, rules = meeko_options(effective_flexibility({"mode": "rigid"}))
    assert kwargs["rigidify_bonds_smarts"] == ["[*]~[*]"] and kwargs["rigidify_bonds_indices"] == [[0, 1]]   # FX-2: Meeko's own rule, no converter flag


def test_a_rule_that_keeps_large_rings_fixed_turns_muscone_into_a_rigid_body_that_blocks(prefix, tmp_path):
    result = prepare(prefix, tmp_path, ["muscone"], flexibility={"macrocycles": "rigid"})
    audit = result.audits["muscone"]
    assert audit["counts"]["free"] == 0 and audit["counts"]["cut"] == 0
    assert "RIGID_BODY" in audit["flags"] and "MACRO_KEPT_RIGID" not in audit["flags"]          # I5: a silent zero blocks; the user's rule is named
    assert all(b["sub"] == "rigid_macrocycles" for b in audit["bonds"] if b["reason"] == "macro_rigid")


def test_freeze_noop_and_a_single_bond_freeze_through_the_bond_typer_hook(prefix, tmp_path):
    noop = prepare(prefix, tmp_path, ["benznidazole"], flexibility={"freeze": [{"smarts": "[Si]~[Si]"}]}, sub="noop")
    audit = noop.audits["benznidazole"]
    assert "FREEZE_NOOP" in audit["flags"] and audit["requested"]["freeze_ignored"][0]["reason"] == "no_match"
    assert audit["counts"]["free"] == MOL["benznidazole"]["free"]
    base = prepare(prefix, tmp_path, ["benznidazole"], sub="base").audits["benznidazole"]
    skeleton = next(b for b in base["bonds"] if b["state"] == "free" and b["reason"] == "skeleton")
    frozen = prepare(prefix, tmp_path, ["benznidazole"], overrides={"benznidazole": {"freeze": [{"atoms": [skeleton["a"], skeleton["b"]]}]}}, sub="pair")
    audit = frozen.audits["benznidazole"]
    assert audit["counts"]["free"] == MOL["benznidazole"]["free"] - 1
    bond = next(b for b in audit["bonds"] if (b["a"], b["b"]) == (skeleton["a"], skeleton["b"]))
    assert bond["state"] == "frozen" and bond["reason"] == "user" and bond["sub"] == "pair" and bond["overridable"] == "unfreeze"
    assert audit["requested"]["freeze_applied"] == [{"kind": "pair", "atoms": [skeleton["a"], skeleton["b"]]}]
    again = prepare(prefix, tmp_path, ["benznidazole"], overrides={"benznidazole": {"freeze": [{"atoms": [skeleton["a"], skeleton["b"]]}, {"smarts": "[Si]~[Si]"}]}}, sub="pair2")
    assert "FREEZE_NOOP" in again.audits["benznidazole"]["flags"]


def test_invalid_smarts_is_refused_with_its_code(prefix, tmp_path):
    result = prepare(prefix, tmp_path, ["benznidazole"], flexibility={"freeze": [{"smarts": "[*]-["}]})
    assert result.codes["benznidazole"] == "INVALID_SMARTS" and "benznidazole" not in result.audits
    assert not list((tmp_path / "out").glob("*.pdbqt"))


# ---- (b) fault injection: a failure is a failure, never a rigid file (FX-12) ----------------------------------------------------
def test_a_meeko_failure_writes_no_file_and_no_rigid_fallback(prefix, tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_FAULT", "meeko_raise")
    result = prepare(prefix, tmp_path, ["benznidazole"])
    assert result.codes["benznidazole"] == "PREP_FAILED" and "injected fault" in result.errors["benznidazole"]
    assert "benznidazole" not in result.audits and not list((tmp_path / "out").glob("*.pdbqt")) and not list((tmp_path / "out").glob("*.flex.json"))
    assert "pdbqt" not in result.ligands[0].files


def test_a_parse_back_mismatch_fails_the_molecule(prefix, tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_FAULT", "mismatch")
    result = prepare(prefix, tmp_path, ["benznidazole"])
    assert result.codes["benznidazole"] == "AUDIT_MISMATCH" and "BRANCH" in result.errors["benznidazole"]
    assert not list((tmp_path / "out").glob("*.pdbqt"))


# ---- (d) supplied PDBQT files are audited at intake, never regenerated (I5, I7) ----------------------------------------------------
def rigid_converter_file(path: Path, smiles: str) -> Path:
    """What a converter's rigid option writes: atoms in a single ROOT, no BRANCH, TORSDOF 0 (Open Babel keeps no SMILES;
    this one carries Meeko's REMARK so the structure can be counted)."""
    lines = [f"REMARK SMILES {smiles}", "ROOT"]
    for i in range(1, 21):
        lines.append(f"ATOM  {i:5d}  C   LIG A   1    {i * 1.5:8.3f}{0.0:8.3f}{0.0:8.3f}  1.00  0.00    +0.000 C ")
    lines += ["ENDROOT", "TORSDOF 0"]
    path.write_text("\n".join(lines) + "\n")
    return path


def test_supplied_files_get_the_intake_audit(prefix, tmp_path):
    rigid = rigid_converter_file(tmp_path / "rigid.pdbqt", MOL["benznidazole"]["smiles"])
    ligs = [Ligand("rigid", path=rigid), Ligand("meeko", path=DATA / "benznidazole_prepared.pdbqt")]
    result = prepare_ligands(ligs, tmp_path / "out", prefix, ("pdbqt",), workers=1)
    assert not result.errors
    r = result.audits["rigid"]
    assert r["flags"] == ["RIGID_BODY", "SUPPLIED_FILE_UNAUDITED"] and r["counts"]["free"] == 0
    assert r["counts"]["candidates"] == MOL["benznidazole"]["free"] and r["supplied"]["candidate_source"] == "remark_smiles"
    assert r["source"]["kind"] == "supplied_pdbqt" and r["options_hash"].startswith("supplied:")
    m = result.audits["meeko"]
    assert m["flags"] == ["SUPPLIED_FILE_UNAUDITED"] and m["counts"]["free"] == MOL["benznidazole"]["free"]
    assert result.ligands[0].files["pdbqt"] == rigid and result.ligands[1].files["pdbqt"] == DATA / "benznidazole_prepared.pdbqt"   # never regenerated
    assert not (tmp_path / "out" / "rigid.pdbqt").exists()
    plain = supplied_audit("x", rigid, None, None)
    assert plain["flags"] == ["SUPPLIED_FILE_UNAUDITED"]                                       # without a structure the two cases look the same (5.9)


# ---- (c) the static check: no converter rigid flag anywhere in preparation or planning code (U4) --------------------------------
def test_no_rigid_converter_flag_in_preparation_or_planning_code():
    root = Path(__file__).parent.parent / "ligandry"
    offenders = []
    for path in list((root / "prep").glob("*.py")) + list((root / "plan").glob("*.py")) + [root / "record.py", root / "api" / "plan.py"]:
        text = path.read_text()
        for match in re.finditer(r"(?<![\w-])(-xr|--rigid)(?![\w-])", text):
            offenders.append(f"{path.name}:{text[:match.start()].count(chr(10)) + 1}")
    assert offenders == []


# ---- (e) the real binary names its own limit: N docks, N+1 is refused with the engine's message (I6, FX-5) -----------------------
@pytest.fixture
def autodock(prefix):
    health = REGISTRY["autodock-gpu"].health(REAL)
    if not health.ok:
        pytest.skip(f"AutoDock-GPU is not runnable here: {health.message}")
    return prefix


def test_real_probe_finds_the_torsion_and_atom_ceilings_and_stores_them(autodock, tmp_path):
    from ligandry.plan import limits as L
    data = tmp_path / "data"
    found = L.engine_limits(autodock, data, "autodock-gpu", probe=True)
    assert found.source == "probe" and found.verified and found.max_torsions > 0 and found.max_atoms > found.max_torsions
    assert found.max_atom_types > 0 and found.atom_types_source in ("headers", "table")
    assert any("engine said" in n and "too many rotatable bonds" in n for n in found.notes)
    assert L.load_limits(data, "autodock-gpu").to_dict() == found.to_dict()                    # stored under the data dir
    engine = REGISTRY["autodock-gpu"]
    exe = engine.detect(autodock).executable
    n = found.max_torsions
    log, results = L.run_probe_batch(exe, engine.environment(autodock), tmp_path / "probe", {"fits": L.chain_pdbqt(n), "over": L.chain_pdbqt(n + 1)})
    assert results["fits"]["torsions"] == n and results["over"] is None                        # N+1 BRANCH lines: no DLG
    assert f"more than {n}" in log and "too many rotatable bonds" in log                        # the engine's own words, not "no DLG"
    assert sum(1 for l in L.chain_pdbqt(n + 1).splitlines() if l.startswith("BRANCH")) == n + 1


# ---- what each engine reads, and the glue types the grid builder drops (UX_SPEC 5.8, 11.6) ----------------------------------------
def test_gnina_reads_the_audited_pdbqt_whenever_settings_differ_from_defaults():
    gnina = REGISTRY["gnina"]
    assert engine_file_formats(gnina, effective_flexibility(), {}, {})[0] == "sdf"
    assert engine_file_formats(gnina, effective_flexibility({"polar_h_rotors": "frozen"}), {}, {})[0] == "pdbqt"
    assert engine_file_formats(gnina, effective_flexibility(), {"x": {"mode": "rigid"}}, {})[0] == "pdbqt"
    assert engine_file_formats(gnina, effective_flexibility(), {}, {"gnina": "pdbqt"})[0] == "pdbqt"
    assert engine_file_formats(REGISTRY["autodock-gpu"], effective_flexibility(), {}, {}) == ("pdbqt",)


def test_grid_builder_drops_meeko_glue_types():
    assert map_types(["C", "CG0", "G0", "A", "CG1", "G1", "HD"]) == ["A", "C", "HD"]
    assert DEFAULT_FLEXIBILITY["mode"] == "flexible"
