"""Engine plugin interface shared by every docking / co-folding engine.

Engines never build shell strings: `build_command` returns an argument list.
`detect()` is advisory: it reports where an engine can run, it never blocks configuring one.

Besides running, an engine describes itself (`describe()`: the `EngineDoc` of API_CONTRACT 4.16, the card of
UX_SPEC 4.4 with sentences, scores, limits, presets and evidence tags), says what it does with a flexibility request
(`honours()`, UX_SPEC 5.8) and which prepared file it reads for a molecule (`input_file_for()`, UX_SPEC 5.8), so that
no page holds an engine fact of its own (L2). Every fact the card prints is a class attribute or a method here, with
its evidence, never a literal in the interface.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Mapping, Optional, Sequence, Set, Tuple

from ..messages import load as _catalogue
from ..runtime import Health, probe
from .evidence import ESTIMATE, UNVERIFIED, engine_evidence, is_unverified

if TYPE_CHECKING:                                     # pragma: no cover
    from ..system import SystemInfo

HONOUR_KINDS = ("free_bonds", "opened_ring", "frozen_bonds", "rigid_body", "protein")
HONOUR_STATUSES = ("honoured", "changed", "not_applicable")
LIMIT_SOURCES = ("probe", "headers", "table", "engine_docs", "unknown")
LIMIT_EVIDENCE = {"probe": "measured_here", "headers": "engine_docs", "table": "unverified", "engine_docs": "engine_docs",
                  "unknown": "unverified"}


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


def known_version(*candidates: Optional[str]) -> Optional[str]:
    """Return a concrete version. Older reproducibility records use "unknown" for missing evidence."""
    return next((v.strip() for v in candidates if v and v.strip() and v.strip().lower() != "unknown"), None)


def unknown_limits(engine_version: Optional[str] = None) -> Dict[str, Any]:
    """The `Limits` document of API_CONTRACT 2.5 when nothing is known: nulls with `source: 'unknown'`, never a guess."""
    return {"max_torsions": None, "max_atoms": None, "max_atom_types": None, "max_grid_points": None, "max_edge_A": None,
            "source": "unknown", "engine_version": engine_version, "checked_at": None, "evidence": UNVERIFIED}


def limits_from_plan(doc: Optional[Mapping[str, Any]]) -> Optional[Dict[str, Any]]:
    """`ligandry.plan.limits.Limits` (probe, headers or table) as the contract's `Limits`, with its evidence tag."""
    if not doc:
        return None
    source = doc.get("source") if doc.get("source") in LIMIT_SOURCES else "unknown"
    return {"max_torsions": doc.get("max_torsions"), "max_atoms": doc.get("max_atoms"), "max_atom_types": doc.get("max_atom_types"),
            "max_grid_points": doc.get("max_grid_points"), "max_edge_A": doc.get("max_edge_A"), "source": source,
            "engine_version": doc.get("engine_version"), "checked_at": doc.get("checked_at"),
            "evidence": doc.get("evidence") or LIMIT_EVIDENCE[source]}


class Engine(ABC):
    id: str = ""
    name: str = ""
    short: str = ""                       # two-letter id used in catalogue ids and notice codes (adg, gn, vg, b2, db, cg)
    component: str = ""                   # installer component that provides this engine
    capabilities: frozenset = frozenset() # needs_box, needs_pdbqt, returns_pose, co_folds, ...
    ligand_formats: Tuple[str, ...] = ()  # structure files the engine reads, best first; () = SMILES only
    receptor_format: Optional[str] = None # "pdbqt" when the engine needs a prepared receptor (None = PDB as given)
    uses_cuda: bool = False               # the health check also initialises CUDA through the runtime library
    device_param: Optional[str] = None    # the parameter that names a graphics card, if any
    device_index_base: Optional[int] = None   # AutoDock-GPU counts cards from 1, GNINA and DynamicBind from 0
    device_kind: str = "none"             # index (which card) | count (how many) | none (API_CONTRACT 4.16)
    HONOURS: Dict[str, str] = {}          # flexibility request kind -> honoured | changed | not_applicable
    # ---- card facts (API_CONTRACT 4.16); each adapter states its own ---------------------------------------------
    runtime_model: str = "per_ligand"     # per_ligand | batch
    needs_box: str = "required"           # required | box_or_reference | optional_hint | none
    protein_treatment: str = "rigid"      # rigid | rigid_unless_flexres | predicted | moves | not_used (the engine never reads the protein)
    metal_treatment: Optional[str] = None # "plain_ion": the scoring function has no term for a metal's coordination (AutoDock4); None: not assessed
    molecule_treatment: str = "free_bonds_from_file"   # free_bonds_from_file | own_perception_or_file | generated | smiles_text (no structure at all)
    pose_format: str = "none"             # pdbqt | sdf | pdb | none
    pose_collected: bool = False
    pose_frame: str = "receptor"          # receptor | prediction
    torsional_term_kcal_per_bond: Optional[float] = None
    citation_url: str = ""

    @abstractmethod
    def detect(self, prefix: Path) -> EngineStatus: ...

    @abstractmethod
    def schema(self) -> Dict[str, Any]:
        """JSON-Schema describing engine parameters, with `x-ligandry` annotations; the web UI renders its form from this."""

    @abstractmethod
    def build_command(self, job: JobSpec, executable: Path) -> List[str]: ...

    @abstractmethod
    def parse(self, job: JobSpec, stdout: str) -> Result: ...

    def check_params(self, params: Mapping[str, Any]) -> List[str]:
        """Optional: sentences saying why a screen with these settings cannot run (the planner turns each into a blocker); [] when it can."""
        return []

    def rule_covers(self, problem: str, rule_codes: Set[str]) -> bool:
        """Optional: whether a rule of this engine that is raising a blocker (`rule_codes`) already says the problem `check_params` found, and
        says it with a fix of its own: the planner then keeps the rule's blocker and not the same thing twice."""
        return False

    def prepare(self, job: JobSpec) -> None:
        """Optional: write input files (YAML, CSV, grids) into job.workdir before the command runs."""

    def working_directory(self, job: JobSpec, executable: Path) -> Optional[Path]:
        """Optional: directory the command must run in (some tools use cwd-relative paths)."""
        return None

    def environment(self, prefix: Path) -> Dict[str, str]:
        """Optional: environment variables the process needs (e.g. LD_LIBRARY_PATH for bundled CUDA libs)."""
        return {}

    def brings_opencl(self, prefix: Path) -> bool:
        """Whether the installed component carries an OpenCL runtime of its own, so the host does not need one (Vina-GPU on an NVIDIA card with no OpenCL)."""
        return False

    def probe_command(self, executable: Path) -> List[str]:
        """Command `health` runs to see whether the executable starts; override when it is not runnable itself."""
        return [str(executable), "--version"]

    def parse_version(self, first_line: Optional[str]) -> Optional[str]:
        """The engine's own version from the first line its start-up probe printed; None when the line is not one."""
        return first_line or None

    def health(self, prefix: Path, executable: Optional[Path] = None) -> Health:
        """Can the installed engine start? Cheap: it never launches real work. `health.diagnose` decodes the answer
        into the contract's `EngineHealth`; this keeps the legacy four-field `Health` for the CLI and the runner."""
        exe = executable or self.detect(prefix).executable
        if exe is None:
            return Health(False, "component not installed")
        return probe(self.probe_command(exe), self.environment(prefix))

    # ---- describing itself (UX_SPEC 4.4, 5.8, 7.1; API_CONTRACT 4.16) -------------------------------------------
    def describe(self, prefix: Path, system: Optional["SystemInfo"] = None, data_dir: Optional[Path] = None,
                 refresh: bool = False) -> Dict[str, Any]:
        """The `EngineDoc`: sentences, scores, limits with provenance, presets, health, self-test, state on this host."""
        from .describe import build_doc                   # late: describe imports the rule modules

        return build_doc(self, prefix, system, data_dir, refresh=refresh)

    def selftest(self, prefix: Path, probe_limits: bool = True, device: Optional[str] = None,
                 data_dir: Optional[Path] = None, log: Any = None) -> Dict[str, Any]:
        """A real docking of the bundled test molecule on this computer, recorded with the engine (API_CONTRACT 4.19)."""
        from .selftest import run_selftest

        return run_selftest(self.id, prefix, probe_limits=probe_limits, device=device, data_dir=data_dir, log=log)

    def defaults(self) -> Dict[str, Any]:
        """Ligandry's default for every parameter that has one (the schema's `default`)."""
        return {k: p["default"] for k, p in self.schema().get("properties", {}).items() if "default" in p}

    def scores(self) -> List[Dict[str, Any]]:
        """Score definitions (`ScoreDef` without the catalogue's words): key, unit, direction, primary, typical range,
        uncertainty note. `key` is the field of `Result` (`score`) or of `Result.extras`."""
        return []

    def constraints(self) -> List[Dict[str, Any]]:
        """Limits other than torsions / atoms / atom types (box ceilings, affinity atoms), each with provenance.
        `ligandry.pocket` reads these by id (`grid_points_per_axis`, `grid_spacing_A`, `box_edge_A`, `box`)."""
        return []

    def limits(self, prefix: Path, data_dir: Optional[Path] = None) -> Dict[str, Any]:
        """The `Limits` of API_CONTRACT 2.5: read from the installed engine (probe, headers, table, documentation),
        with `source`, `checked_at` and `evidence`; `source: 'unknown'` and nulls when nothing is known."""
        return unknown_limits()

    def _limits_document(self, prefix: Path, data_dir: Optional[Path] = None) -> Optional[Dict[str, Any]]:
        """`plan.limits` (B3) keeps the stored probe, the headers and the table; here it gains its evidence tag."""
        from ..paths import get_data
        from ..plan import limits as plan_limits

        found = plan_limits.engine_limits(Path(prefix), Path(data_dir or get_data()), self.id, probe=False)
        return limits_from_plan(found.to_dict()) if found is not None else None

    def quality_bands(self) -> Optional[Dict[str, Any]]:
        """`QualityBands` (API_CONTRACT 2.5): free-bond counts above which docking gets less reliable, with provenance."""
        return None

    def timing(self, selftest: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Seconds per molecule with evidence (`EngineDoc.timing`); an engine never run on a Ligandry host shows no
        estimate at all (L8): `per_ligand_s` null, evidence `unverified`."""
        return {"per_ligand_s": None, "evidence": UNVERIFIED, "basis": _catalogue().text("engines.card.no_estimate"),
                "measured_at": None}

    def honours(self, kind: str, **detail: Any) -> Dict[str, Any]:
        """What this engine does with a flexibility request, in its own words (UX_SPEC 5.8)."""
        if kind not in HONOUR_KINDS:
            raise ValueError(f"unknown request kind {kind!r}")
        status = self.HONOURS[kind]
        return {"status": status, "text": _catalogue().text(f"engines.{self.short}.honours.{kind}", **detail),
                "evidence": engine_evidence(self.id), "basis": "engine"}

    def input_file_for(self, audit: Optional[Mapping[str, Any]], settings: Mapping[str, Any]) -> Dict[str, Any]:
        """Which prepared file this engine reads for a molecule: format, whether the count is the engine's own
        or estimated, and why. `audit` is the molecule's flexibility audit (API_CONTRACT 2.7 `FlexAudit`) or None."""
        fmt = self.ligand_formats[0] if self.ligand_formats else "smiles"
        return {"format": fmt, "basis": "engine", "reason": _catalogue().text(f"engines.{self.short}.card.reads_file")}

    def reads_file_rule(self) -> str:
        """One sentence on how the file an engine reads is chosen (`EngineDoc.reads_file_rule`)."""
        return _catalogue().text(f"engines.{self.short}.reads_file.rule")

    def to_engine_index(self, device_index: int) -> Optional[int]:
        """The value of the device parameter for the device the interface stores as a 0-based index."""
        if self.device_param is None or self.device_index_base is None:
            return None
        return device_index + self.device_index_base

    @property
    def unverified(self) -> bool:
        return is_unverified(self.id)

    def _notes_timing(self, low: float, high: float, basis: str) -> Dict[str, Any]:
        """A per-molecule range measured on the notes' host: an estimate here, with the measurement as its basis."""
        return {"per_ligand_s": {"low": low, "high": high}, "evidence": ESTIMATE, "basis": basis, "measured_at": None}


@dataclass
class BatchSpec:
    receptor: Path
    ligands: List[Ligand]
    workdir: Path
    box: Optional[Box] = None
    params: Dict[str, Any] = field(default_factory=dict)


class BatchEngine(Engine):
    """Engines that screen a whole library in one process (model loaded once), e.g. DynamicBind."""

    runtime_model = "batch"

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
