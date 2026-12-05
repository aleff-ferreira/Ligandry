import stat
from pathlib import Path

import pytest

import real_env
from ligandry.prep.receptor import has_hydrogens, histidine_states, normalize_waters_to_hoh, prepare_receptor, protonate_pdb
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
    real_env.require()                                  # the owner's PDB2PQR and Meeko: only with LIGANDRY_TEST_REAL=1 (tests/real_env.py)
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


def _make_standin(home: Path, pdb2pqr_code: str, meeko_code: str | None = None) -> Path:
    bin_dir = home / "envs" / "rdkit-meeko" / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    p2p = bin_dir / "pdb2pqr"
    p2p.write_text("#!/usr/bin/env python3\n" + pdb2pqr_code)
    p2p.chmod(p2p.stat().st_mode | stat.S_IEXEC)
    mk = bin_dir / "mk_prepare_receptor.py"
    mk.write_text("#!/usr/bin/env python3\n" + (meeko_code or """
import sys
args = sys.argv[1:]
pdb = args[args.index('--read_pdb') + 1]
stem = args[args.index('-o') + 1]
out = []
for l in open(pdb).read().splitlines():
    if l.startswith(('ATOM', 'HETATM')):
        if l[17:20].strip() == 'WAT':
            raise SystemExit('WAT not in residue_templates')
        el = l[76:78].strip() or l[12:16].strip()[:1]
        t = {'H': 'HD', 'O': 'OA', 'N': 'N', 'C': 'C', 'S': 'SA', 'Zn': 'Zn'}.get(el, el)
        out.append(l[:66].ljust(66) + '    0.000 ' + t)
open(stem + '.pdbqt', 'w').write('\\n'.join(out) + '\\n')
"""))
    mk.chmod(mk.stat().st_mode | stat.S_IEXEC)
    return home


def test_keep_waters_omits_drop_water_and_normalizes_wat_to_hoh(tmp_path):
    pdb = tmp_path / "with_wat.pdb"
    pdb.write_text(
        FRAGMENT_PDB.read_text().replace("END", "")
        + "HETATM  100  O   HOH A 501      80.000  70.000 104.390  1.00 20.00           O\nEND\n"
    )
    home = _make_standin(tmp_path / "home", """
import sys
args = sys.argv[1:]
assert '--drop-water' not in args
out = args[args.index('--pdb-output') + 1]
src = args[-2]
lines = [l for l in open(src).read().splitlines() if l.startswith(('ATOM', 'HETATM'))]
kept = []
for l in lines:
    if l[17:20].strip() == 'HOH':
        kept.append('HETATM  100  OW  WAT A 501      80.000  70.000 104.390  1.00 20.00           O  ')
        kept.append('HETATM  101  HW  WAT A 501      80.800  70.000 104.390  1.00  0.00           H  ')
        kept.append('HETATM  102  HW  WAT A 501      79.600  69.200 104.390  1.00  0.00           H  ')
    else:
        kept.append(l)
        kept.append('ATOM      0  H   ' + l[17:30] + l[30:54] + '  1.00  0.00           H')
open(out, 'w').write('\\n'.join(kept) + '\\nEND\\n')
open(args[-1], 'w').write('')
""")
    out = prepare_receptor(pdb, tmp_path / "out", home, keep_waters=True)
    h_text = (tmp_path / "out" / "with_wat_h.pdb").read_text()
    assert "WAT" not in h_text
    assert " O   HOH A 501" in h_text and " H1  HOH A 501" in h_text and " H2  HOH A 501" in h_text
    pdbqt_lines = [l for l in out.read_text().splitlines() if "HOH" in l]
    assert len(pdbqt_lines) == 3
    assert any(l.endswith("OA") for l in pdbqt_lines) and sum(1 for l in pdbqt_lines if l.endswith("HD")) == 2


def test_real_chain_keep_waters_with_zinc_and_hoh(tmp_path):
    real("pdb2pqr"), real("mk_prepare_receptor")
    pdb = tmp_path / "zn_wat.pdb"
    lines = [l for l in FRAGMENT_PDB.read_text().splitlines() if not l.startswith("END")]
    lines += [
        "TER",
        "HETATM  100 ZN    ZN A 301      80.000  70.000 102.000  1.00 20.00          ZN",
        "HETATM  101  O   HOH A 501      80.000  70.000 104.390  1.00 20.00           O",
        "END",
    ]
    pdb.write_text("\n".join(lines) + "\n")
    out = prepare_receptor(pdb, tmp_path / "out", Path.home() / ".ligandry", keep_waters=True)
    hoh_lines = [l for l in out.read_text().splitlines() if "HOH A 501" in l]
    assert len(hoh_lines) == 3
    assert {l[77:].strip() for l in hoh_lines} == {"OA", "HD"}


def _his_zn_pdb(path: Path) -> Path:
    # Real imidazole ring coordinates near ZN at (0, 0, 0), NE2 at (0, 0, 2.27)
    path.write_text(
        "ATOM      1  N   HIS M 222      -1.000  -4.000   4.500  1.00 20.00           N\n"
        "ATOM      2  CA  HIS M 222       0.000  -3.500   4.500  1.00 20.00           C\n"
        "ATOM      3  C   HIS M 222       1.000  -4.500   4.500  1.00 20.00           C\n"
        "ATOM      4  O   HIS M 222       2.000  -4.500   4.500  1.00 20.00           O\n"
        "ATOM      5  CB  HIS M 222       0.000  -2.200   4.500  1.00 20.00           C\n"
        "ATOM      6  CG  HIS M 222       0.000  -1.100   3.500  1.00 20.00           C\n"
        "ATOM      7  ND1 HIS M 222       0.000  -1.150   2.130  1.00 20.00           N\n"
        "ATOM      8  CD2 HIS M 222       0.000   0.180   3.850  1.00 20.00           C\n"
        "ATOM      9  CE1 HIS M 222       0.000   0.050   1.650  1.00 20.00           C\n"
        "ATOM     10  NE2 HIS M 222       0.000   0.860   2.690  1.00 20.00           N\n"
        "TER\n"
        "HETATM   11 ZN    ZN M 301       0.000   2.800   2.200  1.00 20.00          ZN\n"
        "END\n"
    )
    return path


def test_metal_coordinating_histidine_flip_is_restored_and_warned(tmp_path):
    pdb = _his_zn_pdb(tmp_path / "his_zn.pdb")
    # Simulate PDB2PQR flipping ND1<->CD2 and NE2<->CE1 and assigning HIE
    home = _make_standin(tmp_path / "home", """
import sys
args = sys.argv[1:]
out = args[args.index('--pdb-output') + 1]
src = args[-2]
lines = []
for l in open(src).read().splitlines():
    if l.startswith('END'):
        continue
    if l.startswith(('ATOM', 'HETATM')) and l[17:20].strip() == 'HIS':
        aname = l[12:16].strip()
        if aname == 'ND1':
            l = l[:30] + '   0.000   0.180   3.850' + l[54:]
        elif aname == 'CD2':
            l = l[:30] + '   0.000  -1.150   2.130' + l[54:]
        elif aname == 'NE2':
            l = l[:30] + '   0.000   0.050   1.650' + l[54:]
        elif aname == 'CE1':
            l = l[:30] + '   0.000   0.860   2.690' + l[54:]
        l = l[:17] + 'HIE' + l[20:]
    lines.append(l)
lines.append('ATOM     12  HE2 HIE M 222       0.000  -0.200   0.700  1.00  0.00           H  ')
lines.append('END')
open(out, 'w').write('\\n'.join(lines) + '\\n')
open(args[-1], 'w').write('')
""")
    warnings = []
    out_h = protonate_pdb(pdb, tmp_path / "out", home, metal_warnings=warnings)
    assert len(warnings) == 1 and warnings[0]["code"] == "T-HIS-METAL-FLIP"
    assert histidine_states(out_h) == {"M:222": "HID"}
    ne2_line = [l for l in out_h.read_text().splitlines() if l.startswith("ATOM") and l[12:16].strip() == "NE2"][0]
    x, y, z = float(ne2_line[30:38]), float(ne2_line[38:46]), float(ne2_line[46:54])
    dist_zn = ((x - 0.0) ** 2 + (y - 2.8) ** 2 + (z - 2.2) ** 2) ** 0.5
    assert dist_zn < 2.1  # restored original NE2 coordinates (distance ~2.00 A to ZN)


def test_metal_coordinating_histidine_protonation_clash_is_fixed(tmp_path):
    pdb = _his_zn_pdb(tmp_path / "his_clash.pdb")
    home = _make_standin(tmp_path / "home", """
import sys
args = sys.argv[1:]
out = args[args.index('--pdb-output') + 1]
src = args[-2]
lines = []
for l in open(src).read().splitlines():
    if l.startswith('END'):
        continue
    if l.startswith(('ATOM', 'HETATM')) and l[17:20].strip() == 'HIS':
        l = l[:17] + 'HIE' + l[20:]
    lines.append(l)
lines.append('ATOM     12  HE2 HIE M 222       0.000   1.700   2.300  1.00  0.00           H  ')
lines.append('END')
open(out, 'w').write('\\n'.join(lines) + '\\n')
open(args[-1], 'w').write('')
""")
    warnings = []
    out_h = protonate_pdb(pdb, tmp_path / "out", home, metal_warnings=warnings)
    assert len(warnings) == 1 and warnings[0]["code"] == "T-HIS-METAL-CLASH"
    assert histidine_states(out_h) == {"M:222": "HID"}


def test_stage_prepare_inputs_propagates_keep_waters_and_histidines(tmp_path):
    from ligandry.engines.base import Box, Engine, EngineStatus, Ligand
    from ligandry.prep.stage import prepare_inputs

    class FakeDock(Engine):
        id, name, component = "fakedock", "FakeDock", "fakedock"
        capabilities = frozenset({"needs_pdbqt", "returns_pose"})
        receptor_format = "pdbqt"
        ligand_formats = ("pdbqt",)

        def detect(self, prefix):
            return EngineStatus(True, version="1.0", executable=Path("/bin/true"))

        def schema(self):
            return {"type": "object", "properties": {}}

        def build_command(self, job, executable):
            return [str(executable)]

        def parse(self, job, stdout):
            raise NotImplementedError

    home = _make_standin(tmp_path / "home", """
import sys
args = sys.argv[1:]
assert '--drop-water' not in args
out = args[args.index('--pdb-output') + 1]
src = args[-2]
lines = [l for l in open(src).read().splitlines() if l.startswith(('ATOM', 'HETATM'))]
extra = []
for l in lines:
    if l[17:20].strip() == 'HOH':
        extra.append('HETATM    0  OW  WAT ' + l[21:27] + l[27:54] + '  1.00  0.00           O')
        extra.append('HETATM    0  HW  WAT ' + l[21:27] + l[27:54] + '  1.00  0.00           H')
        extra.append('HETATM    0  HW  WAT ' + l[21:27] + l[27:54] + '  1.00  0.00           H')
    else:
        extra.append(l)
        extra.append('ATOM      0  H   ' + l[17:30] + l[30:54] + '  1.00  0.00           H')
open(out, 'w').write('\\n'.join(extra) + '\\nEND\\n')
open(args[-1], 'w').write('')
""")
    pdb = _his_zn_pdb(tmp_path / "stage_rec.pdb")
    pdb.write_text(
        pdb.read_text().replace("END\n", "")
        + "HETATM   12  O   HOH M 501       0.000   5.200   2.200  1.00 20.00           O\nEND\n"
    )
    lig_pdbqt = tmp_path / "lig.pdbqt"
    lig_pdbqt.write_text("REMARK SMILES C\nATOM      1  C1  LIG L   1       0.000   0.000   0.000  1.00  0.00    +0.000 C \n")
    lig = Ligand("methane", smiles="C", files={"pdbqt": lig_pdbqt})
    res = prepare_inputs(
        [(FakeDock(), {})],
        pdb,
        [lig],
        Box((0.0, 0.0, 0.0), (20.0, 20.0, 20.0)),
        home,
        tmp_path / "work",
        keep_waters=True,
        histidines={"M:222": "HIP"},
    )
    rec_pdbqt = res.engine_inputs["fakedock"].receptor
    assert rec_pdbqt.is_file()
    txt = rec_pdbqt.read_text()
    assert "HOH M 501" in txt
    assert "HD1" in txt and "HE2" in txt
