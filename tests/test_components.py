import pytest

from ligandry.components import PROFILES, Catalog, rate
from ligandry.installer import step_applies
from ligandry.system import GPU, SystemInfo

BLACKWELL = GPU("RTX 5070", 8151, "592.02", "12.0")
AMPERE = GPU("A100", 40960, "550.54", "8.0")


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
    assert order == ["core", "cuda-runtime", "gnina"]


def test_cuda_runtime_provides_the_libraries_the_gnina_binary_loads():
    # `ldd gnina` on the 1.3.3 release wants cuDNN 9, cudart, cuBLAS(+Lt), cuFFT, cuSPARSE and cuSOLVER.
    cat = Catalog.load()
    assert cat.get("cuda-runtime").group == "runtime"
    wheels = " ".join(cat.get("cuda-runtime").install[0]["packages"])
    for lib in ("cudnn", "cuda-runtime", "cublas", "cufft", "cusparse", "cusolver"):
        assert f"nvidia-{lib}-cu12" in wheels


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


# ---- host-dependent variants and dependencies ------------------------------------------------
def applicable(cid, h):
    return [s for s in Catalog.load().get(cid).install if step_applies(s, h.capabilities)]


def test_autodock_gpu_variant_follows_the_gpu_generation():
    assert [s["type"] for s in applicable("autodock-gpu", host(gpus=[BLACKWELL]))] == ["conda_env", "git", "run", "copy"]
    assert [s["asset_glob"] for s in applicable("autodock-gpu", host(gpus=[AMPERE]))] == ["adgpu-v*_linux_x64_cuda12_128wi"]
    assert [s["asset_glob"] for s in applicable("autodock-gpu", host())] == ["adgpu-v*_linux_x64_ocl_128wi"]
    build = applicable("autodock-gpu", host(gpus=[BLACKWELL]))[2]
    assert "TARGETS={cuda_targets}" in build["cmd"] and build["cwd"].endswith("/src")


def test_cuda_runtime_is_a_dependency_only_where_it_is_used():
    cat = Catalog.load()

    def plan(h):
        return [c.id for c in cat.resolve(["autodock-gpu"], h.capabilities)]

    assert plan(host(gpus=[AMPERE])) == ["core", "cuda-runtime", "autodock-gpu"]
    assert plan(host(gpus=[BLACKWELL])) == ["core", "autodock-gpu"]       # the source build links its own libraries
    assert plan(host()) == ["core", "autodock-gpu"]
    assert [c.id for c in cat.resolve(["autodock-gpu"])] == ["core", "autodock-gpu"]    # no host: unconditional only
    assert "autodock-gpu" in cat.dependents("cuda-runtime")


def test_building_from_source_is_announced_as_a_caveat():
    r = rate(Catalog.load().get("autodock-gpu"), host(gpus=[BLACKWELL]))
    assert r.status == "caveats" and "built from source" in r.reasons[0] and r.remote_possible
    assert rate(Catalog.load().get("autodock-gpu"), host(gpus=[AMPERE])).status == "ok"
