"""CABS-flex in Ligandry: how a protein moves, what a peptide looks like, and where a peptide binds.

CABS-flex standalone 3 (Nithin et al., Bioinformatics 2026; doi:10.1093/bioinformatics/btag876) is a coarse-grained simulation of proteins and
peptides with all-atom reconstruction (cg2all, then OpenMM). It does three jobs, which Ligandry calls studies:

* `flex`    the fluctuations of a protein around the structure it was given: ten representative models and an RMSF per residue;
* `peptide` the structure of a linear peptide from its sequence (an ensemble of ten models);
* `dock`    a flexible peptide searched over a receptor, with or without a hint of where it binds: ten complex models.

It is an optional component (`cabs-flex`, three environments and two model checkpoints). The simulation runs in `cabs_worker.py` under the CABS
environment's own Python; this module is the host's side: it checks a request, plans the command line, estimates the time and hardware, keeps
each study in a folder of its own, runs the worker as a job, and turns a model into a target the docking engines can use. It never sends a
structure anywhere: CABS-flex is given a local file, never a PDB code.

A study is a folder under `<data>/cabs/<id>/`: `study.json` (the document), `input/` (what CABS-flex was given), `work/` (its own output, mostly
removed afterwards), `results/` (models, ensemble, tables) and `result.json` (the worker's normalised answer).
"""

from __future__ import annotations

import json
import math
import os
import platform
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from . import estimate as est
from . import settings, targets
from .paths import get_cache, get_data, get_home
from .prep.tools import PrepError, find_tool

SCHEMA = 1
WORKER = Path(__file__).parent / "cabs_worker.py"
KINDS = ("flex", "peptide", "dock")
TITLES = {"flex": "Protein flexibility", "peptide": "Peptide model", "dock": "Peptide docking"}
JOB_KINDS = {"flex": "cabs.flex", "peptide": "cabs.peptide", "dock": "cabs.dock"}
MODES = ("flexible", "rigid", "plddt", "unleashed")
MODE_ARGS = {"flexible": ["flexible", "3", "3.8", "11.5"], "rigid": ["rigid", "5", "5.0", "15.0"], "plddt": ["plddt", "5", "5.0", "15.0"]}
PRESETS = ("quick", "standard", "thorough")
SAMPLING = {                                                   # annealing cycles, cycles per annealing, steps per cycle, replicas
    "flex": {"quick": (10, 25, 50, 1), "standard": (20, 50, 50, 1), "thorough": (40, 100, 50, 1)},
    "peptide": {"quick": (10, 25, 50, 1), "standard": (20, 50, 50, 1), "thorough": (40, 100, 50, 1)},
    "dock": {"quick": (10, 25, 50, 5), "standard": (20, 50, 50, 10), "thorough": (40, 100, 50, 10)},
}
AMINO = set("ACDEFGHIKLMNPQRSTVWY")
SECONDARY = set("CHET")
ENV_PYTHON = "LIGANDRY_CABS_PYTHON"                            # development, clusters and tests: the CABS environment's interpreter
ENV_CG2ALL = "LIGANDRY_CABS_CG2ALL"                            # ... and the bin folder of the cg2all environment
ENV_COMPILER = "LIGANDRY_CABS_FORTRAN"                         # ... and its gfortran (also read by cabs_build)
CHECKPOINTS = ("CalphaBasedModel.ckpt", "CalphaSCModel.ckpt")
CITATION = {"authors": "Nithin C, Wróblewski K, Szukało P, Fasemire A, Kuriata A, Kurcinski M, Koliński A, Kmiecik S",
            "title": "CABS-flex standalone 3: an open command-line platform for protein flexibility simulation, peptide structure modeling, and "
                     "protein-peptide docking", "journal": "Bioinformatics 2026;42(12):btag876", "doi": "10.1093/bioinformatics/btag876"}
ALSO_CITE = [                                                  # what a study's models are rebuilt and relaxed with (PubMed PMID 38000367 and 38154096)
    {"authors": "Heo L, Feig M", "title": "One bead per residue can describe all-atom protein structures", "journal": "Structure 2024;32(1):97-111.e6",
     "doi": "10.1016/j.str.2023.10.013", "for": "the all-atom rebuild of every model (cg2all; its weights are CC BY 4.0, Zenodo 8393343)"},
    {"authors": "Eastman P, Galvelis R, Pelaez RP, Abreu CRA, Farr SE, Gallicchio E, Gorenko A, Henry MM, Hu F, Huang J, Kramer A, Michel J, Mitchell JA, Pande VS, "
                "Rodrigues JPGLM, Rodriguez-Guerra J, Simmonett AC, Singh S, Swails J, Turner P, Wang Y, Zhang I, Chodera JD, De Fabritiis G, Markland TE",
     "title": "OpenMM 8: Molecular Dynamics Simulation with Machine Learning Potentials", "journal": "J Phys Chem B 2024;128(1):109-116",
     "doi": "10.1021/acs.jpcb.3c06662", "for": "the relaxation of the rebuilt models"},
]
_LOCKS: Dict[str, threading.RLock] = {}
_GUARD = threading.Lock()
_PROBE: Dict[str, Dict[str, Any]] = {}


class CabsError(Exception):
    """A study cannot be made or run; `code`, `title` and `cause` say why in words the interface can show."""

    def __init__(self, code: str, title: str, cause: Optional[str] = None, status: int = 422, install: Optional[str] = None,
                 fields: Optional[List[Dict[str, Any]]] = None):
        super().__init__(title)
        self.code, self.title, self.cause, self.status, self.install, self.fields = code, title, cause, status, install, fields


class Cancelled(Exception):
    """The study was stopped on request."""


# ---- the installation -------------------------------------------------------------------------------------------------------------------
def _env_dir(prefix: Path, name: str) -> Path:
    return Path(prefix) / "envs" / f"cabs-flex-{name}"


def python_for(prefix: Path) -> Path:
    """The CABS environment's interpreter, or `LIGANDRY_CABS_PYTHON`."""
    override = os.environ.get(ENV_PYTHON)
    if override:
        if Path(override).is_file():
            return Path(override)
        raise CabsError("E_CABS_TOOL_MISSING", "CABS-flex is not where it was said to be.", cause=f"{ENV_PYTHON} names a file that does not exist.", status=503)
    try:
        return find_tool(Path(prefix), "cabs-python")
    except PrepError as exc:
        raise CabsError("E_CABS_TOOL_MISSING", "CABS-flex is not installed." if supported_platform() else "CABS-flex is not available on this computer.",
                        cause=str(exc) if supported_platform() else "The CABS-flex component runs on Linux on x86-64 in this version.", status=503, install=_installable())


def cg2all_bin_for(prefix: Path) -> Path:
    override = os.environ.get(ENV_CG2ALL)
    folder = Path(override) if override else _env_dir(prefix, "cg2all") / "bin"
    if not (folder / "convert_cg2all").is_file():
        raise CabsError("E_CABS_TOOL_MISSING", "The all-atom reconstruction tool (cg2all) is not installed.", cause=f"No convert_cg2all in {folder.name}.",
                        status=503, install=_installable())
    return folder


def fortran_for(prefix: Path) -> Optional[Path]:
    override = os.environ.get(ENV_COMPILER)
    candidate = Path(override) if override else _env_dir(prefix, "build") / "bin" / "gfortran"
    return candidate if candidate.is_file() else None


def checkpoints_present(prefix: Path) -> bool:
    folder = cg2all_bin_for(prefix).parent
    return any(all((model / name).is_file() for name in CHECKPOINTS) for model in folder.glob("lib/python*/site-packages/cg2all/model"))


def builds_dir(prefix: Path) -> Path:
    return get_cache() / "cabs-builds"


def hosted() -> bool:
    return os.environ.get("LIGANDRY_HOSTED") == "1"


def supported_platform() -> bool:
    """The component's environments are built for Linux on x86-64 (its manifest says so); elsewhere there is nothing to install."""
    return sys.platform.startswith("linux") and platform.machine().lower() in ("x86_64", "amd64")


def _installable() -> Optional[str]:
    """The component to offer as the fix for a missing part, or None where it cannot be installed at all."""
    return "cabs-flex" if supported_platform() else None


def engine_source(prefix: Optional[Path] = None) -> str:
    """How the simulation engine is obtained: `supervisor` (the hosted workstation builds it for a confined process), `toolchain` (this computer's
    own Fortran compiler) or `none`."""
    from . import cabs_build
    if os.environ.get(cabs_build.ENV_SOCKET):
        return "supervisor"
    return "toolchain" if fortran_for(Path(prefix) if prefix else get_home()) is not None else "none"


def available(prefix: Optional[Path] = None) -> bool:
    """A cheap probe for the capability flags: are the parts there? (Nothing is started.)"""
    prefix = Path(prefix) if prefix else get_home()
    try:
        python_for(prefix)
        cg2all_bin_for(prefix)
        return checkpoints_present(prefix) and engine_source(prefix) != "none"
    except CabsError:
        return False


def probe(prefix: Optional[Path] = None, refresh: bool = False) -> Dict[str, Any]:
    """What the CABS environment can do (`cabs_worker.py --probe`): whether CABS loads, and whether MODELLER (disulfides, cyclic peptides) is there.
    Cached per interpreter; starting it takes a few seconds."""
    prefix = Path(prefix) if prefix else get_home()
    python = python_for(prefix)
    key = f"{python}:{python.stat().st_mtime_ns}"
    if key in _PROBE and not refresh:
        return _PROBE[key]
    # The hosted runtime is read-only and shared. Each account already has a
    # private data directory for its process and its tool caches.
    cache = get_data() / "cache" if hosted() else get_cache()
    try:
        proc = subprocess.run([str(python), "-B", str(WORKER), "--probe"], capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL,
                              env=_worker_env(prefix, cache / "cabs-probe", hosted_fd=None))
        lines = [json.loads(line) for line in proc.stdout.splitlines() if line.startswith("{")]
        answer = next((item for item in lines if item.get("event") == "probe"), None)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise CabsError("E_CABS_PROBE", "CABS-flex could not be started.", cause=str(exc), status=503)
    if not answer:
        raise CabsError("E_CABS_PROBE", "CABS-flex could not be started.", cause=(proc.stderr or "")[-400:], status=503)
    _PROBE[key] = answer
    return answer


def capabilities(prefix: Optional[Path] = None) -> Dict[str, Any]:
    """Everything the interface needs to decide what to offer: installed or not, what each part reports, the presets and their cost."""
    prefix = Path(prefix) if prefix else get_home()
    out: Dict[str, Any] = {"installed": False, "ready": False, "reason": None, "fixes": [], "engine": engine_source(prefix), "hosted": hosted(),
                           "kinds": list(KINDS), "presets": list(PRESETS), "modes": list(MODES), "citation": CITATION, "also_cite": ALSO_CITE,
                           "versions": None, "modeller": False, "cyclic": False}
    try:
        python_for(prefix)
        out["installed"] = True
        cg2all_bin_for(prefix)
        if not checkpoints_present(prefix):
            raise CabsError("E_CABS_TOOL_MISSING", "The cg2all model files are missing.", cause="CalphaSCModel.ckpt was not found.", status=503, install=_installable())
        if engine_source(prefix) == "none":
            raise CabsError("E_CABS_TOOL_MISSING", "No Fortran compiler is set up for CABS-flex.", cause="The build environment is missing.", status=503,
                            install=_installable())
        answer = probe(prefix)
        out["versions"] = answer.get("versions")
        out["modeller"] = bool(answer.get("modeller"))
        out["cyclic"] = bool(answer.get("modeller"))
        if not answer.get("ok"):
            raise CabsError("E_CABS_PROBE", "CABS-flex is installed but does not load.", cause=answer.get("why"), status=503, install=_installable())
        out["ready"] = True
    except CabsError as exc:
        out["reason"] = {"code": exc.code, "title": exc.title, "cause": exc.cause}
        out["fixes"] = [{"id": "install", "label": "Install CABS-flex", "kind": "install", "component": exc.install}] if exc.install else []
    return out


# ---- the request ------------------------------------------------------------------------------------------------------------------------
def _field(name: str, message: str) -> List[Dict[str, Any]]:
    return [{"type": "value_error", "loc": ["body", name], "msg": message, "input": None}]


def _whole(value: Any, name: str, low: int = 1, high: Optional[int] = None) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or int(value) != value or int(value) < low or (high is not None and int(value) > high):
        bound = f" from {low} to {high}" if high is not None else f" of {low} or more"
        raise CabsError("E_VALIDATION", f"{name} must be a whole number{bound}.", fields=_field(name, "out of range"))
    return int(value)


def _peptide(raw: Any) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        raise CabsError("E_VALIDATION", "A peptide is needed: its sequence, and optionally its secondary structure.", fields=_field("peptide", "missing"))
    sequence = str(raw.get("sequence") or "").strip().upper()
    if len(sequence) < 2:
        raise CabsError("E_VALIDATION", "A peptide needs at least two residues.", fields=_field("peptide.sequence", "too short"))
    wrong = sorted({c for c in sequence if c not in AMINO})
    if wrong:
        raise CabsError("E_VALIDATION", f"CABS-flex reads the 20 standard amino acids; {', '.join(wrong)} {'is' if len(wrong) == 1 else 'are'} not one.",
                        fields=_field("peptide.sequence", "not a standard residue"))
    ss = str(raw.get("secondary_structure") or "").strip().upper()
    if ss and (len(ss) != len(sequence) or set(ss) - SECONDARY):
        raise CabsError("E_VALIDATION", f"The secondary structure needs one letter (C coil, H helix, E strand, T turn) for each of the {len(sequence)} residues.",
                        fields=_field("peptide.secondary_structure", "wrong length or letters"))
    cyclic = bool(raw.get("cyclic"))
    bonds: List[Tuple[int, int]] = []
    for pair in raw.get("disulfides") or []:
        try:
            a, b = int(pair[0]), int(pair[1])
        except (TypeError, ValueError, IndexError):
            raise CabsError("E_VALIDATION", "A disulfide bond is a pair of residue numbers.", fields=_field("peptide.disulfides", "not a pair"))
        if not (1 <= a <= len(sequence) and 1 <= b <= len(sequence)) or a == b or sequence[a - 1] != "C" or sequence[b - 1] != "C":
            raise CabsError("E_VALIDATION", f"A disulfide bond joins two different cysteines of the peptide; {a} and {b} are not.",
                            fields=_field("peptide.disulfides", "not two cysteines"))
        bonds.append((min(a, b), max(a, b)))
    return {"sequence": sequence, "secondary_structure": ss or None, "cyclic": cyclic, "disulfides": sorted(set(bonds))}


def _restraints(raw: Any, kind: str) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for item in raw or []:
        try:
            a, b = str(item["a"]).strip(), str(item["b"]).strip()
            distance, weight = float(item.get("distance", 8.0)), float(item.get("weight", 1.0))
            style = str(item.get("kind") or "ca").lower()
        except (KeyError, TypeError, ValueError):
            raise CabsError("E_VALIDATION", "A restraint names two residues, a distance in angstroms and a weight from 0 to 1.", fields=_field("restraints", "malformed"))
        if style not in ("ca", "sc") or not (math.isfinite(distance) and distance > 0.0) or not (0.0 <= weight <= 1.0) or not re.fullmatch(r"[A-Za-z0-9]+:[A-Za-z0-9]+", a) \
                or not re.fullmatch(r"[A-Za-z0-9]+:[A-Za-z0-9]+", b):
            raise CabsError("E_VALIDATION", "A restraint is residue:chain twice (for example 12:A and 3:PEP1), a distance above 0 Å and a weight from 0 to 1.",
                            fields=_field("restraints", "out of range"))
        out.append({"a": a, "b": b, "distance": round(distance, 2), "weight": round(weight, 3), "kind": style})
    return out


def normalise(request: Dict[str, Any], prefix: Optional[Path] = None) -> Dict[str, Any]:
    """The checked request, with every default written in: what the study is and how it will be run. Raises `CabsError` (422) for a request
    that cannot run. It reads the target's document (its chains and their lengths), never its structure file, so a form can ask for an estimate
    as it is filled in."""
    prefix = Path(prefix) if prefix else get_home()
    kind = request.get("kind")
    if kind not in KINDS:
        raise CabsError("E_VALIDATION", f"A study is one of: {', '.join(KINDS)}.", fields=_field("kind", "unknown"))
    preset = request.get("preset") or "standard"
    if preset not in PRESETS:
        raise CabsError("E_VALIDATION", f"The sampling preset is one of: {', '.join(PRESETS)}.", fields=_field("preset", "unknown"))
    a, y, s, r = SAMPLING[kind][preset]
    given = request.get("sampling") or {}
    sampling = {"annealing": _whole(given.get("annealing", a), "annealing"), "cycles": _whole(given.get("cycles", y), "cycles"),
                "steps": _whole(given.get("steps", s), "steps"), "replicas": _whole(given.get("replicas", r), "replicas")}
    temperature = given.get("temperature")
    if temperature is not None:
        try:
            t0, t1 = float(temperature[0]), float(temperature[1])
        except (TypeError, ValueError, IndexError):
            raise CabsError("E_VALIDATION", "The temperature is two numbers: where the simulation starts and where it ends.", fields=_field("sampling.temperature", "malformed"))
        if not (math.isfinite(t0) and math.isfinite(t1) and t0 > 0 and t1 > 0):
            raise CabsError("E_VALIDATION", "A temperature on CABS's reduced scale is a number above zero.", fields=_field("sampling.temperature", "not a positive number"))
        sampling["temperature"] = [round(t0, 3), round(t1, 3)]
    seed = request.get("seed")
    seed = _whole(seed, "seed", 0, 2 ** 31 - 1) if seed is not None else secrets.randbelow(2 ** 31 - 1)
    models = _whole(request.get("models", 10), "models", 1)                 # CABS-flex returns as many as it has snapshots to cluster, fewer when it has fewer
    mode = request.get("mode") or ("rigid" if kind == "dock" else "flexible")
    if mode not in MODES:
        raise CabsError("E_VALIDATION", f"The restraint mode is one of: {', '.join(MODES)}.", fields=_field("mode", "unknown"))
    out: Dict[str, Any] = {"kind": kind, "name": (request.get("name") or "").strip()[:120] or None, "preset": preset, "sampling": sampling, "seed": seed,
                           "models": models, "mode": mode if kind != "peptide" else None, "minimize": bool(request.get("minimize", True)),
                           "restraints": _restraints(request.get("restraints"), kind), "target": None, "chains": [], "peptide": None,
                           "sizes": {}, "keep_raw": bool(request.get("keep_raw", False))}
    if kind in ("peptide", "dock"):
        out["peptide"] = _peptide(request.get("peptide"))
        if (out["peptide"]["cyclic"] or out["peptide"]["disulfides"]) and not probe(prefix).get("modeller"):
            raise CabsError("E_CABS_NEEDS_MODELLER", "Cyclic peptides and disulfide bonds need MODELLER, which this installation does not include.",
                            cause="MODELLER is licensed to academic non-profit use and cannot be installed for you. Install it into the CABS-flex environment "
                                  "with your own licence key, or remove the cyclisation and the disulfide bonds.", status=422,
                            fields=_field("peptide", "needs MODELLER"))
    receptor = 0
    if kind in ("flex", "dock"):
        target_id = request.get("target_id")
        if not target_id:
            raise CabsError("E_VALIDATION", "Choose the protein to study.", fields=_field("target_id", "missing"))
        try:
            doc = targets.load(str(target_id))
        except targets.TargetError as exc:
            raise CabsError(exc.code, exc.title, cause=exc.cause, status=exc.status)
        if doc.get("format") == "pdbqt":
            raise CabsError("E_CABS_INPUT", "This target was uploaded as a prepared PDBQT file.",
                            cause="CABS-flex reads atoms with their elements and residues; a PDBQT file has lost them. Upload the PDB or mmCIF file.", status=422)
        protein = [c for c in (doc.get("analysis") or {}).get("chains", []) if c.get("kind") in ("protein", "peptide")]
        kept = set((doc.get("choices") or {}).get("chains") or [c["id"] for c in protein])
        available_chains = [c for c in protein if c["id"] in kept]
        wanted = [str(c) for c in (request.get("chains") or [c["id"] for c in available_chains])]
        unknown = [c for c in wanted if c not in {x["id"] for x in available_chains}]
        if unknown or not wanted:
            raise CabsError("E_VALIDATION", f"Chain {', '.join(unknown) or '?'} is not a protein chain of this target. Chains: "
                            f"{', '.join(c['id'] for c in available_chains) or 'none'}.", fields=_field("chains", "unknown chain"))
        receptor = sum(int(c.get("residues") or 0) for c in available_chains if c["id"] in wanted)
        if receptor < 3:
            raise CabsError("E_CABS_INPUT", "The chosen chains have fewer than three residues.", status=422)
        out["target"] = {"id": doc["id"], "name": doc.get("name"), "sha256": doc.get("sha256")}
        out["chains"] = wanted
        if request.get("site"):
            out["site"] = _site(request["site"], wanted)
    pep = len(out["peptide"]["sequence"]) if out["peptide"] else 0
    out["sizes"] = {"receptor_residues": receptor, "peptide_residues": pep, "residues": receptor + pep, "chains": len(out["chains"]) + (1 if pep else 0),
                    "snapshots": sampling["annealing"] * sampling["cycles"], "mc_cycles": sampling["annealing"] * sampling["cycles"] * sampling["steps"] * sampling["replicas"]}
    return out


def _site(raw: Any, chains: Sequence[str]) -> Dict[str, Any]:
    """A hint of where the peptide binds: receptor residues (`number:chain`) the peptide should touch, and how firmly."""
    residues = []
    for item in (raw.get("residues") if isinstance(raw, dict) else None) or []:
        if not re.fullmatch(r"[0-9]+[A-Za-z]?:[A-Za-z0-9]+", str(item)) or str(item).split(":")[1] not in chains:
            raise CabsError("E_VALIDATION", f"A binding-site residue is written number:chain on one of the chosen chains; '{item}' is not.", fields=_field("site.residues", "malformed"))
        residues.append(str(item))
    if not residues:
        raise CabsError("E_VALIDATION", "A binding-site hint needs at least one receptor residue.", fields=_field("site.residues", "empty"))
    weight = float(raw.get("weight", 0.5)) if isinstance(raw, dict) else 0.5
    if not 0.0 < weight <= 1.0:
        raise CabsError("E_VALIDATION", "The weight of a binding-site hint is above 0 and at most 1.", fields=_field("site.weight", "out of range"))
    return {"residues": sorted(set(residues)), "weight": round(weight, 3)}


# ---- the command line -------------------------------------------------------------------------------------------------------------------
def build_argv(plan: Dict[str, Any], structure: Optional[Path], work: Path, threads: int) -> List[str]:
    """CABS-flex's command line for a normalised request. Every value comes from the validated request or from a path this module made."""
    kind, s = plan["kind"], plan["sampling"]
    argv: List[str] = []
    if structure is not None:
        argv += ["-i", str(structure)]
    pep = plan.get("peptide")
    if pep:
        argv += ["-p", pep["sequence"] + (":" + pep["secondary_structure"] if pep["secondary_structure"] else "")]
    if pep and pep["cyclic"]:
        argv += ["--backbone-cyclization"] + (["PEP1"] if kind == "dock" else [])
    for a, b in (pep["disulfides"] if pep else []):
        argv += ["-F", f"{a}:PEP1", f"{b}:PEP1"]
    argv += ["-w", str(work), "--log", "--no-progress-bar", "-S", "-o", "MCS", "-z", str(plan["seed"]),
             "-a", str(s["annealing"]), "-y", str(s["cycles"]), "-s", str(s["steps"]), "-r", str(s["replicas"]), "-k", str(plan["models"]),
             "--aa-rebuild-workers", str(max(1, threads)), "--aa-minimize", "true" if plan["minimize"] else "false"]
    if s.get("temperature"):
        argv += ["-t", str(s["temperature"][0]), str(s["temperature"][1])]
    if plan.get("mode") in MODE_ARGS:
        argv += ["-g"] + MODE_ARGS[plan["mode"]]
        if plan["mode"] == "plddt":
            argv += ["--protein-plddt", "bf"]
    elif plan.get("mode") == "unleashed":
        argv += ["-N"]
    for r in plan.get("restraints") or []:
        argv += ["--ca-rest-add" if r["kind"] == "ca" else "--sc-rest-add", r["a"], r["b"], str(r["distance"]), str(r["weight"])]
    site = plan.get("site")
    if site and pep:
        for residue in site["residues"]:
            for i in range(1, len(pep["sequence"]) + 1):
                argv += ["--sc-rest-add", residue, f"{i}:PEP1", "8.0", str(site["weight"])]
    return argv


# ---- the cost ---------------------------------------------------------------------------------------------------------------------------
# Fitted to CABS-flex runs on an AMD Ryzen Threadripper 3970X (tests/data/cabs_timing.json holds them). The simulation is one process on one core, and
# its time grows faster than the chain is long, so it is a power law in the number of residues times the number of Monte Carlo cycles.
MODEL = {
    "machine": "AMD Ryzen Threadripper 3970X",
    "sampling": {"coefficient": 5.0e-6, "exponent": 1.46},        # seconds = coefficient * residues ** exponent * (steps * cycles * annealing * replicas)
    "cluster": {"base": 3.0, "coefficient": 9.4e-8, "exponent": 1.27, "frames": 1000},   # seconds = base + coefficient * min(snapshots, frames) ** 2 * residues ** exponent
    "reconstruct": {"per_model_base": 3.8, "per_model_per_residue": 0.021},      # through cabs_cg2all_shim: no loader process to start
    "setup": 2.0, "build": 3.0, "analyse": 1.0,
    "memory": {"base_mib": 480, "per_residue_mib": 0.9},
    "disk": {"base_mib": 6, "bytes_per_frame_residue": 137},
}


def sampling_seconds(residues: int, mc_cycles: int) -> float:
    m = MODEL["sampling"]
    return m["coefficient"] * (max(residues, 1) ** m["exponent"]) * mc_cycles


def stage_seconds(plan: Dict[str, Any], cached_engine: bool = False) -> Dict[str, float]:
    sizes, s = plan["sizes"], plan["sampling"]
    n = max(1, sizes["residues"])
    frames = min(s["annealing"] * s["cycles"] * s["replicas"], MODEL["cluster"]["frames"])
    cluster = MODEL["cluster"]
    rebuild = MODEL["reconstruct"]
    return {"setup": MODEL["setup"], "build": 0.5 if cached_engine else MODEL["build"], "sampling": sampling_seconds(n, sizes["mc_cycles"]),
            "cluster": cluster["base"] + cluster["coefficient"] * frames * frames * n ** cluster["exponent"],
            "reconstruct": min(plan["models"], max(1, frames)) * (rebuild["per_model_base"] + rebuild["per_model_per_residue"] * n),
            "analyse": MODEL["analyse"] + 0.002 * n}


def estimate(plan: Dict[str, Any], threads: Optional[int] = None, cached_engine: bool = False) -> Dict[str, Any]:
    """Time and hardware of a normalised request, as an `estimate` document (ligandry.estimate). Calibrated on this program's own runs; the range
    says how far a run of this size may be from the fit."""
    sizes, s = plan["sizes"], plan["sampling"]
    n = max(1, sizes["residues"])
    threads = min(threads or _threads(), 4)
    seconds = stage_seconds(plan, cached_engine)
    labels = {"setup": "Reading the structure", "build": "Preparing the simulation engine", "sampling": "Sampling conformations",
              "cluster": "Selecting representative models", "reconstruct": "Rebuilding all atoms", "analyse": "Analysing the ensemble"}
    stages = [est.stage(name, labels[name], seconds[name], threads=1 if name in ("setup", "build", "sampling", "cluster") else threads) for name in labels]
    snapshots = s["annealing"] * s["cycles"]
    parts = [f"{n:,} residues"] + ([f"{s['replicas']} replicas"] if s["replicas"] > 1 else []) + [f"{snapshots:,} snapshots"]
    mem, disk = MODEL["memory"], MODEL["disk"]
    memory = int(mem["base_mib"] + mem["per_residue_mib"] * n * max(1, s["replicas"] ** 0.5))
    frames = min(snapshots * s["replicas"], MODEL["cluster"]["frames"])
    disk_mib = int(disk["base_mib"] + disk["bytes_per_frame_residue"] * frames * n / 2 ** 20 + plan["models"] * n * 9 * 82 / 2 ** 20 * 2)
    warnings: List[str] = []
    if plan["models"] > frames:
        warnings.append(f"{plan['models']:,} models were asked for but the simulation keeps {frames:,} snapshots: expect {frames:,} models, one for each.")
    if seconds["sampling"] > 3600:
        warnings.append(f"The simulation alone is expected to take about {est.duration_words(seconds['sampling'])}.")
    return est.build(JOB_KINDS[plan["kind"]], TITLES[plan["kind"]], ", ".join(parts), stages, evidence="calibrated", spread=0.3 if n > 40 else 0.5,
                     memory_mib=memory, disk_mib=disk_mib, warnings=warnings, price=None,
                     notes=[f"Fitted to runs on {MODEL['machine']}. The simulation uses one core and the rebuild up to {threads}; there is no GPU."])


def _threads() -> int:
    try:
        return max(1, int(settings.effective()["computer"].get("cpu_thread_limit") or 1))
    except Exception:                                                       # noqa: BLE001
        return 2


# ---- the store --------------------------------------------------------------------------------------------------------------------------
def studies_root() -> Path:
    return get_data() / "cabs"


def study_dir(study_id: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{12}", study_id or ""):
        raise CabsError("E_NOT_FOUND", "There is no such study.", status=404)
    return studies_root() / study_id


def _lock(study_id: str) -> threading.RLock:
    with _GUARD:
        return _LOCKS.setdefault(study_id, threading.RLock())


def now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")


def save(study: Dict[str, Any]) -> None:
    folder = study_dir(study["id"])
    folder.mkdir(parents=True, exist_ok=True)
    tmp = folder / f".study.{uuid.uuid4().hex[:6]}.tmp"
    tmp.write_text(json.dumps(study, indent=1), encoding="utf-8")
    tmp.replace(folder / "study.json")


def load(study_id: str) -> Dict[str, Any]:
    path = study_dir(study_id) / "study.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise CabsError("E_NOT_FOUND", "There is no such study.", status=404)


def update(study_id: str, change: Callable[[Dict[str, Any]], None]) -> Dict[str, Any]:
    with _lock(study_id):
        study = load(study_id)
        change(study)
        save(study)
        return study


def list_studies() -> List[Dict[str, Any]]:
    root = studies_root()
    out: List[Dict[str, Any]] = []
    for path in sorted(root.glob("*/study.json")) if root.is_dir() else []:
        try:
            out.append(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            continue
    return sorted(out, key=lambda s: s.get("created_at", ""), reverse=True)


def summary(study: Dict[str, Any]) -> Dict[str, Any]:
    keys = ("id", "kind", "name", "status", "stage", "created_at", "started_at", "finished_at", "job_id", "target", "chains", "peptide", "preset", "sizes",
            "estimate_seconds", "total_seconds", "error", "headline")
    return {k: study.get(k) for k in keys if k in study}


def default_name(plan: Dict[str, Any]) -> str:
    base = (plan.get("target") or {}).get("name") or ""
    if plan.get("peptide"):
        seq = plan["peptide"]["sequence"]
        base = f"{base} + {seq[:14]}" if base else seq[:24]
    return f"{TITLES[plan['kind']]}: {base}".strip(": ") if base else TITLES[plan["kind"]]


def create(request: Dict[str, Any], prefix: Optional[Path] = None) -> Dict[str, Any]:
    """Check the request, make the study's folder with the structure CABS-flex will read, and store the study as `queued`. Does not start it."""
    prefix = Path(prefix) if prefix else get_home()
    python_for(prefix)
    plan = normalise(request, prefix)
    study_id = secrets.token_hex(6)
    folder = study_dir(study_id)
    (folder / "input").mkdir(parents=True)
    structure = None
    if plan["kind"] in ("flex", "dock"):
        text, notes = receptor_text(plan, prefix)
        structure = folder / "input" / "structure.pdb"
        structure.write_text(text, encoding="utf-8")
        plan["input_notes"] = notes
    cost = estimate(plan)
    plan["peptide_chains"] = ["P"] if plan["kind"] == "dock" else []
    study = {"schema": SCHEMA, "id": study_id, "kind": plan["kind"], "name": plan["name"] or default_name(plan), "status": "queued", "stage": None,
             "created_at": now(), "started_at": None, "finished_at": None, "job_id": None, "target": plan["target"], "chains": plan["chains"],
             "peptide": plan["peptide"], "preset": plan["preset"], "sizes": plan["sizes"], "plan": {k: v for k, v in plan.items() if k not in ("name",)},
             "estimate": cost, "estimate_seconds": cost["seconds"]["typical"], "input": {"structure": "input/structure.pdb" if structure else None},
             "notes": plan.get("input_notes") or [], "error": None, "headline": None}
    save(study)
    return study


def receptor_text(plan: Dict[str, Any], prefix: Path) -> Tuple[str, List[str]]:
    """The protein CABS-flex is given: the chosen chains of the target's cleaned structure, protein residues only, without hydrogens or waters."""
    doc = targets.load(plan["target"]["id"])
    try:
        cleaned, _ = targets.cleaned_pdb(doc, prefix)
        text = Path(cleaned).read_text(encoding="utf-8", errors="replace")
    except targets.TargetError as exc:
        raise CabsError(exc.code, exc.title, cause=exc.cause, status=exc.status)
    from .seq import residue_letter
    keep = set(plan["chains"])
    out: List[str] = []
    dropped = {"hetero": 0, "hydrogen": 0}
    for line in text.splitlines():
        if not line.startswith(("ATOM", "HETATM")):
            continue
        chain = line[21].strip() or "A"
        if chain not in keep:
            continue
        if line.startswith("HETATM") and residue_letter(line[17:20]) is None:
            dropped["hetero"] += 1
            continue
        element = line[76:78].strip().upper() or line[12:16].strip()[:1].upper()
        if element in ("H", "D"):
            dropped["hydrogen"] += 1
            continue
        out.append(line[:21] + chain + line[22:] if line[21] == " " else line)
    if not any(" CA " in line for line in out):
        raise CabsError("E_CABS_INPUT", "The chosen chains have no protein residues CABS-flex can read.", status=422)
    notes = []
    if dropped["hetero"]:
        notes.append(f"{dropped['hetero']} non-protein atoms (cofactors, ions, ligands) were left out: CABS-flex models the protein alone.")
    return "\n".join(out) + "\nEND\n", notes


# ---- running ----------------------------------------------------------------------------------------------------------------------------
def _worker_env(prefix: Path, home: Path, hosted_fd: Optional[int]) -> Dict[str, str]:
    from . import cabs_build
    home.mkdir(parents=True, exist_ok=True)
    env = {"PATH": "/usr/bin:/bin", "HOME": str(home), "TMPDIR": str(home), "LANG": "C.UTF-8", "PYTHONNOUSERSITE": "1", "MPLCONFIGDIR": str(home / "mpl"),
           "XDG_CACHE_HOME": str(home / "cache"), "PYTHONDONTWRITEBYTECODE": "1"}
    if hosted_fd is not None:
        env[cabs_build.ENV_SOCKET] = str(hosted_fd)
    else:
        compiler = fortran_for(prefix)
        if compiler is not None:
            env[cabs_build.ENV_COMPILER] = str(compiler)
            env[cabs_build.ENV_BUILDS] = str(builds_dir(prefix))
    return env


def _stage_weights(study: Dict[str, Any]) -> List[Tuple[str, float]]:
    stages = (study.get("estimate") or {}).get("stages") or []
    return [(s["id"], max(float(s["seconds"]), 0.5)) for s in stages]


def run(study_id: str, *, progress: Callable[..., None], log: Callable[[str], None], cancelled: Callable[[], bool],
        prefix: Optional[Path] = None) -> Dict[str, Any]:
    """Run a queued study to its end in this thread: start the worker, follow its events, and store the result. Raises `Cancelled` when stopped
    and `CabsError` when CABS-flex fails; the study's document says which, either way."""
    from . import cabs_build
    prefix = Path(prefix) if prefix else get_home()
    study = load(study_id)
    plan = study["plan"]
    folder = study_dir(study_id)
    work, results = folder / "work", folder / "results"
    shutil.rmtree(work, ignore_errors=True)
    shutil.rmtree(results, ignore_errors=True)
    threads = _threads()
    structure = folder / "input" / "structure.pdb" if (folder / "input" / "structure.pdb").is_file() else None
    argv = build_argv({**plan, "site": plan.get("site")}, structure, work, min(threads, 4))
    job = {"kind": plan["kind"], "argv": argv, "work_dir": str(work), "results_dir": str(results), "result_path": str(folder / "result.json"),
           "input_structure": str(structure) if structure else None, "models": plan["models"], "threads": min(threads, 4),
           "cg2all_bin": str(cg2all_bin_for(prefix)), "peptide_chains": plan.get("peptide_chains") or [], "keep_raw": plan.get("keep_raw", False),
           "settings": {k: plan.get(k) for k in ("preset", "sampling", "seed", "models", "mode", "minimize", "restraints", "site")}}
    (folder / "job.json").write_text(json.dumps(job), encoding="utf-8")
    fd = os.environ.get(cabs_build.ENV_SOCKET)
    update(study_id, lambda s: s.update(status="running", started_at=now(), stage="setup", error=None))
    started = time.monotonic()
    weights = _stage_weights(study)
    total_weight = sum(w for _, w in weights) or 1.0
    order = [name for name, _ in weights]
    notices: List[str] = []
    tail: List[str] = []
    error: Optional[Dict[str, Any]] = None
    final: Optional[str] = None
    proc = subprocess.Popen([str(python_for(prefix)), "-B", str(WORKER), str(folder / "job.json")], cwd=str(folder), stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=open(folder / "worker.log", "wb"), start_new_session=True, text=True, bufsize=1,
                            env=_worker_env(prefix, folder / "home", int(fd) if fd else None), pass_fds=(int(fd),) if fd else ())

    def stop() -> None:
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(proc.pid, sig)
            except ProcessLookupError:
                return
            try:
                proc.wait(timeout=5)
                return
            except subprocess.TimeoutExpired:
                continue

    def watch() -> None:                                                   # a cancel while the worker is quiet (a long simulation step) must still be heard
        while proc.poll() is None:
            if cancelled():
                stop()
                return
            time.sleep(0.5)

    threading.Thread(target=watch, daemon=True).start()
    stage = "setup"
    try:
        for line in proc.stdout:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            kind = event.get("event")
            if kind == "stage":
                stage = event["stage"]
                done = sum(w for n, w in weights if n in order and order.index(n) < (order.index(stage) if stage in order else len(order)))
                update(study_id, lambda s: s.update(stage=stage))
                progress(stage, int(1000 * done / total_weight), 1000, label=event.get("label"), eta_s=max(0.0, total_weight - done))
            elif kind == "progress":
                fraction = event.get("fraction")
                if fraction is None and event.get("total"):
                    fraction = event["done"] / max(1, event["total"])
                if fraction is not None and stage in order:
                    done = sum(w for n, w in weights if order.index(n) < order.index(stage))
                    weight = dict(weights).get(stage, 0.0)
                    overall = done + float(fraction) * weight
                    progress(stage, int(1000 * overall / total_weight), 1000, eta_s=max(0.0, total_weight - overall))
            elif kind == "notice":
                notices.append(event["line"])
                log(event["line"])
            elif kind == "error":
                error = event
                tail = event.get("tail") or []
            elif kind == "result":
                final = event.get("path")
        proc.wait()
    finally:
        if proc.poll() is None:
            stop()
    if cancelled():
        update(study_id, lambda s: s.update(status="cancelled", finished_at=now(), stage=None))
        raise Cancelled()
    if proc.returncode != 0 or final is None:
        reason = (error or {}).get("message") or "CABS-flex stopped without an answer."
        cause = "\n".join(tail[-6:]) or _last_lines(folder / "worker.log")
        doc = {"code": (error or {}).get("code", "E_CABS_FAILED"), "title": reason, "cause": cause[-1200:]}
        update(study_id, lambda s: s.update(status="failed", finished_at=now(), stage=None, error=doc, notices=notices))
        raise CabsError(doc["code"], doc["title"], cause=doc["cause"], status=500)
    result = json.loads((folder / "result.json").read_text(encoding="utf-8"))
    headline = headline_of(plan["kind"], result)
    update(study_id, lambda s: s.update(status="done", finished_at=now(), stage=None, total_seconds=round(time.monotonic() - started, 1), notices=notices,
                                        headline=headline, versions=result.get("versions"), timings=result.get("timings_s")))
    shutil.rmtree(folder / "home", ignore_errors=True)
    return load(study_id)


def _last_lines(path: Path, n: int = 8) -> str:
    try:
        return "\n".join(path.read_text(errors="replace").strip().splitlines()[-n:])
    except OSError:
        return ""


def headline_of(kind: str, result: Dict[str, Any]) -> Dict[str, Any]:
    """The few numbers the list of studies shows beside a finished one."""
    models = result.get("models") or []
    if kind == "dock":
        top = (result.get("docking") or {}).get("hotspots") or []
        return {"models": len(models), "hotspots": [h["label"] for h in top[:3]], "interface_residues": models[0].get("interface_residues") if models else None}
    rmsf = result.get("rmsf") or {}
    return {"models": len(models), "rmsf_median_A": rmsf.get("median"), "rmsf_max_A": rmsf.get("max"),
            "ca_rmsd_max_A": max([m.get("ca_rmsd_to_input_A") or m.get("ca_rmsd_to_first_A") or 0 for m in models] or [0])}


def result(study_id: str) -> Dict[str, Any]:
    path = study_dir(study_id) / "result.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise CabsError("E_CABS_NO_RESULT", "This study has no result yet.", status=404)


def file_path(study_id: str, name: str) -> Path:
    """A file of the study's results, by the name the result lists; never a path outside them."""
    listed = {f["name"] for f in result(study_id).get("files", [])}
    if name not in listed:
        raise CabsError("E_NOT_FOUND", "There is no such file in this study.", status=404)
    base = (study_dir(study_id) / "results").resolve()
    path = (base / name).resolve()
    if base not in path.parents or not path.is_file():
        raise CabsError("E_NOT_FOUND", "There is no such file in this study.", status=404)
    return path


def delete(study_id: str) -> int:
    folder = study_dir(study_id)
    if not folder.is_dir():
        raise CabsError("E_NOT_FOUND", "There is no such study.", status=404)
    freed = sum(f.stat().st_size for f in folder.rglob("*") if f.is_file())
    shutil.rmtree(folder, ignore_errors=True)
    return freed


# ---- from a model to a target ------------------------------------------------------------------------------------------------------------
def model_to_target(study_id: str, n: int, prefix: Optional[Path] = None) -> Dict[str, Any]:
    """Make model `n` of a flexibility study a target of its own, with the parent's saved boxes (a model keeps the input's frame, so a box
    still encloses the same pocket). Cofactors, ions and waters are not in a CABS-flex model and are not carried over."""
    study = load(study_id)
    if study["kind"] != "flex" or study["status"] != "done":
        raise CabsError("E_CABS_STATE", "Only a finished flexibility study has models that can be used as targets.", status=409)
    res = result(study_id)
    if not 1 <= n <= len(res.get("models", [])):
        raise CabsError("E_NOT_FOUND", f"The study has {len(res.get('models', []))} models; there is no model {n}.", status=404)
    parent = targets.load(study["target"]["id"])
    path = file_path(study_id, f"models/model_{n:02d}.pdb")
    name = f"{parent.get('name') or 'target'} · CABS-flex model {n}"
    doc = targets.create(f"{Path(parent.get('filename') or 'target').stem}_cabs_{study_id[:6]}_m{n:02d}.pdb", path.read_bytes(),
                         {"kind": "cabs", "study_id": study_id, "model": n, "parent_id": parent["id"]}, name=name, prefix=Path(prefix) if prefix else None)
    for box in parent.get("saved_boxes", []):
        try:
            targets.add_box(doc, box["name"], box["center"], box["size"], box.get("spacing", 0.375), f"copied from {parent.get('name')}",
                            note=box.get("note"), evidence=box.get("evidence", "your_history"), size_as_given=box.get("size_as_given"), padding=box.get("padding"))
        except targets.TargetError:
            continue
    return targets.load(doc["id"])
