import pytest

from screenforge.components import PROFILES, Catalog, rate
from screenforge.installer import step_applies
from screenforge.system import GPU, SystemInfo


def host(**kw):
    base = dict(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12.0", cpu_count=8,
                gpus=[], tools={})
    base.update(kw)
    return SystemInfo(**base)


def test_all_manifests_load_and_profiles_are_valid():
    cat = Catalog.load()
    assert len(cat.components) >= 15
    for name, ids in PROFILES.items():
        cat.resolve(ids)  # raises on unknown id or cycle


def test_resolve_puts_dependencies_first():
    order = [c.id for c in Catalog.load().resolve(["gnina"])]
    assert order == ["core", "gnina"]


def test_unknown_component_has_helpful_error():
    with pytest.raises(KeyError, match="Unknown component 'nope'"):
        Catalog.load().get("nope")


def test_missing_gpu_is_caveat_not_blocker():
    gnina = Catalog.load().get("gnina")
    r = rate(gnina, host())
    assert r.status == "caveats" and r.remote_possible
    assert rate(gnina, host(gpus=[GPU("RTX", 8000, "1")])).status == "ok"


def test_wrong_arch_is_unavailable():
    assert rate(Catalog.load().get("gnina"), host(arch="aarch64")).status == "unavailable"


def test_step_conditions():
    caps = {"gpu:nvidia", "arch:x86_64"}
    assert step_applies({"when": ["gpu:nvidia"]}, caps)
    assert not step_applies({"when": ["gpu:nvidia"], "unless": ["arch:x86_64"]}, caps)
    assert not step_applies({"when": ["opencl"]}, caps)


def test_autodock_variant_selection_is_exclusive():
    steps = Catalog.load().get("autodock-gpu").install
    def picked(caps):
        return [s["asset_glob"] for s in steps if step_applies(s, caps)]
    assert picked({"arch:x86_64", "gpu:nvidia"}) == ["adgpu-v*_linux_x64_cuda12_128wi"]
    assert picked({"arch:x86_64"}) == ["adgpu-v*_linux_x64_ocl_128wi"]
    assert picked({"arch:aarch64"}) == ["adgpu-v*_linux_aarch64_ocl_128wi"]
