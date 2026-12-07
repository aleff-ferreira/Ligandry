"""A supplied PDBQT is docked as it is, so a molecule set tells files apart by what is in them, never by the structure they came from.

Found on 28 Nov 2026: six PDBQT files of one structure (two nitrogens typed NA or N, in a neutral and an anionic state) went into
one set and came out as two molecules. The funnel said `unique 2, duplicates 4`, the plan docked two molecules, and nothing said
that four files had been dropped. The rule now: files repeat each other only when their content does; everything Ligandry prepares
itself (SMILES, sequences, structure files) is still merged by structure.
"""

import pytest

from ligandry.api import libraries
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.libstore import DUPLICATES_RULE, LibStore, pdbqt_fingerprint
from ligandry.prep.meeko_worker import read_pdbqt

NEUTRAL = "CN(C)S(=O)(=O)CCN1CCOCC1"                  # a sulfonamide nitrogen and a morpholine nitrogen: what Meeko types NA
ANION = "CN(C)S(=O)(=O)CC[N-]C1COC1"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


def pdbqt_text(smiles: str, nitrogens=("NA", "NA"), charge: float = 0.0) -> str:
    """A prepared molecule as Meeko writes one: a SMILES remark, five atoms, a rigid torsion tree."""
    atoms = [("C1", "C", 0.1), ("N1", nitrogens[0], -0.297), ("S1", "S", 1.2), ("N2", nitrogens[1], -0.184), ("O1", "OA", -0.25 + charge)]
    lines = [f"REMARK SMILES {smiles}", "ROOT"]
    for i, (name, atype, q) in enumerate(atoms, 1):
        lines.append(f"ATOM  {i:5d} {name:<4} UNL  {1:4d}    {i * 1.5:8.3f}{0.0:8.3f}{0.0:8.3f}{1.0:6.2f}{0.0:6.2f}    {q:+6.3f} {atype:<2}")
    return "\n".join(lines + ["ENDROOT", "TORSDOF 0"]) + "\n"


def six_typings() -> dict:
    """I52 as it was uploaded: the same heavy atoms, typed three ways at two nitrogens, in two charge states."""
    files = {}
    for tag, nitrogens in (("orig", ("NA", "NA")), ("morphN", ("NA", "N")), ("both", ("N", "N"))):
        files[f"I52_{tag}.pdbqt"] = pdbqt_text(NEUTRAL, nitrogens)
        files[f"I52_anion_{tag}.pdbqt"] = pdbqt_text(ANION, nitrogens, charge=-1.0)
    return dict(sorted(files.items()))


def upload(client, files: dict):
    r = client.post("/api/libraries", files=[("files", (name, text.encode())) for name, text in files.items()])
    assert r.status_code == 201, r.text
    return r.json()


def funnel(client, library_id: str) -> dict:
    return client.get(f"/api/libraries/{library_id}/funnel").json()["funnel"]


def rows(client, library_id: str) -> dict:
    page = client.get(f"/api/libraries/{library_id}?limit=50").json()
    return {r["name"]: r for r in page["ligands"]}


def test_the_test_files_carry_the_atom_types_they_claim():
    assert read_pdbqt(pdbqt_text(NEUTRAL, ("NA", "N")))["types"] == ["C", "N", "NA", "OA", "S"]
    assert read_pdbqt(pdbqt_text(NEUTRAL, ("N", "N")))["types"] == ["C", "N", "OA", "S"]
    assert read_pdbqt(pdbqt_text(NEUTRAL))["smiles"] == NEUTRAL


def test_six_typings_of_one_structure_are_six_molecules(client):
    """The failure of 28 Nov: `read 6, valid 6, unique 2, duplicates 4` and two molecules docked."""
    lib = upload(client, six_typings())
    assert lib["funnel"]["read"] == 6 and lib["funnel"]["valid"] == 6
    assert lib["funnel"]["unique"] == 6 and lib["funnel"]["duplicates"] == 0 and lib["funnel"]["selected"] == 6
    assert funnel(client, lib["id"]) == lib["funnel"]
    table = rows(client, lib["id"])
    assert sorted(table) == ["I52_anion_both", "I52_anion_morphN", "I52_anion_orig", "I52_both", "I52_morphN", "I52_orig"]
    assert all(r["selected"] and r["duplicate_of"] is None for r in table.values())
    assert sorted(l.name for l in libraries.load_ligands(lib["id"])) == sorted(table)            # what a plan docks


def test_files_with_the_same_content_are_still_repeats(client):
    """A copy under another name, and the same file saved with Windows line endings and blank lines at the end."""
    text = pdbqt_text(NEUTRAL, ("N", "NA"))
    lib = upload(client, {"a.pdbqt": text, "b_copy.pdbqt": text, "c_windows.pdbqt": text.replace("\n", "\r\n") + "\r\n\r\n",
                          "d_other_typing.pdbqt": pdbqt_text(NEUTRAL, ("NA", "N"))})
    assert (lib["funnel"]["valid"], lib["funnel"]["unique"], lib["funnel"]["duplicates"], lib["funnel"]["selected"]) == (4, 2, 2, 2)
    table = rows(client, lib["id"])
    assert {name: r["duplicate_of"] for name, r in table.items()} == {"a": None, "b_copy": "a", "c_windows": "a", "d_other_typing": None}
    assert sorted(l.name for l in libraries.load_ligands(lib["id"])) == ["a", "d_other_typing"]


def test_a_file_and_a_structure_never_repeat_each_other(client):
    """The SMILES is prepared by Ligandry, the file is docked as it is: two different things to dock."""
    r = client.post("/api/libraries", files=[("files", ("same.smi", f"{NEUTRAL} from_smiles\n".encode())),
                                             ("files", ("supplied.pdbqt", pdbqt_text(NEUTRAL).encode()))])
    assert r.status_code == 201, r.text
    assert (r.json()["funnel"]["valid"], r.json()["funnel"]["duplicates"], r.json()["funnel"]["selected"]) == (2, 0, 2)


def test_what_ligandry_prepares_itself_is_still_merged_by_structure(client):
    lib = upload(client, {"set.smi": f"{NEUTRAL} first\nCCO ethanol\n{NEUTRAL} second\n"})
    assert (lib["funnel"]["valid"], lib["funnel"]["unique"], lib["funnel"]["duplicates"]) == (3, 2, 1)
    assert {name: r["duplicate_of"] for name, r in rows(client, lib["id"]).items()} == {"first": None, "ethanol": None, "second": "first"}


def test_an_unreadable_file_is_never_called_a_repeat(tmp_path):
    store = LibStore(tmp_path / "set.sqlite")
    store.insert([{"name": "gone_a", "format": "pdbqt", "files": {"pdbqt": "staged/gone_a.pdbqt"}, "canonical": "CCO"},
                  {"name": "gone_b", "format": "pdbqt", "files": {"pdbqt": "staged/gone_b.pdbqt"}, "canonical": "CCO"},
                  {"name": "no_file", "format": "pdbqt", "files": {}, "canonical": "CCO"}])
    assert store.mark_duplicates() == 0 and store.funnel()["duplicates"] == 0 and store.funnel()["selected"] == 3


def test_the_structure_a_file_was_made_from_is_not_its_identity(tmp_path):
    """Even when the chemistry worker gave both rows one canonical structure (the real case), the files are two molecules."""
    staged = tmp_path / "staged"
    staged.mkdir()
    (staged / "x.pdbqt").write_text(pdbqt_text(NEUTRAL, ("NA", "NA")))
    (staged / "y.pdbqt").write_text(pdbqt_text(NEUTRAL, ("N", "N")))
    (staged / "z.pdbqt").write_text(pdbqt_text(NEUTRAL, ("NA", "NA")))
    store = LibStore(tmp_path / "set.sqlite")
    store.insert([{"name": n, "format": "pdbqt", "files": {"pdbqt": f"staged/{n}.pdbqt"}, "canonical": "CN(C)S(=O)(=O)CCN1CCOCC1", "smiles": NEUTRAL}
                  for n in ("x", "y", "z")])
    assert store.mark_duplicates() == 1
    assert [(r["name"], r["duplicate_of"], r["selected"]) for r in store.rows()] == [("x", None, True), ("y", None, True), ("z", "x", False)]
    assert store.mark_duplicates() == 1                                     # idempotent: the marks are recomputed, never accumulated


def test_a_set_records_the_rule_that_marked_its_repeats_and_adding_files_applies_the_current_one(client):
    """A set made before files were compared by content keeps its structure-only marks (and no rule) until files are added to it."""
    lib = upload(client, six_typings())
    store = libraries._store(libraries._dir(lib["id"]))
    assert store.get_meta("duplicates_rule") == DUPLICATES_RULE == 2
    store.update_where("name IN ('I52_orig', 'I52_morphN')", (), duplicate_of="I52_both", selected=0)          # as the first rule left it
    store.set_meta("duplicates_rule", 1)
    assert funnel(client, lib["id"])["duplicates"] == 2 and funnel(client, lib["id"])["selected"] == 4
    more = client.post(f"/api/libraries/{lib['id']}/files", files=[("files", ("I52_extra.pdbqt", pdbqt_text(NEUTRAL, ("N", "NA")).encode()))])
    assert more.status_code == 200, more.text
    assert (more.json()["funnel"]["duplicates"], more.json()["funnel"]["selected"]) == (0, 7)                    # the rule of today re-marks the set
    assert store.get_meta("duplicates_rule") == DUPLICATES_RULE


def test_the_fingerprint_ignores_only_what_an_editor_changes():
    text = pdbqt_text(NEUTRAL, ("NA", "N"))
    same = pdbqt_fingerprint(text.encode())
    assert pdbqt_fingerprint(text.replace("\n", "\r\n").encode() + b"\r\n\r\n") == same             # line endings, blank lines at the end
    assert pdbqt_fingerprint(text.replace("TORSDOF 0", "TORSDOF 0   ").encode()) == same            # blanks at the end of a line
    assert pdbqt_fingerprint(pdbqt_text(NEUTRAL, ("N", "N")).encode()) != same                      # an atom type
    assert pdbqt_fingerprint(pdbqt_text(NEUTRAL, ("NA", "N"), charge=-1.0).encode()) != same         # a charge
    assert pdbqt_fingerprint(text.replace("REMARK SMILES", "REMARK  SMILES").encode()) != same        # a remark is content too
    assert pdbqt_fingerprint(text.replace("   1.500", "   1.501").encode()) != same                  # a coordinate: another conformer
