import ligandry.system as system
from ligandry.system import GPU, SystemInfo


def smi(monkeypatch, *outputs):
    """Replace nvidia-smi: each call returns the next output (None = the driver rejected the query)."""
    queue, calls = list(outputs), []

    def fake_run(cmd, timeout=8):
        calls.append(cmd)
        return queue.pop(0)

    monkeypatch.setattr(system, "_run", fake_run)
    monkeypatch.setattr(system.shutil, "which", lambda name: "/usr/bin/nvidia-smi")
    return calls


def host(*gpus):
    return SystemInfo(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12.0", cpu_count=8,
                      gpus=list(gpus))


def test_reads_compute_capability(monkeypatch):
    smi(monkeypatch, "NVIDIA GeForce RTX 5070 Laptop GPU, 8151, 592.02, 12.0")
    (gpu,) = system._detect_gpus()
    assert (gpu.name, gpu.memory_mb, gpu.driver, gpu.compute_cap, gpu.cc_major) == (
        "NVIDIA GeForce RTX 5070 Laptop GPU", 8151, "592.02", "12.0", 12)


def test_older_driver_without_compute_cap_still_lists_the_gpu(monkeypatch):
    calls = smi(monkeypatch, None, "Tesla T4, 15360, 535.104")
    (gpu,) = system._detect_gpus()
    assert gpu.compute_cap is None and gpu.cc_major is None and len(calls) == 2
    caps = host(gpu).capabilities
    assert "gpu:nvidia" in caps and not any(c.startswith("gpu:cc") for c in caps) and "gpu:blackwell" not in caps


def test_capability_tokens_and_build_targets():
    ampere, blackwell = GPU("A100", 40960, "550", "8.0"), GPU("RTX 5070", 8151, "592", "12.0")
    assert {"gpu:nvidia", "gpu:cc8.0"} <= host(ampere).capabilities and "gpu:blackwell" not in host(ampere).capabilities
    assert {"gpu:cc12.0", "gpu:blackwell"} <= host(blackwell).capabilities
    mixed = host(GPU("3090", 24576, "550", "8.6"), blackwell, GPU("another 3090", 24576, "550", "8.6"))
    assert "gpu:blackwell" in mixed.capabilities          # any Blackwell GPU rules out the prebuilt CUDA 12 binaries
    assert mixed.cuda_targets == "86 120"                 # numeric order, one per architecture
    assert host().cuda_targets == "" and "gpu:nvidia" not in host().capabilities


def test_gpu_with_unparseable_capability_does_not_crash():
    assert GPU("x", 1, "1", "n/a").cc_major is None
