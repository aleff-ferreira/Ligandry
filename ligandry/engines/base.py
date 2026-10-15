"""Engine plugin interface shared by every docking / co-folding engine.

Engines never build shell strings: `build_command` returns an argument list.
`detect()` is advisory: it reports where an engine can run, it never blocks configuring one.

Besides running, an engine describes itself (`describe()`: the card of UX_SPEC 4.4 with sentences, scores, limits,
presets and evidence tags), says what it does with a flexibility request (`honours()`, UX_SPEC 5.8) and which
prepared file it reads for a molecule (`input_file_for()`, UX_SPEC 5.8), so that no page holds an engine fact of
its own (L2).
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Mapping, Optional, Sequence, Tuple

from ..messages import load as _catalogue
from ..runtime import Health, probe
from .evidence import ESTIMATE, UNVERIFIED, engine_evidence, is_unverified

if TYPE_CHECKING:                                     # pragma: no cover
    from ..system import SystemInfo

HONOUR_KINDS = ("free_bonds", "opened_ring", "frozen_bonds", "rigid_body", "protein")
HONOUR_STATUSES = ("honoured", "changed", "not_applicable")


@dataclass
class Box:
    center: tuple          # (x, y, z) in angstrom
    size: tuple            # (x, y, z) in angstrom


_SUFFIX_FORMAT = {".pdbqt": "pdbqt", ".sdf": "sdf", ".sd": "sdf", ".mol": "sdf", ".mol2": "mol2", ".pdb": "pdb"}


@dataclass
class Ligand:
    name: str
    smiles: Optional[str] = None
    path: Optional[Path] = None          # prepared file (pdbqt / sdf / ...)
    files: Dict[str, Path] = field(default_factory=dict)      # format -> file; `path` is registered under its own format
    sequence: Optional[str] = None       # one-letter peptide sequence; a structure/SMILES can be derived from it

    def __post_init__(self) -> None:
        if self.path is not None:
            fmt = _SUFFIX_FORMAT.get(Path(self.path).suffix.lower())
            if fmt:
                self.files.setdefault(fmt, Path(self.path))

    def file_for(self, formats: Sequence[str]) -> Optional[Path]:
        """First available file among `formats` (an engine's preference order)."""
        return next((self.files[f] for f in formats if f in self.files), None)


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
    short: str = ""                       # two-letter id used in catalogue ids and notice codes (adg, gn, vg, b2, db)
    component: str = ""                   # installer component that provides this engine
    capabilities: frozenset = frozenset() # needs_box, needs_pdbqt, returns_pose, co_folds, ...
    ligand_formats: Tuple[str, ...] = ()  # structure files the engine reads, best first; () = SMILES only
    receptor_format: Optional[str] = None # "pdbqt" when the engine needs a prepared receptor (None = PDB as given)
    uses_cuda: bool = False               # the health check also initialises CUDA through the runtime library
    device_param: Optional[str] = None    # the parameter that names a graphics card, if any
    device_index_base: Optional[int] = None   # AutoDock-GPU counts cards from 1, GNINA and DynamicBind from 0
    HONOURS: Dict[str, str] = {}          # flexibility request kind -> honoured | changed | not_applicable

    @abstractmethod
    def detect(self, prefix: Path) -> EngineStatus: ...

    @abstractmethod
    def schema(self) -> Dict[str, Any]:
        """JSON-Schema describing engine parameters, with `x-ligandry` annotations; the web UI renders its form from this."""

    @abstractmethod
    def build_command(self, job: JobSpec, executable: Path) -> List[str]: ...

    @abstractmethod
    def parse(self, job: JobSpec, stdout: str) -> Result: ...

    def prepare(self, job: JobSpec) -> None:
        """Optional: write input files (YAML, CSV, grids) into job.workdir before the command runs."""

    def working_directory(self, job: JobSpec, executable: Path) -> Optional[Path]:
        """Optional: directory the command must run in (some tools use cwd-relative paths)."""
        return None

    def environment(self, prefix: Path) -> Dict[str, str]:
        """Optional: environment variables the process needs (e.g. LD_LIBRARY_PATH for bundled CUDA libs)."""
        return {}

    def probe_command(self, executable: Path) -> List[str]:
        """Command `health` runs to see whether the executable starts; override when it is not runnable itself."""
        return [str(executable), "--version"]

    def health(self, prefix: Path, executable: Optional[Path] = None) -> Health:
        """Can the installed engine start? Cheap: it never launches real work. `health.diagnose` decodes the answer."""
        exe = executable or self.detect(prefix).executable
        if exe is None:
            return Health(False, "component not installed")
        return probe(self.probe_command(exe), self.environment(prefix))

    # ---- describing itself (UX_SPEC 4.4, 5.8, 11.2) ---------------------------------------------
    def describe(self, prefix: Path, system: Optional["SystemInfo"] = None,
                 data_dir: Optional[Path] = None) -> Dict[str, Any]:
        """The engine card: sentences, scores, limits with provenance, presets, honours table, state on this host."""
        from .describe import build_card                  # late: describe imports the rule modules

        return build_card(self, prefix, system, data_dir)

    def defaults(self) -> Dict[str, Any]:
        """Ligandry's default for every parameter that has one (the schema's `default`)."""
        return {k: p["default"] for k, p in self.schema().get("properties", {}).items() if "default" in p}

    def scores(self) -> List[Dict[str, Any]]:
        """Score definitions: id (a Result field), unit, direction, whether it is the primary score."""
        return []

    def constraints(self) -> List[Dict[str, Any]]:
        """Limits other than torsions / atoms / atom types (box ceilings, affinity atoms), each with provenance."""
        return []

    def limits(self, prefix: Path, data_dir: Optional[Path] = None) -> Optional[Dict[str, Any]]:
        """The probed limits document stored with the engine, or None when the engine has no such ceilings."""
        return None

    def _limits_document(self, prefix: Path, data_dir: Optional[Path] = None) -> Optional[Dict[str, Any]]:
        """`plan.limits` (B3) keeps the stored probe, the headers and the table; here it gains its evidence tag."""
        from ..paths import get_data
        from ..plan import limits as plan_limits

        found = plan_limits.engine_limits(Path(prefix), Path(data_dir or get_data()), self.id, probe=False)
        if found is None:
            return None
        doc = found.to_dict()
        doc["evidence"] = {"probe": "measured_here", "headers": "engine_docs"}.get(found.source, "unverified")
        return doc

    def speed(self, selftest: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Seconds per molecule with evidence; an engine never run on a Ligandry host shows no estimate (L8)."""
        return {"seconds_per_molecule": None, "evidence": UNVERIFIED,
                "basis": _catalogue().text("engines.card.no_estimate"), "measured_here": None}

    def _measured_here(self, selftest: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        docking = (selftest or {}).get("docking") or {}
        if not selftest or not selftest.get("ok") or docking.get("seconds") is None:
            return None
        return {"seconds": docking["seconds"], "at": selftest.get("finished_at"),
                "basis": _catalogue().text("engines.card.selftest_basis")}

    def honours(self, kind: str, **detail: Any) -> Dict[str, Any]:
        """What this engine does with a flexibility request, in its own words (UX_SPEC 5.8)."""
        if kind not in HONOUR_KINDS:
            raise ValueError(f"unknown request kind {kind!r}")
        status = self.HONOURS[kind]
        return {"status": status, "text": _catalogue().text(f"engines.{self.short}.honours.{kind}", **detail),
                "evidence": engine_evidence(self.id), "basis": "engine"}

    def input_file_for(self, audit: Optional[Mapping[str, Any]], settings: Mapping[str, Any]) -> Dict[str, Any]:
        """Which prepared file this engine reads for a molecule: format, whether the count is the engine's own
        or estimated, and why. `audit` is the molecule's flexibility audit (UX_SPEC 11.4 `FlexAudit`) or None."""
        fmt = self.ligand_formats[0] if self.ligand_formats else "smiles"
        return {"format": fmt, "basis": "engine", "reason": _catalogue().text(f"engines.{self.short}.card.reads_file")}

    def devices_info(self) -> Dict[str, Any]:
        return {"param": self.device_param, "index_base": self.device_index_base,
                "note": _catalogue().text(f"engines.{self.short}.devices")}

    def to_engine_index(self, device_index: int) -> Optional[int]:
        """The value of the device parameter for the device the interface stores as a 0-based index."""
        if self.device_param is None or self.device_index_base is None:
            return None
        return device_index + self.device_index_base

    @property
    def unverified(self) -> bool:
        return is_unverified(self.id)

    def _notes_speed(self, low: float, high: float, basis: str, selftest: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        return {"seconds_per_molecule": {"low": low, "high": high}, "evidence": ESTIMATE, "basis": basis,
                "measured_here": self._measured_here(selftest)}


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
