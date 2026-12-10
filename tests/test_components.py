import pytest

from ligandry.components import PROFILES, Catalog, rate
from ligandry.installer import step_applies
from ligandry.system import GPU, SystemInfo

BLACKWELL = GPU("RTX 5070", 8151, "592.02", "12.0")
AMPERE = GPU("A100", 40960, "550.54", "8.0")
# The pinned release assets of autodock-gpu.toml (tag v1.6; each step carries its own sha256).
CUDA12_ASSET = "adgpu-v1.6_linux_x64_cuda12_128wi"
OPENCL_ASSET = "adgpu-v1.6_linux_x64_ocl_128wi"
ARM_ASSET = "adgpu-v1.6_linux_aarch64_ocl_128wi"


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


def test_every_manifest_passes_the_pinning_and_explanation_linter():
    """F313: `validate_component` checks what the supply chain and the step cards rely on (a pinned tag, commit and sha256 for everything that is
    downloaded, a title and a reason on every step) and nothing called it: three steps had no reason and no test noticed."""
    from ligandry.components import validate_component

    cat = Catalog.load()
    problems = [p for comp in cat.components.values() for p in validate_component(comp, cat.components)]
    assert problems == []


def test_the_linter_does_catch_an_unpinned_download_and_a_step_without_its_reason():
    from ligandry.components import Component, validate_component

    cat = Catalog.load()
    bad = Component(id="bad", name="Bad", group="engine", description="a component made for this test", title="Bad", why="for the test", install=[
        {"type": "git", "title": "Get it", "why": "source", "url": "https://example.test/x.git"},                       # no commit
        {"type": "download", "title": "Fetch it", "why": "data", "url": "https://example.test/x", "dest": "/tmp/x"},         # no sha256
        {"type": "github_release", "repo": "a/b", "tag": "v1", "asset": "x", "sha256": "0" * 64},                          # no title, no why
    ])
    found = validate_component(bad, cat.components)
    assert any("must pin a commit" in p for p in found) and any("download without sha256" in p for p in found) and any("missing title or why" in p for p in found)


def test_resolve_puts_dependencies_first():
    order = [c.id for c in Catalog.load().resolve(["gnina"])]
    assert order == ["core", "cuda-core", "cuda-dnn", "gnina"]


def test_the_cuda_components_provide_the_libraries_the_gnina_binary_loads():
    # `ldd gnina` on the 1.3.3 release wants cuDNN 9, cudart, cuBLAS(+Lt), cuFFT, cuSPARSE and cuSOLVER. cudart and
    # cuRAND come from cuda-core (shared with the ready-made AutoDock-GPU), the deep-learning set from cuda-dnn.
    cat = Catalog.load()
    assert cat.get("cuda-core").group == cat.get("cuda-dnn").group == "runtime"
    core = " ".join(cat.get("cuda-core").install[0]["packages"])
    dnn = " ".join(cat.get("cuda-dnn").install[0]["packages"])
    assert "nvidia-cuda-runtime-cu12" in core and "nvidia-curand-cu12" in core
    for lib in ("cudnn", "cublas", "cufft", "cusparse", "cusolver"):
        assert f"nvidia-{lib}-cu12" in dnn
    assert {"cuda-core", "cuda-dnn"} <= set(cat.get("gnina").requires)
    legacy = cat.get("cuda-runtime")                        # the combined layout of older installs: never offered, provides both
    assert legacy.hidden and set(legacy.provides) == {"cuda-core", "cuda-dnn"}
    assert "cuda-runtime" not in [c.id for c in cat.components.values() if not c.hidden]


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
    releases = [s for s in steps if s["type"] == "github_release"]
    assert all(s["tag"] == "v1.6" and len(s["sha256"]) == 64 for s in releases)      # pinned: tag, exact asset, digest

    def picked(caps):
        return [s["asset"] for s in releases if step_applies(s, caps)]
    assert picked({"arch:x86_64", "gpu:nvidia"}) == [CUDA12_ASSET]
    assert picked({"arch:x86_64"}) == [OPENCL_ASSET]
    assert picked({"arch:aarch64"}) == [ARM_ASSET]
    assert picked({"arch:x86_64", "gpu:nvidia", "gpu:blackwell"}) == []           # no ready-made binary: the source build applies


# ---- host-dependent variants and dependencies ------------------------------------------------
def applicable(cid, h):
    return [s for s in Catalog.load().get(cid).install if step_applies(s, h.capabilities)]


def test_autodock_gpu_variant_follows_the_gpu_generation():
    assert [s["type"] for s in applicable("autodock-gpu", host(gpus=[BLACKWELL]))] == ["conda_env", "git", "run", "copy"]
    assert [s["asset"] for s in applicable("autodock-gpu", host(gpus=[AMPERE]))] == [CUDA12_ASSET]
    assert [s["asset"] for s in applicable("autodock-gpu", host())] == [OPENCL_ASSET]
    build = applicable("autodock-gpu", host(gpus=[BLACKWELL]))[2]
    assert "TARGETS={cuda_targets}" in build["cmd"] and build["cwd"].endswith("/src")


def test_cuda_core_is_a_dependency_only_where_it_is_used():
    cat = Catalog.load()

    def plan(h):
        return [c.id for c in cat.resolve(["autodock-gpu"], h.capabilities)]

    assert plan(host(gpus=[AMPERE])) == ["core", "autogrid4", "cuda-core", "autodock-gpu"]
    assert plan(host(gpus=[BLACKWELL])) == ["core", "autogrid4", "autodock-gpu"]  # the source build links its own libraries
    assert plan(host()) == ["core", "autogrid4", "autodock-gpu"]
    assert [c.id for c in cat.resolve(["autodock-gpu"])] == ["core", "autogrid4", "autodock-gpu"]
    assert "autodock-gpu" in cat.dependents("cuda-core")
    # GNINA's binary always loads cuDNN and the rest, whatever the GPU generation
    assert "gnina" in cat.dependents("cuda-dnn") and "gnina" in cat.dependents("cuda-core")
    assert [c.id for c in cat.resolve(["gnina"], host(gpus=[BLACKWELL]).capabilities)] == ["core", "cuda-core", "cuda-dnn", "gnina"]


def test_building_from_source_is_announced():
    r = rate(Catalog.load().get("autodock-gpu"), host(gpus=[BLACKWELL]))
    assert r.status == "ok" and r.remote_possible                         # it works here; the build is good to know, not a limit
    assert any("builds it for exactly your GPU" in note for note in r.notes) and not r.caveats
    ampere = rate(Catalog.load().get("autodock-gpu"), host(gpus=[AMPERE]))
    assert ampere.status == "ok" and ampere.notes == []


def test_boltz2_manifest_check_prints_boltz_version():
    comp = Catalog.load().get("boltz2")
    joined = " ".join(comp.check)
    assert "Boltz" in joined and "version('boltz')" in joined
