"""The hosted bridge keeps the structure, cache and compute policy per account."""
from pathlib import Path

from ligandry.engines.dynamicbind_worker import embedding_directory
from ligandry.prep.stage import EngineInputs
from ligandry.runner import BatchPlanner, Campaign, EngineRun


def test_model_receptors_follow_the_stored_cleaned_structure_in_a_mixed_screen(monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOSTED", "1")
    campaign = Campaign.__new__(Campaign)
    campaign.cleaned_receptor = Path("receptor/cleaned.pdb")
    prepared = Path("receptor/target.pdbqt")
    campaign.engine_inputs = {key: EngineInputs(prepared, {}) for key in ("autodock-gpu", "dynamicbind", "boltz2")}
    campaign._resolve_model_inputs()
    assert campaign.engine_inputs["autodock-gpu"].receptor == prepared
    for key in ("dynamicbind", "boltz2"):
        assert campaign.engine_inputs[key].receptor == campaign.cleaned_receptor
    assert campaign.engine_inputs["boltz2"].params["no_kernels"] is True
    monkeypatch.delenv("LIGANDRY_HOSTED")
    campaign.engine_inputs["boltz2"].params.clear()
    campaign._resolve_model_inputs()
    assert campaign.engine_inputs["boltz2"].params == {}


def test_cached_embeddings_never_cross_the_account_boundary(tmp_path, monkeypatch):
    weights = tmp_path / "weights.pt"
    weights.touch()
    (tmp_path / "weights-contact-regression.pt").touch()
    input_file = tmp_path / "input"
    input_file.write_bytes(b"fixture")
    monkeypatch.setenv("LIGANDRY_HOSTED", "1")
    caches = []
    for account in ("one", "two"):
        home = tmp_path / account
        monkeypatch.setenv("LIGANDRY_DATA", str(home))
        directory = embedding_directory(weights, input_file)
        assert directory.is_relative_to(home)
        caches.append(directory)
    assert caches[0] != caches[1]
    assert caches[0].name == caches[1].name
    input_file.write_bytes(b"changed")
    assert embedding_directory(weights, input_file) != caches[1]


def test_hosted_cellgemma_is_batched_like_the_local_one(monkeypatch):
    """A hosted pair shares its model load, just as a local pair does."""
    run = EngineRun("cellgemma", batch_size=2)
    monkeypatch.setenv("LIGANDRY_HOSTED", "1")
    assert BatchPlanner.for_engine(run).size(0, 2) == 2
    assert BatchPlanner.for_engine(EngineRun("autodock-gpu", batch_size=2)).size(0, 2) == 2
    monkeypatch.delenv("LIGANDRY_HOSTED")
    assert BatchPlanner.for_engine(run).size(0, 2) == 2


def test_pool_splits_only_at_worker_packet_boundaries(monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOSTED", "1")
    monkeypatch.setenv("LIGANDRY_POOL_SOCKET", "/unused")
    for engine, maximum in (("cellgemma", 2), ("autodock-gpu", 32)):
        for batch in (None, 1, 2, 64):
            planner = BatchPlanner.for_engine(EngineRun(engine, batch_size=batch))
            planner.observe(0, 10, 1.0)
            size = min(batch or maximum, maximum)
            assert planner.size(0, 78) == size
            assert planner.size(0, 1) == 1
    monkeypatch.delenv("LIGANDRY_POOL_SOCKET")
    assert BatchPlanner.for_engine(EngineRun("cellgemma", batch_size=64)).size(0, 64) == 64
