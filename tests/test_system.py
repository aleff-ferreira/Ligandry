import ligandry.system as system
from ligandry.system import GPU, SystemInfo


BANNER = "NVIDIA-SMI 592.02   Driver Version: 592.02   CUDA Version: 13.0"


def smi(monkeypatch, *outputs):
    """Replace nvidia-smi: each `--query-gpu` call returns the next output (None = the driver rejected the query, as
    older ones do for `compute_cap`); the banner read after a successful query names the driver's CUDA version."""
    queue, calls = list(outputs), []

    def fake_run_full(cmd, timeout=8):
        calls.append(cmd)
        out = queue.pop(0)
        return (1, "", 'Field "compute_cap" is not a valid field to query.') if out is None else (0, out, "")

    monkeypatch.setattr(system, "_run_full", fake_run_full)
    monkeypatch.setattr(system, "_run", lambda cmd, timeout=8: BANNER)
    monkeypatch.setattr(system.shutil, "which", lambda name: "/usr/bin/nvidia-smi")
    return calls


def host(*gpus):
    return SystemInfo(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12.0", cpu_count=8,
                      gpus=list(gpus))


def test_reads_compute_capability(monkeypatch):
    smi(monkeypatch, "0, NVIDIA GeForce RTX 5070 Laptop GPU, 8151, 7321, 592.02, 12.0")
    (gpu,), facts = system._detect_nvidia()
    assert (gpu.name, gpu.memory_mb, gpu.driver, gpu.compute_cap, gpu.cc_major) == (
        "NVIDIA GeForce RTX 5070 Laptop GPU", 8151, "592.02", "12.0", 12)
    assert (gpu.index, gpu.memory_free_mb) == (0, 7321)
    assert facts["present"] and facts["ok"] and facts["driver"] == "592.02" and facts["cuda_version"] == "13.0"


def test_older_driver_without_compute_cap_still_lists_the_gpu(monkeypatch):
    calls = smi(monkeypatch, None, "0, Tesla T4, 15360, 15000, 535.104")
    (gpu,), facts = system._detect_nvidia()
    assert gpu.compute_cap is None and gpu.cc_major is None and len(calls) == 2 and facts["ok"]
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


def test_a_capability_nvidia_smi_cannot_report_is_unknown_not_stored(monkeypatch):
    """F131: vGPUs, MIG and some drivers answer `[N/A]` or `[Not Supported]`; it was stored verbatim and then crashed `cuda_targets` (int())."""
    for text in ("[N/A]", "[Not Supported]", "N/A", ""):
        smi(monkeypatch, f"0, NVIDIA A16-4Q, 4096, 4000, 550.1, {text}")
        (gpu,), _facts = system._detect_nvidia()
        assert gpu.compute_cap is None, text
        info = host(gpu)
        assert info.cuda_targets == "" and info.to_dict()["cuda_targets"] == ""
        assert "gpu:nvidia" in info.capabilities and not any(c.startswith("gpu:cc") for c in info.capabilities)


def test_a_malformed_capability_in_a_saved_host_does_not_break_what_reads_it():
    """A fixture or an older record may carry the text anyway: the targets and the tokens skip it, the good GPU still counts."""
    info = host(GPU("vGPU", 4096, "550", "[N/A]"), GPU("RTX 3090", 24576, "550", "8.6"))
    assert info.cuda_targets == "86"
    assert "gpu:cc8.6" in info.capabilities and "gpu:cc[N/A]" not in info.capabilities
    assert info.to_dict()["cuda_targets"] == "86" and SystemInfo.from_dict(info.to_dict()).cuda_targets == "86"
