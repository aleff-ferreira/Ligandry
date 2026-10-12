"""Component manifests: loading, dependency resolution and compatibility rating."""

from __future__ import annotations

import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, List, Optional

if sys.version_info >= (3, 11):
    import tomllib
else:  # pragma: no cover
    import tomli as tomllib

from .system import SystemInfo

MANIFEST_DIR = Path(__file__).parent / "components"

PROFILES: Dict[str, List[str]] = {
    "minimal": ["core"],
    "docking": ["core", "rdkit-meeko", "openbabel", "autodock-gpu", "autogrid4", "vina-gpu", "gnina"],
    "full": ["core", "rdkit-meeko", "openbabel", "s4pred", "seqkit", "autodock-gpu",
             "autogrid4", "vina-gpu", "gnina", "boltz2", "dynamicbind", "backend-ssh",
             "backend-slurm", "backend-container", "sample-data"],
    "hpc-worker": ["core", "rdkit-meeko", "openbabel", "autodock-gpu", "autogrid4", "vina-gpu",
                   "gnina", "boltz2", "dynamicbind"],
}


@dataclass
class Component:
    id: str
    name: str
    group: str                       # core | engine | prep | backend | extra
    description: str
    size_mb: int = 0
    requires: List[str] = field(default_factory=list)       # other component ids
    os: List[str] = field(default_factory=list)             # empty = any
    arch: List[str] = field(default_factory=list)           # empty = any
    needs: List[str] = field(default_factory=list)          # host capability tokens (advisory)
    notes: Dict[str, str] = field(default_factory=dict)     # capability token -> hint when missing
    install: List[dict] = field(default_factory=list)
    check: Optional[List[str]] = None                       # health-check command
    uninstall: List[dict] = field(default_factory=list)

    @staticmethod
    def from_toml(path: Path) -> "Component":
        data = tomllib.loads(path.read_text(encoding="utf-8"))
        plat = data.get("platform", {})
        return Component(
            id=data["id"], name=data["name"], group=data["group"],
            description=data.get("description", ""), size_mb=data.get("size_mb", 0),
            requires=data.get("requires", []),
            os=plat.get("os", []), arch=plat.get("arch", []),
            needs=plat.get("needs", []), notes=data.get("notes", {}),
            install=data.get("install", []), check=data.get("check"),
            uninstall=data.get("uninstall", []),
        )


@dataclass
class Compatibility:
    status: str                 # ok | caveats | unavailable
    reasons: List[str] = field(default_factory=list)
    remote_possible: bool = False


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

    def resolve(self, selected: Iterable[str]) -> List[Component]:
        """Return selected components plus dependencies, in install order (deps first)."""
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
            for dep in comp.requires:
                visit(dep)
            visiting.discard(cid)
            seen.add(cid)
            order.append(comp)

        for cid in selected:
            visit(cid)
        return order

    def dependents(self, cid: str) -> List[str]:
        return [c.id for c in self.components.values() if cid in c.requires]


def rate(component: Component, system: SystemInfo) -> Compatibility:
    """Rate a component against a host. Engines that lack hardware can still target a remote backend."""
    if component.os and system.os not in component.os:
        return Compatibility("unavailable", [f"Requires OS {component.os}, host is {system.os}"],
                             remote_possible=component.group == "engine")
    if component.arch and system.arch not in component.arch:
        return Compatibility("unavailable", [f"Requires arch {component.arch}, host is {system.arch}"],
                             remote_possible=component.group == "engine")
    caps = system.capabilities
    missing = [n for n in component.needs if n not in caps]
    if missing:
        reasons = [component.notes.get(m, f"Host lacks '{m}'") for m in missing]
        return Compatibility("caveats", reasons, remote_possible=component.group == "engine")
    return Compatibility("ok")
