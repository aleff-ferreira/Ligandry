"""Tests for fixed-geometry saved-pose rescoring across water treatments (O9e)."""

from __future__ import annotations

import gzip
from pathlib import Path

from fastapi.testclient import TestClient

from ligandry.api.app import app
from ligandry.engines.base import Result
from ligandry.rescore import compute_water_contacts

REC_PDB = """\
ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N
HETATM    2  O   HOH A  70       2.500   0.000   0.000  1.00 15.00           O
HETATM    3  O   HOH A 268       5.100   0.000   0.000  1.00 15.00           O
END
"""

POSE_SDF = """\
quercetin
  Ligandry 3D

  2  1  0  0  0  0  0  0  0  0999 V2000
    1.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    2.4000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0  0  0  0
M  END
> <minimizedAffinity>
-7.50

> <CNNscore>
0.810

> <CNNaffinity>
6.25

$$$$
"""


def test_compute_water_contacts_detects_clash_and_hbond_window():
    # O at (2.4, 0, 0) vs HOH A 70 at (2.5, 0, 0) -> dist 0.10 Å (clash); C at (1.0, 0, 0) is 1.5 Å from it too
    # O at (2.4, 0, 0) vs HOH A 268 at (5.1, 0, 0) -> dist 2.70 Å (H-bond window 2.4-3.5 Å of a ligand O)
    wc = compute_water_contacts(POSE_SDF, REC_PDB)
    assert wc["water_count"] == 2
    assert wc["nearest_water_id"] == "HOH:A:70"
    assert wc["min_water_dist_A"] == 0.1
    assert wc["clash_count"] == 1            # one water, however many ligand atoms it overlaps (this asserted `>= 2`: atom pairs)
    assert wc["hbond_candidate_count"] == 1


def test_saved_pose_rescore_endpoint_runs_score_only_and_rejects_unsupported_engines(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    from ligandry.api.runstate import store as get_store
    from ligandry.api.session import make_client
    from ligandry.engines import REGISTRY

    client = make_client(app)
    rec = client.post("/api/receptors", files={"file": ("rec.pdb", REC_PDB.encode("utf-8"), "chemical/x-pdb")}).json()
    rec_path = tmp_path / "data" / "targets" / rec["id"] / "cleaned.pdb"
    rec_path.parent.mkdir(parents=True, exist_ok=True)
    rec_path.write_text(REC_PDB)

    pose_file = tmp_path / "quercetin_pose.sdf"
    pose_file.write_text(POSE_SDF)

    st = get_store()
    rid = st.create_run(
        "rescore-run",
        {"receptor": str(rec_path), "receptor_id": rec["id"], "engines": [{"engine_id": "gnina"}]},
    )
    st.save_result(rid, Result("quercetin", "gnina", score=-7.5, pose_path=pose_file))
    st.set_status(rid, "done")

    # Unsupported engine rejected cleanly with 422
    bad = client.post(
        f"/api/runs/{rid}/rescore",
        json={
            "ligand": "quercetin",
            "source_engine": "gnina",
            "rescore_engine": "autodock-gpu",
            "treatments": [{"id": "dry", "waters": "remove"}],
        },
    )
    assert bad.status_code == 422
    assert bad.json()["error"]["code"] == "E_RESCORE_UNSUPPORTED"

    # Patch gnina detect + LocalBackend.run to verify exact --score_only invocation & SDF preservation
    from ligandry.engines.base import EngineStatus
    from ligandry import rescore as rescore_mod

    fake_gnina_exe = tmp_path / "gnina"
    fake_gnina_exe.write_text("#!/bin/sh\nexit 0\n")
    monkeypatch.setattr(REGISTRY["gnina"], "detect", lambda prefix: EngineStatus(True, executable=fake_gnina_exe))

    seen_cmds = []

    class FakeBackend:
        def run(self, cmd, cwd, env, log, cancel, timeout):
            seen_cmds.append(cmd)
            out_idx = cmd.index("-o") + 1
            out_path = Path(cmd[out_idx])
            rec_idx = cmd.index("-r") + 1
            rec_txt = Path(cmd[rec_idx]).read_text()
            has_hoh70 = "HOH A  70" in rec_txt
            aff = -5.40 if has_hoh70 else -7.50
            cnn = 0.410 if has_hoh70 else 0.810
            sdf_body = (
                POSE_SDF.replace("-7.50", f"{aff:.2f}").replace("0.810", f"{cnn:.3f}")
            )
            out_path.write_bytes(gzip.compress(sdf_body.encode("utf-8")))
            return 0

    monkeypatch.setattr(rescore_mod, "LocalBackend", FakeBackend)

    ok = client.post(
        f"/api/runs/{rid}/rescore",
        json={
            "ligand": "quercetin",
            "pose_rank": 1,
            "source_engine": "gnina",
            "rescore_engine": "gnina",
            "cnn_scoring": "rescore",
            "minimize": False,
            "treatments": [
                {"id": "dry", "label": "Dry", "waters": "remove"},
                {"id": "hoh70", "label": "HOH 70 only", "waters": "selected", "selected_waters": ["HOH:A:70"]},
            ],
        },
    )
    assert ok.status_code == 200, ok.text
    doc = ok.json()
    assert doc["fixed_geometry"] is True
    assert len(seen_cmds) == 2
    assert all("--score_only" in cmd and "--minimize" not in cmd for cmd in seen_cmds)
    assert doc["treatments"][0]["vina_affinity"]["value"] == -7.5
    assert doc["treatments"][1]["vina_affinity"]["value"] == -5.4
    assert doc["treatments"][1]["delta_vina_kcal"] == 2.1
    assert doc["treatments"][1]["water_contacts"]["nearest_water_id"] == "HOH:A:70"
    assert doc["treatments"][1]["water_contacts"]["clash_count"] == 1       # HOH 70 overlaps two ligand atoms: still one water

    listed = client.get(f"/api/runs/{rid}/rescores?ligand=quercetin")
    assert listed.status_code == 200
    assert len(listed.json()["rows"]) == 1

    # minimize=True must emit --minimize WITHOUT --score_only
    min_cmds = []
    seen_cmds.clear()
    ok_min = client.post(
        f"/api/runs/{rid}/rescore",
        json={
            "ligand": "quercetin",
            "pose_rank": 1,
            "source_engine": "gnina",
            "rescore_engine": "gnina",
            "cnn_scoring": "rescore",
            "minimize": True,
            "treatments": [
                {"id": "dry", "label": "Dry", "waters": "remove"},
            ],
        },
    )
    assert ok_min.status_code == 200, ok_min.text
    min_doc = ok_min.json()
    min_cmds.extend(seen_cmds)
    assert min_doc["minimize"] is True
    assert min_doc["fixed_geometry"] is False
    assert len(min_cmds) == 1
    assert "--minimize" in min_cmds[0] and "--score_only" not in min_cmds[0]
