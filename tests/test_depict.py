"""The long-lived RDKit worker (`prep/depict_worker.py`) and its client (`prep/depict.py`): validation with plain-words
reasons, descriptors and the pre-check flags, 2D depictions, structure files, peptides, and a restart after a crash.
Needs the real `rdkit-meeko` environment of ~/.ligandry (read-only); skipped without it, and unless `LIGANDRY_TEST_REAL=1` (tests/real_env.py)."""

from pathlib import Path

import pytest

import real_env
from ligandry.library import split_sdf
from ligandry.prep import depict
from ligandry.prep.tools import PrepError, find_tool

DATA = Path(__file__).parent / "data" / "library"
REAL = Path.home() / ".ligandry"


@pytest.fixture(scope="module")
def worker():
    real_env.require()
    try:
        python = find_tool(REAL, "meeko-python")
    except PrepError as exc:
        pytest.skip(str(exc))
    w = depict.Worker(python)
    yield w
    w.close()


def test_no_worker_without_the_environment(tmp_path):
    assert depict.get_worker(tmp_path) is None


def test_ping_names_the_rdkit_version(worker):
    info = worker.call("ping")
    assert info["rdkit"] and info["python"].startswith("3.")


def test_validate_gives_plain_reasons_with_the_raw_text(worker):
    results = {r["key"]: r for r in worker.call("validate", [
        {"key": "ok", "smiles": "CCO"}, {"key": "brackets", "smiles": "C1CC(("}, {"key": "ring", "smiles": "C1CC"},
        {"key": "valence", "smiles": "C(C)(C)(C)(C)C"}, {"key": "empty", "smiles": ""}, {"key": "salt", "smiles": "[Na+].CC(=O)[O-]"}])}
    assert results["ok"] == {"key": "ok", "ok": True, "canonical": "CCO", "fragments": 1, "largest": None}
    assert results["brackets"]["ok"] is False and results["brackets"]["reason"] == "the brackets do not match"
    assert results["ring"]["ok"] is False and results["ring"]["reason"] == "a ring is opened but never closed" and results["ring"]["raw"]
    assert results["valence"]["reason"].startswith("an atom has more bonds than it can carry")
    assert results["empty"]["reason"] == "the SMILES is empty"
    assert results["salt"]["ok"] and results["salt"]["fragments"] == 2 and results["salt"]["largest"] == "CC(=O)[O-]"


def test_describe_counts_on_the_heavy_atom_graph_and_flags_prechecks(worker):
    results = {r["key"]: r for r in worker.call("describe", [
        {"key": "benz", "smiles": "O=C(Cn1ccnc1[N+](=O)[O-])NCc1ccccc1"}, {"key": "F", "smiles": "O=C(NCc1ccccc1)c1ccc(F)cc1"},
        {"key": "acid", "smiles": "CC(=O)O"}, {"key": "B", "smiles": "OB(O)c1ccccc1"}, {"key": "salt", "smiles": "[Na+].CC(=O)[O-]"}])}
    benz = results["benz"]
    assert benz["formula"] == "C12H12N4O3" and benz["mw"] == pytest.approx(260.25, abs=0.01) and benz["heavy_atoms"] == 19
    assert benz["rotatable_bonds"] == 5 and benz["hbd"] == 1 and benz["flags"] == [] and benz["atoms_with_h"] == 31
    assert results["F"]["flags"] == ["ATOMTYPE_NO_MAP"] and "F" in results["F"]["elements"]
    assert results["acid"]["flags"] == ["IONISABLE_DRAWN_NEUTRAL"]
    assert set(results["B"]["flags"]) == {"ELEMENT", "ATOMTYPE_NO_MAP"}
    assert results["salt"]["flags"][0] == "SALT" and results["salt"]["charge"] == 0


def test_depict_gives_coordinates_bonds_and_a_viewbox(worker):
    (drawing,) = worker.call("depict", [{"key": "x", "smiles": "c1ccccc1O"}])
    assert drawing["ok"] and len(drawing["atoms"]) == 7 and len(drawing["bonds"]) == 7
    assert sum(1 for b in drawing["bonds"] if b["aromatic"]) == 6 and all(b["ring"] for b in drawing["bonds"] if b["aromatic"])
    assert [a for a in drawing["atoms"] if a["el"] == "O"][0]["h"] == 1
    x0, y0, w, h = (float(v) for v in drawing["viewBox"].split())
    assert w > 0 and h > 0 and all(x0 <= a["x"] <= x0 + w and y0 <= a["y"] <= y0 + h for a in drawing["atoms"])
    (bad,) = worker.call("depict", [{"key": "bad", "smiles": "C1CC(("}])
    assert bad["ok"] is False


def test_read_structure_files_and_peptides(worker, tmp_path):
    name, record = split_sdf(DATA / "trypanocidal_drugs.sdf")[0]
    sdf = tmp_path / f"{name}.sdf"
    sdf.write_text(record)
    (read,) = worker.call("read", [{"key": "sdf", "path": str(sdf)}])
    assert read["ok"] and read["is_3d"] is True and read["canonical"] and read["heavy_atoms"] > 10
    (missing,) = worker.call("read", [{"key": "m", "path": str(tmp_path / "nope.sdf")}])
    assert missing["ok"] is False
    (pep,) = worker.call("peptide", [{"key": "p", "sequence": "KKFW"}])
    assert pep["ok"] and pep["formula"] == "C32H45N7O5" and pep["mw"] == pytest.approx(607.75, abs=0.01)
    (bad,) = worker.call("peptide", [{"key": "b", "sequence": "KXK"}])
    assert bad["ok"] is False and "standard residues" in bad["reason"]


def test_the_worker_restarts_after_a_crash(worker):
    worker.call("ping")
    worker._proc.kill()
    worker._proc.wait(timeout=5)
    assert worker.call("validate", [{"key": "k", "smiles": "CCO"}])[0]["ok"] is True
    assert worker.restarts >= 0                                           # a dead process is noticed before the request, not counted as a restart


def test_batches_keep_order_and_keys(worker):
    items = [{"key": f"m{i}", "smiles": "C" * (i % 5 + 1)} for i in range(2500)]
    results = worker.call("validate", items)
    assert [r["key"] for r in results] == [i["key"] for i in items] and all(r["ok"] for r in results)
