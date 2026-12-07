"""F260: the sealed Record's `environment.host` is the contract's HostFingerprint (API_CONTRACT 2.8), not the raw detection document.

`runner.host_info()` lists every GPU as an object (index, name, memory, driver, compute capability) and has no `driver` key of its
own; the Record used to copy that list under `gpus` (which the contract and the Record page read as a list of names), wrote the
distro NAME as `distro_version`, and took `driver` from a key that does not exist, so it was always null.
"""
from ligandry import record as R

# What runner.host_info() answers on the owner's WSL2 machine (read from a sealed record of a real screen).
REAL_HOST = {
    "os": "linux", "distro": "ubuntu", "arch": "x86_64", "wsl": True, "cpu_count": 24, "python": "3.14.6",
    "gpus": [{"index": 0, "name": "NVIDIA GeForce RTX 5070 Laptop GPU", "memory_mb": 8151, "driver": "592.02", "compute_cap": "12.0"}],
    "glibc": "2.39", "distro_version": "24.04",
}


def _environment(tmp_path, monkeypatch, host):
    from ligandry import runner

    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setattr(R, "get_home", lambda: home)
    monkeypatch.setattr(R, "get_data", lambda: tmp_path / "data")
    monkeypatch.setattr(runner, "host_info", lambda: host)
    return R._environment({"engines": [], "reproducibility": {"versions": {}}})["host"]


def test_the_record_host_lists_gpu_names_and_the_driver_the_gpu_reported(tmp_path, monkeypatch):
    host = _environment(tmp_path, monkeypatch, REAL_HOST)
    assert host["gpus"] == ["NVIDIA GeForce RTX 5070 Laptop GPU"]
    assert host["driver"] == "592.02"


def test_the_record_host_says_the_distro_version_not_the_distro_name(tmp_path, monkeypatch):
    host = _environment(tmp_path, monkeypatch, REAL_HOST)
    assert host["distro_version"] == "24.04"
    assert host["distro"] == "ubuntu"
    assert host["glibc"] == "2.39" and host["arch"] == "x86_64" and host["prefix"] == "<ligandry>"


def test_the_full_gpu_description_is_kept_beside_the_names(tmp_path, monkeypatch):
    host = _environment(tmp_path, monkeypatch, REAL_HOST)
    assert host["gpus_detail"] == REAL_HOST["gpus"]


def test_a_machine_without_a_gpu_or_a_version_still_has_a_fingerprint(tmp_path, monkeypatch):
    host = _environment(tmp_path, monkeypatch, {"os": "linux", "distro": "ubuntu", "arch": "x86_64", "gpus": []})
    assert host["gpus"] == [] and host["driver"] is None
    assert host["distro_version"] == "ubuntu"            # nothing better is known: the name, as before
