"""Synthetic structures and fixtures shared by the B2 regression tests (target preparation, pockets, grids, uploads).

PDB text is built column by column so a test can say exactly which residue, chain or coordinate it needs. The fixtures
point `LIGANDRY_HOME` and `LIGANDRY_DATA` at temporary folders: the owner's real installation is never touched.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

import pytest

import real_env
from ligandry.api import session
from ligandry.api.app import app

DATA = Path(__file__).parent / "data"
FRAGMENT = DATA / "receptor_fragment.pdb"
COFACTOR = DATA / "cofactor_fixture.pdb"
REAL_HOME = Path.home() / ".ligandry"

# imidazole ring of the histidine of tests/test_prep_receptor.py::_his_zn_pdb, with its NE2 near a zinc at (0, 2.8, 2.2)
HIS_ATOMS: Sequence[Tuple[str, float, float, float, str]] = (
    ("N", -1.000, -4.000, 4.500, "N"), ("CA", 0.000, -3.500, 4.500, "C"), ("C", 1.000, -4.500, 4.500, "C"),
    ("O", 2.000, -4.500, 4.500, "O"), ("CB", 0.000, -2.200, 4.500, "C"), ("CG", 0.000, -1.100, 3.500, "C"),
    ("ND1", 0.000, -1.150, 2.130, "N"), ("CD2", 0.000, 0.180, 3.850, "C"), ("CE1", 0.000, 0.050, 1.650, "C"),
    ("NE2", 0.000, 0.860, 2.690, "N"))
ALA_ATOMS: Sequence[Tuple[str, float, float, float, str]] = (
    ("N", 0.000, 0.000, 0.000, "N"), ("CA", 1.450, 0.000, 0.000, "C"), ("C", 2.000, 1.400, 0.000, "C"),
    ("O", 1.300, 2.400, 0.000, "O"), ("CB", 2.000, -0.800, 1.200, "C"))


def pdb_atom(serial: int, name: str, resname: str, chain: str, resseq: int, x: float, y: float, z: float, element: str,
             record: str = "ATOM", icode: str = " ", occ: float = 1.0, altloc: str = " ") -> str:
    """One ATOM/HETATM line in the columns the PDB format defines (the chain is one letter, the number fits four digits)."""
    nm = f" {name:<3s}" if len(name) < 4 and not name[:1].isdigit() else f"{name:<4s}"
    return (f"{record:<6s}{serial % 100000:5d} {nm[:4]}{altloc}{resname:>3s} {chain[:1]:1s}{resseq:4d}{icode}   "
            f"{x:8.3f}{y:8.3f}{z:8.3f}{occ:6.2f}{0.0:6.2f}          {element:>2s}")


def residue_lines(resname: str, chain: str, resseq: int, atoms: Sequence[Tuple[str, float, float, float, str]],
                  origin: Tuple[float, float, float] = (0.0, 0.0, 0.0), serial0: int = 1, record: str = "ATOM") -> List[str]:
    return [pdb_atom(serial0 + i, n, resname, chain, resseq, x + origin[0], y + origin[1], z + origin[2], e, record=record)
            for i, (n, x, y, z, e) in enumerate(atoms)]


def his_pdb(chain: str = "A", resseqs: Iterable[int] = (11,), with_zinc: bool = False, others: Sequence[Tuple[int, str]] = ()) -> str:
    """A small chain: the listed histidines (and `others`, (resseq, resname) of alanine-like residues), 3 A apart along x,
    one zinc beside the first histidine when asked. Heavy atoms only, so PDB2PQR would add the hydrogens."""
    lines: List[str] = []
    residues = sorted([(n, "HIS") for n in resseqs] + [(n, rn) for n, rn in others])
    for i, (resseq, resname) in enumerate(residues):
        atoms = HIS_ATOMS if resname == "HIS" else ALA_ATOMS
        lines += residue_lines(resname, chain, resseq, atoms, origin=(12.0 * i, 0.0, 0.0), serial0=len(lines) + 1)
    lines.append("TER")
    if with_zinc:
        lines.append(pdb_atom(len(lines) + 1, "ZN", "ZN", chain, 301, 0.0, 2.8, 2.2, "Zn", record="HETATM"))
    lines.append("END")
    return "\n".join(lines) + "\n"


def fragment_plus_his(resseq: int = 11, chain: str = "A") -> str:
    """The 10-residue fragment of the tests (chain A) with one histidine after it."""
    body = [l for l in FRAGMENT.read_text().splitlines() if l.startswith("ATOM")]
    his = residue_lines("HIS", chain, resseq, HIS_ATOMS, origin=(66.0, 68.0, 100.0), serial0=len(body) + 1)
    return "\n".join(body + his + ["TER", "END"]) + "\n"


# ---- fixtures -----------------------------------------------------------------------------------------------------
@pytest.fixture
def home(tmp_path, monkeypatch):
    """A scratch software prefix and data folder: the owner's real ones are never touched."""
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return tmp_path / "home"


@pytest.fixture
def client(home):
    return session.make_client(app)


def upload_text(client, text: str, filename: str = "x.pdb", name: Optional[str] = None):
    data = {"name": name} if name else {}
    return client.post("/api/receptors", files={"file": (filename, text.encode())}, data=data)


def real_worker_python() -> Path:
    """The rdkit-meeko interpreter of ~/.ligandry (read-only), which reads mmCIF with gemmi; the test is skipped without it,
    and unless `LIGANDRY_TEST_REAL=1` (tests/real_env.py)."""
    real_env.require()
    path = REAL_HOME / "envs" / "rdkit-meeko" / "bin" / "python"
    if not path.exists():
        pytest.skip("the rdkit-meeko environment is not installed in ~/.ligandry")
    return path


def mmcif_text(atoms: Sequence[Dict[str, object]], name: str = "fx") -> str:
    """mmCIF text for atoms given as dicts: chain (auth_asym_id, any length), resseq (auth_seq_id, any integer), resname,
    name, element, x, y, z, optional record ('ATOM' or 'HETATM'), icode, occ, model. gemmi reads the author ids."""
    head = ["data_" + name, "_entry.id " + name, "loop_", "_atom_site.group_PDB", "_atom_site.id", "_atom_site.type_symbol",
            "_atom_site.label_atom_id", "_atom_site.label_alt_id", "_atom_site.label_comp_id", "_atom_site.label_asym_id",
            "_atom_site.label_entity_id", "_atom_site.label_seq_id", "_atom_site.pdbx_PDB_ins_code", "_atom_site.Cartn_x",
            "_atom_site.Cartn_y", "_atom_site.Cartn_z", "_atom_site.occupancy", "_atom_site.B_iso_or_equiv",
            "_atom_site.auth_seq_id", "_atom_site.auth_comp_id", "_atom_site.auth_asym_id", "_atom_site.auth_atom_id",
            "_atom_site.pdbx_PDB_model_num"]
    rows = []
    for i, a in enumerate(atoms, 1):
        chain = str(a["chain"])
        rows.append(f"{a.get('record', 'ATOM')} {i} {a['element']} {a['name']} . {a['resname']} {chain} 1 {a['resseq']} "
                    f"{a.get('icode') or '?'} {a['x']:.3f} {a['y']:.3f} {a['z']:.3f} {a.get('occ', 1.0):.2f} 20.00 "
                    f"{a['resseq']} {a['resname']} {chain} {a['name']} {a.get('model', 1)}")
    return "\n".join(head + rows) + "\n"


def atom_dicts(resname: str, chain: str, resseq: int, atoms: Sequence[Tuple[str, float, float, float, str]],
               origin: Tuple[float, float, float] = (0.0, 0.0, 0.0), record: str = "ATOM", **extra) -> List[Dict[str, object]]:
    return [{"chain": chain, "resseq": resseq, "resname": resname, "name": n, "element": e, "record": record,
             "x": x + origin[0], "y": y + origin[1], "z": z + origin[2], **extra} for n, x, y, z, e in atoms]


def read_json(path: Path):
    return json.loads(Path(path).read_text())
