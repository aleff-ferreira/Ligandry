from pathlib import Path

import pytest

from ligandry.prep.receptor import has_hydrogens, prepare_receptor
from ligandry.prep.tools import PrepError, find_tool

DATA = Path(__file__).parent / "data"
FRAGMENT_PDB = DATA / "receptor_fragment.pdb"          # residues 1-10 of the thesis receptor, heavy atoms only
FRAGMENT_PDBQT = DATA / "receptor_fragment.pdbqt"


def atom(name, element, serial=1):
    return f"ATOM  {serial:5d} {name:<4s} ALA A   1       0.000   0.000   0.000  1.00  0.00          {element:>2s}\n"


def test_has_hydrogens_by_element_column_or_atom_name(tmp_path):
    assert not has_hydrogens(FRAGMENT_PDB)
    full = tmp_path / "full.pdb"
    full.write_text(atom("N", "N") + atom("CA", "C") + atom("H", "H") + atom("HA", "H"))
    assert has_hydrogens(full)
    no_element = tmp_path / "noelem.pdb"
    no_element.write_text("".join(f"ATOM  {i:5d} {n:<4s} ALA A   1       0.000   0.000   0.000  1.00  0.00\n"
                                  for i, n in enumerate(["N", "CA", "HA", "HB1"], 1)))
    assert has_hydrogens(no_element)
    empty = tmp_path / "empty.pdb"
    empty.write_text("")
    assert not has_hydrogens(empty)


def test_pdbqt_input_is_used_as_is(tmp_path):
    out = prepare_receptor(FRAGMENT_PDBQT, tmp_path / "out", tmp_path / "no-tools")
    assert out == tmp_path / "out" / "receptor_fragment.pdbqt" and out.read_text() == FRAGMENT_PDBQT.read_text()


def test_other_formats_are_rejected(tmp_path):
    (tmp_path / "x.mol2").write_text("")
    with pytest.raises(PrepError, match=r"\.pdb or \.pdbqt"):
        prepare_receptor(tmp_path / "x.mol2", tmp_path / "out", tmp_path)


def test_missing_tools_name_the_component_to_install(tmp_path):
    with pytest.raises(PrepError, match="ligandry install --with rdkit-meeko"):
        prepare_receptor(FRAGMENT_PDB, tmp_path / "out", tmp_path / "empty-prefix")


def real(tool):
    try:
        return find_tool(Path.home() / ".ligandry", tool)
    except PrepError:
        pytest.skip(f"{tool} is not installed in ~/.ligandry")


def test_real_chain_protonates_and_assigns_autodock_types(tmp_path):
    real("pdb2pqr"), real("mk_prepare_receptor")
    logs = []
    out = prepare_receptor(FRAGMENT_PDB, tmp_path / "out", Path.home() / ".ligandry", log=logs.append)
    lines = [l for l in out.read_text().splitlines() if l.startswith(("ATOM", "HETATM"))]
    types = {l[77:].strip() for l in lines}
    assert any("protonating with PDB2PQR" in l for l in logs)
    assert "HD" in types and {"C", "N", "OA"} <= types                 # polar hydrogens present, AutoDock types assigned
    assert len(lines) > 81                                             # more atoms than the heavy-atom input
    assert (tmp_path / "out" / "receptor_fragment_h.pdb").is_file()
