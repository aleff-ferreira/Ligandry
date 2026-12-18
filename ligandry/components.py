"""Component manifests: loading, validation, dependency resolution, compatibility rating and profiles.

A manifest describes one installable part (UX_SPEC 3.11): what it is for in plain words (`title`, `why`), what it
costs (`download_mb`, `disk_mb`), what the host must offer (`min_glibc`, `cuda_min`, `gpu_min_cc`, `needs_tools`,
`needs_libs`), where it comes from (`hosts`, pinned steps with checksums) and how it is verified (`check`, `selftest`).
Compatibility text is split: `caveats` (a capability is missing: works with limits or not at all) and `info`
(something the user should know although it works), so a working engine never reads "caveats".
"""

from __future__ import annotations

import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple

if sys.version_info >= (3, 11):
    import tomllib
else:  # pragma: no cover
    import tomli as tomllib

from .runtime import version_at_least
from .system import SystemInfo

MANIFEST_DIR = Path(__file__).parent / "components"
GROUPS = ("core", "runtime", "engine", "prep", "backend", "extra")
STEP_TYPES = frozenset({"venv", "conda_env", "download", "git", "github_release", "run", "copy", "copy_bundled"})

PROFILES: Dict[str, List[str]] = {
    "starter": ["core", "rdkit-meeko", "autogrid4", "autodock-gpu", "sample-data"],
    "minimal": ["core"],
    "docking": ["core", "rdkit-meeko", "openbabel", "autodock-gpu", "autogrid4", "vina-gpu", "gnina"],
    "full": ["core", "rdkit-meeko", "openbabel", "s4pred", "seqkit", "pose-validity", "cabs-flex", "autodock-gpu",
             "autogrid4", "vina-gpu", "gnina", "boltz2", "dynamicbind", "cellgemma", "backend-ssh",
             "backend-slurm", "backend-container", "sample-data"],
    "hpc-worker": ["core", "rdkit-meeko", "openbabel", "autodock-gpu", "autogrid4", "vina-gpu",
                   "gnina", "boltz2", "dynamicbind"],
    # the goal cards of UX_SPEC SETUP.CHOOSE (API_CONTRACT 4.6): one engine each, resolved with its dependencies
    "example_only": ["core", "sample-data"],
    "gnina": ["core", "rdkit-meeko", "autogrid4", "gnina", "sample-data"],
    "boltz2": ["core", "rdkit-meeko", "boltz2", "sample-data"],
    "dynamicbind": ["core", "rdkit-meeko", "dynamicbind", "sample-data"],
    "cellgemma": ["core", "rdkit-meeko", "cellgemma"],
    "cabs-flex": ["core", "cabs-flex"],
}
PROFILE_ENGINE: Dict[str, Optional[str]] = {"starter": "autodock-gpu", "minimal": None, "docking": None, "full": None, "hpc-worker": None,
                                            "example_only": None, "gnina": "gnina", "boltz2": "boltz2", "dynamicbind": "dynamicbind",
                                            "cellgemma": "cellgemma", "cabs-flex": None}
PROFILE_TITLES: Dict[str, Tuple[str, str]] = {
    "starter": ("Start docking on this computer",
                "The launcher, molecule preparation, scoring maps, the cheapest working docking engine for this GPU and the Example data."),
    "minimal": ("Just the launcher", "The server and web interface, nothing else."),
    "docking": ("Every docking engine", "Preparation tools and all docking engines that can run here."),
    "full": ("Everything", "All engines, preparation tools, backends and the Example data that can run here."),
    "hpc-worker": ("Worker for a cluster", "Engines and preparation tools without the interface, for a machine that only runs jobs."),
    "example_only": ("Just look around with the Example", "The Example screen's protein and molecules, nothing else."),
    "gnina": ("Add AI re-scoring (GNINA)", "GNINA plus the GPU libraries it needs, added automatically."),
    "boltz2": ("Predict how molecules bind with AI (Boltz-2)", "Boltz-2 and its model download step."),
    "dynamicbind": ("Flexible-protein docking (DynamicBind)", "DynamicBind, which lets the protein move."),
    "cellgemma": ("Predict how cells respond to a molecule (CellGemma)",
                  "CellGemma, its model and decoders (about 20 GB), and molecule preparation. It does not dock and does not use a protein."),
    "cabs-flex": ("Study how a protein moves and where a peptide binds (CABS-flex)",
                  "CABS-flex with its Fortran compiler, PyTorch and the cg2all model files (about 3 GB). It runs on the processor and does not dock small molecules."),
}


def conditions_met(spec: dict, caps: set) -> bool:
    """`when` (all must be present on the host) and `unless` (none may be present), as used by install
    steps and conditional dependencies."""
    return set(spec.get("when", [])) <= caps and not (set(spec.get("unless", [])) & caps)


@dataclass
class Component:
    id: str
    name: str
    group: str                       # core | runtime | engine | prep | backend | extra
    description: str
    size_mb: int = 0                 # legacy single number; download_mb and disk_mb are what the plan shows
    requires: List[str] = field(default_factory=list)       # other component ids
    dependencies: List[dict] = field(default_factory=list)  # conditional: {id, when?, unless?} (host capabilities)
    os: List[str] = field(default_factory=list)             # empty = any
    arch: List[str] = field(default_factory=list)           # empty = any
    needs: List[str] = field(default_factory=list)          # host capability tokens (advisory)
    caveats: Dict[str, str] = field(default_factory=dict)   # capability token -> text when it is MISSING
    info: Dict[str, str] = field(default_factory=dict)      # capability token -> note when PRESENT (e.g. a source build)
    blocked_when: Dict[str, str] = field(default_factory=dict)   # capability token -> reason the component cannot run when PRESENT
    install: List[dict] = field(default_factory=list)
    check: Optional[List[str]] = None                       # executed after install and by the doctor
    uninstall: List[dict] = field(default_factory=list)
    title: str = ""                                         # plain name for the wizard
    why: str = ""                                           # one sentence: what it is for
    version: str = ""
    download_mb: int = 0
    disk_mb: int = 0
    min_glibc: Optional[str] = None
    cuda_min: Optional[str] = None                          # compared with the driver's CUDA version, never a driver number
    driver_min: Dict[str, object] = field(default_factory=dict)   # {cuda, driver, verified}; shown only when verified
    gpu_min_cc: Optional[str] = None
    vram_min_mb: Optional[int] = None                       # advisory (UX_SPEC S44): a note, never a blocker
    relocatable: bool = True
    rebuild_on: List[str] = field(default_factory=list)
    selftest: Optional[str] = None
    hosts: List[str] = field(default_factory=list)
    apt: Dict[str, str] = field(default_factory=dict)       # tool or library -> apt package
    needs_tools: List[str] = field(default_factory=list)    # executables the steps need (git, make, g++)
    needs_libs: List[str] = field(default_factory=list)     # loader libraries the result needs (libgomp.so.1)
    source_archive: Dict[str, str] = field(default_factory=dict)   # {url, sha256}: fallback when git is missing
    provides: List[str] = field(default_factory=list)       # ids this component satisfies when installed (legacy layouts)
    hidden: bool = False                                    # never offered; shown only when already installed
    verified: bool = True                                   # false: never run by the project; the product says "Not verified"

    @property
    def display_title(self) -> str:
        return self.title or self.name

    @staticmethod
    def from_toml(path: Path) -> "Component":
        data = tomllib.loads(path.read_text(encoding="utf-8"))
        plat = data.get("platform", {})
        return Component(
            id=data["id"], name=data["name"], group=data["group"],
            description=data.get("description", ""), size_mb=data.get("size_mb", 0),
            requires=data.get("requires", []), dependencies=data.get("dependency", []),
            os=plat.get("os", []), arch=plat.get("arch", []),
            needs=plat.get("needs", []), caveats=data.get("caveats", {}), info=data.get("info", {}),
            blocked_when=data.get("blocked_when", {}),
            install=data.get("install", []), check=data.get("check"),
            uninstall=data.get("uninstall", []),
            title=data.get("title", ""), why=data.get("why", ""), version=str(data.get("version", "")),
            download_mb=data.get("download_mb", data.get("size_mb", 0)), disk_mb=data.get("disk_mb", data.get("size_mb", 0)),
            min_glibc=data.get("min_glibc"), cuda_min=data.get("cuda_min"), driver_min=data.get("driver_min", {}),
            gpu_min_cc=data.get("gpu_min_cc"), vram_min_mb=data.get("vram_min_mb"), relocatable=data.get("relocatable", True),
            rebuild_on=data.get("rebuild_on", []), selftest=data.get("selftest"), hosts=data.get("hosts", []),
            apt=data.get("apt", {}), needs_tools=data.get("needs_tools", []), needs_libs=data.get("needs_libs", []),
            source_archive=data.get("source_archive", {}), provides=data.get("provides", []),
            hidden=data.get("hidden", False), verified=data.get("verified", True),
        )

    def applicable_steps(self, caps: set) -> List[dict]:
        return [s for s in self.install if conditions_met(s, caps)]

    def tools_needed(self, caps: set) -> List[str]:
        """Executables the applicable steps need: component-level plus per-step `needs_tools`."""
        tools = list(self.needs_tools)
        for step in self.applicable_steps(caps):
            tools += step.get("needs_tools", [])
            if step["type"] == "git" and not self.source_archive:
                tools.append("git")
        return list(dict.fromkeys(tools))

    def libs_needed(self, caps: set) -> List[str]:
        libs = list(self.needs_libs)
        for step in self.applicable_steps(caps):
            libs += step.get("needs_libs", [])
        return list(dict.fromkeys(libs))


_PINNED_RELEASE_KEYS = ("tag", "asset", "sha256")


def validate_component(comp: Component, known: Iterable[str]) -> List[str]:
    """Problems with a manifest (schema test over `components/*.toml`); an empty list means it is well formed."""
    known = set(known)
    problems: List[str] = []
    if comp.group not in GROUPS:
        problems.append(f"{comp.id}: unknown group {comp.group}")
    if not comp.hidden and not comp.why:
        problems.append(f"{comp.id}: missing `why`")
    if not comp.hidden and not comp.title:
        problems.append(f"{comp.id}: missing `title`")
    for dep in comp.requires + [d["id"] for d in comp.dependencies] + comp.provides:
        if dep not in known:
            problems.append(f"{comp.id}: unknown component {dep}")
    for n, step in enumerate(comp.install + comp.uninstall):
        where = f"{comp.id} step {n + 1}"
        if step.get("type") not in STEP_TYPES:
            problems.append(f"{where}: unknown step type {step.get('type')}")
            continue
        for key in ("when", "unless"):
            if not all(isinstance(t, str) for t in step.get(key, [])):
                problems.append(f"{where}: bad {key} list")
        if not step.get("title") or not step.get("why"):
            problems.append(f"{where}: missing title or why")
        if step["type"] == "github_release" and any(k not in step for k in _PINNED_RELEASE_KEYS):
            problems.append(f"{where}: github_release must pin tag, asset and sha256")
        if step["type"] == "git" and not step.get("commit"):
            problems.append(f"{where}: git step must pin a commit")
        if step["type"] == "download" and not step.get("sha256") and not step.get("unverified"):
            problems.append(f"{where}: download without sha256 (set unverified = true to acknowledge)")
        if step["type"] == "venv" and not step.get("python"):
            problems.append(f"{where}: venv step must pin a Python version")
        if "sha256" in step and not re.fullmatch(r"[0-9a-f]{64}", str(step["sha256"])):
            problems.append(f"{where}: sha256 is not 64 hex characters")
        est = step.get("est_seconds")
        if est is not None and not (isinstance(est, list) and len(est) == 2 and all(isinstance(x, (int, float)) for x in est)):
            problems.append(f"{where}: est_seconds must be [low, high]")
    return problems


@dataclass
class Compatibility:
    status: str                 # ok | caveats | unavailable
    notes: List[str] = field(default_factory=list)      # it works; good to know
    caveats: List[str] = field(default_factory=list)    # something is missing: limits, or why it cannot run
    remote_possible: bool = False
    states: List[str] = field(default_factory=list)     # UX_SPEC 3.7 state ids this rating detected

    @property
    def reasons(self) -> List[str]:
        return self.caveats + self.notes


class Catalog:
    def __init__(self, components: Iterable[Component]):
        self.components: Dict[str, Component] = {c.id: c for c in components}

    @classmethod
    def load(cls, directory: Path = MANIFEST_DIR) -> "Catalog":
        return cls(Component.from_toml(p) for p in sorted(directory.glob("*.toml")))

    def get(self, cid: str) -> Component:
        try:
            return self.components[cid]
        except KeyError:
            raise KeyError(f"Unknown component '{cid}'. Known: {', '.join(sorted(self.components))}")

    def offered(self) -> List[Component]:
        """Components a user may choose (hidden legacy layouts excluded)."""
        return [c for c in self.components.values() if not c.hidden]

    @staticmethod
    def deps_of(comp: Component, caps: Optional[set] = None) -> List[str]:
        """Dependencies of a component; conditional ones count only when host capabilities `caps` are given."""
        conditional = [d["id"] for d in comp.dependencies if caps is not None and conditions_met(d, caps)]
        return list(dict.fromkeys(comp.requires + conditional))

    def resolve(self, selected: Iterable[str], caps: Optional[set] = None) -> List[Component]:
        """Return selected components plus dependencies, in install order (deps first).

        Pass the host capabilities to include conditional dependencies (e.g. the CUDA runtime on NVIDIA hosts).
        """
        order: List[Component] = []
        seen: set = set()
        visiting: set = set()

        def visit(cid: str) -> None:
            if cid in seen:
                return
            if cid in visiting:
                raise ValueError(f"Dependency cycle at '{cid}'")
            visiting.add(cid)
            comp = self.get(cid)
            for dep in self.deps_of(comp, caps):
                visit(dep)
            visiting.discard(cid)
            seen.add(cid)
            order.append(comp)

        for cid in selected:
            visit(cid)
        return order

    def dependents(self, cid: str) -> List[str]:
        return [c.id for c in self.components.values()
                if cid in c.requires or cid in (d["id"] for d in c.dependencies)]

    def satisfied(self, cid: str, installed: Iterable[str]) -> bool:
        """Installed directly, or provided by an installed component with an older layout (cuda-runtime -> cuda-core)."""
        installed = set(installed)
        if cid in installed:
            return True
        return any(cid in self.components[i].provides for i in installed if i in self.components)

    def why_included(self, cid: str, selected: Iterable[str], caps: Optional[set]) -> Optional[str]:
        """The selected component that pulls `cid` in, or None when `cid` was selected itself."""
        if cid in set(selected):
            return None
        for sid in selected:
            if cid in [c.id for c in self.resolve([sid], caps)]:
                return sid
        return None


def _gpu_cc_ok(component: Component, system: SystemInfo) -> Optional[str]:
    """A sentence when every GPU is below `gpu_min_cc`; None otherwise (unknown capabilities never block)."""
    if not component.gpu_min_cc or not system.gpus:
        return None
    known = [g for g in system.gpus if g.cc_tuple]
    if known and all(version_at_least(g.compute_cap, component.gpu_min_cc) is False for g in known):
        return (f"{component.display_title} needs a GPU of compute capability {component.gpu_min_cc} or newer; "
                f"this computer has {', '.join(g.compute_cap for g in known)}")
    return None


def rate(component: Component, system: SystemInfo) -> Compatibility:
    """Rate a component against a host. Engines that lack hardware can still target a remote backend."""
    remote = component.group == "engine"
    if component.os and system.os not in component.os:
        return Compatibility("unavailable", caveats=[f"Requires OS {component.os}, host is {system.os}"], remote_possible=remote)
    if component.arch and system.arch not in component.arch:
        return Compatibility("unavailable", caveats=[f"Requires arch {component.arch}, host is {system.arch}"],
                             remote_possible=remote, states=["S14"] if system.arch == "aarch64" else [])
    caps = system.capabilities
    if version_at_least(system.glibc, component.min_glibc) is False:
        return Compatibility("unavailable", caveats=[f"{component.display_title} needs glibc {component.min_glibc} and this computer has {system.glibc}"],
                             remote_possible=remote, states=["S05"])
    for token, reason in component.blocked_when.items():
        if token in caps:
            return Compatibility("unavailable", caveats=[reason], remote_possible=remote)
    too_old_gpu = _gpu_cc_ok(component, system)
    if too_old_gpu:
        return Compatibility("unavailable", caveats=[too_old_gpu], remote_possible=remote, states=["S12"])
    if system.wsl_kind == "1" and "gpu:nvidia" in component.needs:
        return Compatibility("unavailable", caveats=["WSL version 1 cannot use the graphics card"], remote_possible=remote, states=["S06"])
    caveats, states = [], []
    if system.gpus and component.cuda_min and version_at_least(system.driver_cuda_version, component.cuda_min) is False:
        caveats.append(f"Your driver supports CUDA {system.driver_cuda_version}; {component.display_title} needs CUDA {component.cuda_min}")
        states.append("S10")
    missing = [n for n in component.needs if n not in caps]
    caveats += [component.caveats.get(m, f"Host lacks '{m}'") for m in missing]
    notes = [text for token, text in component.info.items() if token in caps]
    if component.vram_min_mb and system.gpus and all(g.memory_mb < component.vram_min_mb for g in system.gpus):
        notes.append(f"{component.display_title} may not fit in {max(g.memory_mb for g in system.gpus) / 1024:.0f} GB of GPU memory for large inputs")
        states.append("S44")
    if caveats:
        return Compatibility("caveats", notes=notes, caveats=caveats, remote_possible=remote, states=states)
    return Compatibility("ok", notes=notes, remote_possible=remote, states=states)


@dataclass
class ResolvedProfile:
    id: str
    title: str
    description: str
    components: List[str]                       # in install order, dependencies included, unavailable dropped
    dropped: List[Dict[str, Optional[str]]]     # {id, reason, state_id}
    note: str = ""


def resolve_profile(name: str, catalog: Catalog, system: SystemInfo) -> ResolvedProfile:
    """A profile for this host: unavailable components are dropped with their reason (UX_SPEC 3.8).

    `starter` keeps the cheapest docking engine that can work here: prebuilt AutoDock-GPU with `cuda-core`, the source
    build on Blackwell, or the OpenCL build when no NVIDIA GPU but an OpenCL driver exists. With none of these the
    Starter is "prepare only".
    """
    title, description = PROFILE_TITLES.get(name, (name, ""))
    wanted = list(PROFILES[name])
    dropped: List[Dict[str, Optional[str]]] = []
    note = ""
    caps = system.capabilities
    if name == "starter" and "autodock-gpu" in wanted and not (caps & {"gpu:nvidia", "opencl"}):
        wanted.remove("autodock-gpu")
        dropped.append({"id": "autodock-gpu", "reason": "No NVIDIA GPU and no OpenCL driver: docking cannot run here, preparation can",
                        "state_id": "S07" if system.wsl and system.wsl_kind == "2" else "S08"})
        note = "prepare only"
    keep: List[str] = []
    for cid in wanted:
        comp = catalog.get(cid)
        compat = rate(comp, system)
        deps_unavailable = [d for d in catalog.resolve([cid], caps) if rate(d, system).status == "unavailable" and d.id != cid]
        if compat.status == "unavailable":
            dropped.append({"id": cid, "reason": compat.caveats[0] if compat.caveats else "cannot run on this computer",
                            "state_id": compat.states[0] if compat.states else None})
        elif deps_unavailable:
            dep_states = rate(deps_unavailable[0], system).states
            dropped.append({"id": cid, "reason": f"needs {deps_unavailable[0].display_title}, which cannot run here",
                            "state_id": dep_states[0] if dep_states else None})
        else:
            keep.append(cid)
    order = [c.id for c in catalog.resolve(keep, caps)]
    return ResolvedProfile(name, title, description, order, dropped, note)
