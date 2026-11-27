"""Tests for multi-seed execution, ReplicateStats, pose stability RMSD, and compare?mode=replicates (O9e)."""

from __future__ import annotations

from pathlib import Path

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines.base import Engine, EngineStatus, JobSpec, Ligand, Result
from ligandry.engines import REGISTRY, register
from ligandry.runtime import Health
from ligandry.replicates import pose_stability, score_stats
from ligandry.results import ResultsTable, aggregates
from ligandry.runner import Campaign, EngineRun
from ligandry.runstore import RunStore

_SDF_TEMPLATE = """{name}
  Ligandry 3D

  2  1  0  0  0  0  0  0  0  0999 V2000
{x1:10.4f}    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
{x2:10.4f}    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0  0  0  0
M  END
$$$$
"""


class _SeedFakeEngine(Engine):
    id = "seedfake_test"
    name = "SeedFake"
    short = "sf"
    component = "seedfake_test"
    capabilities = frozenset({"returns_pose"})
    ligand_formats = ("sdf",)
    pose_format = "sdf"

    def detect(self, prefix: Path) -> EngineStatus:
        return EngineStatus(True, executable=Path("/bin/true"))

    def health(self, prefix: Path, executable: Path) -> Health:
        return Health(True, version="1.0.0")

    def schema(self):
        return {"type": "object", "properties": {"seed": {"type": "integer"}}}

    def build_command(self, job: JobSpec, executable: Path):
        return ["echo", str(job.params.get("seed"))]

    def parse(self, job: JobSpec, stdout: str) -> Result:
        seed = int(job.params.get("seed") or 1)
        score = -7.0 - (seed % 5) * 0.2
        shift = 0.2 if seed % 2 == 0 else 0.3
        out = job.workdir / f"{job.ligand.name}.sdf"
        out.write_text(_SDF_TEMPLATE.format(name=job.ligand.name, x1=1.0 + shift, x2=2.4 + shift))
        return Result(
            job.ligand.name,
            self.id,
            score=score,
            pose_path=out,
            extras={"_details": {"stop": {"reason": "autostop", "text": "AutoStop"}}},
        )


class _DummyBackend:
    local = True

    def run(self, cmd, cwd, env, log, cancel, timeout):
        return 0


def test_score_stats_and_pose_stability():
    stats = score_stats([
        {"seed": 1, "score": -8.0, "status": "done", "stop": {"reason": "autostop"}, "valid": True},
        {"seed": 2, "score": -7.0, "status": "done", "stop": {"reason": "autostop"}, "valid": True},
        {"seed": 3, "score": -7.5, "status": "done", "stop": {"reason": "evaluation_cap"}, "valid": True},
    ])
    assert stats["n_seeds"] == 3
    assert stats["n_converged"] == 2
    assert stats["median"] == -7.5
    assert stats["mean"] == -7.5
    assert stats["sd"] == 0.5

    p1 = [{"name": "C1", "element": "C", "x": 0.0, "y": 0.0, "z": 0.0}, {"name": "O1", "element": "O", "x": 1.4, "y": 0.0, "z": 0.0}]
    p2 = [{"name": "C1", "element": "C", "x": 0.2, "y": 0.0, "z": 0.0}, {"name": "O1", "element": "O", "x": 1.6, "y": 0.0, "z": 0.0}]
    p3 = [{"name": "C1", "element": "C", "x": 5.0, "y": 0.0, "z": 0.0}, {"name": "O1", "element": "O", "x": 6.4, "y": 0.0, "z": 0.0}]
    stab = pose_stability([p1, p2, p3], rmsd_cutoff_A=2.0)
    assert stab["n_poses"] == 3 and stab["n_pairs"] == 3 and stab["stable_pairs"] == 1
    assert stab["pose_stability_rate"] == round(1 / 3, 4)


def test_multi_seed_runner_executes_all_seeds_and_populates_stability(tmp_path: Path):
    register(_SeedFakeEngine())
    store = RunStore(tmp_path / "db.sqlite")
    try:
        rec = tmp_path / "rec.pdb"
        rec.write_text("ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N\nEND\n")
        lig_sdf = tmp_path / "ctrl.sdf"
        lig_sdf.write_text(_SDF_TEMPLATE.format(name="ctrl", x1=1.0, x2=2.4))
        rid = store.create_run("rep-run", {"engines": [{"engine_id": "seedfake_test"}], "controls": ["ctrl"]})
        camp = Campaign(
            store,
            rid,
            rec,
            [Ligand("ctrl", smiles="CO", files={"sdf": lig_sdf})],
            [EngineRun("seedfake_test", seeds=[10, 11, 12])],
            prefix=tmp_path,
            workdir=tmp_path / "work",
            backend=_DummyBackend(),
            controls=["ctrl"],
            audits={"ctrl": {"free_bonds": 0, "frozen_bonds": 0, "flags": []}},
        )
        camp.run()
        run = store.get_run(rid)
        rows = store.results(rid)
        assert len(rows) == 1
        meta = rows[0]["meta"]
        assert len(meta["replicate_seeds"]) == 3
        assert meta["replicate_stats"]["n_seeds"] == 3
        assert meta["replicate_stats"]["n_poses"] == 3
        assert isinstance(meta["replicate_stats"]["pose_stability_rate"], float)
        assert meta["replicate_stats"]["median"] == -7.2
        assert run["meta"]["control_spread"]["ctrl"] == meta["replicate_stats"]["sd"]
        tbl = ResultsTable(run, rows, (), {})
        agg = aggregates(tbl, charts=("stability",))
        assert agg["stability"] is not None and "seedfake_test" in agg["stability"]
    finally:
        store.close()
        REGISTRY.pop("seedfake_test", None)


def test_aggregates_endpoint_returns_stability_dict_on_multi_seed_run(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    from ligandry.api.runstate import store as get_store

    register(_SeedFakeEngine())
    st = get_store()
    try:
        rec = tmp_path / "rec.pdb"
        rec.write_text("ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N\nEND\n")
        ctrl_sdf = tmp_path / "ctrl.sdf"
        ctrl_sdf.write_text(_SDF_TEMPLATE.format(name="ctrl", x1=1.0, x2=2.4))
        cand_sdf = tmp_path / "cand.sdf"
        cand_sdf.write_text(_SDF_TEMPLATE.format(name="cand", x1=1.0, x2=2.4))
        rid = st.create_run(
            "rep-api-run",
            {"receptor": str(rec), "engines": [{"engine_id": "seedfake_test"}], "controls": ["ctrl"]},
        )
        camp = Campaign(
            st,
            rid,
            rec,
            [
                Ligand("ctrl", smiles="CO", files={"sdf": ctrl_sdf}),
                Ligand("cand", smiles="CO", files={"sdf": cand_sdf}),
            ],
            [EngineRun("seedfake_test", seeds=[10, 11, 12])],
            prefix=tmp_path,
            workdir=tmp_path / "work",
            backend=_DummyBackend(),
            controls=["ctrl"],
            controls_first=True,
            audits={
                "ctrl": {"free_bonds": 0, "frozen_bonds": 0, "flags": []},
                "cand": {"free_bonds": 0, "frozen_bonds": 0, "flags": []},
            },
        )
        camp.run()

        run = st.get_run(rid)
        by_lig = run["meta"]["replicates"]["seedfake_test"]["by_ligand"]
        assert set(by_lig.keys()) == {"ctrl", "cand"}
        assert by_lig["ctrl"]["n_poses"] == 3
        assert by_lig["cand"]["n_poses"] == 3

        client = make_client(app)
        resp_stab = client.get(f"/api/runs/{rid}/results/aggregates?charts=stability")
        assert resp_stab.status_code == 200, resp_stab.text
        doc_stab = resp_stab.json()
        assert isinstance(doc_stab["stability"], dict)
        assert "seedfake_test" in doc_stab["stability"]
        assert set(doc_stab["stability"]["seedfake_test"]["by_ligand"].keys()) == {"ctrl", "cand"}

        resp_all = client.get(f"/api/runs/{rid}/results/aggregates")
        assert resp_all.status_code == 200, resp_all.text
        doc_all = resp_all.json()
        assert isinstance(doc_all["stability"], dict)
        assert set(doc_all["stability"]["seedfake_test"]["by_ligand"].keys()) == {"ctrl", "cand"}
    finally:
        REGISTRY.pop("seedfake_test", None)


def test_compare_replicates_mode_endpoint(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    from ligandry.api.runstate import store as get_store

    st = get_store()
    rec = tmp_path / "rec.pdb"
    rec.write_text("ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N\nEND\n")
    r1 = st.create_run("seed-1", {"receptor": str(rec), "engines": [{"engine_id": "apifake"}]}, replicate_group="grp-1")
    r2 = st.create_run("seed-2", {"receptor": str(rec), "engines": [{"engine_id": "apifake"}]}, replicate_group="grp-1")
    st.save_result(r1, Result("ligA", "apifake", score=-7.0, extras={"_details": {"seeds": [1], "stop": {"reason": "autostop"}}}))
    st.save_result(r2, Result("ligA", "apifake", score=-7.4, extras={"_details": {"seeds": [2], "stop": {"reason": "autostop"}}}))
    st.set_status(r1, "done")
    st.set_status(r2, "done")

    client = make_client(app)
    resp = client.get(f"/api/compare?a={r1}&b={r2}&mode=replicates")
    assert resp.status_code == 200, resp.text
    doc = resp.json()
    assert doc["mode"] == "replicates" and doc["replicates"] is True
    assert doc["replicate_group"] == "grp-1"
    assert doc["replicate_summary"]["summary"]["n_runs"] == 2
    assert doc["replicate_summary"]["per_ligand"][0]["mean"] == -7.2
