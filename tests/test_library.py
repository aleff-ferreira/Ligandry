import io
import tarfile
import zipfile
from pathlib import Path

import pytest

from ligandry.library import LibraryError, UnsafeArchive, detect_format, ingest, parse_fasta, read_smiles

DATA = Path(__file__).parent / "data" / "library"          # Trypanocidal reference drugs and b36mers peptide fragments
DRUGS = ["Benznidazole", "Nifurtimox", "Fexinidazole", "Clomipramine", "TR_Inhibitor_Lead1"]


def test_smiles_file(tmp_path):
    lib = ingest([DATA / "trypanocidal_drugs.smi"], tmp_path)
    assert [l.name for l in lib.ligands] == DRUGS and lib.molecule_class == "small_molecule"
    assert lib.ligands[0].smiles == "C1=CC(=CC=C1CNC(=O)CN2C=NC(=N2)[N+](=O)[O-])C" and not lib.ligands[0].files


def test_smiles_variants(tmp_path):
    f = tmp_path / "x.smi"
    f.write_text("# comment\nSMILES,name\nCCO, ethanol\nc1ccccc1\tbenzene ring\nCC(=O)O\n")
    assert read_smiles(f) == [("CCO", "ethanol"), ("c1ccccc1", "benzene ring"), ("CC(=O)O", None)]
    assert [(l.name, l.smiles) for l in ingest([f], tmp_path / "s").ligands] == [
        ("ethanol", "CCO"), ("benzene_ring", "c1ccccc1"), ("x_3", "CC(=O)O")]      # the whole name, not its first word (F047); unnamed rows are numbered


def test_sdf_is_split_into_one_staged_file_per_compound(tmp_path):
    lib = ingest([DATA / "trypanocidal_drugs.sdf"], tmp_path)
    assert [l.name for l in lib.ligands] == DRUGS and all(m["is_3d"] for m in lib.meta.values())
    for lig in lib.ligands:
        text = lig.files["sdf"].read_text()
        assert text.splitlines()[0] == lig.name and text.count("$$$$") == 1 and text.rstrip().endswith("$$$$")
    assert lib.ligands[0].path == lib.ligands[0].files["sdf"]


def test_mol2_is_split_at_molecule_blocks(tmp_path):
    lib = ingest([DATA / "trypanocidal_drugs.mol2"], tmp_path)
    assert [l.name for l in lib.ligands] == DRUGS
    assert all(l.files["mol2"].read_text().startswith("@<TRIPOS>MOLECULE") for l in lib.ligands)


def test_fasta_becomes_peptide_ligands(tmp_path):
    lib = ingest([DATA / "b36mers.fasta"], tmp_path)
    assert lib.molecule_class == "peptide" and len(lib.ligands) == 10
    assert lib.ligands[0].name == "fragment_1" and lib.ligands[0].sequence == "MNVFFM" and not lib.ligands[0].files
    assert lib.errors == []


def test_fasta_rejects_nonstandard_residues_per_entry(tmp_path):
    f = tmp_path / "p.fa"
    f.write_text(">good\nACDE\n>bad\nACXE\n>empty\n\n>also_good\nklm\n")
    lib = ingest([f], tmp_path / "s")
    assert [(l.name, l.sequence) for l in lib.ligands] == [("good", "ACDE"), ("also_good", "KLM")]
    assert any("bad" in e and "X" in e for e in lib.errors)
    assert parse_fasta("ACDE\nFG\n") == [("peptide", "ACDEFG")]


def test_names_are_unique_and_filesystem_safe(tmp_path):
    f = tmp_path / "lib.sdf"
    rec = "{}\n  tool\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0\nM  END\n$$$$\n"
    f.write_text(rec.format("my/ligand 1") + rec.format("my/ligand 1") + rec.format(""))
    lib = ingest([f], tmp_path / "s")
    assert [l.name for l in lib.ligands] == ["my_ligand_1", "my_ligand_1__2", "lib_3"]            # `my/ligand 1` whole (F047), the repeat numbered
    assert all("/" not in l.name and l.files["sdf"].parent == tmp_path / "s" for l in lib.ligands)


def test_blank_title_falls_back_to_a_name_property(tmp_path):
    f = tmp_path / "lib.sdf"
    f.write_text("\n  tool\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    1.0000 C   0  0\nM  END\n"
                 "> <ID>\nCMPD-42\n\n$$$$\n")
    (lig,) = ingest([f], tmp_path / "s").ligands
    assert lig.name == "CMPD-42"


def test_format_detection():
    assert detect_format("", "x.SDF") == "sdf" and detect_format("", "x.fa") == "fasta"
    assert detect_format("M  END\n$$$$\n") == "sdf" and detect_format("@<TRIPOS>MOLECULE\n") == "mol2"
    assert detect_format(">p1\nACDE\n", "list.txt") == "fasta"                       # FASTA saved as .txt
    assert detect_format("ROOT\nTORSDOF 3\n", "x.pdb") == "pdbqt"                    # PDBQT saved under a .pdb name
    assert detect_format("CC(=O)Oc1ccccc1C(=O)O aspirin\n") == "smi"
    assert detect_format("", "x.tar.gz") == "archive"
    with pytest.raises(LibraryError):
        detect_format("zzz")


def test_single_structure_files_are_copied_into_staging(tmp_path):
    src = tmp_path / "in" / "My Lig.pdbqt"
    src.parent.mkdir()
    src.write_text("ROOT\nENDROOT\nTORSDOF 0\n")
    lib = ingest([src], tmp_path / "s")
    (lig,) = lib.ligands
    assert lig.name == "My_Lig" and lig.files["pdbqt"].parent == tmp_path / "s" and lib.molecule_class == "pre_prepared"       # F047: not cut at the blank


def test_missing_and_unknown_inputs_are_reported_not_fatal(tmp_path):
    junk = tmp_path / "junk.bin"
    junk.write_text("zzz")
    lib = ingest([tmp_path / "nope.sdf", junk, DATA / "trypanocidal_drugs.smi"], tmp_path / "s")
    assert len(lib.ligands) == 5 and len(lib.errors) == 2


# ---- archives ------------------------------------------------------------------------------------
def make_zip(path: Path, entries: dict) -> Path:
    with zipfile.ZipFile(path, "w") as zf:
        for name, text in entries.items():
            zf.writestr(name, text)
    return path


def test_zip_archive_is_unpacked_and_ingested(tmp_path):
    z = make_zip(tmp_path / "lib.zip", {"a/one.smi": "CCO ethanol\n", "two.smi": "CCN ethylamine\n"})
    lib = ingest([z], tmp_path / "s")
    assert sorted(l.name for l in lib.ligands) == ["ethanol", "ethylamine"]


def test_zip_slip_is_refused(tmp_path):
    z = make_zip(tmp_path / "evil.zip", {"../../evil.smi": "CCO x\n"})
    with pytest.raises(UnsafeArchive, match="path traversal"):
        ingest([z], tmp_path / "s")
    assert not (tmp_path / "evil.smi").exists()


def test_tar_gz_works_and_links_are_refused(tmp_path):
    good = tmp_path / "lib.tar.gz"
    with tarfile.open(good, "w:gz") as tf:
        data = b"CCO ethanol\n"
        info = tarfile.TarInfo("x.smi")
        info.size = len(data)
        tf.addfile(info, io.BytesIO(data))
    assert [l.name for l in ingest([good], tmp_path / "s").ligands] == ["ethanol"]
    evil = tmp_path / "evil.tar"
    with tarfile.open(evil, "w") as tf:
        link = tarfile.TarInfo("link.smi")
        link.type, link.linkname = tarfile.SYMTYPE, "/etc/passwd"
        tf.addfile(link)
    with pytest.raises(UnsafeArchive, match="link"):
        ingest([evil], tmp_path / "s2")


def test_not_really_an_archive_is_recorded(tmp_path):
    fake = tmp_path / "fake.zip"
    fake.write_text("not a zip")
    lib = ingest([fake], tmp_path / "s")
    assert lib.ligands == [] and "not a zip or tar archive" in lib.errors[0]
