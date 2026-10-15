"""Pydantic models of the planning API: the draft the wizard edits, and the Plan the server computes from it.

Shapes follow UX_SPEC 11.4 (Plan, Decision, SentenceToken, Limits, Notice, Fix, Figure); every public response has a
model (11.1 rule 1) and errors use the one error object (rule 2).
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

Severity = Literal["info", "heads_up", "decision", "blocker", "failure", "invalid"]
Evidence = Literal["measured_here", "your_history", "engine_docs", "estimate", "unverified"]
Honour = Literal["honoured", "changed", "n/a"]
DecisionKind = Literal["over_limit", "rigid_ack", "rigid_body_found", "supplied_pdbqt", "engine_cannot_honour",
                       "hetero_group", "nonstandard_residue", "msa_server", "box_conflict"]
RIGID_ACK_TEXT_VERSION = "1"               # bump when the acknowledgement wording of UX_SPEC 5.4 changes


class Range(BaseModel):
    low: float
    high: float


class Fix(BaseModel):
    id: str
    label: str
    kind: Literal["apply", "navigate", "command", "link", "recheck"]
    patch: Optional[List[Dict[str, Any]]] = None
    to: Optional[str] = None
    command: Optional[Dict[str, Any]] = None
    check_ids: Optional[List[str]] = None


class Subject(BaseModel):
    kind: Literal["engine", "ligand", "target", "box", "plan", "component"]
    id: str


class Notice(BaseModel):
    id: str
    severity: Severity
    title: str
    cause: Optional[str] = None
    effect: Optional[str] = None
    raw: Optional[str] = None
    subject: Optional[Subject] = None
    fixes: List[Fix] = Field(default_factory=list)
    evidence: Optional[Evidence] = None
    persistent: bool = False
    count: int = 1                              # molecules (or items) this notice groups
    ligands: List[str] = Field(default_factory=list)   # the first few names, so the page can open them


class ErrorObject(BaseModel):
    code: str
    severity: Severity = "failure"
    title: str
    cause: Optional[str] = None
    effect: Optional[str] = None
    fixes: List[Fix] = Field(default_factory=list)
    raw: Optional[str] = None
    subject: Optional[Subject] = None


class DecisionOption(BaseModel):
    id: str
    label: str
    consequence: str
    recommended: bool = False
    patch: List[Dict[str, Any]] = Field(default_factory=list)
    needs_ack: bool = False
    available: bool = True
    why_not: Optional[str] = None


class AnsweredBy(BaseModel):
    option: str
    at: Optional[str] = None
    policy: Optional[str] = None
    reason: Optional[str] = None


class Affects(BaseModel):
    ligands: int
    engines: List[str] = Field(default_factory=list)


class Decision(BaseModel):
    id: str
    kind: DecisionKind
    question: str
    required: bool = True
    options: List[DecisionOption]
    affects: Affects
    answered_by: Optional[AnsweredBy] = None
    ligands: List[str] = Field(default_factory=list)
    link: Optional[Fix] = None                  # e.g. "Change engines"


class SentenceRef(BaseModel):
    step: Literal["target", "pocket", "molecules", "engines", "flexibility", "review"]
    field: str


class SentenceToken(BaseModel):
    text: str
    status: Optional[Literal["default", "chosen", "decision"]] = None
    ref: Optional[SentenceRef] = None


class LimitsModel(BaseModel):
    max_torsions: int
    max_atoms: int
    max_atom_types: int
    source: Literal["probe", "headers", "table"]
    engine_version: str
    checked_at: str
    verified: bool = False
    max_grid_points: Optional[int] = None
    atom_types_source: Optional[str] = None
    notes: List[str] = Field(default_factory=list)


class StatusCounts(BaseModel):
    ok: int = 0
    caution: int = 0
    needs_you: int = 0
    changed: int = 0
    skipped: int = 0
    blocked: int = 0
    failed: int = 0
    pending: int = 0
    decides: int = 0


class Bucket(BaseModel):
    label: str
    molecules: int
    params: Dict[str, Any]
    evidence: Evidence


class EnginePlan(BaseModel):
    id: str
    name: str
    installed: bool
    preset: str
    effective_params: Dict[str, Any]
    command: List[str]
    honours: Dict[str, Honour]
    limits: Optional[LimitsModel] = None
    reads_file: Literal["pdbqt", "sdf", "mol2", "pdb", "smiles"]
    count_basis: Literal["engine", "estimated", "n/a"]
    seed: Optional[int] = None
    replicates: int = 1
    device: Optional[str] = None
    protein: str
    molecules: str
    statuses: StatusCounts = Field(default_factory=StatusCounts)
    buckets: List[Bucket] = Field(default_factory=list)
    evidence: Evidence = "estimate"
    seconds_per_molecule: Optional[Range] = None
    quality_bands: Optional[Dict[str, Any]] = None


class Step(BaseModel):
    id: str
    title: str
    seconds: Optional[Range] = None
    evidence: Evidence
    reuse: Optional[str] = None
    detail: Optional[str] = None


class Estimates(BaseModel):
    seconds: Optional[Range] = None
    disk_mb: float
    vram_mb: Optional[float] = None
    evidence: Evidence


class Completeness(BaseModel):
    audited: int
    of: int
    method: str
    seed: Optional[int] = None
    remaining_policy: Optional[str] = None
    pending: int = 0
    failed: int = 0


class Ack(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ack: Literal["user"]
    at: str
    molecules: int
    text_version: str
    reason: Optional[str] = None


class FlexPlan(BaseModel):
    headline: List[SentenceToken]
    headline_plain: str
    mode: Literal["flexible", "custom", "rigid"]
    ack: Optional[Ack] = None
    histogram: List[int]
    median: Optional[float] = None
    max: Optional[int] = None
    completeness: Completeness
    rules_changed: int = 0
    frozen_by_user: int = 0
    rigid_bodies: int = 0
    needs_you: int = 0
    effective: Dict[str, Any]
    not_sampled: str
    per_bond_kcal: float
    conformer: str


class InputRef(BaseModel):
    kind: Literal["receptor", "molecules"]
    id: Optional[str] = None
    name: Optional[str] = None
    sha256: Optional[str] = None
    count: Optional[int] = None


class AuditState(BaseModel):
    state: Literal["complete", "running", "failed", "unavailable", "none"]
    job_id: Optional[str] = None
    message: Optional[str] = None


class Plan(BaseModel):
    plan_id: str
    plan_hash: str
    draft_id: Optional[str] = None
    draft_hash: str
    created: str
    valid: bool
    can_start: bool
    start_label: str
    sentence: List[SentenceToken]
    sentence_plain: str
    sentence_past: str
    notices: List[Notice]
    decisions: List[Decision]
    steps: List[Step]
    estimates: Estimates
    engines: List[EnginePlan]
    flexibility: FlexPlan
    policies_applied: List[Dict[str, str]] = Field(default_factory=list)
    reuse: Dict[str, Any] = Field(default_factory=dict)
    inputs: Dict[str, InputRef] = Field(default_factory=dict)
    audit: AuditState
    methods: str
    box: Optional[Dict[str, Any]] = None
    seeds: Dict[str, List[int]] = Field(default_factory=dict)


class LedgerRow(BaseModel):
    name: str
    source: str
    state: Literal["audited", "pending", "failed", "supplied"]
    atoms: Optional[int] = None
    heavy_atoms: Optional[int] = None
    free: Optional[int] = None
    rdkit: Optional[int] = None
    frozen: Optional[int] = None
    frozen_top: List[str] = Field(default_factory=list)
    flags: List[str] = Field(default_factory=list)
    engines: Dict[str, str] = Field(default_factory=dict)
    prep_seconds: Optional[float] = None
    error: Optional[str] = None
    error_code: Optional[str] = None
    options_hash: Optional[str] = None
    count_basis: Dict[str, str] = Field(default_factory=dict)


class LedgerPage(BaseModel):
    rows: List[LedgerRow]
    cursor: Optional[str] = None
    total: int
    total_is_estimate: bool = False


class Startability(BaseModel):
    ok: bool
    code: Optional[Literal["DECISIONS_OPEN", "PLAN_STALE", "PLAN_INVALID", "AUDIT_PENDING"]] = None
    open_decisions: List[str] = Field(default_factory=list)
    changed: List[str] = Field(default_factory=list)
    blockers: List[str] = Field(default_factory=list)
    message: str = ""


# ---- the draft (server-side wizard state) ---------------------------------------------------------------------------
class TargetDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    receptor_id: Optional[str] = None
    path: Optional[str] = None                  # legacy: a server path (RunIn.receptor); never echoed in a Plan
    chains: Optional[List[str]] = None
    waters: Literal["remove", "keep"] = "remove"
    additives: Literal["remove", "keep"] = "remove"
    hetero: Dict[str, Literal["keep", "remove"]] = Field(default_factory=dict)
    ph: float = Field(7.4, ge=0, le=14)
    hydrogens: Literal["auto", "keep", "add"] = "auto"


class PocketDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    center: Optional[List[float]] = Field(None, min_length=3, max_length=3)
    size: Optional[List[float]] = Field(None, min_length=3, max_length=3)
    spacing: float = Field(0.375, gt=0.05, le=2.0)
    padding: float = Field(4.0, ge=0, le=20)
    way: Optional[str] = None
    name: Optional[str] = None


class LigandDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str
    smiles: Optional[str] = None
    sequence: Optional[str] = None
    path: Optional[str] = None                  # legacy, like LigandIn.path


class ConformerDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    method: Literal["file_or_build", "rebuild"] = "file_or_build"
    seed: int = 42
    optimize: bool = True


class SampleDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    n: int = Field(ge=1)
    seed: int


class MoleculesDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    library_id: Optional[str] = None
    ligands: List[LigandDraft] = Field(default_factory=list)
    exclude: List[str] = Field(default_factory=list)
    sample: Optional[SampleDraft] = None
    conformer: ConformerDraft = Field(default_factory=ConformerDraft)
    controls: Dict[str, Literal["binder", "non_binder"]] = Field(default_factory=dict)


class EngineDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    preset: Literal["fast", "balanced", "max", "custom"] = "balanced"
    params: Dict[str, Any] = Field(default_factory=dict)
    seed: Optional[int] = None
    replicates: Literal[1, 3, 5] = 1
    device: Optional[str] = None
    reads_file: Optional[Literal["pdbqt", "sdf"]] = None


class FlexibilityDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["flexible", "custom", "rigid"] = "flexible"
    amides: Literal["frozen", "flexible"] = "frozen"
    macrocycles: Literal["open", "rigid"] = "open"
    macrocycle_allow_aromatic_cut: bool = False
    polar_h_rotors: Literal["flexible", "frozen"] = "flexible"
    symmetric_tops: Literal["flexible", "frozen"] = "flexible"
    esters: Literal["flexible", "frozen"] = "flexible"
    freeze: List[Dict[str, Any]] = Field(default_factory=list)
    ring_opening: Optional[Dict[str, int]] = None
    ack: Optional[Ack] = None
    per_ligand: Dict[str, Dict[str, Any]] = Field(default_factory=dict)

    def options(self) -> Dict[str, Any]:
        """The run-level flexibility object the worker understands (without ack and per-ligand overrides)."""
        return self.model_dump(exclude={"ack", "per_ligand"})


class AuditDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["auto", "full", "sample"] = "auto"
    sample_size: int = Field(500, ge=10)
    seed: int = 7


class DecisionAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    option: str
    at: Optional[str] = None
    reason: Optional[str] = None


class Draft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Optional[str] = None
    name: str = "Untitled screen"
    target: TargetDraft = Field(default_factory=TargetDraft)
    pocket: PocketDraft = Field(default_factory=PocketDraft)
    molecules: MoleculesDraft = Field(default_factory=MoleculesDraft)
    engines: List[EngineDraft] = Field(default_factory=list)
    flexibility: FlexibilityDraft = Field(default_factory=FlexibilityDraft)
    audit: AuditDraft = Field(default_factory=AuditDraft)
    decisions: Dict[str, DecisionAnswer] = Field(default_factory=dict)
    policies: List[str] = Field(default_factory=list)
    consensus: Optional[Dict[str, Any]] = None
    created: Optional[str] = None
    updated: Optional[str] = None
    version: int = 0


class DraftSummary(BaseModel):
    id: str
    name: str
    created: Optional[str] = None
    updated: Optional[str] = None
    version: int
    etag: str


class DraftOut(BaseModel):
    draft: Draft
    etag: str


class PlanRequest(BaseModel):
    draft_id: Optional[str] = None
    draft: Optional[Draft] = None
    wait: bool = False                           # block until the audit finishes (tests, CLI); the UI streams instead


class WhatIfRequest(BaseModel):
    flexibility: Dict[str, Any] = Field(default_factory=dict)   # per-ligand overrides to try (same keys as the draft's)


class WhatIfOut(BaseModel):
    ligand: str
    before: Dict[str, Any]
    after: Dict[str, Any]
    delta_free: int
    limits: Dict[str, Dict[str, Any]]
    flags: List[str]
    bonds_changed: List[Dict[str, Any]]
    penalty_kcal: Dict[str, float]


class RulePreviewRequest(BaseModel):
    draft_id: Optional[str] = None
    draft: Optional[Draft] = None
    rule: Dict[str, Any]                         # e.g. {"polar_h_rotors": "frozen"} or {"freeze": [{"smarts": "..."}]}
    sample: int = Field(200, ge=1, le=2000)


class RulePreviewOut(BaseModel):
    molecules: int
    sampled: bool
    seed: Optional[int] = None
    matched_molecules: int
    bonds_frozen: int
    free_before: int
    free_after: int
    over_limit_before: Dict[str, int]
    over_limit_after: Dict[str, int]
    noop: bool
    text: str
    failures: int = 0


class AuditOut(BaseModel):
    ligand: str
    audit: Dict[str, Any]
    engines: Dict[str, Dict[str, Any]]
    reasons: Dict[str, Dict[str, str]]
    row: LedgerRow


class JobOut(BaseModel):
    id: str
    state: Literal["queued", "running", "done", "failed"]
    phase: str
    done: int
    total: int
    error: Optional[str] = None
