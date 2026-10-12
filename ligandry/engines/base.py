"""Engine plugin interface shared by every docking / co-folding engine.

Engines never build shell strings: `build_command` returns an argument list.
`detect()` is advisory: it reports where an engine can run, it never blocks configuring one.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional


@dataclass
class Box:
    center: tuple          # (x, y, z) in angstrom
    size: tuple            # (x, y, z) in angstrom


@dataclass
class Ligand:
    name: str
    smiles: Optional[str] = None
    path: Optional[Path] = None          # prepared file (pdbqt / sdf / ...)


@dataclass
class JobSpec:
    receptor: Path
    ligand: Ligand
    workdir: Path
    box: Optional[Box] = None
    params: Dict[str, Any] = field(default_factory=dict)


@dataclass
class Result:
    ligand: str
    engine: str
    score: Optional[float] = None                 # engine's primary score
    score_direction: str = "lower_better"         # or higher_better
    pose_path: Optional[Path] = None
    extras: Dict[str, float] = field(default_factory=dict)   # e.g. lddt, cnn_score, ki
    error: Optional[str] = None


@dataclass
class EngineStatus:
    installed: bool
    version: Optional[str] = None
    executable: Optional[Path] = None
    devices: List[str] = field(default_factory=list)
    message: str = ""


class Engine(ABC):
    id: str = ""
    name: str = ""
    component: str = ""                   # installer component that provides this engine
    capabilities: frozenset = frozenset() # needs_box, needs_pdbqt, returns_pose, co_folds, ...

    @abstractmethod
    def detect(self, prefix: Path) -> EngineStatus: ...

    @abstractmethod
    def schema(self) -> Dict[str, Any]:
        """JSON-Schema describing engine parameters; the web UI renders its form from this."""

    @abstractmethod
    def build_command(self, job: JobSpec, executable: Path) -> List[str]: ...

    @abstractmethod
    def parse(self, job: JobSpec, stdout: str) -> Result: ...

    def prepare(self, job: JobSpec) -> None:
        """Optional: write input files (YAML, CSV, grids) into job.workdir before the command runs."""

    def working_directory(self, job: JobSpec, executable: Path) -> Optional[Path]:
        """Optional: directory the command must run in (some tools use cwd-relative paths)."""
        return None


@dataclass
class BatchSpec:
    receptor: Path
    ligands: List[Ligand]
    workdir: Path
    box: Optional[Box] = None
    params: Dict[str, Any] = field(default_factory=dict)


class BatchEngine(Engine):
    """Engines that screen a whole library in one process (model loaded once), e.g. DynamicBind."""

    @abstractmethod
    def prepare_batch(self, batch: BatchSpec) -> None: ...

    @abstractmethod
    def build_batch_command(self, batch: BatchSpec, executable: Path) -> List[str]: ...

    @abstractmethod
    def parse_batch(self, batch: BatchSpec, stdout: str) -> List[Result]: ...


REGISTRY: Dict[str, Engine] = {}


def register(engine: Engine) -> Engine:
    REGISTRY[engine.id] = engine
    return engine
