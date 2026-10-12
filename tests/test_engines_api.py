from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from screenforge.api.app import app
from screenforge.engines import REGISTRY, JobSpec, Ligand

DLG = "DOCKED: USER    Estimated Free Energy of Binding    =   -8.39 kcal/mol  [=(1)+(2)+(3)-(4)]\n" \
      "DOCKED: USER    Estimated Free Energy of Binding    =   -7.10 kcal/mol  [=(1)+(2)+(3)-(4)]\n"


def test_autodock_command_uses_argument_list(tmp_path):
    eng = REGISTRY["autodock-gpu"]
    job = JobSpec(Path("r.pdb"), Ligand("lig; rm -rf", path=Path("l.pdbqt")), tmp_path,
                  params={"maps_fld": "m.maps.fld", "heuristics": False, "nev": 1000, "ngen": 10})
    cmd = eng.build_command(job, Path("/x/autodock_gpu"))
    assert cmd[0] == "/x/autodock_gpu" and "--nev" in cmd and "--heuristics" in cmd
    assert any("lig; rm -rf" in a for a in cmd)          # kept as one inert argument


def test_autodock_requires_maps(tmp_path):
    job = JobSpec(Path("r.pdb"), Ligand("l", path=Path("l.pdbqt")), tmp_path)
    with pytest.raises(ValueError, match="maps_fld"):
        REGISTRY["autodock-gpu"].build_command(job, Path("x"))


def test_autodock_parse_best_energy(tmp_path):
    job = JobSpec(Path("r.pdb"), Ligand("l", path=Path("l.pdbqt")), tmp_path)
    res = REGISTRY["autodock-gpu"].parse(job, DLG)
    assert res.score == -8.39 and res.extras["n_poses"] == 2 and res.extras["ki_uM"] > 0


def test_api_endpoints():
    c = TestClient(app)
    assert c.get("/api/health").json()["status"] == "ok"
    assert any(x["id"] == "gnina" for x in c.get("/api/components").json())
    assert c.get("/api/engines").json()[0]["id"] == "autodock-gpu"
    assert "nrun" in c.get("/api/engines/autodock-gpu/schema").json()["properties"]
    assert c.get("/api/engines/nope/schema").status_code == 404
