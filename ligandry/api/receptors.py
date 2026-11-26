"""Targets (receptors): upload or fetch, the analysis document, choices, the cleaned structure, preparation,
box suggestion and checks, reference files, the pocket scan, named pockets and deletion (API_CONTRACT 5;
UX_SPEC 4.1, 4.2, 7.5).

The public document is the contract's `ReceptorDoc` (5.2), built from the stored analysis and choices; the full
analysis report and the choices travel beside it (`analysis`, `choices`) so the target report of 4.1 needs no second
request. No server path appears in any response: files are uploaded and served by id. Every ceiling a box check
prints is read from the installed engine (`ligandry.pocket.engine_box_limits`), never typed here (L2).
"""

from __future__ import annotations

import gzip
import hashlib
import json
import re
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Tuple

import numpy as np
from fastapi import APIRouter, Header, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .. import p2rank, pocket, targets
from ..paths import get_home
from ..prep.tools import PrepError, find_tool
from . import answers, capabilities, jobs
from .errors import Fix, LigandryError, Subject
from .problem import Decision, Notice, api_error

router = APIRouter(prefix="/api/receptors", tags=["receptors"])
RCSB_URL = "https://files.rcsb.org/download/{pdb_id}.{ext}"
ALPHAFOLD_URL = "https://alphafold.ebi.ac.uk/files/{af_id}-model_v4.{ext}"
_ACCESSION_PATTERN = (
    r"^(?:[0-9][A-Za-z0-9]{3}|(?:[Aa][Ff]-)?"
    r"(?:[OPQopq][0-9][A-Za-z0-9]{3}[0-9]|[A-NR-Za-nr-z][0-9](?:[A-Za-z][A-Za-z0-9]{2}[0-9]){1,2})"
    r"(?:-[Ff][0-9]+(?:-model_v[0-9]+)?)?)$"
)
PAGE_DEFAULT, PAGE_LIMIT = 200, 1000
METALS = {"Zn", "Mg", "Mn", "Fe", "Ca", "Cu", "Ni", "Co", "Cd", "Hg", "Na", "K", "Au", "Pt", "Ag", "Mo", "W", "V", "Al", "Li", "Cs", "Rb", "Sr", "Ba"}
PER_ENGINE = [{"engine": "autodock-gpu", "treatment": "part_of_receptor", "text": "AutoDock-GPU: part of the receptor"},
              {"engine": "gnina", "treatment": "part_of_receptor", "text": "GNINA: part of the receptor"},
              {"engine": "vina-gpu", "treatment": "part_of_receptor", "text": "Vina-GPU: part of the receptor"},
              {"engine": "dynamicbind", "treatment": "removed_by_engine", "text": "DynamicBind: always removes them"},
              {"engine": "boltz2", "treatment": "ignored_sequence_only", "text": "Boltz-2: reads the sequence only, ignores them"}]
FLEX_REASON = "Flexible side chains are not available yet in this version: no engine path is verified end to end (receptor_flex is false)."
SCAN_METHOD = "ray-casting buriedness scan on a 1.5 Å lattice (LIGSITE-like), ranked by pocket volume"
NOT_VERIFIED = "Suggestions from a geometric scan. They are starting points, not predictions of where your molecules bind."
LEVEL_SEVERITY = {"ok": "info", "info": "info", "warn": "heads_up", "block": "blocker", "invalid": "invalid"}


# ---- shared models ----------------------------------------------------------------------------------------
WAYS = ("ligand", "residues", "pocket", "reference_file", "coordinates", "blind", "sample", "edited")


class BoxSource(BaseModel):
    way: Literal["ligand", "residues", "pocket", "reference_file", "coordinates", "blind", "sample", "edited"]
    detail: Optional[str] = None


class BoxDoc(BaseModel):
    """The box as requested and as the grid will see it (contract 2.4)."""
    center: List[float]
    size: List[float] = Field(description="as requested")
    size_snapped: List[float] = Field(description="even multiples of 2 x spacing: what the grid will cover")
    spacing: float
    intervals: List[int] = Field(description="AutoGrid npts per axis")
    points: List[int] = Field(description="npts + 1 per axis")
    volume_A3: float
    padding: Optional[float] = None
    source: BoxSource
    snapped_notes: List[str] = Field(default_factory=list, description="one sentence per edge that was snapped")


class BoxIn(BaseModel):
    center: List[float] = Field(min_length=3, max_length=3)
    size: List[float] = Field(min_length=3, max_length=3)


class CheckNotice(Notice):
    """A box check (contract 5.7 `checks: Notice[]`): the notice plus the finer `level` (`ok | info | warn | block | invalid`),
    the engine it binds to and the limit values it used."""
    level: Literal["ok", "info", "warn", "block", "invalid"]
    text: str = Field(description="legacy alias of title")
    engine: Optional[str] = None
    values: Dict[str, Any] = Field(default_factory=dict)
    fix: Optional[str] = None


class EngineLimit(BaseModel):
    max_points: Optional[int] = None
    max_edge_A: Optional[float] = None
    max_spacing_A: Optional[float] = None
    source: str = "unknown"
    evidence: str = "unverified"
    basis: Optional[str] = None
    engine_version: Optional[str] = None
    checked_at: Optional[str] = None


class PerEngine(BaseModel):
    status: Literal["ok", "warn", "blocked", "ignores_box"]
    notice_ids: List[str] = Field(default_factory=list)
    limit: EngineLimit
    limits: Dict[str, Any] = Field(default_factory=dict, description="legacy: the raw ceilings document of ligandry.pocket")


class RangeModel(BaseModel):
    low: float
    high: float


class Cost(BaseModel):
    maps_bytes: int
    autogrid_seconds: Optional[RangeModel] = None
    evidence: str
    basis: str
    cached: bool = False
    cache_key: Optional[str] = None
    receptor_atoms: int
    grid_points: int
    maps: int
    maps_mb: float
    autogrid_seconds_point: Optional[float] = Field(None, description="legacy: the single estimate the range was built around")


class ResiduesInside(BaseModel):
    count: int
    names: List[str] = Field(description="capped at 400")
    truncated: bool = False


class LongestMolecule(BaseModel):
    name: str
    length_A: float


class BoxCheckDoc(BaseModel):
    box: BoxDoc
    checks: List[CheckNotice]
    residues_inside: ResiduesInside
    buried_fraction: Optional[float]
    per_engine: Dict[str, PerEngine]
    cost: Cost
    longest_molecule: Optional[LongestMolecule] = None
    histidines_inside: List[str] = Field(default_factory=list)
    picked_inside_fraction: Optional[float] = None
    reference_inside_fraction: Optional[float] = None
    blocked_engines: List[str] = Field(default_factory=list)
    readout: str
    valid: bool


class ReferenceInfo(BaseModel):
    kind: str
    atoms: int
    extent: List[float]
    reference_file_id: Optional[str] = None


class SuggestionDoc(BaseModel):
    box: BoxDoc
    rationale: str
    residues_inside: ResiduesInside
    reference: Optional[ReferenceInfo] = None
    check: BoxCheckDoc
    mode: str
    selection: List[str] = Field(default_factory=list, description="the residues or group the box was built around")
    selection_atoms: int = 0
    evidence: str
    pocket: Optional[Dict[str, Any]] = None


class ReferenceOut(BaseModel):
    reference_file_id: str
    atoms: int
    extent: List[float]
    centroid: List[float]
    format: str
    filename: str
    sha256: str


class ReferenceIn(BaseModel):
    filename: str = "reference.sdf"
    text: str = Field(min_length=1, max_length=2_000_000)


class BoxSuggestIn(BaseModel):
    mode: Literal["ligand", "residues", "pocket", "reference_file", "reference", "blind"]
    hetero_key: Optional[str] = Field(None, description="mode ligand: 'FAD' or 'FAD:A:500'")
    group: Optional[str] = Field(None, description="legacy alias of hetero_key")
    chain: Optional[str] = None
    resseq: Optional[int] = None
    residues: Optional[Any] = Field(None, description="mode residues: ['A:461', 'B:466'] or the text 'A:461, B:466'")
    pocket_id: Optional[str] = None
    pocket_rank: Optional[int] = Field(None, ge=1, description="legacy: the pocket's rank instead of its id")
    reference_file_id: Optional[str] = None
    reference: Optional[ReferenceIn] = Field(None, description="legacy: the reference file inline")
    padding: float = Field(pocket.DEFAULT_PADDING, ge=0, le=20)
    cube: bool = False
    spacing: float = Field(pocket.DEFAULT_SPACING, gt=0.05, le=2.0)
    engines: List[str] = Field(default_factory=lambda: ["autodock-gpu", "gnina"])


class BoxCheckIn(BaseModel):
    box: Optional[BoxIn] = None
    center: Optional[List[float]] = Field(None, min_length=3, max_length=3, description="legacy alias of box.center")
    size: Optional[List[float]] = Field(None, min_length=3, max_length=3, description="legacy alias of box.size")
    spacing: float = Field(pocket.DEFAULT_SPACING, gt=0.05, le=2.0)
    engines: List[str] = Field(default_factory=lambda: ["autodock-gpu", "gnina"])
    library_id: Optional[str] = None
    reference_file_id: Optional[str] = None
    reference: Optional[ReferenceIn] = None
    residues: Optional[Any] = None
    picked_residues: Optional[str] = Field(None, description="legacy alias of residues (text)")
    picked_group: Optional[str] = None
    longest_molecule_angstrom: Optional[float] = Field(None, ge=0)


class PocketDoc(BaseModel):
    id: str
    rank: int
    center: List[float]
    size: List[float]
    volume_A3: float
    residues: List[str]
    score: float = Field(description="mean buried-ray fraction of the pocket's points, 0 to 1")
    method: str
    verified: Literal[False] = False
    note: str
    extent: List[float]
    profile: Optional[Dict[str, Any]] = None


class PocketsDoc(BaseModel):
    pockets: List[PocketDoc]
    method: str
    seconds: float
    at: Optional[str]
    scanned: bool
    evidence: Literal["unverified"] = "unverified"
    note: str = NOT_VERIFIED


class PocketScanIn(BaseModel):
    max_pockets: int = Field(5, ge=1, le=20)


class P2RankPocket(BaseModel):
    id: str
    rank: int
    center: List[float]
    residues: List[str]
    surface_atoms: int
    probability: float
    method: str


class P2RankPocketsDoc(BaseModel):
    available: bool
    scanned: bool
    method: str
    pockets: List[P2RankPocket]


class SavedPocket(BaseModel):
    id: str
    name: str
    box: BoxDoc
    created_at: str


class SavePocketIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    box: BoxIn
    spacing: float = Field(pocket.DEFAULT_SPACING, gt=0.05, le=2.0)
    source: Literal["ligand", "residues", "pocket", "reference_file", "coordinates", "blind", "sample", "edited"] = "coordinates"
    note: Optional[str] = None


# ---- the receptor document --------------------------------------------------------------------------------
class SourceDoc(BaseModel):
    kind: Literal["upload", "pdb_fetch", "sample", "picker"]
    pdb_id: Optional[str] = None
    filename: Optional[str] = None
    sample_id: Optional[str] = None


class RunRef(BaseModel):
    run_id: str
    name: str
    status: Optional[str] = None


class Gap(BaseModel):
    after: int
    before: int
    missing: int
    source: Literal["numbering", "chain_break"] = "numbering"
    ca_distance_angstrom: Optional[float] = None


class ChainDoc(BaseModel):
    id: str
    kind: Literal["protein", "nucleic", "other"]
    residues: int
    first_resnum: Optional[int]
    last_resnum: Optional[int]
    sequence: str
    gaps: List[Gap]
    keep: bool
    atoms: int
    heavy_atoms: int
    ca_only: bool
    peptide: bool = Field(False, description="a protein chain of 30 residues or fewer")
    seqres_residues: Optional[int] = None
    unmodelled: Optional[int] = None


class Altlocs(BaseModel):
    atoms: int
    policy: str
    near_pocket: Optional[int] = None
    labels: List[str] = Field(default_factory=list)


class Waters(BaseModel):
    count: int
    choice: Literal["remove", "keep"]


class PerEngineTreatment(BaseModel):
    engine: str
    treatment: Literal["part_of_receptor", "removed_by_engine", "ignored_sequence_only"]
    text: str


class HeteroDoc(BaseModel):
    key: str
    resname: str
    chain: Optional[str]
    count: int
    atoms: int
    centroid: Optional[List[float]]
    category: Literal["additive", "cofactor", "ion", "metal", "ligand", "unknown"]
    role_label: Optional[str]
    role_source: Optional[Literal["lookup", "guess"]]
    default: Optional[Literal["remove"]]
    choice: Optional[Literal["keep", "remove"]]
    decision_id: Optional[str]
    per_engine: List[PerEngineTreatment]
    instances: List[Dict[str, Any]] = Field(default_factory=list)


class NonstandardDoc(BaseModel):
    resname: str
    count: int
    mapping: Optional[str]
    choice: Optional[Literal["map", "remove"]]
    decision_id: Optional[str]


class Disulfide(BaseModel):
    a: str
    b: str
    distance_angstrom: Optional[float] = None
    source: Optional[str] = None


class HistidineDoc(BaseModel):
    id: str
    near_pocket: Optional[bool]
    from_file: Optional[Literal["HID", "HIE", "HIP"]]
    propka: Optional[Literal["HID", "HIE", "HIP"]]
    choice: Optional[Literal["HID", "HIE", "HIP"]]


class BoundingBox(BaseModel):
    min: List[float]
    max: List[float]
    center: List[float]
    size: List[float]


class Flexibility(BaseModel):
    treatment: Literal["rigid"] = "rigid"
    text: str
    available: Literal[False] = False
    reason: str


class ToolVersions(BaseModel):
    pdb2pqr: Optional[str] = None
    propka: Optional[str] = None
    meeko: Optional[str] = None


class PreparedFiles(BaseModel):
    pdbqt: str
    pdb: str
    pdb_h: Optional[str] = None


class PreparedReceptor(BaseModel):
    at: str
    sha256: str
    options_hash: str
    actions: List[str]
    hydrogens: Literal["kept", "added"]
    ph: Optional[float]
    tool_versions: ToolVersions
    atoms: int
    atom_types: List[str]
    files: PreparedFiles
    kept_hetero_verified: Literal[False] = False
    log_tail: List[str] = Field(default_factory=list)
    text: str = Field(description="the 'What we changed' sentence")
    polar_hydrogens: int = 0
    histidines_applied: Dict[str, str] = Field(default_factory=dict)
    seconds: Optional[float] = None
    evidence: str = "measured_here"


class PreparedState(BaseModel):
    """Where preparation stands when `prepared` is null or stale (`running`, `failed`, `stale`), with the sentence."""
    state: Literal["none", "running", "done", "failed", "stale"]
    text: Optional[str] = None
    error: Optional[str] = None
    job_id: Optional[str] = None


class ReceptorDoc(BaseModel):
    """The target (contract 5.2) plus the full analysis report and the choices it was built from."""
    model_config = ConfigDict(extra="allow")
    id: str
    name: str
    filename: str
    format: Literal["pdb", "cif", "pdbqt"]
    sha256: str
    size_bytes: int
    created_at: str
    updated_at: str
    etag: str
    source: SourceDoc
    is_example: bool
    atoms: int
    heavy_atoms: int
    hydrogens: int
    hydrogens_state: Literal["present", "absent", "partial"]
    models: int
    model_chosen: int
    chains: List[ChainDoc]
    altlocs: Altlocs
    waters: Waters
    hetero: List[HeteroDoc]
    nonstandard_residues: List[NonstandardDoc]
    disulfides: List[Disulfide]
    ph: float
    ph_used: bool
    ph_recommended: List[float]
    histidines: List[HistidineDoc]
    bounding_box: Optional[BoundingBox]
    center_of_mass: Optional[List[float]]
    flexibility: Flexibility
    notices: List[Notice]
    decisions: List[Decision]
    prepared: Optional[PreparedReceptor]
    prepared_state: PreparedState
    pockets: List[SavedPocket]
    references: List[ReferenceOut]
    used_by: List[RunRef]
    prepare_job: Optional[jobs.JobRef]
    status: Literal["analysing", "ready", "needs_you", "blocked", "error"]
    open_decisions: int
    residues: int
    analysis: Optional[Dict[str, Any]] = Field(None, description="the full analysis report the fields above are derived from")
    choices: Optional[Dict[str, Any]] = Field(None, description="the stored choices (the PATCH body's shape, plus answered_at)")
    analysis_backend: Optional[str] = None
    gzipped: bool = False
    created: float


class ReceptorSummary(BaseModel):
    """`ReceptorDoc` without the sequences, centroids, notices, decisions and the raw report (contract 5.2)."""
    model_config = ConfigDict(extra="allow")
    id: str
    name: str
    filename: str
    format: str
    sha256: str
    size_bytes: int
    created_at: str
    updated_at: str
    etag: str
    source: SourceDoc
    is_example: bool
    atoms: int
    heavy_atoms: int
    hydrogens: int
    hydrogens_state: str
    models: int
    model_chosen: int
    chains: List[Dict[str, Any]]
    hetero: List[Dict[str, Any]]
    prepared: Optional[PreparedReceptor]
    prepared_state: PreparedState
    pockets: List[SavedPocket]
    used_by: List[RunRef]
    status: str
    open_decisions: int
    residues: int
    created: float


class Applied(BaseModel):
    sort: str
    filter: str
    q: str


class ReceptorPage(BaseModel):
    rows: List[ReceptorSummary]
    next_cursor: Optional[str]
    total: int
    total_is_estimate: bool = False
    applied: Applied


class FetchIn(BaseModel):
    pdb_id: str = Field(min_length=4, max_length=28, pattern=_ACCESSION_PATTERN)
    name: Optional[str] = None


class ReceptorChoices(BaseModel):
    """Contract 5.3 (JSON merge patch over the choices); `additives` is the per-group Keep switch of 4.1."""
    name: Optional[str] = None
    chains: Optional[List[str]] = None
    model: Optional[int] = None
    altloc: Optional[str] = None
    waters: Optional[Literal["remove", "keep"]] = None
    hetero: Optional[Dict[str, Literal["keep", "remove"]]] = None
    additives: Optional[Dict[str, Literal["keep", "remove"]]] = None
    nonstandard: Optional[Dict[str, str]] = Field(None, description="'map' (or the mapped residue name), or 'remove'")
    ph: Optional[float] = None
    histidines: Optional[Dict[str, Optional[Literal["HID", "HIE", "HIP"]]]] = None


class PrepareIn(BaseModel):
    force: bool = False


class Capability(BaseModel):
    capability: str
    available: bool
    reason: Optional[str] = None


class Deleted(BaseModel):
    ok: bool = True
    freed_bytes: int = 0


class PocketDeleted(BaseModel):
    ok: bool = True


# ---- helpers ----------------------------------------------------------------------------------------------
def _raise(exc: targets.TargetError):
    fixes = [Fix(**f) if isinstance(f, dict) else f for f in (getattr(exc, "fixes", None) or [])]
    raise api_error(exc.status, exc.code, exc.title, cause=exc.cause, effect=exc.effect, fixes=fixes,
                    severity="decision" if exc.code == "DECISIONS_OPEN" else ("blocker" if exc.status in (409, 413) else None),
                    current=getattr(exc, "current", None), fields=getattr(exc, "fields", None))


def _load(target_id: str) -> Dict[str, Any]:
    try:
        return targets.load(target_id)
    except targets.TargetError as exc:
        _raise(exc)


def _etag(doc: Dict[str, Any]) -> str:
    body = json.dumps({"name": doc.get("name"), "choices": doc.get("choices"), "prepared": (doc.get("prepared") or {}).get("sha256"),
                       "pockets": [b["id"] for b in doc.get("saved_boxes", [])], "updated": doc.get("updated_at")}, sort_keys=True)
    return '"' + hashlib.sha256(body.encode()).hexdigest()[:16] + '"'


def _structure_url(target_id: str, view: str, fmt: str) -> str:
    return f"/api/receptors/{target_id}/structure?view={view}&format={fmt}"


def _box_doc(center, size_given, size_snapped, spacing, grid, notes, way: str, detail: Optional[str] = None,
             padding: Optional[float] = None) -> Dict[str, Any]:
    points = [n + 1 for n in grid.npts]
    return {"center": [round(float(c), 3) for c in center], "size": [round(float(s), 3) for s in size_given],
            "size_snapped": [round(float(s), 4) for s in size_snapped], "spacing": spacing, "intervals": list(grid.npts),
            "points": points, "volume_A3": round(float(np.prod(size_snapped)), 1), "padding": padding,
            "source": {"way": way, "detail": detail}, "snapped_notes": list(notes)}


def _check_doc(raw: Dict[str, Any], way: str, detail: Optional[str] = None, padding: Optional[float] = None,
               longest: Optional[Dict[str, Any]] = None, receptor_atoms: int = 0) -> Dict[str, Any]:
    """`ligandry.pocket.check_box` output in the contract's `BoxCheckDoc` shape."""
    grid = pocket.grid_for(raw["center"], raw["size"], raw["spacing"])
    box = _box_doc(raw["center"], raw["size_as_given"], raw["size"], raw["spacing"], grid, raw["snapped_notes"], way, detail, padding)
    checks = []
    for c in raw["checks"]:
        values = {}
        if c["id"] == "BOX-BURIED":
            values = {"near_protein_fraction": raw["near_protein_fraction"], "threshold": pocket.BURIED_WARN_FRACTION}
        elif c["id"] == "BOX-CENTRE":
            values = {"centre_outside_angstrom": raw["centre_outside_angstrom"], "threshold_angstrom": pocket.CENTRE_OUTSIDE_ANGSTROM}
        elif c.get("engine") and c["engine"] in raw["engines"]:
            lim = raw["engines"][c["engine"]]["limits"]
            values = {k: v for k, v in lim.items() if k.startswith(("max_", "warn_"))}
            values["spacing"] = raw["spacing"]
            values["edge"] = max(raw["size"])
        checks.append({"id": c["id"] + (f":{c['engine']}" if c.get("engine") else ""), "code": c["id"], "severity": LEVEL_SEVERITY[c["level"]],
                       "title": c["text"], "cause": None, "effect": None, "raw": None,
                       "subject": {"kind": "engine", "id": c["engine"]} if c.get("engine") else None, "fixes": [],
                       "evidence": c.get("evidence"), "persistent": False, "level": c["level"], "text": c["text"], "engine": c.get("engine"),
                       "values": values, "fix": c.get("fix")})
    per_engine = {}
    for eid, st in raw["engines"].items():
        lim = st["limits"]
        max_points = lim.get("max_grid_points_per_axis")
        per_engine[eid] = {"status": "ignores_box" if st["status"] == "not_used" else st["status"],
                           "notice_ids": [c["id"] for c in checks if c["engine"] == eid],
                           "limit": {"max_points": max_points, "max_edge_A": lim.get("max_edge_angstrom") or ((max_points - 1) * raw["spacing"] if max_points else None),
                                     "max_spacing_A": lim.get("max_spacing_angstrom"), "source": lim.get("source", "unknown"),
                                     "evidence": lim.get("evidence", "unverified"), "basis": lim.get("basis"),
                                     "engine_version": lim.get("engine_version"), "checked_at": lim.get("checked_at")},
                           "limits": lim}
    cost = raw["cost"]
    secs = cost.get("autogrid_seconds")
    rng = None
    if secs is not None:
        rng = {"low": secs, "high": secs} if cost["evidence"] == "measured_here" else {"low": round(secs * 0.7, 1), "high": round(secs * 1.5, 1)}
    return {"box": box, "checks": checks,
            "residues_inside": {"count": raw["residues_inside"]["count"], "names": raw["residues_inside"]["ids"], "truncated": raw["residues_inside"]["truncated"]},
            "buried_fraction": raw["near_protein_fraction"], "per_engine": per_engine,
            "cost": {"maps_bytes": int(cost["maps_mb"] * 1_000_000), "autogrid_seconds": rng, "evidence": cost["evidence"], "basis": cost["basis"],
                     "cached": False, "cache_key": None, "receptor_atoms": receptor_atoms, "grid_points": cost["grid_points"], "maps": cost["maps"],
                     "maps_mb": cost["maps_mb"], "autogrid_seconds_point": secs},
            "longest_molecule": longest, "histidines_inside": raw["histidines_inside"], "picked_inside_fraction": raw["picked_inside_fraction"],
            "reference_inside_fraction": raw["reference_inside_fraction"], "blocked_engines": raw["blocked_engines"], "readout": raw["readout"],
            "valid": raw["valid"]}


def _hetero_docs(a: Dict[str, Any], ch: Dict[str, Any], decisions: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    open_ids = {d["id"] for d in decisions if not d.get("answered_by")}
    kept_chains = set(ch.get("chains") or [])
    out = []
    for g in list(a.get("hetero_groups", [])) + list(a.get("ions", [])):
        if g.get("chain") and kept_chains and g["chain"] not in kept_chains:
            continue
        role = g.get("role") or {}
        kind = role.get("kind")
        if g.get("additive"):
            category = "additive"
        elif kind == "ion":
            category = "metal" if (g.get("element") or "").capitalize() in METALS else "ion"
        elif kind in ("cofactor", "nucleotide"):
            category = "cofactor"
        elif role.get("guess") or kind == "unknown":
            category = "unknown"
        else:
            category = "ligand"
        if g.get("additive"):
            choice = ch.get("additives", {}).get(g["resname"], "remove")
            decision_id = None
        else:
            choice = ch.get("hetero", {}).get(g["resname"])
            decision_id = f"hetero_group:{g['resname']}" if f"hetero_group:{g['resname']}" in open_ids else None
        out.append({"key": g["resname"], "resname": g["resname"], "chain": g.get("chain"), "count": g["count"], "atoms": g["atoms"],
                    "centroid": g.get("centroid"), "category": category, "role_label": role.get("label"),
                    "role_source": None if role.get("label") is None else ("guess" if role.get("guess") else "lookup"),
                    "default": "remove" if g.get("additive") else None, "choice": choice, "decision_id": decision_id,
                    "per_engine": PER_ENGINE, "instances": g.get("instances", [])})
    return out


def _public(doc: Dict[str, Any]) -> Dict[str, Any]:
    """The contract's `ReceptorDoc` from the stored document; never a path."""
    a = doc.get("analysis") or {}
    ch = doc.get("choices") or {}
    atoms = a.get("atoms") or {}
    h = a.get("hydrogens") or {}
    gaps_by_chain: Dict[str, List[Dict[str, Any]]] = {}
    for g in a.get("gaps", []):
        gaps_by_chain.setdefault(g["chain"], []).append({"after": g["after"], "before": g["before"], "missing": g.get("missing") or 0,
                                                         "source": g.get("source", "numbering"), "ca_distance_angstrom": g.get("ca_distance_angstrom")})
    chains = [{"id": c["id"], "kind": "protein" if c["kind"] in ("protein", "peptide") else c["kind"], "residues": c["residues"],
               "first_resnum": c.get("first"), "last_resnum": c.get("last"), "sequence": c.get("sequence", ""),
               "gaps": gaps_by_chain.get(c["id"], []), "keep": c["id"] in (ch.get("chains") or []), "atoms": c.get("atoms", 0),
               "heavy_atoms": c.get("heavy_atoms", 0), "ca_only": bool(c.get("ca_only")), "peptide": c["kind"] == "peptide",
               "seqres_residues": c.get("seqres_residues"), "unmodelled": c.get("unmodelled")} for c in a.get("chains", [])]
    decisions = doc.get("decisions", [])
    open_ids = {d["id"] for d in decisions if not d.get("answered_by")}
    nonstandard = []
    for r in a.get("nonstandard_residues", []):
        value = (ch.get("nonstandard") or {}).get(r["resname"])
        nonstandard.append({"resname": r["resname"], "count": r["count"], "mapping": r.get("treat_as"),
                            "choice": None if value is None else ("remove" if value == "remove" else "map"),
                            "decision_id": f"nonstandard_residue:{r['resname']}" if f"nonstandard_residue:{r['resname']}" in open_ids else None})
    kept_chains = set(ch.get("chains") or [])
    prepared = doc.get("prepared") or {}
    propka_map = (prepared.get("histidines_propka") or {}) if prepared.get("state") == "done" else {}
    histidines = [
        {"id": hs["id"], "near_pocket": None,
         "from_file": hs.get("state_in_file") if hs.get("state_in_file") in targets.HIS_STATES else None,
         "propka": propka_map.get(hs["id"]),
         "choice": (ch.get("histidines") or {}).get(hs["id"])}
        for hs in a.get("histidines", [])
        if not (hs.get("chain") and kept_chains and hs["chain"] not in kept_chains)
    ]
    prepared_doc = None
    if prepared.get("state") == "done":
        prepared_doc = {"at": prepared.get("finished_at") or doc.get("updated_at") or doc["created_at"], "sha256": prepared["sha256"],
                        "options_hash": prepared.get("options_hash") or "", "actions": prepared.get("actions") or [],
                        "hydrogens": "added" if prepared.get("hydrogens_added") else "kept", "ph": prepared.get("ph_used"),
                        "tool_versions": prepared.get("tool_versions") or {}, "atoms": prepared.get("atoms", 0),
                        "atom_types": prepared.get("atom_types") or [],
                        "files": {"pdbqt": _structure_url(doc["id"], "prepared", "pdbqt"), "pdb": _structure_url(doc["id"], "cleaned", "pdb"),
                                  "pdb_h": _structure_url(doc["id"], "prepared", "pdb") if prepared.get("pdb_file") else None},
                        "kept_hetero_verified": False, "log_tail": prepared.get("log_tail") or [], "text": prepared.get("text") or "",
                        "polar_hydrogens": prepared.get("polar_hydrogens") or 0, "histidines_applied": prepared.get("histidines_applied") or {},
                        "seconds": prepared.get("seconds"), "evidence": prepared.get("evidence") or "measured_here"}
    prepare_job = None
    if doc.get("prepare_job"):
        job = jobs.get(doc["prepare_job"])
        if job is not None and not job.finished:
            prepare_job = jobs.ref_of(job).model_dump()
    state = prepared.get("state") or "none"
    if state == "running" and prepare_job is None and prepared.get("job_id") and (jobs.get(prepared["job_id"]) is None or jobs.get(prepared["job_id"]).finished):
        state = "failed" if not prepared_doc else "done"
    source = dict(doc.get("source") or {})
    source["kind"] = {"pdb_id": "pdb_fetch"}.get(source.get("kind"), source.get("kind") or "upload")
    used = [{"run_id": u["id"], "name": u["name"], "status": u.get("status")} for u in targets.referenced_by(doc["id"])]
    rigid = next((n for n in doc.get("notices", []) if n.get("code", n.get("id")) == "X-REC-RIGID"), None)
    return {
        "id": doc["id"], "name": doc["name"], "filename": doc["filename"], "format": doc["format"], "sha256": doc["sha256"],
        "size_bytes": doc["bytes"], "created_at": doc["created_at"], "updated_at": doc.get("updated_at") or doc["created_at"],
        "etag": _etag(doc), "source": source, "is_example": bool(doc.get("is_example")),
        "atoms": atoms.get("total", 0), "heavy_atoms": atoms.get("heavy", 0), "hydrogens": atoms.get("hydrogens", 0),
        "hydrogens_state": "present" if h.get("present") else ("absent" if not h.get("count") else "partial"),
        "models": a.get("models", 1), "model_chosen": ch.get("model", a.get("model_used", 1)), "chains": chains,
        "altlocs": {"atoms": (a.get("altlocs") or {}).get("atoms", 0), "policy": ch.get("altloc", "highest_occupancy"), "near_pocket": None,
                    "labels": (a.get("altlocs") or {}).get("labels", [])},
        "waters": {"count": (a.get("waters") or {}).get("count", 0), "choice": ch.get("waters", "remove")},
        "hetero": _hetero_docs(a, ch, decisions), "nonstandard_residues": nonstandard,
        "disulfides": [{"a": d["a"], "b": d["b"], "distance_angstrom": d.get("distance_angstrom"), "source": d.get("source")} for d in a.get("disulfides", [])],
        "ph": ch.get("ph", targets.DEFAULT_PH), "ph_used": not h.get("present", False) and doc["format"] != "pdbqt",
        "ph_recommended": list(targets.RECOMMENDED_PH), "histidines": histidines, "bounding_box": a.get("bounding_box"),
        "center_of_mass": a.get("center_of_mass"),
        "flexibility": {"treatment": "rigid", "text": rigid["title"] if rigid else f"The protein is held still for {targets.RIGID_ENGINES}.",
                        "available": False, "reason": FLEX_REASON},
        "notices": doc.get("notices", []), "decisions": decisions, "prepared": prepared_doc,
        "prepared_state": {"state": state, "text": prepared.get("text"), "error": prepared.get("error"), "job_id": prepared.get("job_id") or doc.get("prepare_job")},
        "pockets": [_saved_pocket(b) for b in doc.get("saved_boxes", [])],
        "references": [{k: v for k, v in r.items() if k != "file"} | {"reference_file_id": r["id"]} for r in doc.get("references", [])],
        "used_by": used, "prepare_job": prepare_job, "status": doc["status"], "open_decisions": len(open_ids),
        "residues": a.get("residues", 0), "analysis": doc.get("analysis"), "choices": doc.get("choices"),
        "analysis_backend": doc.get("analysis_backend"), "gzipped": bool(doc.get("gzipped")), "created": doc["created"],
    }


def _summary_of(public: Dict[str, Any]) -> Dict[str, Any]:
    out = {k: v for k, v in public.items() if k not in ("notices", "decisions", "analysis", "choices", "nonstandard_residues", "disulfides",
                                                       "histidines", "references", "flexibility", "altlocs", "waters", "bounding_box",
                                                       "center_of_mass", "prepare_job", "analysis_backend", "gzipped", "ph", "ph_used",
                                                       "ph_recommended")}
    out["chains"] = [{k: v for k, v in c.items() if k != "sequence"} for c in public["chains"]]
    out["hetero"] = [{k: v for k, v in g.items() if k not in ("centroid", "instances", "per_engine")} for g in public["hetero"]]
    return out


def _saved_pocket(b: Dict[str, Any]) -> Dict[str, Any]:
    grid = pocket.grid_for(b["center"], b["size"], b.get("spacing", pocket.DEFAULT_SPACING))
    box = _box_doc(b["center"], b.get("size_as_given") or b["size"], b["size"], b.get("spacing", pocket.DEFAULT_SPACING), grid, [],
                   b.get("source") if b.get("source") in WAYS else "coordinates",
                   b.get("note"), b.get("padding"))
    return {"id": b["id"], "name": b["name"], "box": box, "created_at": b["created_at"]}


def _table(doc: Dict[str, Any]) -> pocket.AtomTable:
    if not doc.get("analysis"):
        raise api_error(409, "E_TARGET_NOT_ANALYSED", "This file could not be analysed, so no box can be made for it.")
    return targets.atom_table(doc)


def _residue_text(residues: Any) -> Optional[str]:
    if residues is None:
        return None
    if isinstance(residues, str):
        return residues
    if isinstance(residues, list):
        return ", ".join(str(r) for r in residues)
    raise api_error(422, "E_VALIDATION", "`residues` is a list of 'chain:number' strings.",
                    fields=[{"type": "type_error", "loc": ["body", "residues"], "msg": "list of strings", "input": residues}])


def _reference_xyz(doc: Dict[str, Any], ref_id: Optional[str], inline: Optional[ReferenceIn]) -> Tuple[Optional[np.ndarray], Optional[Dict[str, Any]]]:
    if ref_id:
        try:
            xyz, entry = targets.reference_xyz(doc, ref_id)
        except targets.TargetError as exc:
            _raise(exc)
        except pocket.BoxError as exc:
            raise api_error(422, exc.code, str(exc))
        return xyz, {"kind": entry["format"], "atoms": entry["atoms"], "extent": entry["extent"], "reference_file_id": ref_id}
    if inline is not None:
        try:
            xyz = pocket.reference_coordinates(inline.text, inline.filename)
        except pocket.BoxError as exc:
            raise api_error(422, exc.code, str(exc))
        except (ValueError, IndexError) as exc:
            raise api_error(422, "BOX-REF-UNREADABLE", "The reference file is not an SDF, PDB or MOL2 file we can read.", cause=str(exc)[:200])
        lo, hi = xyz.min(axis=0), xyz.max(axis=0)
        return xyz, {"kind": Path(inline.filename).suffix.lstrip(".").lower() or "sdf", "atoms": int(len(xyz)),
                     "extent": [round(float(v), 3) for v in (hi - lo)], "reference_file_id": None}
    return None, None


def _hetero_parts(key: Optional[str], chain: Optional[str], resseq: Optional[int]) -> Tuple[Optional[str], Optional[str], Optional[int]]:
    """'FAD' | 'FAD:A' | 'FAD:A:500' -> (resname, chain, resseq)."""
    if not key:
        return None, chain, resseq
    parts = key.split(":")
    resname = parts[0]
    if len(parts) > 1 and parts[1]:
        chain = parts[1]
    if len(parts) > 2 and parts[2]:
        try:
            resseq = int("".join(ch for ch in parts[2] if ch.isdigit() or ch == "-"))
        except ValueError:
            pass
    return resname, chain, resseq


def _longest_molecule(library_id: Optional[str]) -> Optional[Dict[str, Any]]:
    if not library_id:
        return None
    from . import libraries
    d = libraries._dir(library_id)
    store = libraries._store(d)
    rows = store.rows("longest_A IS NOT NULL")
    if not rows:
        return None
    best = max(rows, key=lambda r: r["longest_A"])
    return {"name": best["name"], "length_A": float(best["longest_A"])}


def _check(doc: Dict[str, Any], table: pocket.AtomTable, center, size, spacing, engines, picked=None, reference=None,
           longest=None) -> Dict[str, Any]:
    a = doc["analysis"]
    return pocket.check_box(table, center, size, spacing, engines=engines, picked=picked, reference=reference,
                            longest_molecule_angstrom=longest, receptor_heavy_atoms=a["atoms"]["heavy"],
                            receptor_sha256=doc["sha256"], protein_bbox=None)


def _pocket_scan(doc: Dict[str, Any], table: pocket.AtomTable, max_pockets: int = 5) -> Dict[str, Any]:
    """The scan, run per target and cached in its folder (the points are kept for suggestions, not served)."""
    t0 = time.time()
    found = pocket.pocket_scan(table, max_pockets=max_pockets)
    at = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    pockets_out = []
    for p in found:
        pid = "pocket_" + hashlib.sha256(json.dumps([doc["sha256"], p["center"], p["extent"]]).encode()).hexdigest()[:8]
        pockets_out.append({"id": pid, "rank": p["rank"], "center": p["center"], "size": p["extent"], "extent": p["extent"],
                            "volume_A3": p["volume_angstrom3"], "residues": p["residues"], "score": p["buriedness"], "method": SCAN_METHOD,
                            "verified": False, "note": NOT_VERIFIED, "profile": p.get("profile")})
    out = {"pockets_full": [{**p, "id": q["id"]} for p, q in zip(found, pockets_out)], "pockets": pockets_out, "method": SCAN_METHOD,
           "seconds": round(time.time() - t0, 2), "at": at, "scanned": True}
    (targets.root() / doc["id"] / "pockets.json").write_text(json.dumps(out))
    return out


def _pockets_cached(doc: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    cache = targets.root() / doc["id"] / "pockets.json"
    return json.loads(cache.read_text()) if cache.is_file() else None


# The flags of 11.5 this module backs. `receptor_keep_hetero` stays off: how preparation treats a kept cofactor is not
# verified; `receptor_flex`, `box_drag` and `redock_check` have no backend yet.
capabilities.enable("receptor_upload", "box_suggest", "pocket_scan")


# ---- endpoints: the target -----------------------------------------------------------------------------------
@router.post("", status_code=201, response_model=ReceptorDoc, openapi_extra={"requestBody": {"content": {
    "multipart/form-data": {"schema": {"type": "object", "required": ["file"], "properties": {
        "file": {"type": "string", "format": "binary", "description": ".pdb .ent .cif .mmcif .pdbqt, optionally .gz"},
        "name": {"type": "string"}}}},
    "application/json": {"schema": FetchIn.model_json_schema()}}}})
async def create_target(request: Request) -> Dict[str, Any]:
    """Upload a structure (`.pdb .ent .cif .mmcif .pdbqt`, optionally gzipped) as multipart `file`, or fetch one from
    the PDB or AlphaFold DB with a JSON body `{pdb_id}` (online only). The analysis report comes back with the document; a file that
    cannot be a target is refused with its `T-*` code (415 unreadable, 422 empty, small molecule, no protein, backbone only)."""
    content_type = request.headers.get("content-type", "")
    if content_type.startswith("multipart/form-data"):
        form = await request.form()
        upload = form.get("file")
        if upload is None or isinstance(upload, str):
            raise api_error(422, "E_VALIDATION", "Send a structure file as `file`, or a JSON body with `pdb_id`.")
        data = await upload.read()
        name = form.get("name")
        try:
            doc = targets.create(upload.filename or "upload.pdb", data, {"kind": "upload", "filename": upload.filename},
                                 name=name if isinstance(name, str) and name else None)
        except targets.TargetError as exc:
            _raise(exc)
        return _public(doc)
    try:
        body = FetchIn.model_validate(await request.json())
    except (ValueError, ValidationError) as exc:
        raise api_error(422, "E_VALIDATION", "Send a structure file as `file`, or a JSON body with a 4-character `pdb_id` or AlphaFold/UniProt accession.",
                        raw=str(exc)[:300])
    raw_id = body.pdb_id.strip()
    if len(raw_id) == 4 and raw_id[0].isdigit():
        pdb_id = raw_id.lower()
        data, ext = _fetch_pdb(pdb_id)
        canonical_id = pdb_id.upper()
        fname = f"{pdb_id}.{ext}"
    else:
        canonical_id = _normalize_alphafold_id(raw_id)
        data, ext = _fetch_alphafold(canonical_id)
        fname = f"{canonical_id}.{ext}"
    try:
        doc = targets.create(fname, data, {"kind": "pdb_fetch", "pdb_id": canonical_id}, name=body.name or canonical_id)
    except targets.TargetError as exc:
        _raise(exc)
    return _public(doc)


def _normalize_alphafold_id(raw_id: str) -> str:
    """Normalize `P28593`, `AF-P28593-F1`, or `AF-P28593-F1-model_v4` into canonical `AF-P28593-F1`."""
    cleaned = re.sub(r"-model_v[0-9]+$", "", raw_id.strip(), flags=re.IGNORECASE).upper()
    if cleaned.startswith("AF-"):
        cleaned = cleaned[3:]
    if not re.search(r"-F[0-9]+$", cleaned):
        cleaned = f"{cleaned}-F1"
    return f"AF-{cleaned}"


def _fetch_pdb(pdb_id: str) -> tuple:
    """`pdb_id.pdb` from RCSB (PDB format first; mmCIF when the entry has no PDB file and gemmi is available).
    The request carries exactly the 4-character id and nothing else (contract 5.1)."""
    exts = ["pdb"] + (["cif"] if targets._worker_python(None) else [])
    last = ""
    for ext in exts:
        try:
            with urllib.request.urlopen(RCSB_URL.format(pdb_id=pdb_id, ext=ext), timeout=30) as resp:   # noqa: S310  fixed host
                return resp.read(), ext
        except urllib.error.HTTPError as exc:
            last = f"RCSB answered {exc.code} for {pdb_id.upper()}.{ext}"
            if exc.code != 404:
                break
        except (urllib.error.URLError, OSError) as exc:
            raise api_error(409, "E_OFFLINE", "Needs the internet. The PDB could not be reached.",
                            cause=str(getattr(exc, "reason", exc)), effect="Nothing was fetched.",
                            fixes=[Fix(id="upload", label="Upload the file instead", kind="navigate", to="target")])
    raise api_error(404, "E_NOT_FOUND", f"No entry {pdb_id.upper()} was found at the PDB.", cause=last or None)


def _fetch_alphafold(af_id: str) -> tuple:
    """Fetch `{af_id}-model_v4.pdb` from AlphaFold DB (EBI)."""
    exts = ["pdb"] + (["cif"] if targets._worker_python(None) else [])
    last = ""
    for ext in exts:
        try:
            with urllib.request.urlopen(ALPHAFOLD_URL.format(af_id=af_id, ext=ext), timeout=30) as resp:  # noqa: S310  fixed host
                return resp.read(), ext
        except urllib.error.HTTPError as exc:
            last = f"AlphaFold DB answered {exc.code} for {af_id}.{ext}"
            if exc.code != 404:
                break
        except (urllib.error.URLError, OSError) as exc:
            raise api_error(409, "E_OFFLINE", "Needs the internet. AlphaFold DB could not be reached.",
                            cause=str(getattr(exc, "reason", exc)), effect="Nothing was fetched.",
                            fixes=[Fix(id="upload", label="Upload the file instead", kind="navigate", to="target")])
    raise api_error(404, "E_NOT_FOUND", f"No entry {af_id} was found at AlphaFold DB.", cause=last or None)


def receptor_from_file(path: Path, source: Dict[str, Any], name: Optional[str] = None) -> Dict[str, Any]:
    """The target of a file the sandboxed chooser resolved (`POST /api/storage/pick`, SEC-8): the document an upload
    answers with (`ReceptorDoc`, never a path), refused the same way (`T-*` codes). The size is checked before the read."""
    if path.stat().st_size > targets.MAX_UPLOAD_BYTES:
        raise api_error(413, "T-TOO-BIG", f"This file is larger than the {targets.MAX_UPLOAD_BYTES >> 20} MB limit.", effect="Nothing was stored.")
    try:
        doc = targets.create(path.name, path.read_bytes(), source, name=name)
    except targets.TargetError as exc:
        _raise(exc)
    return _public(doc)


@router.get("", response_model=ReceptorPage)
def list_targets(cursor: Optional[str] = None, limit: int = Query(PAGE_DEFAULT, ge=1, le=PAGE_LIMIT), q: Optional[str] = None,
                 sort: str = "-created_at") -> Dict[str, Any]:
    """`Page<ReceptorSummary>` (contract 5.2), newest first."""
    docs = []
    for f in targets.root().glob("*/target.json"):
        try:
            docs.append(json.loads(f.read_text()))
        except ValueError:
            continue
    key = sort.lstrip("-")
    if key not in ("created_at", "name", "updated_at", "atoms"):
        raise api_error(422, "E_VALIDATION", f"Unknown sort '{key}'. Sorts: created_at, updated_at, name, atoms.")
    docs.sort(key=lambda d: (d.get(key) if key != "atoms" else ((d.get("analysis") or {}).get("atoms") or {}).get("total", 0)) or "",
              reverse=sort.startswith("-"))
    if q:
        needle = q.lower()
        docs = [d for d in docs if needle in d["name"].lower() or needle in d["id"] or needle in d.get("filename", "").lower()]
    offset = jobs.decode_cursor(cursor, "receptors") if cursor else 0
    page = docs[offset:offset + limit]
    return {"rows": [_summary_of(_public(d)) for d in page],
            "next_cursor": jobs.encode_cursor(offset + limit, "receptors") if offset + limit < len(docs) else None,
            "total": len(docs), "total_is_estimate": False, "applied": {"sort": sort, "filter": "", "q": q or ""}}


@router.get("/{target_id}", response_model=ReceptorDoc)
def get_target(target_id: str, response: Response) -> Dict[str, Any]:
    doc = _public(_load(target_id))
    response.headers["ETag"] = doc["etag"]
    return doc


@router.patch("/{target_id}", response_model=ReceptorDoc)
def patch_target(target_id: str, body: ReceptorChoices, response: Response, if_match: Optional[str] = Header(None)) -> Dict[str, Any]:
    """Store choices: chains, model, alternate positions, waters, additives, hetero groups (Keep or Remove), non-standard
    residues, pH, histidine forms. Every Decision option's `patch` lands here. `If-Match` (the document's `etag`) is
    checked when sent: 412 with `current` when someone saved first. A patch that would change the prepared file of a
    target a started screen uses is refused (409 `REFERENCED`)."""
    doc = _load(target_id)
    if not doc.get("analysis"):
        raise api_error(409, "E_TARGET_NOT_ANALYSED", "This file could not be analysed, so there is nothing to choose.")
    if if_match is not None and if_match.strip().removeprefix("W/").strip('"') != _etag(doc).strip('"'):
        raise api_error(412, "E_PRECONDITION", "The target changed since this page loaded.",
                        effect="Nothing was changed; the current document is attached.", current=_public(doc))
    patch = body.model_dump(exclude_none=True, exclude={"name"})
    if "hetero" in patch:
        patch["hetero"] = {_hetero_parts(k, None, None)[0]: v for k, v in patch["hetero"].items()}
    if patch:
        users = targets.referenced_by(target_id)
        started = [u for u in users if u.get("status") not in (None, "", "queued", "draft")]
        if started and (doc.get("prepared") or {}).get("state") == "done":
            names = ", ".join(u["name"] for u in started)
            raise api_error(409, "REFERENCED", f"This target's prepared protein is used by {len(started)} screen{'s' if len(started) != 1 else ''}: {names}.",
                            effect="Changing a choice would change the file those screens recorded.",
                            fixes=[Fix(id="duplicate", label="Duplicate target", kind="navigate", to="target")],
                            subject=Subject(kind="target", id=target_id), current={"used_by": [{"run_id": u["id"], "name": u["name"]} for u in started]})
    if body.name:
        doc["name"] = body.name[:120]
    try:
        if patch:
            targets.apply_choices(doc, patch)
    except targets.TargetError as exc:
        _raise(exc)
    targets.save(doc)
    out = _public(doc)
    response.headers["ETag"] = out["etag"]
    return out


STRUCTURE_MEDIA = ("chemical/x-pdb", "chemical/x-mmcif", "chemical/x-pdbqt")
STRUCTURE_HEADERS = {
    "X-Ligandry-Sha256": {"description": "SHA-256 of the body, 64 lowercase hex characters", "schema": {"type": "string"}},
    "X-Ligandry-View": {"description": "the view that was sent: original, cleaned or prepared", "schema": {"type": "string"}},
    "Content-Disposition": {"description": "an attachment when `download=1`, and always for the prepared PDBQT", "schema": {"type": "string"}}}


@router.get("/{target_id}/structure", response_class=Response,
            responses={200: {"description": "The structure as text: `chemical/x-pdb` (the default), `chemical/x-mmcif` or `chemical/x-pdbqt`.",
                             "content": {media: {"schema": {"type": "string"}} for media in STRUCTURE_MEDIA}, "headers": STRUCTURE_HEADERS},
                       **answers.errors(404, 409, 422, 503, s409="`NOT_PREPARED` (`view=prepared` before preparation; `fixes`: prepare) or "
                                                                  "`E_TARGET_NOT_ANALYSED`",
                                        s503="`E_WORKER_UNAVAILABLE`: converting to mmCIF needs the rdkit-meeko environment")})
def structure(target_id: str, view: Optional[Literal["original", "cleaned", "prepared"]] = None,
              which: Optional[Literal["original", "cleaned", "prepared"]] = Query(None, description="legacy alias of view"),
              format: Literal["pdb", "cif", "pdbqt"] = "pdb", download: bool = False) -> Response:
    """The structure for the viewer: `cleaned` (the chosen model and chains, waters and removed groups dropped,
    altlocs resolved; the default), `original`, or `prepared` (the Meeko PDBQT, or the prepared PDB with `format=pdb`).
    Headers `X-Ligandry-Sha256` and `X-Ligandry-View`; `download=1` for an attachment."""
    view = view or which or "cleaned"
    doc = _load(target_id)
    d = targets.root() / target_id
    if view == "prepared":
        prepared = doc.get("prepared") or {}
        if prepared.get("state") != "done":
            raise api_error(409, "NOT_PREPARED", "The protein has not been prepared yet.",
                            fixes=[Fix(id="prepare", label="Prepare the protein", kind="navigate", to="target")])
        if format == "pdb" and prepared.get("pdb_file") and (d / "prepared" / prepared["pdb_file"]).is_file():
            data, media, ext = (d / "prepared" / prepared["pdb_file"]).read_bytes(), "chemical/x-pdb", "pdb"
        elif format == "cif":                                          # the prepared PDB is what mmCIF is made from; a PDBQT has no residues
            if not (prepared.get("pdb_file") and (d / "prepared" / prepared["pdb_file"]).is_file()):
                raise api_error(422, "E_VALIDATION", "There is no prepared PDB to convert to mmCIF.",
                                cause="This protein was supplied as a PDBQT file, so only the PDBQT exists.", effect="Nothing was sent.")
            data, media, ext = _convert_cif(doc, d / "prepared" / prepared["pdb_file"]), "chemical/x-mmcif", "cif"
        else:
            data, media, ext = (d / "prepared" / prepared["file"]).read_bytes(), "chemical/x-pdbqt", "pdbqt"
    elif view == "original":
        if format == "pdbqt" and doc["format"] != "pdbqt":
            raise api_error(422, "E_VALIDATION", "PDBQT is only the prepared view's format.")
        data = targets.original_path(doc).read_bytes()
        if doc["gzipped"]:
            data = gzip.decompress(data)
        if format == "cif" and doc["format"] != "cif":
            data, media, ext = _convert_cif(doc, targets.original_path(doc)), "chemical/x-mmcif", "cif"
        elif format == "pdb" and doc["format"] == "cif":
            raise api_error(422, "E_VALIDATION", "This file is mmCIF; ask for `format=cif` or the cleaned view.")
        else:
            media = {"pdb": "chemical/x-pdb", "cif": "chemical/x-mmcif", "pdbqt": "chemical/x-pdbqt"}[doc["format"]]
            ext = doc["format"]
    else:
        if not doc.get("analysis"):
            raise api_error(409, "E_TARGET_NOT_ANALYSED", "This file could not be analysed.")
        if format == "pdbqt":
            raise api_error(422, "E_VALIDATION", "PDBQT is only the prepared view's format.")
        try:
            path, _ = targets.cleaned_pdb(doc)
        except targets.TargetError as exc:
            _raise(exc)
        if format == "cif":
            data, media, ext = _convert_cif(doc, path), "chemical/x-mmcif", "cif"
        else:
            data, media, ext = path.read_bytes(), "chemical/x-pdb", "pdb"
    headers = {"X-Ligandry-Sha256": hashlib.sha256(data).hexdigest(), "X-Ligandry-View": view}
    if download or view == "prepared" and format == "pdbqt":
        stem = "".join(ch if ch.isalnum() or ch in "-_." else "_" for ch in doc["name"])[:60] or "target"
        headers["Content-Disposition"] = f'attachment; filename="{stem}.{view}.{ext}"'
    return Response(data, media_type=media, headers=headers)


def _without_paths(text: str) -> str:
    """A tool's own words with this computer's folders replaced, so no server path leaves the API (11.1 rule 3)."""
    for folder, name in ((targets.root(), "<data>/targets"), (get_home(), "<prefix>"), (Path.home(), "~")):
        text = text.replace(str(folder), name)
    return text


def _convert_cif(doc: Dict[str, Any], src: Path) -> bytes:
    if src.name.endswith((".pdbqt", ".pdbqt.gz")):
        raise api_error(422, "E_VALIDATION", "A PDBQT file cannot be converted to mmCIF.",
                        cause="PDBQT keeps no residue or chain names, which mmCIF needs.", effect="Nothing was sent.")
    python = targets._worker_python(None)
    if not python:
        raise api_error(503, "E_WORKER_UNAVAILABLE", "Converting to mmCIF needs the rdkit-meeko environment.",
                        fixes=[Fix(id="install_rdkit", label="Install the RDKit environment", kind="install", component="rdkit-meeko")])
    out = src.with_suffix(".cif")
    proc = subprocess.run([str(python), str(targets.WORKER), "convert", str(src), str(out)], capture_output=True, text=True, timeout=300)
    if proc.returncode != 0 or not out.is_file():
        raise api_error(500, "E_INTERNAL", "Converting the structure failed.", raw=_without_paths(proc.stderr[-300:]))
    return out.read_bytes()


@router.post("/{target_id}/prepare", response_model=jobs.JobRef, status_code=202,
             responses={200: {"model": ReceptorDoc, "description": "The prepared file is already current for these choices (and `force` is false), "
                                                                    "or `wait=1` ran the preparation inside the request: the document."},
                        **answers.errors(404, 409, 503, s409="`DECISIONS_OPEN` (a group has no Keep or Remove answer yet; `error.subject` and `current.decisions` "
                                                              "name them) or the blocker the analysis found",
                                         s503="`E_WORKER_UNAVAILABLE`: the rdkit-meeko environment is not installed (`fixes` installs it)")})
def prepare_target(target_id: str, body: Optional[PrepareIn] = None,
                   wait: bool = Query(False, description="block until preparation finished and answer 200 with the document")) -> Any:
    """Prepare the protein with the choices applied (PDB2PQR and PROPKA when it has no hydrogens, then Meeko). 202 with
    a `JobRef` (`receptor.prepare`), or 200 with the document when the prepared file is already current for these
    choices and `force` is false. Refused while a Decision is open (409 `DECISIONS_OPEN`)."""
    doc = _load(target_id)
    force = bool(body and body.force)
    open_ids = targets.open_decisions(doc)
    if open_ids:
        raise api_error(409, "DECISIONS_OPEN", f"{len(open_ids)} decision{'s' if len(open_ids) != 1 else ''} to make first.",
                        cause="Open: " + ", ".join(open_ids), effect="The protein is not prepared until every non-protein group has a Keep or Remove answer.",
                        severity="decision", subject=Subject(kind="target", id=target_id), current={"decisions": open_ids})
    blockers = [n for n in doc["notices"] if n["severity"] == "blocker"]
    if blockers:
        raise api_error(409, blockers[0].get("code", blockers[0]["id"]), blockers[0]["title"], severity="blocker")
    prefix = get_home()
    prepared = doc.get("prepared") or {}
    if prepared.get("state") == "done" and not force and prepared.get("options_hash") == targets.options_hash(doc):
        return answers.answer(ReceptorDoc, _public(doc))
    if doc["format"] != "pdbqt":
        try:
            find_tool(prefix, "mk_prepare_receptor")
        except PrepError as exc:
            raise api_error(503, "E_WORKER_UNAVAILABLE", "Preparing a protein needs the rdkit-meeko environment, which is not installed.",
                            cause=str(exc), effect="Nothing was prepared.",
                            fixes=[Fix(id="install_rdkit", label="Install the RDKit environment", kind="install", component="rdkit-meeko")])
    if wait:
        return answers.answer(ReceptorDoc, _public(targets.prepare(doc, prefix)))

    started = threading.Event()

    def work(ctx: jobs.JobContext) -> str:
        started.wait(5)                                              # the request's save lands first; the job reads it back
        ctx.progress("preparing", 0, 1, label=f"Preparing {doc['name']}")
        result = targets.prepare(targets.load(target_id), prefix)
        ctx.progress("preparing", 1, 1)
        if (result.get("prepared") or {}).get("state") != "done":
            raise LigandryError(500, "E_PREPARE_FAILED", f"Preparing {doc['name']} failed.",
                                raw=(result.get("prepared") or {}).get("error"), subject=Subject(kind="target", id=target_id))
        return f"/api/receptors/{target_id}"

    job = jobs.start("receptor.prepare", work, title=f"Preparing {doc['name']}", cancellable=False)
    doc["prepared"] = {"state": "running", "job_id": job.id, "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    doc["prepare_job"] = job.id
    targets.save(doc)
    started.set()
    return jobs.ref_of(job).model_dump()


# ---- endpoints: boxes, references, pockets ----------------------------------------------------------------------
@router.post("/{target_id}/reference", status_code=201, response_model=ReferenceOut, openapi_extra={"requestBody": {"content": {
    "multipart/form-data": {"schema": {"type": "object", "required": ["file"], "properties": {"file": {"type": "string", "format": "binary"}}}}}}})
async def upload_reference(target_id: str, request: Request) -> Dict[str, Any]:
    """Store a reference molecule file (SDF, PDB, MOL2) already placed in the protein frame: the box's `reference_file`
    way, GNINA's `autobox_ligand` and the redock reference."""
    doc = _load(target_id)
    form = await request.form()
    upload = form.get("file")
    if upload is None or isinstance(upload, str):
        raise api_error(422, "E_VALIDATION", "Send the reference molecule as `file`.")
    data = await upload.read()
    if len(data) > 16 << 20:
        raise api_error(413, "E_TOO_LARGE", "A reference molecule file is at most 16 MB.")
    try:
        entry = targets.add_reference(doc, upload.filename or "reference.sdf", data)
    except targets.TargetError as exc:
        _raise(exc)
    return {**{k: v for k, v in entry.items() if k != "file"}, "reference_file_id": entry["id"]}


@router.post("/{target_id}/box/suggest", response_model=SuggestionDoc)
def box_suggest(target_id: str, body: BoxSuggestIn) -> Dict[str, Any]:
    """A box from one of the ways of 4.2 (`ligand`, `residues`, `pocket`, `reference_file`, `blind`), already checked.
    Pure: nothing is stored."""
    doc = _load(target_id)
    table = _table(doc)
    mode = "reference" if body.mode == "reference_file" else body.mode
    ref, ref_info = _reference_xyz(doc, body.reference_file_id, body.reference)
    if mode == "reference" and ref is None:
        raise api_error(422, "BOX-REF-EMPTY", "Upload a reference molecule placed in the protein frame first.",
                        fields=[{"type": "missing", "loc": ["body", "reference_file_id"], "msg": "required for this way"}])
    pockets = None
    rank = body.pocket_rank or 1
    predicted = mode == "pocket" and (body.pocket_id or "").startswith("p2rank-")
    if mode == "pocket":
        if predicted:
            pockets = p2rank.cached(doc) or []
        else:
            pockets = (_pockets_cached(doc) or _pocket_scan(doc, table))["pockets_full"]
        if body.pocket_id:
            rank = next((p["rank"] for p in pockets if p.get("id") == body.pocket_id), None)
            if rank is None:
                raise api_error(422, "BOX-NO-POCKET", f"No pocket '{body.pocket_id}' in this scan.",
                                fields=[{"type": "value_error", "loc": ["body", "pocket_id"], "msg": "unknown pocket", "input": body.pocket_id}])
    group, chain, resseq = _hetero_parts(body.hetero_key or body.group, body.chain, body.resseq)
    residues = _residue_text(body.residues)
    try:
        s = pocket.suggest(table, mode, group=group, chain=chain, resseq=resseq, residues=residues, reference=ref, padding=body.padding,
                           spacing=body.spacing, cube=body.cube, pocket_rank=rank, pockets=pockets)
    except pocket.BoxError as exc:
        raise api_error(422, exc.code, str(exc))
    picked = None
    if mode == "residues" and residues:
        picked = table.residues(pocket.parse_residue_selection(residues))
    elif mode == "ligand" and group:
        picked = table.group(group, chain, resseq)
    if predicted:
        s.selection_atoms = s.pocket["surface_atoms"]
        s.rationale = f"{p2rank.METHOD} pocket {rank}. The box encloses the lining atoms with the selected padding."
    raw = _check(doc, table, s.center, s.size, body.spacing, body.engines, picked=picked, reference=ref)
    way = {"reference": "reference_file"}.get(s.mode, s.mode)
    detail = {"ligand": f"around {group.upper() if group else ''}".strip(), "residues": f"around {len(s.selection)} residues",
              "reference": "around the reference molecule", "blind": "the whole protein",
              "pocket": f"{p2rank.METHOD} pocket {rank}" if predicted else f"pocket {rank} of the geometric scan"}.get(s.mode)
    check = _check_doc(raw, way, detail, s.padding, receptor_atoms=doc["analysis"]["atoms"]["heavy"])
    check["box"]["source"] = {"way": way, "detail": detail}
    return {"box": check["box"], "rationale": s.rationale, "residues_inside": check["residues_inside"], "reference": ref_info, "check": check,
            "mode": way, "selection": s.selection, "selection_atoms": s.selection_atoms, "evidence": s.evidence, "pocket": s.pocket}


@router.post("/{target_id}/box/check", response_model=BoxCheckDoc)
def box_check(target_id: str, body: BoxCheckIn) -> Dict[str, Any]:
    """Every readout and check for a box: the grid it becomes, residues inside, how much of it is near protein,
    per-engine ceilings read from the engines, the maps' cost with its evidence. Pure."""
    doc = _load(target_id)
    table = _table(doc)
    center = body.box.center if body.box else body.center
    size = body.box.size if body.box else body.size
    if center is None or size is None:
        raise api_error(422, "E_VALIDATION", "Give the box as `box: {center, size}`.",
                        fields=[{"type": "missing", "loc": ["body", "box"], "msg": "required"}])
    bad = [i for i, s in enumerate(size) if not (s > 0 and s == s and abs(s) != float("inf"))]
    if bad:
        raise api_error(422, "BOX-SIZE", "Each box size must be a positive number.",
                        fields=[{"type": "value_error", "loc": ["body", "box", "size", i], "msg": "positive number", "input": size[i]} for i in bad])
    picked = None
    residues = _residue_text(body.residues) or body.picked_residues
    try:
        if residues:
            picked = table.residues(pocket.parse_residue_selection(residues))
        elif body.picked_group:
            g, c, r = _hetero_parts(body.picked_group, None, None)
            picked = table.group(g, c, r)
    except pocket.BoxError as exc:
        raise api_error(422, exc.code, str(exc))
    ref, _ = _reference_xyz(doc, body.reference_file_id, body.reference)
    longest = _longest_molecule(body.library_id)
    longest_len = body.longest_molecule_angstrom if body.longest_molecule_angstrom is not None else (longest["length_A"] if longest else None)
    raw = _check(doc, table, center, size, body.spacing, body.engines, picked=picked, reference=ref, longest=longest_len)
    return _check_doc(raw, "coordinates", None, None, longest, receptor_atoms=doc["analysis"]["atoms"]["heavy"])


@router.post("/{target_id}/pockets", status_code=202, response_model=jobs.JobRef,
             responses={200: {"model": PocketsDoc, "description": "`wait=1`: the scan ran inside the request; the same document `GET .../pockets` answers."},
                        **answers.errors(404)})
def scan_pockets(target_id: str, body: Optional[PocketScanIn] = None,
                 wait: bool = Query(False, description="run the scan now and answer 200 with the result")) -> Any:
    """Ranked buried cavities from the geometric scan (feature `pocket_scan`), as a job (202 `JobRef`, kind
    `receptor.pockets`). Labelled Not verified."""
    doc = _load(target_id)
    table = _table(doc)
    max_pockets = body.max_pockets if body else 5
    if wait:
        found = _pocket_scan(doc, table, max_pockets)
        return answers.answer(PocketsDoc, {k: v for k, v in found.items() if k != "pockets_full"})

    def work(ctx: jobs.JobContext) -> str:
        ctx.progress("scanning", None, None, label=f"Scanning {doc['name']} for pockets")
        _pocket_scan(doc, table, max_pockets)
        return f"/api/receptors/{target_id}/pockets"

    job = jobs.start("receptor.pockets", work, title=f"Finding pockets in {doc['name']}")
    return jobs.ref_of(job).model_dump()


@router.get("/{target_id}/pockets", response_model=PocketsDoc)
def pockets(target_id: str) -> Dict[str, Any]:
    """The last scan's pockets (`scanned: false` and an empty list before any scan)."""
    doc = _load(target_id)
    found = _pockets_cached(doc)
    if found is None:
        return {"pockets": [], "method": SCAN_METHOD, "seconds": 0.0, "at": None, "scanned": False}
    return {k: v for k, v in found.items() if k != "pockets_full"}



def _p2rank_doc(found: Optional[list]) -> dict:
    return {"available": p2rank.available(), "scanned": found is not None, "method": p2rank.METHOD,
            "pockets": [{k: v for k, v in row.items() if k != "points"} for row in found or []]}


@router.get("/{target_id}/pockets/p2rank", response_model=P2RankPocketsDoc)
def p2rank_pockets(target_id: str) -> dict:
    """Report local availability and results for this exact target preparation."""
    return _p2rank_doc(p2rank.cached(_load(target_id)))


@router.post("/{target_id}/pockets/p2rank", response_model=P2RankPocketsDoc)
def predict_p2rank_pockets(target_id: str) -> dict:
    """Run the optional local CPU predictor on protein coordinates only."""
    try:
        return _p2rank_doc(p2rank.predict(_load(target_id)))
    except p2rank.PredictionError as exc:
        raise api_error(422, "P2RANK-PREDICTION", str(exc)) from exc


@router.post("/{target_id}/pockets/save", status_code=201, response_model=SavedPocket)
def save_pocket(target_id: str, body: SavePocketIn) -> Dict[str, Any]:
    """Name a box for reuse (the Example's thesis box is one of these). 422 for a duplicate name."""
    doc = _load(target_id)
    size, notes = pocket.snap_size(body.box.size, body.spacing)
    try:
        saved = targets.add_box(doc, body.name, [float(c) for c in body.box.center], size, body.spacing, body.source, body.note,
                                size_as_given=[float(s) for s in body.box.size])
    except targets.TargetError as exc:
        _raise(exc)
    out = _saved_pocket(saved)
    out["box"]["snapped_notes"] = notes
    return out


@router.delete("/{target_id}/pockets/{pocket_id}", response_model=PocketDeleted)
def delete_pocket(target_id: str, pocket_id: str) -> Dict[str, Any]:
    doc = _load(target_id)
    before = len(doc.get("saved_boxes", []))
    doc["saved_boxes"] = [b for b in doc.get("saved_boxes", []) if b["id"] != pocket_id]
    if len(doc["saved_boxes"]) == before:
        raise api_error(404, "E_NOT_FOUND", f"No saved pocket '{pocket_id}' on this target.", subject=Subject(kind="box", id=pocket_id))
    targets.save(doc)
    return {"ok": True}


@router.post("/{target_id}/redock", response_model=Capability)
def redock(target_id: str) -> Dict[str, Any]:
    """The trust check (re-dock the reference molecule, feature `redock_check`). Not available yet in this version:
    the answer says so instead of pretending (U14-style honesty); nothing runs."""
    _load(target_id)
    return {"capability": "redock_check", "available": False, "reason": "Not available yet in this version"}


@router.delete("/{target_id}", response_model=Deleted)
def delete_target(target_id: str) -> Dict[str, Any]:
    """Delete a target; refused (409 `REFERENCED`, naming the screens) while a screen references it."""
    try:
        freed = targets.delete(target_id)
    except targets.TargetError as exc:
        _raise(exc)
    return {"ok": True, "freed_bytes": freed}
