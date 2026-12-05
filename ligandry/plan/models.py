"""Pydantic models of the planning API: the draft the wizard edits, and the Plan the server computes from it.

Shapes follow docs/API_CONTRACT.md (sections 2 and 7: Draft, Plan, PlanEngine, PlanFlexibility, LedgerRow, Decision,
Notice, Fix, Limits, Policy, RecordDoc, Receipt). Every public response has a model (contract 0.3) and errors use the one
error object (1.2). The legacy names of the first planner (UX_SPEC 11.4: `pocket.center`, `engines[].seed`,
`flexibility.per_ligand`, `preset: fast|max`) stay accepted as aliases so earlier drafts keep loading.
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, Tuple, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_serializer, model_validator

Severity = Literal["info", "heads_up", "decision", "blocker", "failure", "invalid"]
Evidence = Literal["measured_here", "your_history", "engine_docs", "estimate", "unverified"]
Honour = Literal["honoured", "changed", "n/a"]
DecisionKind = Literal["over_limit", "rigid_ack", "rigid_body_found", "supplied_pdbqt", "engine_cannot_honour",
                       "hetero_group", "nonstandard_residue", "msa_server", "box_conflict", "over_limit_remainder",
                       "prep_failed", "metal_model", "salts"]
StepId = Literal["target", "pocket", "molecules", "engines", "flexibility", "review"]
PresetId = Literal["fast_triage", "balanced", "max_accuracy", "custom"]
ReadsFile = Literal["pdbqt", "sdf", "mol2", "pdb", "smiles"]
CellStatus = Literal["ok", "ok_caution", "needs_you", "changed", "engine_decides", "skipped", "blocked", "failed",
                     "excluded", "pending", "rigid_body", "supplied"]
RIGID_ACK_TEXT_VERSION = "1"               # bump when the acknowledgement wording of UX_SPEC 5.4 changes
_PRESET_ALIASES = {"fast": "fast_triage", "max": "max_accuracy", "fast_triage": "fast_triage", "balanced": "balanced",
                   "max_accuracy": "max_accuracy", "custom": "custom"}


class Range(BaseModel):
    low: float
    high: float


def non_finite_numbers(doc: Any, path: Tuple[Any, ...] = ()) -> List[Tuple[Any, ...]]:
    """The paths of the numbers in `doc` that are NaN or infinite. JSON has neither, Python's reader accepts the words `NaN` and `Infinity`
    anyway, and a draft that holds one writes a file that strict readers cannot read and answers `null` for a number it requires."""
    if isinstance(doc, float):
        return [path] if doc != doc or doc in (float("inf"), float("-inf")) else []
    if isinstance(doc, dict):
        return [p for key, value in doc.items() for p in non_finite_numbers(value, path + (key,))]
    if isinstance(doc, (list, tuple)):
        return [p for index, value in enumerate(doc) for p in non_finite_numbers(value, path + (index,))]
    return []


def pointer_token(name: str) -> str:
    """One segment of a JSON Pointer (RFC 6901) for a name: `~` is written `~0` and `/` is written `~1`, so that a molecule called
    `(+/-)-warfarin` is one segment of the path of a patch and not three."""
    return name.replace("~", "~0").replace("/", "~1")


class Fix(BaseModel):
    id: str
    label: str
    kind: Literal["apply", "navigate", "command", "link", "recheck", "install", "retry"]
    patch: Optional[List[Dict[str, Any]]] = None
    to: Optional[str] = None
    command: Optional[Dict[str, Any]] = None
    check_ids: Optional[List[str]] = None
    component: Optional[str] = None


class Subject(BaseModel):
    kind: Literal["engine", "ligand", "target", "box", "plan", "component", "run", "library", "draft", "install", "job"]
    id: str


class Notice(BaseModel):
    id: str                                     # instance id, unique in its document
    code: str                                   # the stable id (ADG-BOX-BIG, OVER_LIMIT, E_NO_TARGET, ...)
    severity: Severity
    title: str
    cause: Optional[str] = None
    effect: Optional[str] = None
    raw: Optional[str] = None
    subject: Optional[Subject] = None
    fixes: List[Fix] = Field(default_factory=list)
    evidence: Optional[Evidence] = None
    persistent: bool = False
    group: Optional[str] = None                 # heads-ups are grouped by this key in Review (UX_SPEC 4.6)
    count: int = 1                              # molecules (or items) this notice groups
    ligands: List[str] = Field(default_factory=list)   # the first few names, so the page can open them


class DecisionOption(BaseModel):
    id: str
    label: str
    consequence: str
    recommended: bool = False
    patch: List[Dict[str, Any]] = Field(default_factory=list)
    needs_ack: bool = False
    policy_answerable: bool = False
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
    ligand_names: Optional[List[str]] = None    # names when 20 or fewer


class Decision(BaseModel):
    id: str
    kind: DecisionKind
    question: str
    required: bool = True
    options: List[DecisionOption]
    affects: Affects
    step: StepId = "flexibility"
    answered_by: Optional[AnsweredBy] = None
    ligands: List[str] = Field(default_factory=list)      # the first names of the molecules it is about (decisions.MAX_NAMES): what a page can list
    # Every molecule the Decision is about. The answer is applied to all of them (`plan._apply_cells`), whatever `ligands` shows; it is a working
    # list of the computation, so it is neither published (`affects.ligands` is the count) nor stored with the plan.
    affected: List[str] = Field(default_factory=list, exclude=True)
    link: Optional[Fix] = None                  # e.g. "Change engines"


class SentenceRef(BaseModel):
    step: StepId
    field: str


class SentenceToken(BaseModel):
    text: str
    status: Optional[Literal["default", "chosen", "decision"]] = None
    ref: Optional[SentenceRef] = None


class LimitsModel(BaseModel):
    """Contract 2.5 `Limits`: read from the installed engine, never typed into the interface."""
    max_torsions: Optional[int] = None
    max_atoms: Optional[int] = None
    max_atom_types: Optional[int] = None
    max_grid_points: Optional[int] = None
    max_edge_A: Optional[Dict[str, float]] = None
    source: Literal["probe", "headers", "table", "engine_docs", "unknown"] = "unknown"
    engine_version: Optional[str] = None
    checked_at: Optional[str] = None
    evidence: Evidence = "unverified"
    verified: bool = False
    atom_types_source: Optional[str] = None
    notes: List[str] = Field(default_factory=list)


class QualityBands(BaseModel):
    caution_torsions: int
    unreliable_torsions: int
    source: str
    evidence: Evidence


class Ack(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ack: Literal["user"]
    at: str
    molecules: int
    text_version: str
    reason: Optional[str] = None


# ---- the draft (server-side wizard state, contract 7.1) ---------------------------------------------------------------
class BoxIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    center: List[float] = Field(min_length=3, max_length=3)
    size: List[float] = Field(min_length=3, max_length=3)


class TargetDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    receptor_id: Optional[str] = None
    path: Optional[str] = None                  # legacy: a server path (RunIn.receptor); never echoed in a Plan
    chains: Optional[List[str]] = None
    waters: Literal["remove", "keep", "selected"] = "remove"
    selected_waters: List[str] = Field(default_factory=list)
    additives: Literal["remove", "keep"] = "remove"
    hetero: Dict[str, Literal["keep", "remove"]] = Field(default_factory=dict)
    ph: float = Field(7.4, ge=0, le=14)
    hydrogens: Literal["auto", "keep", "add"] = "auto"


class PocketDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    box: Optional[BoxIn] = None
    center: Optional[List[float]] = Field(None, min_length=3, max_length=3)      # legacy alias of box.center
    size: Optional[List[float]] = Field(None, min_length=3, max_length=3)        # legacy alias of box.size
    spacing: float = Field(0.375, gt=0.05, le=2.0)
    padding: Optional[float] = Field(4.0, ge=0, le=20)
    source: Optional[Dict[str, Any]] = None
    pocket_id: Optional[str] = None
    reference_file_id: Optional[str] = None
    way: Optional[str] = None
    name: Optional[str] = None

    @model_validator(mode="after")
    def _one_box(self) -> "PocketDraft":
        if self.box is None and self.center and self.size:
            self.box = BoxIn(center=self.center, size=self.size)
        if self.box is not None:
            self.center, self.size = list(self.box.center), list(self.box.size)
        return self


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
    selection: Optional[Dict[str, Any]] = None  # SelectionDoc (contract 6): {names: [...]} | {exclude: [...]} | {filter}
    exclude: List[str] = Field(default_factory=list)
    sample: Optional[SampleDraft] = None
    conformer: ConformerDraft = Field(default_factory=ConformerDraft)
    controls: List[str] = Field(default_factory=list)
    shape: Literal["keep_file_3d", "rebuild_all"] = "keep_file_3d"
    shape_seed: int = 42
    retype: Dict[str, List[int]] = Field(default_factory=dict)      # the answer to ADG-NA-TZ: molecule name -> PDBQT atom serials whose type NA becomes N
    retype_rule: Optional[Literal["recommended"]] = None            # ... or for every molecule the tertiary-amine and sulfonamide nitrogens the notice lists

    @field_validator("controls", mode="before")
    @classmethod
    def _controls_as_names(cls, value: Any) -> Any:
        return sorted(value) if isinstance(value, dict) else value          # the first planner stored name -> role

    @field_validator("retype")
    @classmethod
    def _retype_serials(cls, value: Dict[str, List[int]]) -> Dict[str, List[int]]:
        for name, serials in value.items():
            if any(not isinstance(s, int) or isinstance(s, bool) or s < 1 for s in serials):
                raise ValueError(f"retype['{name}'] must list atom serials (whole numbers from 1)")
        return {name: sorted(set(serials)) for name, serials in value.items() if serials}

    @model_serializer(mode="wrap")
    def _omit_the_answer_until_there_is_one(self, handler: Any) -> Dict[str, Any]:
        """A draft that never met the NA-TZ notice serialises exactly as it did before the answer existed (the same `draft_hash`, the same plan id)."""
        data = handler(self)
        if not data.get("retype"):
            data.pop("retype", None)
        if data.get("retype_rule") is None:
            data.pop("retype_rule", None)
        return data

    @model_validator(mode="after")
    def _shape_and_conformer_agree(self) -> "MoleculesDraft":
        # `shape_seed` (the contract's field) and `conformer.seed` are one setting. A seed given only as `conformer.seed` is the seed, whatever the method;
        # a request that gives both and differs keeps the shape seed (api/drafts.py clears the stored twin of the one a patch writes).
        if "seed" in self.conformer.model_fields_set and "shape_seed" not in self.model_fields_set:
            self.shape_seed = self.conformer.seed
        if self.shape == "rebuild_all":
            self.conformer = ConformerDraft(method="rebuild", seed=self.shape_seed, optimize=self.conformer.optimize)
        elif self.conformer.method == "rebuild":
            self.shape, self.shape_seed = "rebuild_all", self.conformer.seed
        else:
            self.conformer = ConformerDraft(method="file_or_build", seed=self.shape_seed, optimize=self.conformer.optimize)
        if self.selection and isinstance(self.selection.get("exclude"), list):
            self.exclude = sorted(set(self.exclude) | set(self.selection["exclude"]))
        return self


class EngineDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    use: bool = True
    preset: PresetId = "balanced"
    params: Dict[str, Any] = Field(default_factory=dict)
    workers: Optional[int] = Field(None, ge=1, le=64)
    batch_size: Optional[int] = Field(None, ge=1, le=100000)
    timeout_s: Optional[float] = None
    device: Optional[str] = None
    seeds: List[int] = Field(default_factory=list)
    seed: Optional[int] = None                  # legacy alias of seeds[0]
    replicates: Literal[1, 3, 5] = 1
    reads_file: Optional[Literal["pdbqt", "sdf"]] = None   # the drawer's "Use the prepared PDBQT for GNINA"

    @field_validator("preset", mode="before")
    @classmethod
    def _preset_alias(cls, value: Any) -> Any:
        return _PRESET_ALIASES.get(value, value) if isinstance(value, str) else value

    @model_validator(mode="after")
    def _one_seed(self) -> "EngineDraft":
        if self.seeds:
            self.seed = self.seeds[0]
        elif self.seed is not None:
            self.seeds = [self.seed]
        return self


class LigandFlexOverride(BaseModel):
    model_config = ConfigDict(extra="allow")
    mode: Optional[Literal["flexible", "custom", "rigid"]] = None
    freeze: List[Dict[str, Any]] = Field(default_factory=list)
    engines: Dict[str, Literal["run_with_change", "exclude"]] = Field(default_factory=dict)
    over_limit: Optional[Dict[str, Literal["skip", "fail_visibly"]]] = None


class FlexibilityDraft(BaseModel):
    """Contract 2.6 `FlexibilityOptions` as the draft carries it (only what the user changed is required)."""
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
    gnina_input: Literal["auto", "pdbqt", "sdf"] = "auto"
    ack: Optional[Ack] = None
    ligands: Dict[str, LigandFlexOverride] = Field(default_factory=dict)
    per_ligand: Dict[str, Dict[str, Any]] = Field(default_factory=dict)      # legacy alias of `ligands`

    @field_validator("freeze", mode="before")
    @classmethod
    def _freeze_rules(cls, value: Any) -> Any:
        if not isinstance(value, list):
            return value
        for entry in value:
            if not isinstance(entry, dict):
                raise ValueError("a freeze rule is an object")
            kind = entry.get("kind") or ("smarts" if "smarts" in entry else "pair" if "atoms" in entry or "a" in entry else None)
            if kind not in ("named", "smarts", "pair"):
                raise ValueError(f"a freeze rule is named, smarts or pair, not {entry!r}")
        return value

    def options(self) -> Dict[str, Any]:
        """The run-level flexibility object the worker understands: named rules become settings, SMARTS rules stay
        rules; pair rules belong to one molecule and go to its override (contract 2.6 precedence)."""
        out = self.model_dump(exclude={"ack", "ligands", "per_ligand", "gnina_input", "freeze"})
        out["freeze"] = []
        for entry in self.freeze:
            kind = entry.get("kind") or ("smarts" if "smarts" in entry else "pair")
            if kind == "named":
                setting = {"polar_h": "polar_h_rotors", "symmetric_tops": "symmetric_tops", "esters": "esters"}.get(entry.get("rule"))
                if setting is None:
                    raise ValueError(f"unknown named rule {entry.get('rule')!r}")
                out[setting] = "frozen"
            elif kind == "smarts":
                if entry.get("scope") == "ligand" and entry.get("ligand"):
                    continue                                              # applied in that molecule's override
                out["freeze"].append({"smarts": entry["smarts"]})
            elif not entry.get("ligand"):
                raise ValueError("a pair freeze names the molecule it belongs to")
        return out

    def overrides(self) -> Dict[str, Dict[str, Any]]:
        """Per-molecule overrides in the worker's shape (`mode`, `freeze: [{smarts}|{atoms}]`, rule settings)."""
        out: Dict[str, Dict[str, Any]] = {}
        for name, override in self.per_ligand.items():
            out[name] = dict(override)
        for name, override in self.ligands.items():
            cur = out.setdefault(name, {})
            if override.mode is not None:
                cur["mode"] = override.mode
            cur.setdefault("freeze", [])
            cur["freeze"] = list(cur["freeze"]) + [_worker_rule(r) for r in override.freeze if _worker_rule(r)]
            for key, value in (override.model_extra or {}).items():
                cur[key] = value
            if not cur["freeze"]:
                cur.pop("freeze")
        for entry in self.freeze:                                           # set rules scoped to one molecule
            kind = entry.get("kind") or ("smarts" if "smarts" in entry else "pair")
            target = entry.get("ligand")
            if target and kind in ("smarts", "pair"):
                rule = _worker_rule(entry)
                if rule:
                    out.setdefault(target, {}).setdefault("freeze", []).append(rule)
        return {name: o for name, o in out.items() if o}

    def engine_choices(self) -> Dict[str, Dict[str, str]]:
        """name -> engine -> run_with_change | exclude (the answers to ENGINE_CANNOT_HONOUR per pair, FX-8)."""
        return {name: dict(o.engines) for name, o in self.ligands.items() if o.engines}


def _worker_rule(entry: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    kind = entry.get("kind") or ("smarts" if "smarts" in entry else "pair")
    if kind == "smarts":
        return {"smarts": entry["smarts"]}
    if kind == "pair":
        a, b = (entry["atoms"] if "atoms" in entry else (entry["a"], entry["b"]))
        return {"atoms": [int(a), int(b)]}
    return None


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


# What can be answered to "the molecules a sampled audit did not check turn out to exceed an engine's limit": the two answers the runner carries out
# (skip them for that engine and list them, or send them to the engine and let its own refusal fill their rows). `pause_and_ask` was offered once and
# nothing could carry it out (no run waits for an answer, no route takes one), so it is not an answer any more: a new request that names it is refused,
# and a draft or a Plan an earlier version stored with it reads as not answered (`plan.store.without_retired_answers`).
REMAINDER_ANSWERS = ("skip_and_list", "fail_visibly")
RETIRED_REMAINDER_ANSWERS = ("pause_and_ask",)


class TrustChecks(BaseModel):
    model_config = ConfigDict(extra="forbid")
    redock: bool = False
    controls_first: bool = False
    pilot: Optional[Dict[str, int]] = None


class Draft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Optional[str] = None
    name: str = "Untitled screen"
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    etag: Optional[str] = None                  # read-only: echoed by the client, recomputed by the server
    draft_hash: Optional[str] = None            # read-only
    status: Literal["draft", "started"] = "draft"
    run_id: Optional[str] = None
    is_example: bool = False
    derived_from: Optional[Dict[str, Any]] = None
    target: TargetDraft = Field(default_factory=TargetDraft)
    pocket: PocketDraft = Field(default_factory=PocketDraft)
    molecules: MoleculesDraft = Field(default_factory=MoleculesDraft)
    engines: List[EngineDraft] = Field(default_factory=list)
    consensus: Optional[Dict[str, Any]] = None
    flexibility: FlexibilityDraft = Field(default_factory=FlexibilityDraft)
    decisions: Dict[str, DecisionAnswer] = Field(default_factory=dict)
    acks: List[Ack] = Field(default_factory=list)
    trust_checks: TrustChecks = Field(default_factory=TrustChecks)
    over_limit_remainder: Optional[Literal["skip_and_list", "fail_visibly"]] = None
    plan: Optional[Dict[str, Any]] = None       # read-only: {plan_id, plan_hash, at}
    needs_you: int = 0                          # read-only
    audit: AuditDraft = Field(default_factory=AuditDraft)
    policies: List[str] = Field(default_factory=list)
    created: Optional[str] = None               # legacy twins of created_at / updated_at
    updated: Optional[str] = None
    version: int = 0

    @field_validator("decisions")
    @classmethod
    def _the_remainder_is_not_answered_with_a_retired_option(cls, value: Dict[str, DecisionAnswer]) -> Dict[str, DecisionAnswer]:
        answer = value.get("over_limit_remainder")
        if answer is not None and answer.option in RETIRED_REMAINDER_ANSWERS:
            raise ValueError(f"over_limit_remainder: {answer.option!r} is not an answer any more, a screen cannot pause and ask; "
                             f"choose one of {', '.join(REMAINDER_ANSWERS)}")
        return value

    @model_validator(mode="after")
    def _aliases(self) -> "Draft":
        if self.flexibility.ack is None and self.acks:
            self.flexibility.ack = self.acks[-1]
        if self.flexibility.ack is not None and not self.acks:
            self.acks = [self.flexibility.ack]
        # The remainder policy is kept twice: as the field the radio writes and as the answer to the Decision, which is what the Plan, the
        # gate and the Record read. They never disagree here: a request that writes one of them clears the other first (api/drafts.py),
        # and a draft that already holds two different values (stored before that) reads as the answer says, as the Plan did.
        answer = self.decisions.get("over_limit_remainder")
        if answer is None:
            if self.over_limit_remainder:
                self.decisions["over_limit_remainder"] = DecisionAnswer(option=self.over_limit_remainder)
        elif answer.option in REMAINDER_ANSWERS:
            self.over_limit_remainder = answer.option                     # type: ignore[assignment]
        return self

    def active_engines(self) -> List[EngineDraft]:
        return [e for e in self.engines if e.use]


class DraftSummary(BaseModel):
    id: str
    name: str
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    status: str = "draft"
    run_id: Optional[str] = None
    needs_you: int = 0
    version: int
    etag: str


class DraftPage(BaseModel):
    rows: List[Dict[str, Any]]
    next_cursor: Optional[str] = None
    total: int
    total_is_estimate: bool = False
    applied: Dict[str, str] = Field(default_factory=lambda: {"sort": "-updated_at", "filter": "", "q": ""})


# ---- the Plan (contract 7.2) --------------------------------------------------------------------------------------------
class EffectiveParam(BaseModel):
    value: Any = None
    provenance: Literal["default", "preset", "chosen", "managed", "derived", "policy"]
    label: str
    unit: Optional[str] = None
    level: Optional[str] = None


class Bucket(BaseModel):
    label: str
    max_free_bonds: Optional[int] = None
    ligands: int = 0
    molecules: int = 0                          # legacy twin of `ligands`
    nrun: Optional[int] = None
    heurmax: Optional[int] = None
    warn: Optional[str] = None
    params: Dict[str, Any] = Field(default_factory=dict)
    evidence: Evidence = "estimate"
    # The command line this band's batches run (the engine's `command` with this band's values), only when the bands do not all run the same values.
    command: Optional[List[str]] = None


class PresetDoc(BaseModel):
    id: PresetId
    name: str
    diff: List[Dict[str, Any]] = Field(default_factory=list)


class EngineCounts(BaseModel):
    will_dock: int = 0
    skipped: int = 0
    excluded: int = 0
    changed: int = 0
    needs_decision: int = 0
    pending: int = 0
    failed: int = 0
    blocked: int = 0
    caution: int = 0
    engine_decides: int = 0


class EngineEstimate(BaseModel):
    seconds: Optional[Range] = None
    per_ligand_s: Optional[Range] = None
    evidence: Evidence = "estimate"
    basis: Optional[str] = None


class DeviceDoc(BaseModel):
    id: Optional[str] = None
    index_for_engine: Optional[int] = None
    name: Optional[str] = None


class EnginePlan(BaseModel):
    id: str
    name: str
    use: bool = True
    installed: bool
    status: Literal["ready", "needs_decision", "unhealthy", "not_installed", "blocked"]
    reason: Optional[str] = None
    preset: PresetDoc
    effective_params: Dict[str, EffectiveParam]
    params: Dict[str, Any]                      # the plain values behind `effective_params` (what the command uses)
    workers: int = 1
    batch_size: Optional[int] = None
    batch_rule: str = ""
    timeout_s: Optional[float] = None
    buckets: Optional[List[Bucket]] = None
    command: List[str]
    honours: Dict[str, Honour]
    limits: Optional[LimitsModel] = None
    reads_file: ReadsFile
    reads_file_reason: str = ""
    count_basis: Literal["engine", "estimated", "n/a"]
    device: DeviceDoc = Field(default_factory=DeviceDoc)
    seeds: List[int] = Field(default_factory=list)
    seed: Optional[int] = None
    replicates: int = 1
    protein: str
    molecule: str
    counts: EngineCounts = Field(default_factory=EngineCounts)
    estimate: EngineEstimate = Field(default_factory=EngineEstimate)
    rules: List[Notice] = Field(default_factory=list)
    evidence: Evidence = "estimate"
    seconds_per_molecule: Optional[Range] = None
    quality_bands: Optional[QualityBands] = None


class Step(BaseModel):
    id: str
    engine: Optional[str] = None
    title: str
    seconds: Optional[Range] = None
    evidence: Evidence
    reuse: Optional[str] = None
    detail: Optional[str] = None


class PerEngineEstimate(BaseModel):
    seconds: Optional[Range] = None
    per_ligand_s: Optional[Range] = None
    batches: Optional[int] = None
    evidence: Evidence = "estimate"


class Estimates(BaseModel):
    seconds: Optional[Range] = None
    disk_bytes: int = 0
    disk_mb: float = 0.0
    vram_bytes: Optional[int] = None
    vram_mb: Optional[float] = None
    evidence: Evidence
    per_engine: Dict[str, PerEngineEstimate] = Field(default_factory=dict)


class AuditDoc(BaseModel):
    status: Literal["pending", "running", "complete", "sampled", "failed"]
    job_id: Optional[str] = None
    audited: int = 0
    of: int = 0
    method: Literal["full", "stratified_sample"] = "full"
    seed: Optional[int] = None
    remaining_policy: Optional[str] = None
    seconds: Optional[float] = None
    message: Optional[str] = None
    pending: int = 0
    failed: int = 0


class AuditState(BaseModel):
    """The audit's state as `plan.plan` tracks it while building a Plan (`AuditDoc` is the contract's shape of the
    same facts, with the counts)."""
    state: Literal["none", "unavailable", "running", "complete", "failed"]
    job_id: Optional[str] = None
    message: Optional[str] = None


class Completeness(BaseModel):
    """How much of the molecule set the audit covered (`plan.plan`): the counts `AuditDoc` carries."""
    audited: int = 0
    of: int = 0
    method: str = "full audit"
    seed: Optional[int] = None
    remaining_policy: Optional[str] = None
    pending: int = 0
    failed: int = 0


class StatusCounts(BaseModel):
    """Per-engine tally of the ledger cells (`plan.plan`); `EngineCounts` is the contract's naming of the same tally."""
    ok: int = 0
    caution: int = 0
    needs_you: int = 0
    changed: int = 0
    skipped: int = 0
    blocked: int = 0
    failed: int = 0
    pending: int = 0
    decides: int = 0


class Histogram(BaseModel):
    edges: List[int]
    counts: List[int]


class PerEngineFlex(BaseModel):
    ok: int = 0
    caution: int = 0
    needs_you: int = 0
    changed: int = 0
    engine_decides: int = 0
    skipped: int = 0
    blocked: int = 0
    pending: int = 0
    failed: int = 0
    estimated: bool = False


class GninaInput(BaseModel):
    effective: Literal["pdbqt", "sdf"]
    reason: str


class FlexPlan(BaseModel):
    options: Dict[str, Any]                     # effective, defaults filled (FlexibilityOptions)
    changed_from_defaults: List[str] = Field(default_factory=list)
    headline: List[SentenceToken]
    headline_plain: str
    mode: Literal["flexible", "custom", "rigid"]
    ack: Optional[Ack] = None
    stamp: Optional[Literal["rigid_body"]] = None
    histogram: Histogram
    median: Optional[float] = None
    max: Optional[int] = None
    rigid_bodies: int = 0
    chemistry_rigid: int = 0
    supplied: int = 0
    needs_decision: int = 0
    flagged: int = 0
    quality_bands: Optional[QualityBands] = None
    limits: Dict[str, LimitsModel] = Field(default_factory=dict)
    per_engine: Dict[str, PerEngineFlex] = Field(default_factory=dict)
    not_sampled: str
    audit: AuditDoc
    gnina_input: Optional[GninaInput] = None
    rules_changed: int = 0
    frozen_by_user: int = 0
    per_bond_kcal: float
    conformer: str


class InputRef(BaseModel):
    kind: Literal["receptor", "molecules"]
    id: Optional[str] = None
    name: Optional[str] = None
    sha256: Optional[str] = None
    count: Optional[int] = None


class Readiness(BaseModel):
    status: Literal["ok", "note", "needs_you", "missing", "blocked"]
    text: str


class PlanTarget(BaseModel):
    receptor_id: Optional[str] = None
    name: str
    sha256: str
    prepared: Optional[Dict[str, Any]] = None
    chains: List[str] = Field(default_factory=list)
    hetero_actions: List[Dict[str, str]] = Field(default_factory=list)
    hydrogens: Literal["kept", "added", "auto"] = "auto"
    ph: Optional[float] = None
    flexibility: Literal["rigid"] = "rigid"
    sentence: str = ""


class NaTzAtom(BaseModel):
    """One atom typed NA that the AutoDock4Zn grid draws onto a TZ pseudo-atom, with what it is (ligandry/natz.py)."""
    serial: int
    name: str
    kind: str                                   # sulfonamide | tertiary_amine | aromatic_ring | imine_like | nitrile | other
    label: str                                  # the words for the kind: "sulfonamide nitrogen"
    neighbours: List[str] = Field(default_factory=list)
    recommended: bool = False                   # a kind the offered retype covers
    retype: bool = False                        # the person (or the rule they chose) retypes it from NA to N


class NaTzMolecule(BaseModel):
    ligand: str
    atoms: List[NaTzAtom]


class NaTzRetype(BaseModel):
    """What the plan retypes, resolved from the draft's `molecules.retype` and `molecules.retype_rule`."""
    molecules: int = 0
    atoms: int = 0
    rule: Optional[str] = None
    sha256: Optional[str] = None                # of the whole resolved list (molecule name to atom serials), for the Record
    entries: List[Dict[str, Any]] = Field(default_factory=list)      # the first molecules: {ligand, atoms: [serial, ...]}


class NaTzDoc(BaseModel):
    """The AutoDock4Zn NA-TZ check of a plan: raised only when a TZ grid meets molecules with NA atoms (ligandry/natz.py)."""
    engines: List[str] = Field(default_factory=list)
    zinc_model: Dict[str, Any] = Field(default_factory=dict)         # where the TZ atoms come from and the grid's own NA-TZ and OA-Zn terms
    checked: int = 0                            # molecules whose prepared file was read
    total: int = 0                              # molecules in the plan
    with_na: int = 0                            # of those checked, the molecules that have an atom typed NA
    atoms: int = 0
    molecules: List[NaTzMolecule] = Field(default_factory=list)      # the first molecules with NA atoms
    truncated: bool = False
    maps_have_n: Optional[bool] = None          # the supplied maps have an affinity map for type N (None: not known), so a retype can be docked
    retype: NaTzRetype = Field(default_factory=NaTzRetype)


class PlanMolecules(BaseModel):
    library_id: Optional[str] = None
    name: Optional[str] = None
    sha256: Optional[str] = None
    total: int = 0
    selected: int = 0
    selection: Optional[Dict[str, Any]] = None
    controls: List[str] = Field(default_factory=list)
    supplied_pdbqt: int = 0
    shape: str = "keep_file_3d"
    shape_seed: int = 42
    protonation_note: str = ""
    drawn_neutral: int = 0


class CommandDoc(BaseModel):
    engine: str
    argv: List[str]
    cwd: Optional[str] = None
    env: List[str] = Field(default_factory=list)
    sample_ligand: str = ""


class TrustChecksDoc(BaseModel):
    redock: Dict[str, Any] = Field(default_factory=lambda: {"available": False, "seconds": None, "reason": None})
    controls: int = 0
    controls_first: bool = False
    pilot: Optional[Dict[str, Any]] = None


class Reproducibility(BaseModel):
    versions: Dict[str, str] = Field(default_factory=dict)
    limits: Dict[str, LimitsModel] = Field(default_factory=dict)
    hashes: Dict[str, Optional[str]] = Field(default_factory=dict)
    seeds: Dict[str, List[int]] = Field(default_factory=dict)
    device: Optional[Dict[str, Any]] = None


class Plan(BaseModel):
    plan_id: str
    plan_hash: str
    draft_id: Optional[str] = None
    draft_hash: str
    created_at: str
    created: str                                # legacy twin
    valid: bool
    can_start: bool
    start_label: str
    blockers: List[Notice] = Field(default_factory=list)
    notices: List[Notice]
    decisions: List[Decision]
    sentence: List[SentenceToken]
    sentence_plain: str
    sentence_past: str
    readiness: Dict[str, Readiness] = Field(default_factory=dict)
    target: Optional[PlanTarget] = None
    box: Optional[Dict[str, Any]] = None
    box_check: Optional[Dict[str, Any]] = None
    molecules: Optional[PlanMolecules] = None
    engines: List[EnginePlan]
    flexibility: FlexPlan
    steps: List[Step]
    estimates: Estimates
    reuse: Dict[str, Any] = Field(default_factory=dict)
    reproducibility: Reproducibility = Field(default_factory=Reproducibility)
    policies_applied: List[Dict[str, str]] = Field(default_factory=list)
    commands: List[CommandDoc] = Field(default_factory=list)
    methods: str
    trust_checks: TrustChecksDoc = Field(default_factory=TrustChecksDoc)
    legacy: bool = False
    name: str = ""
    inputs: Dict[str, InputRef] = Field(default_factory=dict)
    seeds: Dict[str, List[int]] = Field(default_factory=dict)
    audit: AuditDoc
    na_tz: Optional[NaTzDoc] = None             # present only when a TZ grid meets molecules with atoms typed NA


# ---- the ledger (contract 7.4) ------------------------------------------------------------------------------------------
class EngineCell(BaseModel):
    status: CellStatus
    text: str
    estimated: bool = False


class FrozenSummary(BaseModel):
    count: int
    top_reasons: List[Dict[str, Any]] = Field(default_factory=list)      # [{code, n}]


class FlexSummary(BaseModel):
    mode: Literal["flexible", "custom", "rigid", "chemistry_rigid", "engine_decides", "supplied"]
    free: Optional[int] = None
    rdkit_strict: Optional[int] = None
    frozen_by_user: int = 0
    engine_confirmed: Optional[int] = None
    basis: Literal["engine", "estimated", "n/a"] = "estimated"
    flags: List[str] = Field(default_factory=list)
    options_hash: Optional[str] = None
    label: str


class PrepCell(BaseModel):
    seconds: Optional[float] = None
    ok: Optional[bool] = None
    error: Optional[str] = None
    code: Optional[str] = None


class LedgerRow(BaseModel):
    name: str
    safe_name: str
    source: str
    atoms: Optional[int] = None
    heavy_atoms: Optional[int] = None
    free: Optional[int] = None
    rdkit_strict: Optional[int] = None
    torsdof: Optional[int] = None
    frozen: Optional[FrozenSummary] = None
    flags: List[str] = Field(default_factory=list)
    decision_ids: List[str] = Field(default_factory=list)
    engines: Dict[str, EngineCell] = Field(default_factory=dict)
    flex: Optional[FlexSummary] = None
    prep: PrepCell = Field(default_factory=PrepCell)
    audited: bool = False
    audit_url: str = ""
    state: Literal["audited", "pending", "failed", "supplied", "left_out"] = "pending"
    options_hash: Optional[str] = None
    count_basis: Dict[str, str] = Field(default_factory=dict)


class Page(BaseModel):
    rows: List[Any]
    next_cursor: Optional[str] = None
    total: int
    total_is_estimate: bool = False
    applied: Dict[str, str] = Field(default_factory=lambda: {"sort": "", "filter": "", "q": ""})


class LedgerPage(Page):
    rows: List[LedgerRow]


# ---- the door ------------------------------------------------------------------------------------------------------------
class DiffChange(BaseModel):
    path: str
    label: str
    before: Any = None
    after: Any = None
    text: str


class PlanDiff(BaseModel):
    """API_CONTRACT 8.1 `PlanDiff`: what changed since the Plan was computed ('Changed since you looked: box centre')."""
    changes: List[DiffChange] = Field(default_factory=list)
    comparable: bool = True


class Verdict(BaseModel):
    """What `gate.check_startable` answers (API_CONTRACT 8.1; the shape `ligandry.api.runs` reads): `ok`, the 409 code,
    the sentences, and on success the configuration to launch, the Plan it came from and the audits of its molecules."""
    ok: bool
    code: Optional[Literal["DECISIONS_OPEN", "PLAN_STALE", "PLAN_INVALID", "AUDIT_PENDING", "RIGID_ACK_REQUIRED",
                           "ENGINE_UNHEALTHY"]] = None
    title: str = ""
    cause: Optional[str] = None
    message: str = ""
    open_decisions: List[str] = Field(default_factory=list)
    changed: List[str] = Field(default_factory=list)
    blockers: List[str] = Field(default_factory=list)
    diff: Optional[PlanDiff] = None
    decisions: List[Dict[str, Any]] = Field(default_factory=list)      # the open Decisions, as documents
    run_config: Optional[Dict[str, Any]] = None                        # what `POST /api/runs` launches (paths included: private)
    plan: Optional[Dict[str, Any]] = None
    audits: Dict[str, Dict[str, Any]] = Field(default_factory=dict)    # original name -> FlexAudit
    legacy: bool = False


Startability = Verdict                       # the first name of the same answer


# ---- requests and small responses -----------------------------------------------------------------------------------------
class PlanRequest(BaseModel):
    draft_id: Optional[str] = None
    draft_hash: Optional[str] = None
    draft: Optional[Draft] = None
    wait: bool = False                           # block until the audit finishes (tests, CLI); the UI streams instead
    preview: bool = False                        # compute only (a Compare of two settings): nothing is stored, no job starts, no draft is linked; the answer cannot be started


class WhatIfRequest(BaseModel):
    changes: Dict[str, Any] = Field(default_factory=dict)      # Partial<FlexibilityOptions>
    freeze: List[Dict[str, Any]] = Field(default_factory=list)
    unfreeze: List[Dict[str, int]] = Field(default_factory=list)
    flexibility: Dict[str, Any] = Field(default_factory=dict)  # legacy alias of `changes`


class WhatIfOut(BaseModel):
    ligand: str
    before: Dict[str, Any]
    after: Dict[str, Any]
    delta_free: int
    bonds_affected: List[Dict[str, Any]] = Field(default_factory=list)
    fits: Dict[str, Dict[str, Any]] = Field(default_factory=dict)
    penalty_kcal_after: float = 0.0
    penalty_delta_kcal: float = 0.0
    flags_after: List[str] = Field(default_factory=list)
    suggestions: List[Dict[str, Any]] = Field(default_factory=list)
    not_enough: Optional[Dict[str, Any]] = None
    seconds: float = 0.0
    limits: Dict[str, Dict[str, Any]] = Field(default_factory=dict)
    error: Optional[str] = None


class RulePreviewRequest(BaseModel):
    plan_id: Optional[str] = None
    draft_id: Optional[str] = None
    draft: Optional[Draft] = None
    rule: Dict[str, Any]                         # FreezeRule or {kind: 'option', option, value}
    sample: int = Field(200, ge=1, le=2000)


class RulePreviewOut(BaseModel):
    matches: Dict[str, int]                      # {bonds, molecules}
    noop_molecules: int = 0
    free_delta: Dict[str, int]                   # {total, by_molecule_min, by_molecule_max}
    over_limit_change: Dict[str, Dict[str, int]] = Field(default_factory=dict)
    sample: List[Dict[str, Any]] = Field(default_factory=list)
    valid_smarts: bool = True
    error: Optional[str] = None
    seconds: float = 0.0
    molecules: int = 0
    sampled: bool = False
    seed: Optional[int] = None
    failures: int = 0
    text: str = ""


class AuditOut(BaseModel):
    """The full FlexAudit (contract 2.7) plus the ledger row; `flags` are objects, `flag_codes` the bare ids."""
    model_config = ConfigDict(extra="allow")
    schema_: int = Field(1, alias="schema")
    ligand: str
    safe_name: str
    row: LedgerRow
    reasons: Dict[str, Dict[str, str]] = Field(default_factory=dict)


class JobRef(BaseModel):
    job_id: str
    kind: str
    status: str
    events_url: str
    result_url: Optional[str] = None


class PolicyDoc(BaseModel):
    id: str
    name: str
    class_: str = Field(alias="class")
    answer: str
    created_at: Optional[str] = None
    used_by: List[Dict[str, str]] = Field(default_factory=list)
    description: str = ""
    model_config = ConfigDict(populate_by_name=True)


class PoliciesOut(BaseModel):
    policies: List[PolicyDoc]


class OkOut(BaseModel):
    ok: bool = True


class ReceiptDoc(BaseModel):
    id: str
    claim: str
    subject: Dict[str, Optional[str]]
    planned: Any = None
    observed: Any = None
    verdict: Literal["confirmed", "differs", "not_verifiable", "not_applicable", "pending"]
    reason: Optional[str] = None
    source: Dict[str, Any] = Field(default_factory=lambda: {"file": None, "line": None, "field": None})
    flag: Optional[str] = None


class ReceiptsPage(Page):
    rows: List[ReceiptDoc]
    summary: Dict[str, int]


class RecordIntegrity(BaseModel):
    """The Record's own check (API_CONTRACT 7.11): `stored` is the hash it was sealed with when its screen finished, `recomputed` the hash of the
    Record as the stored results and the screen's meta make it now. They differ when something a hash covers changed after the seal. All
    three are null while the screen is not over."""
    stored: Optional[str] = None
    recomputed: Optional[str] = None
    matches: Optional[bool] = None


class RecordVerifyOut(BaseModel):
    receptor: Dict[str, Any]
    library: Dict[str, Any]
    record: RecordIntegrity = Field(default_factory=RecordIntegrity)


class RecordNotesIn(BaseModel):
    notes: Optional[Dict[str, Any]] = None
    model_config = ConfigDict(extra="allow")


class RecordOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    run_id: str
    plan_id: Optional[str] = None
    plan_hash: Optional[str] = None
    record_hash: Optional[str] = None
    integrity: Optional[RecordIntegrity] = None
    sealed_at: str
    finished_at: Optional[str] = None
    sentence: List[SentenceToken] = Field(default_factory=list)
    sentence_plain: str = ""
    plan: Dict[str, Any]
    decisions: List[Dict[str, Any]] = Field(default_factory=list)
    acks: List[Dict[str, Any]] = Field(default_factory=list)
    notes: Dict[str, Any] = Field(default_factory=lambda: {"text": "", "tags": [], "updated_at": None})
    hashes: Dict[str, Optional[str]] = Field(default_factory=dict)
