"""Compute the immutable Plan of a draft: the one authority on what is valid and what will happen (UX_SPEC 4.6, 11.4, L11).

`compute_plan` validates the draft, resolves its inputs, reads or starts the flexibility audit, checks every molecule
against every engine's probed limits, raises Decisions (never answering one itself) and writes the Sentence, the steps,
the estimates and the per-engine effective parameters. Everything a page shows about a screen before Start is in the
returned Plan and ledger; the browser computes nothing (FX-13).

`plan_hash` covers the plan's **inputs** (the draft, the receptor and molecule-set hashes, the tool versions, the
engines' limits and installed states), so the audit can fill in under a stable `plan_id` (API_CONTRACT 7.2: "the Plan
is immutable in its inputs; the audit fills in") and a changed input is a different plan.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import random
import re
import statistics
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from .. import settings as _settings
from ..engines import REGISTRY, BatchEngine, BatchSpec, Box, Engine, JobSpec, Ligand
from ..engines import params as _engine_params
from ..engines import rules as _rules
from ..engines.base import known_version
from ..library import protonation_receipt
from ..libstore import DUPLICATES_RULE
from ..messages import load as _catalogue
from ..paths import get_data, get_home
from ..prep.grid import DEFAULT_LIGAND_TYPES, GridSpec, grid_key, pdbqt_atom_types, supplied_grid_hash
from ..prep.ligands import tool_versions, worker_python, worker_script
from ..prep.meeko_worker import (AD4_TORSIONAL_KCAL_PER_BOND, DEFAULT_FLEXIBILITY, effective_flexibility, is_default_flexibility,
                                 safe_name)
from ..prep.stage import engine_file_formats
from ..prep.tools import PrepError
from . import copy, decisions as D
from .audit import (FULL_AUDIT_MAX, SAMPLE_METHOD, AuditJob, cached_audits, expected_for, job_for_key, ligand_dir, options_key,
                    set_hash, start_audit, stratified_sample)
from .limits import MAX_SPACING, QUALITY_BANDS, Limits, engine_limits
from .metals import na_tz_check, zinc_exposure, zinc_in_supplied_maps
from .models import (Ack, AuditDoc, Bucket, CommandDoc, Decision, DeviceDoc, Draft, EffectiveParam, EngineCell, EngineCounts,
                     EngineEstimate, EnginePlan, Estimates, Fix, FlexPlan, FlexSummary, FrozenSummary, GninaInput, Histogram,
                     InputRef, LedgerRow, LimitsModel, Notice, PerEngineEstimate, PerEngineFlex, Plan, PlanMolecules, PlanTarget,
                     PrepCell, PresetDoc, QualityBands, Range, Readiness, Reproducibility, SentenceToken, Step, Subject,
                     TrustChecksDoc, RIGID_ACK_TEXT_VERSION)
from .policies import PolicyStore, apply_policies
from .presets import (PRESET_NAMES, bucket_overlay, bucket_settings, effective_params, last_band_values, msa_of_answer, preset_id, preset_values, rate,
                      seconds_per_molecule)
from .sentence import fmt_duration, fmt_molecules, headline, join_names, methods, plain, sentence
from .store import content_hash

BIG_BOX_EDGE = 60.0                     # above this edge AutoGrid takes minutes and scores change meaning (UX_SPEC 4.2, [N])
MAPS_SECONDS_PER_A3 = 9.0 / 27000       # 30 A box: 9 s on the thesis protein [N]
MAPS_MB_PER_A3_PER_TYPE = 4.0 / 27000   # 36 MB for 9 maps of a 30 A box [N]
OUTPUT_MB_PER_RESULT = 0.06
PREP_SECONDS_DEFAULT = (0.5, 3.0)       # small molecules and short peptides; long peptides are measured from the audit
HONOUR_KEYS = ("free_bonds", "opened_macrocycle", "frozen_bonds", "rigid_body")
HONOURS: Dict[str, Dict[str, Dict[str, str]]] = {   # engine -> reads_file -> request -> honoured | changed | n/a (UX_SPEC 5.8)
    "autodock-gpu": {"pdbqt": {"free_bonds": "honoured", "opened_macrocycle": "honoured", "frozen_bonds": "honoured", "rigid_body": "honoured"}},
    "gnina": {"pdbqt": {"free_bonds": "honoured", "opened_macrocycle": "changed", "frozen_bonds": "honoured", "rigid_body": "honoured"},
              "sdf": {"free_bonds": "changed", "opened_macrocycle": "changed", "frozen_bonds": "changed", "rigid_body": "changed"}},
    "vina-gpu": {"pdbqt": {"free_bonds": "honoured", "opened_macrocycle": "changed", "frozen_bonds": "honoured", "rigid_body": "honoured"}},
}
INTERNAL = {k: "n/a" for k in HONOUR_KEYS}
UNVERIFIED_ENGINES = {"vina-gpu", "boltz2", "dynamicbind", "cellgemma"}
PROTONATION_NOTE = ("Docking uses each molecule in the charge state supplied in the selected set. "
                    "The Protonation tool can calculate alternative states before docking.")
# the words of the per-engine status cells (UX_SPEC 5.5): internal kind -> (CellStatus, final copy)
CELLS: Dict[str, Tuple[str, str]] = {
    "ok": ("ok", "ok"), "caution": ("ok_caution", "ok (caution)"), "needs_you": ("needs_you", "needs you"),
    "ring_fixed": ("changed", "ring fixed in {engine}"), "decides": ("engine_decides", "the engine decides"),
    "skipped": ("skipped", "skipped (your choice)"), "left_out": ("excluded", "left out (your choice)"),
    "blocked": ("blocked", "blocked"), "failed": ("failed", "failed"), "pending": ("pending", "pending"),
    "later": ("pending", "checked when prepared"), "rigid": ("rigid_body", "rigid body (your choice)"),
    "supplied": ("supplied", "ok (prepared elsewhere)"), "will_fail": ("failed", "will fail: {n} {what} > {limit}"),
}
DOCKED_KINDS = {"ok", "caution", "ring_fixed", "decides", "rigid", "supplied", "will_fail"}


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


@dataclass
class ReceptorInfo:
    path: Path
    name: str
    sha256: str
    id: Optional[str] = None
    chains: List[str] = field(default_factory=list)
    hetero_groups: List[dict] = field(default_factory=list)      # [{"id": "FAD", "count": 2, "role": "cofactor"}]
    nonstandard: List[dict] = field(default_factory=list)        # [{"id": "MSE", "count": 4, "standard": "methionine"}]
    waters: int = 0
    additives: List[str] = field(default_factory=list)
    decisions: List[dict] = field(default_factory=list)          # the target's own Decisions (B4), answered or not
    prepared_path: Optional[Path] = None
    prepared_sha: Optional[str] = None
    hydrogens: str = "auto"                                      # kept | added | auto
    ph: Optional[float] = None
    hetero_choices: Dict[str, str] = field(default_factory=dict)  # resname -> keep | remove, from the target's choices
    as_supplied: bool = False
    water_choice: str = "remove"
    ions: List[dict] = field(default_factory=list)               # the analysis' ion documents: residue name, chain, centroid of each instance
    histidines: Dict[str, str] = field(default_factory=dict)
    hydrogens_will_add: Optional[bool] = None
    has_reference: bool = False
    redock: Optional[Dict[str, Any]] = None
    selected_waters: List[str] = field(default_factory=list)     # the waters kept when `water_choice` is `selected`: the Methods paragraph names them
    metal_warnings: List[dict] = field(default_factory=list)     # what the preparation said about histidines that bind a metal (`prepared.metal_warnings`)
    tool_versions: Dict[str, str] = field(default_factory=dict)  # the versions of PDB2PQR and PROPKA the preparation card names (`prepared.tool_versions`), the ones it knows


def file_sha(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def audit_seconds(job: Any) -> Optional[float]:
    """How long an audit job took: the job's own duration, measured with a monotonic clock, or (for a job that has none) the wall-clock
    difference of its start and finish. Never negative, because the wall clock can step back during a job."""
    if not job:
        return None
    seconds = getattr(job, "seconds", None)
    if seconds is None:
        if not getattr(job, "finished", None) or getattr(job, "started", None) is None:
            return None
        seconds = job.finished - job.started
    return round(max(0.0, seconds), 2)


def default_receptor_resolver(target) -> Optional[ReceptorInfo]:
    """A target saved by the receptors API (B4's `ligandry.targets` store) or, for the legacy body, a file path."""
    if target.receptor_id:
        try:
            from .. import targets
            doc = targets.load(target.receptor_id)
        except Exception:                                          # noqa: BLE001  unknown id, or the package is absent
            return None
        d = targets.root() / doc["id"]
        as_supplied = doc["format"] == "pdbqt"
        try:
            path = targets.supplied_pdbqt(doc) if as_supplied else targets.cleaned_pdb(doc)[0]
        except Exception:                                          # noqa: BLE001  cleaning needs the worker: fall back to the file
            path = targets.original_path(doc)
        analysis = doc.get("analysis") or {}
        choices = doc.get("choices") or {}
        prepared = doc.get("prepared") or {}
        prepared_path = d / "prepared" / prepared["file"] if prepared.get("state") == "done" and prepared.get("file") else None
        kept_chains = set(choices.get("chains") or [])
        hetero_by_name: Dict[str, dict] = {}
        for g in list(analysis.get("hetero_groups", [])) + list(analysis.get("ions", [])):
            if g.get("additive"):
                continue
            if g.get("chain") and kept_chains and g["chain"] not in kept_chains:
                continue
            rn = g["resname"]
            role = (g.get("role") or {}).get("label") if isinstance(g.get("role"), dict) else g.get("role")
            if rn not in hetero_by_name:
                hetero_by_name[rn] = {"id": rn, "count": g.get("count", 1), "role": role}
            else:
                hetero_by_name[rn]["count"] += g.get("count", 1)
        hetero = list(hetero_by_name.values())
        additives = list(dict.fromkeys(
            g["resname"] for g in analysis.get("hetero_groups", [])
            if g.get("additive") and not (g.get("chain") and kept_chains and g["chain"] not in kept_chains)
        ))
        ions = [dict(i) for i in analysis.get("ions", [])
                if isinstance(i, dict) and not (i.get("chain") and kept_chains and i["chain"] not in kept_chains)]
        kept_his_ids = {hs["id"] for hs in analysis.get("histidines", [])
                        if not (hs.get("chain") and kept_chains and hs["chain"] not in kept_chains)}
        histidines = {k: v for k, v in (choices.get("histidines") or {}).items() if v and k in kept_his_ids}
        hydrogens = "auto"
        if as_supplied:
            hydrogens = "kept"
            prepared_path = path
        elif prepared.get("state") == "done":
            hydrogens = "added" if prepared.get("hydrogens_added") else "kept"
        hydrogens_will_add = False if as_supplied else (not (analysis.get("hydrogens") or {}).get("present", False))
        has_reference = bool(
            doc.get("references")
            or any(
                not g.get("additive")
                for g in analysis.get("hetero_groups", [])
                if not (g.get("chain") and kept_chains and g["chain"] not in kept_chains)
            )
        )
        return ReceptorInfo(Path(path), doc.get("name") or Path(doc["filename"]).name, doc["sha256"], doc["id"],
                            list(choices.get("chains") or []), hetero,
                            [{"id": r["resname"], "count": r.get("count", 1), "standard": r.get("standard")} for r in analysis.get("nonstandard_residues", [])],
                            int((analysis.get("waters") or {}).get("count", 0)) if isinstance(analysis.get("waters"), dict) else 0,
                            additives,
                            [] if as_supplied else list(doc.get("decisions") or []),
                            prepared_path, file_sha(path) if as_supplied else prepared.get("sha256"), hydrogens,
                            choices.get("ph"),
                            {g["id"]: "keep" for g in hetero} if as_supplied else
                            {k: v for k, v in (choices.get("hetero") or {}).items() if v},
                            as_supplied=as_supplied, water_choice="keep" if as_supplied else choices.get("waters", "remove"),
                            ions=ions, histidines=histidines, hydrogens_will_add=hydrogens_will_add,
                            has_reference=has_reference, redock=doc.get("redock"),
                            selected_waters=[] if as_supplied or choices.get("waters") != "selected" else list(choices.get("selected_waters") or []),
                            metal_warnings=[] if as_supplied or prepared.get("state") != "done"            # a preparation that is stale is not the protein the plan uses
                            else [dict(w) for w in prepared.get("metal_warnings") or [] if isinstance(w, dict)],
                            tool_versions={} if as_supplied or prepared.get("state") != "done"
                            else {k: str(v) for k, v in (prepared.get("tool_versions") or {}).items() if k in PROTEIN_TOOLS and v})
    if target.path and Path(target.path).is_file():
        return ReceptorInfo(Path(target.path), Path(target.path).name, file_sha(Path(target.path)))
    return None


class LibraryNotFound(Exception):
    pass


def default_library_loader(library_id: str) -> Tuple[List[Ligand], str, str]:
    from ..api.libraries import _dir, load_ligands
    try:
        doc_path = _dir(library_id) / "library.json"
    except Exception as exc:                                       # noqa: BLE001  the libraries API raises its own 404
        raise LibraryNotFound(library_id) from exc
    return load_ligands(library_id), file_sha(doc_path), json.loads(doc_path.read_text()).get("name", library_id)


@dataclass
class PlanContext:
    prefix: Path
    data_dir: Path
    resolve_receptor: Callable[[Any], Optional[ReceptorInfo]] = default_receptor_resolver
    load_library: Callable[[str], Tuple[List[Ligand], str, str]] = default_library_loader
    engines: Dict[str, Engine] = field(default_factory=lambda: REGISTRY)
    start_jobs: bool = True
    workers: Optional[int] = None
    wait: bool = False                    # block until the audit job finishes (tests, CLI)
    legacy: bool = False
    on_audit_finished: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None   # plan_id -> the refreshed plan document


def default_context() -> PlanContext:
    from .store import data_dir
    return PlanContext(prefix=get_home(), data_dir=data_dir())


def draft_hash(draft: Draft) -> str:
    return content_hash(draft.model_dump(exclude={"created", "updated", "version", "etag", "draft_hash", "plan", "needs_you",
                                                  "created_at", "updated_at"}))


def _notice(code: str, severity: str, title: str, **kw) -> Notice:
    subject = kw.get("subject")
    ident = f"{code}:{subject.id}" if subject is not None and subject.id else code      # API_CONTRACT 2.3: id (instance) and code
    kw.setdefault("group", code)
    return Notice(id=kw.pop("id", ident), code=code, severity=severity, title=title, **kw)       # type: ignore[arg-type]


def _group(notices: List[Notice], code: str, severity: str, names: List[str], title: str, **kw) -> None:
    if names:
        notices.append(_notice(code, severity, title, count=len(names), ligands=names[:50], **kw))


@dataclass
class _Row:
    """The planner's working row; `ledger_row` turns it into the contract's `LedgerRow`."""
    name: str
    source: str
    state: str = "pending"                      # audited | pending | failed | supplied | left_out
    atoms: Optional[int] = None
    heavy_atoms: Optional[int] = None
    free: Optional[int] = None
    rdkit_strict: Optional[int] = None
    torsdof: Optional[int] = None
    frozen: Optional[int] = None
    frozen_by_reason: Dict[str, int] = field(default_factory=dict)
    frozen_by_user: int = 0
    candidates: Optional[int] = None
    flags: List[str] = field(default_factory=list)
    decision_ids: List[str] = field(default_factory=list)
    cells: Dict[str, Tuple[str, str]] = field(default_factory=dict)      # engine -> (kind, text)
    count_basis: Dict[str, str] = field(default_factory=dict)
    prep_seconds: Optional[float] = None
    error: Optional[str] = None
    error_code: Optional[str] = None
    options_hash: Optional[str] = None
    supplied: bool = False
    rigid_choice: bool = False
    audited: bool = False


def _cell(kind: str, **fmt: Any) -> Tuple[str, str]:
    status, text = CELLS[kind]
    return kind, text.format(**fmt) if fmt else text


def _source_kind(lig: Ligand, audit: Optional[dict] = None) -> str:
    if audit and (audit.get("source") or {}).get("kind"):
        return audit["source"]["kind"]
    if "pdbqt" in lig.files:
        return "supplied_pdbqt"
    if lig.sequence:
        return "sequence"
    if lig.smiles and not lig.files:
        return "smiles"
    return "structure" if lig.files else "smiles"


def _flex_summary(row: _Row, per_bond: float) -> Optional[FlexSummary]:
    if row.free is None:
        return None
    if row.supplied:
        mode, label = "supplied", "Prepared elsewhere"
    elif row.rigid_choice:
        mode, label = "rigid", "Rigid body (your choice)"
    elif row.free == 0 and not row.candidates:
        mode, label = "chemistry_rigid", "No bond can rotate"
    elif row.frozen_by_user:
        mode, label = "custom", f"{row.frozen_by_user} frozen by you"
    elif row.cells and all(kind == "decides" for kind, _ in row.cells.values()):
        mode, label = "engine_decides", "The engine decides"
    else:
        mode, label = "flexible", f"{row.free} free bond{'s' if row.free != 1 else ''}"
    basis = "engine" if any(b == "engine" for b in row.count_basis.values()) else ("estimated" if row.count_basis else "n/a")
    return FlexSummary(mode=mode, free=row.free, rdkit_strict=row.rdkit_strict, frozen_by_user=row.frozen_by_user,
                       engine_confirmed=None, basis=basis, flags=sorted(set(row.flags)), options_hash=row.options_hash, label=label)


def ledger_row(row: _Row, plan_id: str, per_bond: float = AD4_TORSIONAL_KCAL_PER_BOND) -> LedgerRow:
    top = sorted(row.frozen_by_reason.items(), key=lambda kv: -kv[1])[:3]
    return LedgerRow(
        name=row.name, safe_name=safe_name(row.name), source=row.source, atoms=row.atoms, heavy_atoms=row.heavy_atoms,
        free=row.free, rdkit_strict=row.rdkit_strict, torsdof=row.torsdof,
        frozen=FrozenSummary(count=row.frozen, top_reasons=[{"code": k, "n": v} for k, v in top]) if row.frozen is not None else None,
        flags=sorted(set(row.flags)), decision_ids=sorted(set(row.decision_ids)),
        engines={eid: EngineCell(status=CELLS[kind][0], text=text, estimated=row.count_basis.get(eid) == "estimated")
                 for eid, (kind, text) in row.cells.items()},
        flex=_flex_summary(row, per_bond),
        prep=PrepCell(seconds=row.prep_seconds, ok=None if row.state in ("pending", "left_out") else row.state != "failed",
                      error=row.error, code=row.error_code),
        audited=row.audited, audit_url=f"/api/plan/{plan_id}/ligands/{row.name}/audit", state=row.state,
        options_hash=row.options_hash, count_basis=dict(row.count_basis))


def _drawn_neutral_names(draft: Draft, active: Sequence[Ligand], ctx: PlanContext) -> List[str]:
    lib_id = draft.molecules.library_id
    if not lib_id or not active:
        return []
    active_names = {l.name for l in active}
    try:
        from ..api.libraries import _dir, _store
        directory = _dir(lib_id)
        store = _store(directory)
        found: List[str] = []
        for name, raw_flags in store.iter_columns(("name", "flags")):
            if name not in active_names:
                continue
            flags = json.loads(raw_flags) if isinstance(raw_flags, str) else list(raw_flags or [])
            if "IONISABLE_DRAWN_NEUTRAL" in flags:
                found.append(name)
        return found
    except Exception:                                          # noqa: BLE001  inline ligands or mocked load_library
        sqlite_path = ctx.data_dir / "libraries" / lib_id / "set.sqlite"
        if not sqlite_path.is_file():
            return []
        try:
            from ..libstore import LibStore
            local_store = LibStore(sqlite_path)
            try:
                found = []
                for name, raw_flags in local_store.iter_columns(("name", "flags")):
                    if name not in active_names:
                        continue
                    flags = json.loads(raw_flags) if isinstance(raw_flags, str) else list(raw_flags or [])
                    if "IONISABLE_DRAWN_NEUTRAL" in flags:
                        found.append(name)
                return found
            finally:
                local_store.close()
        except Exception:                                      # noqa: BLE001
            return []


REPEATS_LISTED = 8                      # entries the sentence of `X-LIG-DUPLICATES` names; the first 50 names travel in `ligands`


def _library_repeats(draft: Draft, ctx: PlanContext) -> Tuple[int, List[Dict[str, Any]], int]:
    """How many entries the molecule set left out as repeats of an earlier entry, the first 50 of them, and the rule that marked
    them (`libstore.DUPLICATES_RULE`; a set made before files were compared by content says 1)."""
    lib_id = draft.molecules.library_id
    if not lib_id:
        return 0, [], DUPLICATES_RULE

    def read(store: Any) -> Tuple[int, List[Dict[str, Any]], int]:
        return (store.count("duplicate_of IS NOT NULL"), store.rows("duplicate_of IS NOT NULL", limit=50),
                int(store.get_meta("duplicates_rule", 1)))

    try:
        from ..api.libraries import _dir, _store
        return read(_store(_dir(lib_id)))
    except Exception:                                          # noqa: BLE001  a mocked load_library: look in the plan's own data folder
        sqlite_path = ctx.data_dir / "libraries" / lib_id / "set.sqlite"
        if not sqlite_path.is_file():
            return 0, [], DUPLICATES_RULE
        try:
            from ..libstore import LibStore
            local_store = LibStore(sqlite_path)
            try:
                return read(local_store)
            finally:
                local_store.close()
        except Exception:                                      # noqa: BLE001
            return 0, [], DUPLICATES_RULE


CHECK_STATES = {"pending": "has not run", "failed": "did not finish", "cancelled": "was stopped", "interrupted": "was interrupted",
                "running": "is still running"}


def _library_checks(draft: Draft, ctx: PlanContext) -> Tuple[Optional[str], List[str]]:
    """(the state of the molecule set's check, the names of the entries that are salts nobody chose a treatment for), read from the set itself.

    The state is `done` for a set that was checked and the words of `libraries._validation_state` for one that was not; None when the set cannot be
    read here (a mocked loader, no set): nothing is claimed either way. The salts are the entries with several pieces (`fragments` > 1) that are selected
    and have no `salt_choice`."""
    lib_id = draft.molecules.library_id
    if not lib_id:
        return None, []

    def read(store: Any, state: str) -> Tuple[Optional[str], List[str]]:
        return state, store.names("selected=1 AND fragments > 1 AND salt_choice IS NULL")

    try:
        from ..api.libraries import _dir, _store, _validation_state
        store = _store(_dir(lib_id))
        return read(store, _validation_state(store)[1])
    except Exception:                                          # noqa: BLE001  a mocked load_library, or a set that cannot be opened: nothing is claimed
        return None, []


CONTROL_ROLES = ("control_binder", "control_nonbinder")


def library_control_roles(library_id: str, names: Sequence[str]) -> Dict[str, str]:
    """name -> `control_binder` or `control_nonbinder` for those of `names` the molecule set flags that way now (a name with no flag is not in it). The Plan
    keeps what it saw when it was made and Start compares it with this (`gate.stale_inputs`): a control flagged the other way, or un-flagged, in between
    is a change the person has not reviewed (N023). Raises when the set cannot be read."""
    wanted = set(names)
    if not wanted:
        return {}
    from ..api.libraries import _dir, _store
    rows = list(_store(_dir(library_id)).iter_columns(("name", "role"), where="role IS NOT NULL"))
    return {name: role for name, role in rows if name in wanted and role in CONTROL_ROLES}


def _controls_without_role_notice(library_id: str, names: List[str]) -> Notice:
    """`X-CONTROL-NO-ROLE`: a control with no flag counts as a binder in the hit gate and the ROC AUC (`results.control_kind`: the list of controls held
    binders alone before flags existed; the sealed Record names the ones counted that way). Said before Start, so it is never a surprise afterwards."""
    cat = _catalogue()
    return _notice("X-CONTROL-NO-ROLE", "heads_up", cat.text("plan.X-CONTROL-NO-ROLE.title", count=len(names), n=len(names)),     # a plural entry is picked by `n`
                   cause=cat.text("plan.X-CONTROL-NO-ROLE.cause"), effect=cat.text("plan.X-CONTROL-NO-ROLE.effect"), count=len(names), ligands=names[:50],
                   subject=Subject(kind="library", id=library_id), id=f"X-CONTROL-NO-ROLE:{library_id}",
                   fixes=[Fix(id="molecules", label="Flag them on the Molecules step", kind="navigate", to="molecules")])


def _unchecked_notice(library_id: str, state: str) -> Notice:
    """`X-LIB-NOT-CHECKED`: the check of the set (syntax, properties, flags) did not finish, so nothing the plan reads from it was ever known to be valid."""
    cat = _catalogue()
    return _notice("X-LIB-NOT-CHECKED", "heads_up", cat.text("plan.X-LIB-NOT-CHECKED.title"),
                   cause=cat.text("plan.X-LIB-NOT-CHECKED.cause", state=CHECK_STATES.get(state, "did not finish")),
                   effect=cat.text("plan.X-LIB-NOT-CHECKED.effect"), subject=Subject(kind="library", id=library_id),
                   fixes=[Fix(id="molecules", label="Open the Molecules step", kind="navigate", to="molecules")])


def _repeats_notice(library_id: str, count: int, first: List[Dict[str, Any]], rule: int = DUPLICATES_RULE) -> Notice:
    """`X-LIG-DUPLICATES`: the entries of the set that the plan never sees because they repeat another, named, and why.

    The intake keeps the first of each group of repeats and takes the others out of the selection, which is right for what
    Ligandry prepares itself and was silent: a Review that says 6 molecules when the person uploaded 10 files has to say where
    the other 4 went. A set whose marks were made by the first rule matched its prepared files by structure, so it says that and
    never claims that the files were compared by content."""
    cat = _catalogue()
    entries = []
    for row in first[:REPEATS_LISTED]:
        if row.get("format") == "pdbqt":
            kind = "entry_file" if rule >= DUPLICATES_RULE else "entry_file_older"
        else:
            kind = "entry_sequence" if row.get("sequence") else "entry_structure"
        file = row.get("source_file")
        where = f" ({file})" if file and Path(file).stem != row["name"] else ""                    # the file, when the name does not say it
        entries.append(cat.text(f"plan.X-LIG-DUPLICATES.{kind}", name=row["name"], where=where, kept=row.get("duplicate_of")))
    if count > len(entries):
        entries.append(cat.text("plan.X-LIG-DUPLICATES.more", more=f"{count - len(entries):,}"))
    older = rule < DUPLICATES_RULE and any(row.get("format") == "pdbqt" for row in first)
    return _notice("X-LIG-DUPLICATES", "heads_up", cat.text("plan.X-LIG-DUPLICATES.title", n=count, count=f"{count:,}"),
                   cause=cat.text("plan.X-LIG-DUPLICATES.cause", entries="; ".join(entries)),
                   effect=cat.text("plan.X-LIG-DUPLICATES.effect_older" if older else "plan.X-LIG-DUPLICATES.effect"),
                   count=count, ligands=[row["name"] for row in first],
                   persistent=True, subject=Subject(kind="library", id=library_id),
                   fixes=[Fix(id="molecules", label=cat.text("plan.X-LIG-DUPLICATES.fix"), kind="navigate", to="molecules")])


def resolve_molecules(draft: Draft, ctx: PlanContext) -> Tuple[List[Ligand], InputRef, List[Notice], int]:
    """(selected ligands, the set reference, notices, total in the set)."""
    notices: List[Notice] = []
    m = draft.molecules
    ligands: List[Ligand] = []
    ref = InputRef(kind="molecules")
    if m.library_id:
        try:
            ligands, sha, name = ctx.load_library(m.library_id)
            ref = InputRef(kind="molecules", id=m.library_id, name=name, sha256=sha)
        except LibraryNotFound:
            notices.append(_notice("E_NOT_FOUND", "blocker", "The molecule set no longer exists.",
                                   cause=f"No molecule set has the id '{m.library_id}'.", subject=Subject(kind="library", id=m.library_id),
                                   fixes=[Fix(id="molecules", label="Choose molecules", kind="navigate", to="molecules")]))
        except Exception as exc:                                  # noqa: BLE001  an unreadable set
            notices.append(_notice("E_NO_MOLECULES", "blocker", "The molecule set could not be read.", cause=str(exc),
                                   fixes=[Fix(id="molecules", label="Choose molecules", kind="navigate", to="molecules")]))
    elif m.ligands:
        ligands = [Ligand(l.name, l.smiles, Path(l.path) if l.path else None, sequence=l.sequence) for l in m.ligands]
        ref = InputRef(kind="molecules", id=None, name="molecules in this draft")
    total = len(ligands)
    selection = m.selection or {}
    if selection.get("kind") == "names" and isinstance(selection.get("names"), list):
        wanted = set(selection["names"])
        ligands = [l for l in ligands if l.name in wanted]
    excluded = set(m.exclude)
    ligands = [l for l in ligands if l.name not in excluded]
    sample = m.sample
    if sample is None and selection.get("kind") == "random" and selection.get("n"):
        from .models import SampleDraft
        sample = SampleDraft(n=int(selection["n"]), seed=7 if selection.get("seed") is None else int(selection["seed"]))     # 0 is a seed
    if sample and sample.n < len(ligands):
        rng = random.Random(sample.seed)
        ligands = sorted(rng.sample(ligands, sample.n), key=lambda l: l.name)
    ref.count = len(ligands)
    if not ligands and not notices:
        notices.append(_notice("E_NO_MOLECULES", "blocker", "No molecules yet.",
                               effect="There is nothing to dock.", fixes=[Fix(id="molecules", label="Add molecules", kind="navigate", to="molecules")]))
    if ref.sha256 is None and ligands:
        ref.sha256 = set_hash(ligands)
    return ligands, ref, notices, total


def _box(draft: Draft) -> Optional[Box]:
    p = draft.pocket
    if p.center and p.size:
        return Box(tuple(float(c) for c in p.center), tuple(float(s) for s in p.size))
    return None


def _box_doc(box: Box, draft: Draft) -> Dict[str, Any]:
    spec = GridSpec.from_box(box, draft.pocket.spacing)
    source = draft.pocket.source or ({"way": draft.pocket.way, "detail": draft.pocket.name} if draft.pocket.way else {"way": "coordinates", "detail": None})
    return {"center": list(box.center), "size": list(box.size), "size_snapped": list(spec.size), "spacing": spec.spacing,
            "intervals": list(spec.npts), "points": [n + 1 for n in spec.npts],
            "volume_A3": round(spec.size[0] * spec.size[1] * spec.size[2], 1), "padding": draft.pocket.padding, "source": source}


def _engine_seed(dhash: str, engine_id: str, given: Optional[int]) -> Tuple[int, str]:
    """A concrete seed: the user's, else one chosen for this draft and recorded (UX_SPEC 4.4, L9)."""
    if given is not None:
        return given, "chosen"
    return random.Random(f"{dhash}:{engine_id}").randint(1, 99999), "managed"


SEED_MAX = 2 ** 32 - 1                  # engines read a seed as an unsigned 32-bit number (AutoDock-GPU: sscanf %u): another value runs with another seed


def _seed_in(params: Dict[str, Any]) -> Optional[int]:
    """The seed the person typed among an engine's parameters, when it is a whole number."""
    seed = params.get("seed")
    return seed if isinstance(seed, int) and not isinstance(seed, bool) else None


def _replicate_seeds(given: Sequence[int], first: int, replicates: int) -> List[int]:
    """The seed of each replicate: the seeds the person listed, in the order given, one per replicate; a list shorter than the replicates (a single
    seed, or the managed one) goes on counting up from its last seed. A listed [10, 20, 30] became [10, 11, 12]."""
    out = list(given[:replicates]) or [first]
    while len(out) < replicates:
        out.append(out[-1] + 1)
    return out


def param_problems(schema: Dict[str, Dict[str, Any]], params: Dict[str, Any]) -> List[Tuple[str, str]]:
    """What the engine's own schema says is wrong with `params`, as (field, sentence): a value of another type, one outside `minimum` and `maximum`,
    one that is not in `enum`. A key the schema does not know is the engine's business and a null is unset; the schema is whatever the engine
    declares, so a range it adds is checked without a change here."""
    def shown(bound: float) -> str:
        return str(int(bound)) if float(bound).is_integer() else f"{bound:g}"

    out: List[Tuple[str, str]] = []
    for key, value in params.items():
        prop = schema.get(key)
        if not isinstance(prop, dict) or value is None:
            continue
        number = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
        kind = prop.get("type")
        low, high = prop.get("minimum"), prop.get("maximum")
        span = ("" if low is None and high is None else f" from {shown(low)} to {shown(high)}" if None not in (low, high)
                else f" from {shown(low)}" if high is None else f" up to {shown(high)}")
        if kind == "integer" and not (number and float(value).is_integer()):
            out.append((key, f"{key} must be a whole number{span}, not {value!r}."))
        elif kind == "number" and not number:
            out.append((key, f"{key} must be a number{span}, not {value!r}."))
        elif kind == "boolean" and not isinstance(value, bool):
            out.append((key, f"{key} must be on or off, not {value!r}."))
        elif kind == "string" and not isinstance(value, str):
            out.append((key, f"{key} must be text, not {value!r}."))
        elif kind == "array" and not isinstance(value, (list, tuple)):
            out.append((key, f"{key} must be a list, not {value!r}."))
        elif number and ((low is not None and value < low) or (high is not None and value > high)):
            out.append((key, f"{key} must be a {'whole ' if kind == 'integer' else ''}number{span}, not {value!r}."))
        elif prop.get("enum") and value not in prop["enum"]:
            out.append((key, f"{key} must be one of {', '.join(str(o) for o in prop['enum'])}, not {value!r}."))
    return out


def _device_index(device: Optional[str], engine: Engine) -> Optional[int]:
    """`gpu:N` (0-based, from `GET /api/devices`) to the index base the engine uses (AutoDock-GPU counts from 1)."""
    if not device or not device.startswith("gpu:"):
        return None
    try:
        n = int(device.split(":", 1)[1])
    except ValueError:
        return None
    base = getattr(engine, "device_index_base", None)
    return n + (base if base is not None else 0)


def _limits_for(ctx: PlanContext, engine_id: str) -> Optional[Limits]:
    """The stored probe under the plan's data folder, else under the contract's data folder (where the engines
    module stores its probes), else the headers or the table."""
    found = engine_limits(ctx.prefix, ctx.data_dir, engine_id)
    if found is None or found.source == "table":
        other = engine_limits(ctx.prefix, get_data(), engine_id) if Path(get_data()) != Path(ctx.data_dir) else None
        if other is not None and (found is None or other.source != "table"):
            return other
    return found


LIMITS_NOT_IDENTITY = ("checked_at", "notes")           # when the limits were read and the words about it are not inputs of a plan


def _limits_identity(limits: Limits) -> Dict[str, Any]:
    """What of an engine's limits enters `plan_hash`: the values, their source and the engine version. `checked_at` is
    the moment the headers or the table were read (`now()` on every call when nothing is stored), so hashing it made the
    hash, and with it `plan_id`, change every second: `refresh_plan` never found the stored hash again and a Plan whose
    audit had finished stayed `running 0 of N` for ever (found by the PROVE run on the real engines)."""
    return {k: v for k, v in limits.to_dict().items() if k not in LIMITS_NOT_IDENTITY}


def _public_note(note: str) -> str:
    """A limits note without our folders: the headers note names the file it read, and the Plan is public."""
    for folder, placeholder in ((str(get_data()), "<ligandry>"), (str(get_home()), "<ligandry>"), (str(Path.home()), "<home>")):
        if folder and folder in note:
            note = note.replace(folder, placeholder)
    return note


def _limits_model(limits: Optional[Limits]) -> Optional[LimitsModel]:
    if limits is None:
        return None
    doc = limits.to_dict()
    doc["notes"] = [_public_note(n) for n in doc.get("notes") or []]
    doc["evidence"] = {"probe": "measured_here", "headers": "engine_docs"}.get(limits.source, "unverified")
    return LimitsModel(**doc)


def _command(engine: Engine, params: Dict[str, Any], box: Optional[Box]) -> List[str]:
    exe = Path(f"<{engine.id}>")
    try:
        if isinstance(engine, BatchEngine):                           # a batch is described by its first molecule too (Boltz-2 reads its command from it)
            return engine.build_batch_command(BatchSpec(Path("<receptor>"), [Ligand("<molecule>", path=Path("<molecule file>"))], Path("<workdir>"), box, dict(params)), exe)
        return engine.build_command(JobSpec(Path("<receptor>"), Ligand("<molecule>", path=Path("<molecule file>")),
                                            Path("<workdir>"), box, dict(params)), exe)
    except Exception as exc:                                      # noqa: BLE001  the adapter may need files that do not exist yet
        return [f"<command not available: {exc}>"]


def _in_draft(fix: Dict[str, Any], index: int) -> Fix:
    """A rule's fix with its JSON patch moved from the engine's parameters (`/nrun`) to the draft (`/engines/<index>/params/nrun`),
    where the page applies it. `add` also sets a parameter the person never chose (it stood at its default or its preset's value)."""
    patch = [{**op, "op": "add", "path": f"/engines/{index}/params{op['path']}"} for op in fix.get("patch") or []] or None
    return Fix(**{**fix, "patch": patch})


def _rule_notices(engine: Engine, ctx: _rules.Context, draft_index: int, seeds: Sequence[int] = ()) -> List[Notice]:
    """The engine's setting rules (`ligandry.engines.rules`) on this plan's effective parameters, and its parameters against its
    own schema (`ligandry.engines.params`), as the plan's notices: the blockers stop the start, the heads-ups reach Review and the
    Methods. The notices that hold whatever the settings are (the protein is held rigid, GNINA's ranking) belong to the engine's
    card, not to the plan."""
    out: List[Notice] = []
    by_rule = _rules.check(engine.id, ctx)
    wanted = [*_engine_params.beyond_the_rules(_engine_params.problems(engine, ctx.params, seeds), by_rule), *by_rule]
    for found in sorted(wanted, key=lambda n: n["severity"] != "blocker"):                  # blockers first, the rest in the rules' order
        if found["code"] in _rules.ALWAYS.get(engine.id, ()):
            continue
        out.append(Notice(id=found["id"], code=found["code"], severity=found["severity"], title=found["title"], cause=found["cause"],
                          effect=found["effect"], raw=found["raw"], subject=Subject(**found["subject"]) if found["subject"] else None,
                          fixes=[_in_draft(f, draft_index) for f in found["fixes"]], evidence=found["evidence"],
                          persistent=bool(found["persistent"]), group=found["code"]))
    return out


def _schema_labels(engine: Engine) -> Dict[str, Dict[str, Any]]:
    try:
        return dict(engine.schema().get("properties") or {})
    except Exception:                                             # noqa: BLE001  a catalogue gap in another stream
        return {}


def _effective(engine: Engine, params: Dict[str, Any], chosen: Dict[str, Any], from_preset: Dict[str, Any], seed_status: str,
               device_key: Optional[str]) -> Dict[str, EffectiveParam]:
    labels = _schema_labels(engine)
    out: Dict[str, EffectiveParam] = {}
    for key, value in params.items():
        if key in chosen:
            provenance = "chosen"
        elif key == "seed":
            provenance = "chosen" if seed_status == "chosen" else "managed"
        elif key == device_key:
            provenance = "chosen"
        elif key in from_preset:
            provenance = "preset"
        else:
            provenance = "default"
        prop = labels.get(key) or {}
        xl = prop.get("x-ligandry") or {}
        out[key] = EffectiveParam(value=value, provenance=provenance, label=prop.get("title") or key, unit=xl.get("unit"),
                                  level=xl.get("level"))
    return out


def engine_label(engine: Any, version: Optional[str]) -> str:
    """The engine as the Methods paragraph names it: its name and the version of the build (`AutoDock-GPU v1.6`), without the name twice
    (a build can report `gnina v1.3.3`); just the name when the version is not known."""
    version = known_version(version)
    rest = re.sub(rf"^(?:{re.escape(engine.name)}|{re.escape(engine.id)})\s*", "", version, flags=re.IGNORECASE) if version else ""
    return f"{engine.name} {rest}" if rest else engine.name


def _search_defaults(engine: Engine) -> Dict[str, Any]:
    """The schema's default of every parameter that sets how long and how hard the engine searches (the annotation group `search_effort`): what an
    engine uses for a setting that neither the preset nor the person set, which the Methods paragraph prints beside the ones they did."""
    return {key: prop["default"] for key, prop in _schema_labels(engine).items()
            if "default" in prop and str((prop.get("x-ligandry") or {}).get("group") or "").lower().replace(" ", "_") == "search_effort"}


def _unreliable_cause(engine_id: str, preset: Optional[str]) -> str:
    """What the notice about molecules with 25 or more free bonds says about the preset the screen uses: the time it quotes was measured at 20 runs and
    the default budget, so a preset that runs more or fewer runs, with another limit, has not been timed there. The numbers are the preset's own."""
    pid = preset_id(preset)
    values = last_band_values(engine_id, pid)
    if not values.get("nrun") or not values.get("heurmax"):
        return _catalogue().text("plan.ADG-TORS-UNRELIABLE.cause_custom")
    return _catalogue().text("plan.ADG-TORS-UNRELIABLE.cause", preset=PRESET_NAMES[pid], nrun=values["nrun"], heurmax=f"{values['heurmax']:,}")


def _setting(key: str, value: Any) -> str:
    return f"{key} {'on' if value is True else 'off' if value is False else value}"


def _search_text(engine: Engine, params: Dict[str, Any], buckets: List[dict], band_values: Dict[str, Any], sampled: bool) -> str:
    """The search settings the Methods paragraph prints for an engine: what sets how long and how hard it searches, the defaults beside the values the
    preset or the person set. Where the bands of free bonds run different values (AutoDock-GPU's presets) and more than one band holds molecules, every
    band's values are printed: the text never gives one band's numbers to molecules that ran with another's. `sampled`: an audit of a sample does not
    say which bands the molecules it did not check fall in, so every band counts."""
    defaults = _search_defaults(engine)

    def settings(values: Dict[str, Any]) -> Dict[str, Any]:
        return {**defaults, **{k: v for k, v in values.items() if k != "maps_fld"}}

    if not band_values:
        return ", ".join(_setting(k, v) for k, v in sorted(settings(params).items()))
    used = [i for i, b in enumerate(buckets) if b.get("ligands") or sampled] or [0]
    per_band = {i: settings(bucket_overlay(params, band_values["bucket_params"], i)) for i in used}
    first = per_band[used[0]]
    if all(values == first for values in per_band.values()):
        return ", ".join(_setting(k, v) for k, v in sorted(first.items()))
    shared = {k: v for k, v in first.items() if all(values.get(k) == v for values in per_band.values())}
    by_band = []
    for i, values in per_band.items():
        label = buckets[i]["label"]
        by_band.append(f"{label if label.endswith('free bonds') else label + ' free bonds'}: "
                       + ", ".join(_setting(k, v) for k, v in sorted(values.items()) if k not in shared))
    return ", ".join(_setting(k, v) for k, v in sorted(shared.items())) + "; by free bonds, " + "; ".join(by_band)


def _target_doc(receptor: ReceptorInfo, draft: Draft, sentence: str = copy.PROTEIN_RIGID) -> PlanTarget:
    actions = []
    for key, choice in sorted(receptor.hetero_choices.items()):
        actions.append({"key": key, "action": choice, "by": "you"})
    for key, choice in sorted(draft.target.hetero.items()):
        if key not in receptor.hetero_choices:
            actions.append({"key": key, "action": choice, "by": "you"})
    for name in receptor.additives:
        if name not in {a["key"] for a in actions}:
            actions.append({"key": name, "action": "keep" if receptor.as_supplied else draft.target.additives, "by": "default"})
    hydrogens = receptor.hydrogens if receptor.hydrogens != "auto" else ({"keep": "kept", "add": "added"}.get(draft.target.hydrogens, "auto"))
    return PlanTarget(receptor_id=receptor.id, name=receptor.name, sha256=receptor.sha256,
                      prepared={"sha256": receptor.prepared_sha, "state": "done", **({"tool_versions": dict(receptor.tool_versions)} if receptor.tool_versions else {})}
                      if receptor.prepared_sha else None,
                      chains=list(receptor.chains), hetero_actions=actions, hydrogens=hydrogens,     # type: ignore[arg-type]
                      ph=receptor.ph if receptor.ph is not None else draft.target.ph, sentence=sentence)


PROTEIN_TOOLS = ("pdb2pqr", "propka")                           # what adds a protein's hydrogens: their versions are named by the preparation card (N045)
METAL_WARNING_FIELDS = {"T-HIS-METAL-FLIP": ("his", "metal", "state"), "T-HIS-METAL-CLASH": ("his", "metal", "state"),
                        "T-HIS-METAL-OVERRIDE": ("his", "metal", "state", "enforced")}


def _metal_warning_notices(receptor: ReceptorInfo) -> List[Notice]:
    """What the preparation of the protein said about a histidine that binds a metal (`prepared.metal_warnings`), as heads-ups of the Plan, one per
    histidine, in the catalogue's words (N120): the ring was kept from flipping away, the nitrogen was left unprotonated, or the form the person chose
    puts a hydrogen next to the metal. A warning stored before its words could be filled (it lacks the form that would keep the nitrogen free) is said
    in the words it was stored with."""
    cat = _catalogue()
    out: List[Notice] = []
    for warning in receptor.metal_warnings:
        code = warning.get("code")
        if code not in METAL_WARNING_FIELDS:
            continue
        fields = {"his": f"HIS {warning.get('his_id')}", "metal": warning.get("metal"), "state": warning.get("state"), "enforced": warning.get("enforced")}
        kw: Dict[str, Any] = dict(id=f"{code}:{warning.get('his_id')}", subject=Subject(kind="target", id=receptor.id or receptor.name), persistent=True)
        if all(fields[key] for key in METAL_WARNING_FIELDS[code]) and warning.get("his_id"):
            out.append(_notice(code, "heads_up", cat.text(f"plan.{code}.title", **fields), cause=cat.text(f"plan.{code}.cause", **fields),
                               effect=cat.text(f"plan.{code}.effect", **fields), **kw))
        else:
            out.append(_notice(code, "heads_up", str(warning.get("text") or code), **kw))
    return out


def _target_decisions(receptor: ReceptorInfo) -> List[Decision]:
    """The target's own Decisions (B4's documents) as the Plan's, so Review shows them with the others."""
    out: List[Decision] = []
    for doc in receptor.decisions:
        try:
            d = dict(doc)
            d.setdefault("step", "target")
            d["options"] = [{**o, "recommended": bool(o.get("recommended"))} for o in d.get("options", [])]
            d["affects"] = {**{"ligands": 0, "engines": []}, **(d.get("affects") or {})}
            out.append(Decision(**{k: v for k, v in d.items() if k in Decision.model_fields}))
        except Exception:                                         # noqa: BLE001  an unknown kind: leave it to the target page
            continue
    return out


def compute_plan(draft: Draft, ctx: PlanContext) -> Tuple[Plan, List[Dict[str, Any]], Dict[str, Any]]:
    """Returns (plan, ledger rows as documents, private facts the API keeps out of public responses: paths, ids, dirs)."""
    notices: List[Notice] = []
    decisions: List[Decision] = []
    receptor_owned: set = set()
    dhash = draft_hash(draft)
    answers = draft.decisions

    # ---- target ---------------------------------------------------------------------------------
    receptor = ctx.resolve_receptor(draft.target)
    if receptor is None:
        if draft.target.receptor_id:
            notices.append(_notice("E_NOT_FOUND", "blocker", "The protein no longer exists.",
                                   cause=f"No target has the id '{draft.target.receptor_id}'.", subject=Subject(kind="target", id=draft.target.receptor_id),
                                   fixes=[Fix(id="target", label="Choose a protein", kind="navigate", to="target")]))
        else:
            notices.append(_notice("E_NO_TARGET", "blocker", "No protein chosen yet.", effect="Nothing can be docked without a protein.",
                                   fixes=[Fix(id="target", label="Choose a protein", kind="navigate", to="target")]))
    else:
        if receptor.decisions:
            owned = _target_decisions(receptor)
            decisions.extend(owned)
            receptor_owned = {d.id for d in owned}                 # the target keeps their answers with its choices: what it says is what they say
        else:
            for group in receptor.hetero_groups:
                if group["id"] not in draft.target.hetero and group["id"] not in receptor.hetero_choices:
                    decisions.append(D.hetero_group(group["id"], group.get("count", 1), group.get("role")))
            for res in receptor.nonstandard:
                decisions.append(D.nonstandard_residue(res["id"], res.get("count", 1), res.get("standard")))
        for d in decisions:
            d.step = "target"
        notices.extend(_metal_warning_notices(receptor))

    # ---- molecules --------------------------------------------------------------------------------
    ligands, mol_ref, mol_notices, set_total = resolve_molecules(draft, ctx)
    notices.extend(mol_notices)
    repeats, repeats_first, repeats_rule = _library_repeats(draft, ctx)
    if repeats and draft.molecules.library_id:
        notices.append(_repeats_notice(draft.molecules.library_id, repeats, repeats_first, repeats_rule))
    check_state, salt_names = _library_checks(draft, ctx)
    if draft.molecules.library_id and check_state not in (None, "done"):         # the set's own check did not finish: the plan says so (N072)
        notices.append(_unchecked_notice(draft.molecules.library_id, check_state))
    control_roles: Optional[Dict[str, str]] = None                              # the flags of the controls as the set has them now: Start compares them (N023)
    if draft.molecules.library_id and draft.molecules.controls:
        try:
            control_roles = library_control_roles(draft.molecules.library_id, draft.molecules.controls)
        except Exception:                                                       # noqa: BLE001  a set that cannot be read here (a mocked loader): nothing is claimed
            control_roles = None
    unflagged = [name for name in draft.molecules.controls if control_roles is not None and name not in control_roles]
    if unflagged:
        notices.append(_controls_without_role_notice(draft.molecules.library_id, unflagged))      # type: ignore[arg-type]
    in_the_plan = {l.name for l in ligands}
    unresolved = [name for name in salt_names if name in in_the_plan]           # a salt nobody chose a treatment for is a Decision, never a silent cut (N063)
    if unresolved:
        decisions.append(D.salts(unresolved))
    left_out: Dict[str, str] = {}                                  # name -> decision that left it out
    supplied_all = [l for l in ligands if "pdbqt" in l.files]
    supplied_answer = answers.get("supplied_pdbqt")
    for lig in supplied_all:                                       # answers that change what is prepared (5.9)
        own = answers.get(f"rigid_body_found:{lig.name}")
        option = own.option if own else (supplied_answer.option if supplied_answer else None)
        if option == "leave_out":
            left_out[lig.name] = f"rigid_body_found:{lig.name}" if own else "supplied_pdbqt"
        elif option == "re_prepare" and (lig.smiles or lig.sequence or any(f in lig.files for f in ("sdf", "mol2", "pdb"))):
            lig.files = {f: p for f, p in lig.files.items() if f != "pdbqt"}
            if lig.path and lig.path.suffix.lower() == ".pdbqt":
                lig.path = next(iter(lig.files.values()), None)
    active = [l for l in ligands if l.name not in left_out]
    neutral_ionisable = _drawn_neutral_names(draft, active, ctx)
    if neutral_ionisable:
        n_neutral = len(neutral_ionisable)
        neutral_title = (
            "1 molecule has an acid or amine drawn neutral. It will be docked neutral."
            if n_neutral == 1
            else f"{n_neutral:,} molecules have an acid or amine drawn neutral. They will be docked neutral."
        )
        notices.append(_notice("X-LIG-PROTONATION", "info", neutral_title, count=n_neutral, ligands=neutral_ionisable[:50]))

    # ---- engines ----------------------------------------------------------------------------------
    engine_rows: List[Tuple[Engine, Any, bool, str]] = []        # (engine, draft entry, installed, detect message)
    detected_versions = {}
    state_panel_affinity = None
    affinity_derived = False
    for ed in draft.active_engines():
        engine = ctx.engines.get(ed.id)
        if engine is None:
            notices.append(_notice("E_NOT_FOUND", "blocker", f"No engine is called '{ed.id}'.",
                                   cause=f"Known engines: {', '.join(sorted(ctx.engines))}.", subject=Subject(kind="engine", id=ed.id),
                                   fixes=[Fix(id="engines", label="Choose an engine", kind="navigate", to="engines")]))
            continue
        status = engine.detect(ctx.prefix)
        if status.installed:
            detected_versions[engine.id] = status.version
        if not status.installed:
            notices.append(_notice("E_ENGINE_NOT_INSTALLED", "blocker", f"{engine.name} is not installed.",
                                   cause=status.message or None, subject=Subject(kind="engine", id=engine.id),
                                   fixes=[Fix(id=f"install:{engine.id}", label=f"Install {engine.name}", kind="install", component=engine.component)]))
        if engine.id == "boltz2" and protonation_receipt(ctx.data_dir, mol_ref.id):
            affinity_derived = "predict_affinity" not in ed.params
            if affinity_derived:
                ed = ed.model_copy(update={"params": {**ed.params, "predict_affinity": False}})
            state_panel_affinity = ed.params["predict_affinity"]
            if state_panel_affinity:
                notices.append(_notice("B2-STATE-AFFINITY", "heads_up", "Boltz-2 affinity mode can neutralize the selected protonation states.",
                                       effect="To compare poses of the supplied states, turn off Predict binding affinity in Boltz-2 settings.",
                                       subject=Subject(kind="engine", id=engine.id),
                                       fixes=[Fix(id="engines", label="Open engine settings", kind="navigate", to="engines")]))
            else:
                notices.append(_notice("B2-STATE-POSE", "info", "Boltz-2 will predict structures for the selected protonation states.",
                                       effect="The score is structure confidence. Affinity mode uses standardized molecules.",
                                       subject=Subject(kind="engine", id=engine.id)))
        engine_rows.append((engine, ed, status.installed, status.message or ""))
    if not engine_rows:
        notices.append(_notice("E_NO_ENGINES", "blocker", "No engine chosen yet.",
                               fixes=[Fix(id="engines", label="Choose an engine", kind="navigate", to="engines")]))
    engine_names = {e.id: e.name for e, _, _, _ in engine_rows}
    cell_only = bool(engine_rows) and all("cell_response" in e.capabilities for e, _, _, _ in engine_rows)     # no engine here docks or reads the protein (CellGemma)
    protein_unused = bool(engine_rows) and all(getattr(e, "protein_treatment", "rigid") == "not_used" for e, _, _, _ in engine_rows)

    # ---- box --------------------------------------------------------------------------------------
    box = _box(draft)
    limits_by_engine: Dict[str, Optional[Limits]] = {e.id: _limits_for(ctx, e.id) for e, _, _, _ in engine_rows}
    engine_versions = {}
    for eid, detected in detected_versions.items():
        measured = limits_by_engine.get(eid)
        probed = measured.engine_version if measured and measured.verified and measured.source == "probe" else None
        engine_versions[f"engine:{eid}"] = known_version(detected, probed) or "unknown"
    needs_box_any = False
    for engine, ed, _, _ in engine_rows:
        caps = engine.capabilities
        for n_problem, problem in enumerate(engine.check_params(ed.params)):            # settings an engine cannot run with (CellGemma: a signature without genes)
            notices.append(_notice("E_ENGINE_PARAMS", "blocker", problem, id=f"E_ENGINE_PARAMS:{engine.id}:{n_problem}", subject=Subject(kind="engine", id=engine.id),
                                   effect="This engine cannot start with these settings.",
                                   fixes=[Fix(id="engines", label="Open engine settings", kind="navigate", to="engines")]))
        needs_box = "needs_box" in caps or "needs_grid_maps" in caps or ("needs_box_or_reference" in caps and not ed.params.get("autobox_ligand"))
        needs_box_any = needs_box_any or needs_box
        if needs_box and box is None:
            notices.append(_notice("BOX-MISSING", "blocker", f"{engine.name} needs a pocket.", effect="The step stays incomplete until a box exists.",
                                   subject=Subject(kind="engine", id=engine.id), fixes=[Fix(id="pocket", label="Choose a pocket", kind="navigate", to="pocket")]))
        if "needs_box_or_reference" in caps and ed.params.get("autobox_ligand") and box is not None:
            decisions.append(D.box_conflict(engine.id, engine.name))
        if engine.id == "boltz2" and not ed.params.get("msa") and not ed.params.get("use_msa_server"):
            decisions.append(D.msa_server(engine.id, online=not _settings.work_offline()))
        if box is not None and "needs_grid_maps" in caps:
            spec = GridSpec.from_box(box, draft.pocket.spacing)
            limits = limits_by_engine.get(engine.id)
            if limits and limits.max_grid_points and max(spec.npts) + 1 > limits.max_grid_points:
                edge = max(box.size)
                notices.append(_notice("ADG-BOX-MAX", "blocker", f"This box is {edge:.0f} Å wide. {engine.name} supports at most "
                                       f"{limits.max_grid_points} grid points per side, which is {(limits.max_grid_points - 1) * spec.spacing:.0f} Å "
                                       f"at {spec.spacing:g} Å spacing. Make the box smaller or the spacing coarser.",
                                       subject=Subject(kind="box", id="box"), evidence="measured_here" if limits.verified else "unverified"))
            if max(box.size) > BIG_BOX_EDGE:
                notices.append(_notice("ADG-BOX-BIG", "heads_up", "Large box: building maps takes minutes and uses hundreds of MB. "
                                       "Scores from a large box are not comparable with scores from a pocket box.", subject=Subject(kind="box", id="box"),
                                       persistent=True, evidence="estimate"))
            spacing_rule = MAX_SPACING.get(engine.id)
            if spacing_rule and spec.spacing > spacing_rule["max"]:
                notices.append(_notice("ADG-SPACING", "blocker", f"{engine.name} does not support spacing above {spacing_rule['max']} Å.",
                                       subject=Subject(kind="box", id="spacing")))
            elif spacing_rule and spec.spacing > spacing_rule["warn"]:
                notices.append(_notice("ADG-SPACING", "heads_up", "Coarse maps lose accuracy.", subject=Subject(kind="box", id="spacing")))

    # ---- flexibility ------------------------------------------------------------------------------
    flex_errors: List[str] = []
    try:
        flex = effective_flexibility(draft.flexibility.options())
        overrides = draft.flexibility.overrides()
        for name, override in overrides.items():
            effective_flexibility(flex, override)
    except ValueError as exc:
        flex, overrides = effective_flexibility(), {}
        flex_errors.append(str(exc))
        notices.append(_notice("E_FLEX_INVALID", "blocker", "The flexibility settings are not valid.", cause=str(exc)))
    ack = draft.flexibility.ack
    ack_ok = bool(ack and ack.ack == "user" and ack.text_version == RIGID_ACK_TEXT_VERSION)
    rigid_requested = flex["mode"] == "rigid" or any(o.get("mode") == "rigid" for o in overrides.values())
    if rigid_requested and not ack_ok:
        n_rigid = len(active) if flex["mode"] == "rigid" else sum(1 for o in overrides.values() if o.get("mode") == "rigid")
        decisions.append(D.rigid_ack(n_rigid))
    conformer = draft.molecules.conformer
    seed, optimize = conformer.seed, conformer.optimize
    engine_choices = draft.flexibility.engine_choices()

    # ---- what each engine reads --------------------------------------------------------------------
    reads: Dict[str, Optional[Tuple[str, ...]]] = {
        e.id: engine_file_formats(e, flex, overrides, {ed.id: ed.reads_file for ed in draft.engines if ed.reads_file})
        for e, ed, _, _ in engine_rows}
    needs_audit = any(reads.values())

    # ---- the audit --------------------------------------------------------------------------------
    versions: Optional[Dict[str, str]] = None
    audit_message: Optional[str] = None
    try:
        versions = tool_versions(worker_python(ctx.prefix), worker_script())
    except PrepError as exc:
        if needs_audit and any(l.name not in {s.name for s in supplied_all} for l in active):
            notices.append(_notice("E_PREP_MISSING", "blocker", "The preparation tools are not installed.", cause=str(exc),
                                   effect="No molecule can be prepared or audited.",
                                   fixes=[Fix(id="install:rdkit-meeko", label="Install RDKit and Meeko", kind="install", component="rdkit-meeko")]))
        audit_message = str(exc)

    # A kept zinc that a plain-ion engine would score without the AutoDock4Zn model is a Decision, never silent (plan/metals.py): when Ligandry
    # builds the maps, and when the person supplies maps that carry no TZ pseudo-atoms.
    zinc = None
    scored_receptor = (receptor.prepared_path or (receptor.path if receptor.path.suffix.lower() == ".pdbqt" else None)) if receptor is not None else None
    zinc_choices = {k.upper(): v for k, v in {**receptor.hetero_choices, **draft.target.hetero}.items()} if receptor is not None else {}
    if receptor is not None and box is not None and any(getattr(e, "metal_treatment", None) == "plain_ion" and not ed.params.get("maps_fld")
                                                         for e, ed, _, _ in engine_rows):
        zinc = zinc_exposure(box, scored_receptor, receptor.ions, zinc_choices)

    # Supplied maps are a scientific input and their contents can change in place.
    supplied_grids = {}
    for engine, ed, _, _ in engine_rows:
        path = ed.params.get("maps_fld")
        if "needs_grid_maps" not in engine.capabilities or box is None:
            continue
        if not path:
            if receptor and receptor.as_supplied and "TZ" in pdbqt_atom_types(receptor.path):
                notices.append(_notice("E_ZINC_MAPS_REQUIRED", "blocker", "This receptor needs zinc-specific AutoGrid maps.",
                                       cause="The prepared receptor contains TZ atoms. Supply the matching .maps.fld under Engines.",
                                       subject=Subject(kind="engine", id=engine.id),
                                       fixes=[Fix(id="maps", label="Open engine settings", kind="navigate", to="engines")]))
            elif zinc is not None and not zinc.has_tz and getattr(engine, "metal_treatment", None) == "plain_ion":
                index = next(i for i, e in enumerate(draft.engines) if e.id == engine.id)
                decisions.append(D.metal_model(engine.id, engine.name, index, len(zinc.positions)))
            continue
        try:
            spec = GridSpec.from_box(box, draft.pocket.spacing)
            supplied_grids[engine.id] = supplied_grid_hash(Path(str(path)), spec)
        except PrepError as exc:
            notices.append(_notice("E_SUPPLIED_MAPS", "blocker", "Check the supplied AutoGrid maps.",
                                   cause=str(exc), subject=Subject(kind="engine", id=engine.id),
                                   fixes=[Fix(id="maps", label="Open engine settings", kind="navigate", to="engines")]))
        else:
            if receptor is not None and getattr(engine, "metal_treatment", None) == "plain_ion":
                exposed = zinc_in_supplied_maps(box, Path(str(path)), scored_receptor, receptor.ions, zinc_choices)
                if exposed is not None:
                    index = next(i for i, e in enumerate(draft.engines) if e.id == engine.id)
                    decisions.append(D.metal_model(engine.id, engine.name, index, len(exposed.positions), maps=True))

    # ---- the plan's identity: its inputs ------------------------------------------------------------
    plan_hash = content_hash({"draft": dhash, "receptor": receptor.sha256 if receptor else None,
                              "prepared": receptor.prepared_sha if receptor else None, "library": mol_ref.sha256,
                              "versions": {**(versions or {}), **engine_versions}, "limits": {eid: (_limits_identity(lim) if lim else None) for eid, lim in limits_by_engine.items()},
                              "installed": {e.id: inst for e, _, inst, _ in engine_rows}, "legacy": ctx.legacy,
                              **({"supplied_grids": supplied_grids} if supplied_grids else {}),
                              **({"boltz2_state_panel_affinity": state_panel_affinity} if state_panel_affinity is not None else {})})
    plan_id = plan_hash[:12]

    set_key = set_hash(active) if active else "empty"
    okey = options_key(flex, overrides, seed, optimize, versions or {})
    directory = ligand_dir(ctx.data_dir, set_key, okey)
    expected = (lambda lig: expected_for(lig, flex, overrides, versions, seed, optimize)) if versions else (lambda lig: expected_for(lig, flex, overrides, {}, seed, optimize) if "pdbqt" in lig.files else None)
    cached = cached_audits(active, directory, expected) if active else {}
    audit_mode = draft.audit.mode if draft.audit.mode != "auto" else ("full" if len(active) <= FULL_AUDIT_MAX else "sample")
    scope = active if audit_mode == "full" else stratified_sample(active, draft.audit.sample_size, draft.audit.seed)
    job: Optional[AuditJob] = None
    failures: Dict[str, Tuple[str, str]] = {}
    audit_status = "pending"
    supplied_names = {l.name for l in supplied_all}
    if not needs_audit or not active:
        audit_status = "complete"
        if not needs_audit and active:
            audit_message = "No engine in this plan reads a prepared file: the engines decide how the molecules move."
    elif versions is None and any(l.name not in supplied_names for l in scope if l.name not in cached):
        audit_status = "failed"                                     # nothing can be built without the worker (the blocker above says so)
    elif not flex_errors:
        missing = [l for l in scope if l.name not in cached]       # supplied files are intake-audited without the worker (I7)
        key = f"{set_key[:16]}:{okey[:16]}"
        if missing:
            if ctx.start_jobs:
                on_finished = (lambda: ctx.on_audit_finished(plan_id)) if ctx.on_audit_finished else None
                job = start_audit(key, missing, directory, ctx.prefix, flex, overrides, seed, optimize, ctx.workers, plan_id=plan_id,
                                  method=audit_mode if audit_mode == "full" else SAMPLE_METHOD,
                                  sample_seed=draft.audit.seed if audit_mode == "sample" else None, on_finished=on_finished)
                if ctx.wait:
                    job.wait()
            else:
                job = job_for_key(key)
        else:
            job = job_for_key(key)
        if job is not None:
            if job.state in ("queued", "running"):
                audit_status = "running"
                audit_message = f"Auditing molecule {job.done} of {job.total}"
            elif job.state == "failed":
                audit_status = "failed"
                audit_message = job.error or (job.job.error.title if job.job.error else None)
            else:
                cached = cached_audits(active, directory, expected)
                audit_status = "complete"
            if job.result:
                failures = {name: (job.result.errors[name], job.result.codes.get(name, "PREP_FAILED")) for name in job.result.errors}
        elif not missing:
            audit_status = "complete"
    if audit_status == "complete" and audit_mode == "sample":
        audit_status = "sampled"
    audited_names = [l.name for l in scope if l.name in cached]
    scope_names = {l.name for l in scope}

    # ---- per-molecule rows and per-engine statuses ------------------------------------------------
    rows: List[_Row] = []
    over: Dict[str, Dict[str, List[Tuple[str, int]]]] = {}       # engine -> what -> [(name, value)]
    rings_in: Dict[str, List[str]] = {}
    internal_in: Dict[str, List[str]] = {}
    rigid_found: List[Tuple[Ligand, dict]] = []
    bands = {e.id: QUALITY_BANDS.get(e.id) for e, _, _, _ in engine_rows}
    for lig in ligands:
        audit = cached.get(lig.name)
        in_scope = lig.name in scope_names
        if lig.name in left_out:
            row = _Row(lig.name, _source_kind(lig), state="left_out", supplied="pdbqt" in lig.files,
                       cells={e.id: _cell("left_out") for e, _, _, _ in engine_rows}, decision_ids=[left_out[lig.name]])
            rows.append(row)
            continue
        if audit is None:
            if lig.name in failures:
                error, code = failures[lig.name]
                row = _Row(lig.name, _source_kind(lig), state="failed", error=error, error_code=code,
                           cells={e.id: _cell("failed") for e, _, _, _ in engine_rows}, flags=["PREP_FAILED"],
                           decision_ids=[f"prep_failed:{lig.name}"])
            else:
                row = _Row(lig.name, _source_kind(lig), state="pending",
                           cells={e.id: _cell("pending" if in_scope and needs_audit else "later" if needs_audit else "decides") for e, _, _, _ in engine_rows})
                if not needs_audit:
                    row.count_basis = {e.id: "n/a" for e, _, _, _ in engine_rows}
            rows.append(row)
            continue
        counts = audit.get("counts") or {}
        flags = list(audit.get("flags", []))
        supplied = (audit.get("source") or {}).get("kind") == "supplied_pdbqt"
        row = _Row(lig.name, _source_kind(lig, audit), state="supplied" if supplied else "audited", atoms=counts.get("atoms"),
                   heavy_atoms=counts.get("heavy_atoms"), free=counts.get("free"), rdkit_strict=counts.get("rdkit_strict"),
                   torsdof=counts.get("torsdof"), frozen=counts.get("frozen"), frozen_by_reason=dict(counts.get("frozen_by_reason") or {}),
                   frozen_by_user=sum(1 for b in audit.get("bonds", []) if b.get("state") == "frozen" and b.get("reason") == "user"
                                      and b.get("sub") != "rigid_mode"),
                   candidates=counts.get("candidates"), prep_seconds=(audit.get("prep") or {}).get("seconds", audit.get("prep_seconds")),
                   options_hash=audit.get("options_hash"), supplied=supplied, audited=True)
        if (audit.get("penalty_kcal") or {}).get("total", 0) > copy.PENALTY_FLAG_KCAL:
            flags.append("PENALTY")
        row.rigid_choice = ack_ok and (flex["mode"] == "rigid" or overrides.get(lig.name, {}).get("mode") == "rigid")
        if "RIGID_BODY" in flags:
            rigid_found.append((lig, audit))
            row.decision_ids.append(f"rigid_body_found:{lig.name}")
        if supplied and not answers.get("supplied_pdbqt") and not answers.get(f"rigid_body_found:{lig.name}"):
            row.decision_ids.append("supplied_pdbqt")
        for engine, ed, installed, _ in engine_rows:
            formats = reads[engine.id]
            if not formats:                                       # SMILES engines decide flexibility internally
                row.count_basis[engine.id] = "n/a"
                choice = engine_choices.get(lig.name, {}).get(engine.id)
                if (not is_default_flexibility(flex) or lig.name in overrides or supplied) and choice is None:
                    internal_in.setdefault(engine.id, []).append(lig.name)
                    row.cells[engine.id] = _cell("needs_you")
                    row.decision_ids.append(f"engine_cannot_honour:{engine.id}")
                    flags.append(f"ENGINE_CANNOT_HONOUR({engine.id})")
                elif choice == "exclude":
                    row.cells[engine.id] = _cell("skipped")
                else:
                    row.cells[engine.id] = _cell("decides")
                continue
            basis = "estimated" if formats[0] != "pdbqt" else "engine"
            row.count_basis[engine.id] = basis
            kind = "ok"
            limits = limits_by_engine.get(engine.id)
            if limits and row.free is not None:
                checks = (("free bonds", row.free, limits.max_torsions), ("atoms", row.atoms or 0, limits.max_atoms),
                          ("atom types", counts.get("atom_types") or 0, limits.max_atom_types or 10 ** 6))
                for what, value, maximum in checks:
                    if maximum and value > maximum:
                        over.setdefault(engine.id, {}).setdefault(what, []).append((lig.name, value))
                        flags.append(f"OVER_LIMIT({engine.id})")
                        kind = "needs_you"
                        row.decision_ids.append(f"over_limit:{engine.id}" if what == "free bonds" else f"over_limit:{engine.id}:{what}")
            if counts.get("cut") and engine.id == "gnina":
                choice = engine_choices.get(lig.name, {}).get(engine.id)
                if choice is None:
                    rings_in.setdefault(engine.id, []).append(lig.name)
                    flags.append(f"ENGINE_CANNOT_HONOUR({engine.id})")
                    row.decision_ids.append(f"engine_cannot_honour:{engine.id}")
                    kind = "needs_you" if kind == "ok" else kind
                elif choice == "exclude":
                    kind = "skipped"
                elif kind == "ok":
                    kind = "ring_fixed"
            if "RIGID_BODY" in flags or (supplied and "supplied_pdbqt" in row.decision_ids):
                kind = "needs_you"
            band = bands.get(engine.id)
            if kind == "ok" and band and row.free is not None and row.free > band["caution"]:
                kind = "caution"
                if "HIGH_TORSIONS" not in flags:
                    flags.append("HIGH_TORSIONS")
                if row.free >= band["unreliable"] and "ADG-TORS-UNRELIABLE" not in flags:
                    flags.append("ADG-TORS-UNRELIABLE")
            if row.rigid_choice and kind in ("ok", "caution"):
                kind = "rigid"
            if supplied and kind == "ok":
                kind = "supplied"
            if not installed:
                kind = "blocked"
            row.cells[engine.id] = _cell(kind, engine=engine.name) if kind == "ring_fixed" else _cell(kind)
        row.flags = sorted(set(flags))
        rows.append(row)
    by_name = {r.name: r for r in rows}

    # ---- Decisions from the audit ----------------------------------------------------------------
    for lig, audit in rigid_found:
        has_structure = bool(lig.smiles or lig.sequence or any(f in lig.files for f in ("sdf", "mol2", "pdb"))
                             or (audit.get("supplied") or {}).get("smiles"))
        cause = None
        if (audit.get("source") or {}).get("kind") != "supplied_pdbqt":
            cause = "Your flexibility rules froze every bond that could twist."
        decisions.append(D.rigid_body_found(lig.name, (audit.get("counts") or {}).get("candidates") or 0, has_structure, cause))
    plain_supplied = [l for l in supplied_all if l.name not in left_out and not any(l.name == x.name for x, _ in rigid_found)
                      and l.name in cached]
    if plain_supplied or (supplied_answer and supplied_all):
        names = [l.name for l in plain_supplied] or [l.name for l in supplied_all]
        zero = sum(1 for n in names if (cached.get(n, {}).get("counts") or {}).get("free") == 0)
        no_structure = sum(1 for l in supplied_all if l.name in names and not (l.smiles or l.sequence or
                                                                              any(f in l.files for f in ("sdf", "mol2", "pdb"))
                                                                              or (cached.get(l.name, {}).get("supplied") or {}).get("smiles")))
        cands = sorted(c for n in names for c in [(cached.get(n, {}).get("counts") or {}).get("candidates")] if c)
        ranges = f"{cands[0]} to {cands[-1]}" if cands else None
        decisions.append(D.supplied_pdbqt(names, zero, no_structure, ranges))
    for engine, ed, _, _ in engine_rows:
        limits = limits_by_engine.get(engine.id)
        for what, hits in over.get(engine.id, {}).items():
            maximum = {"free bonds": limits.max_torsions, "atoms": limits.max_atoms, "atom types": limits.max_atom_types}[what]
            decisions.append(D.over_limit(engine.id, engine.name, [n for n, _ in hits], what, maximum, max(v for _, v in hits),
                                          limits.checked_at, limits.source))
        if engine.id in rings_in:
            decisions.append(D.engine_cannot_honour_rings(engine.id, engine.name, rings_in[engine.id]))
        if engine.id in internal_in:
            decisions.append(D.engine_cannot_honour_internal(engine.id, engine.name, internal_in[engine.id]))
    for name, (error, code) in failures.items():
        decisions.append(D.prep_failed(name, error, code))
    if audit_mode == "sample" and any(limits_by_engine.get(e.id) for e, _, _, _ in engine_rows if reads[e.id]):
        named = [(e.name, limits_by_engine[e.id].max_torsions) for e, _, _, _ in engine_rows if limits_by_engine.get(e.id) and reads[e.id]]
        decisions.append(D.over_limit_remainder(join_names([n for n, _ in named]), join_names([str(v) for _, v in named])))

    # ---- answers and Policies ---------------------------------------------------------------------
    for d in decisions:                                            # an answer left in the draft for a Decision the protein answers itself: the protein's choice counts (N058)
        left = answers.get(d.id) if d.id in receptor_owned else None
        if left is not None and (d.answered_by is None or d.answered_by.option != left.option):
            cat = _catalogue()
            notices.append(_notice("E_DECISION_ANSWER_IGNORED", "heads_up", cat.text("plan.E_DECISION_ANSWER_IGNORED.title", decision=d.id),
                                   cause=cat.text("plan.E_DECISION_ANSWER_IGNORED.cause_open" if d.answered_by is None else "plan.E_DECISION_ANSWER_IGNORED.cause_answered",
                                                  choice=d.answered_by.option if d.answered_by else ""),
                                   id=f"E_DECISION_ANSWER_IGNORED:{d.id}", subject=Subject(kind="target", id=receptor.id or receptor.name) if receptor else None,
                                   fixes=[Fix(id="target", label="Open the Target step", kind="navigate", to="target")]))
    problems = D.apply_answers(decisions, answers, ack, receptor_owned)
    for decision_id, problem in problems:                          # one notice per answer, told apart by the Decision (API_CONTRACT 2.3: the id is the instance)
        notices.append(_notice("E_DECISION_ANSWER", "blocker", "An answer does not match its Decision.", cause=problem,
                               id=f"E_DECISION_ANSWER:{decision_id}"))
    policies = PolicyStore(ctx.data_dir).load()
    policies_applied = apply_policies(decisions, policies, draft.policies)
    for pid in draft.policies:
        if pid not in policies:
            notices.append(_notice("E_POLICY_UNKNOWN", "heads_up", f"The policy '{pid}' no longer exists.", subject=Subject(kind="plan", id=pid)))
    _apply_cells(rows, decisions, engine_names)
    open_ = D.open_decisions(decisions)
    metal_treatments: List[Tuple[str, str]] = []                   # engine name, what it did with the zinc: named in the Methods text
    for d in decisions:
        if d.kind == "metal_model" and d.answered_by is not None and d.answered_by.option == "dock_plain_ion":
            eid = d.affects.engines[0]
            metal_treatments.append((engine_names.get(eid, eid), "no AutoDock4Zn pseudo-atoms or maps"))
            notices.append(_notice("ADG-ZINC-PLAIN-ION", "heads_up", f"{engine_names.get(eid, eid)} scores the zinc as a plain ion (your choice).",
                                   cause="The AutoDock4Zn model (TZ pseudo-atoms on the zinc, with their own maps) is not part of this preparation.",
                                   effect="Poses near the zinc are scored by charge alone, without coordination geometry. Check each metal contact before trusting a pose.",
                                   subject=Subject(kind="engine", id=eid), persistent=True))

    # ---- the NA-TZ artefact: supplied maps with TZ pseudo-atoms meet molecules with atoms typed NA (plan/metals.py, ligandry/natz.py) ----
    na_tz = None
    for engine, ed, _, _ in engine_rows:
        if engine.id in supplied_grids and active:
            scored_pdbqt = (receptor.prepared_path or (receptor.path if receptor.path.suffix.lower() == ".pdbqt" else None)) if receptor is not None else None
            na_tz = na_tz_check(engine, ed.params, scored_pdbqt, active, directory, cached, draft.molecules.retype, draft.molecules.retype_rule)
            if na_tz is not None:
                notices.extend(na_tz.notices)
                break

    # ---- grouped heads-ups ------------------------------------------------------------------------
    def with_flag(flag: str) -> List[str]:
        return [r.name for r in rows if flag in r.flags]
    for engine, _, _, _ in engine_rows:
        band = bands.get(engine.id)
        if band and reads[engine.id]:
            many = with_flag("HIGH_TORSIONS")
            _group(notices, "HIGH_TORSIONS", "heads_up", many, f"{len(many):,} molecule{'s have' if len(many) != 1 else ' has'} {band['caution'] + 1}+ free bonds: "
                   "scores may move 1 kcal/mol between seeds.", evidence=band["evidence"], persistent=True)
            break
    unreliable = next((ed for e, ed, _, _ in engine_rows if bands.get(e.id) and reads[e.id]), None)       # the engine whose molecules are flagged, and its preset
    _group(notices, "ADG-TORS-UNRELIABLE", "heads_up", with_flag("ADG-TORS-UNRELIABLE"), copy.FLAGS["ADG-TORS-UNRELIABLE"][1], persistent=True,
           cause=_unreliable_cause(unreliable.id if unreliable else "autodock-gpu", unreliable.preset if unreliable else None))
    _group(notices, "MACRO_KEPT_RIGID", "heads_up", with_flag("MACRO_KEPT_RIGID"), "A large ring stays fixed: no carbon-carbon single bond "
           "could be cut open.", persistent=True, fixes=[Fix(id="allow_aromatic_cut", label="Allow cutting aromatic bonds", kind="apply",
                                                                 patch=[{"op": "replace", "path": "/flexibility/macrocycle_allow_aromatic_cut", "value": True}])])
    _group(notices, "TORSDOF_MISMATCH", "info", with_flag("TORSDOF_MISMATCH"), "Ligandry counts the free bonds the engine will read; "
           "Meeko's older TORSDOF figure ignores opened ring bonds.", persistent=True)
    _group(notices, "AMIDES_FLEXIBLE", "heads_up", with_flag("AMIDES_FLEXIBLE"), copy.FLAGS["AMIDES_FLEXIBLE"][1], persistent=True)
    _group(notices, "FREEZE_NOOP", "heads_up", with_flag("FREEZE_NOOP"), copy.FLAGS["FREEZE_NOOP"][1], persistent=True)
    _group(notices, "PENALTY", "info", with_flag("PENALTY"), f"AutoDock adds more than {copy.PENALTY_FLAG_KCAL:g} kcal/mol of torsional term "
           "to these molecules.", persistent=True)
    by_code: Dict[str, List[str]] = {}
    left_out_by_you = set(draft.molecules.exclude)
    for name, (error, code) in failures.items():
        by_code.setdefault(code, []).append(name)
    for code, names in by_code.items():
        sample_error = failures[names[0]][0]
        _group(notices, "PREP_FAILED", "failure", names, f"{len(names):,} molecule{'s' if len(names) != 1 else ''} could not be prepared ({code}).",
               id=f"PREP_FAILED:{code}", cause=sample_error, effect="Not docked by any engine; listed as failed. No rigid file was made.",
               persistent=True, fixes=[Fix(id="leave_out", label="Leave them out", kind="apply",
                                           # appended to the list as the draft holds it when the fix is applied: an `add` of the list itself would replace
                                           # the molecules the person already left out, and the group of another failure code applied before it
                                           patch=[{"op": "add", "path": "/molecules/exclude/-", "value": n} for n in names
                                                  if n not in left_out_by_you])])
    gnina_row = next(((e, i) for i, (e, _, _, _) in enumerate(engine_rows) if e.id == "gnina"), None)
    gnina_sdf = gnina_row is not None and bool(reads["gnina"]) and reads["gnina"][0] != "pdbqt"
    if gnina_sdf:
        idx = next(i for i, ed in enumerate(draft.engines) if ed.id == "gnina")
        notices.append(_notice("GN-ESTIMATED", "info", copy.GNINA_SDF_NOTE, subject=Subject(kind="engine", id="gnina"),
                               fixes=[Fix(id="gnina_pdbqt", label="Use the prepared PDBQT for GNINA", kind="apply",
                                          patch=[{"op": "add", "path": f"/engines/{idx}/reads_file", "value": "pdbqt"}])]))
    for engine, _, _, _ in engine_rows:
        if engine.id in UNVERIFIED_ENGINES:
            notices.append(_notice("X-NOT-VERIFIED", "info", f"Ligandry has no reference benchmark for {engine.name} presets. "
                                   "The card shows Not verified and omits the time estimate.", subject=Subject(kind="engine", id=engine.id), evidence="unverified"))
    if receptor is not None and not protein_unused:
        notices.append(_notice("X-REC-RIGID", "info", copy.PROTEIN_RIGID, subject=Subject(kind="target", id=receptor.id or receptor.name)))
    if audit_mode == "sample":
        notices.append(_notice("X-SAMPLED-AUDIT", "info", copy.SAMPLED_AUDIT.format(audited=len(audited_names), of=len(active), seed=draft.audit.seed)))

    # ---- engines: effective parameters, commands, honours ------------------------------------------
    free_counts = [r.free for r in rows if r.free is not None]
    engine_plans: List[EnginePlan] = []
    seeds: Dict[str, List[int]] = {}
    facts_engines: List[Tuple[str, str]] = []
    engine_methods: List[Tuple[str, str]] = []
    response_methods: List[Tuple[str, str]] = []                    # engines that predict a cell's response instead of docking
    commands: List[CommandDoc] = []
    any_chosen_engine = False
    per_engine_flex: Dict[str, PerEngineFlex] = {}
    per_engine_estimate: Dict[str, PerEngineEstimate] = {}
    sample_name = active[0].name if active else "<molecule>"
    for engine, ed, installed, message in engine_rows:
        pid = preset_id(ed.preset)
        seed_value, seed_status = _engine_seed(dhash, engine.id, ed.seed if ed.seed is not None else _seed_in(ed.params))
        params, buckets = effective_params(engine.id, pid, ed.params, seed_value, free_counts)
        if seed_status == "chosen":
            params["seed"] = seed_value                  # the first seed of the plan is the one the command gets, whichever of `seeds` and the parameters named one
        from_preset = preset_values(engine.id, pid, free_counts)
        device_key = getattr(engine, "device_param", None)
        device = _device_index(ed.device, engine)
        if device is not None and device_key:
            params[device_key] = device
        msa_from_answer = False
        if engine.id == "boltz2" and not params.get("msa"):          # the answer to the alignment question is what Boltz-2 is run with, not only a record of it
            answer = next((d.answered_by.option for d in decisions if d.id == f"msa_server:{engine.id}" and d.answered_by is not None), None)
            value = msa_of_answer(answer) or ("server" if ed.params.get("use_msa_server") else None)      # that setting is an explicit choice of the server
            if value:
                params["msa"], msa_from_answer = value, True
        seeds[engine.id] = _replicate_seeds(ed.seeds, seed_value, ed.replicates)
        own_blockers: List[Notice] = []                               # the plan's own checks of a seed and of the values a schema forbids
        out_of_range = [s for s in seeds[engine.id] if not 0 <= s <= SEED_MAX]
        if out_of_range:
            cat = _catalogue()
            own_blockers.append(_notice("E_SEED_RANGE", "blocker", cat.text("plan.E_SEED_RANGE.title", engine=engine.name, seed=out_of_range[0]),
                                        cause=cat.text("plan.E_SEED_RANGE.cause", max=f"{SEED_MAX:,}"), effect=cat.text("plan.E_SEED_RANGE.effect"),
                                        subject=Subject(kind="engine", id=engine.id),
                                        fixes=[Fix(id="engines", label="Open engine settings", kind="navigate", to="engines")]))
        for key, problem in param_problems(_schema_labels(engine), {k: v for k, v in params.items() if k != "seed"}):
            cat = _catalogue()
            own_blockers.append(_notice("E_PARAM_INVALID", "blocker", cat.text("plan.E_PARAM_INVALID.title", engine=engine.name, field=key),
                                        cause=cat.text("plan.E_PARAM_INVALID.cause", problem=problem), effect=cat.text("plan.E_PARAM_INVALID.effect"),
                                        subject=Subject(kind="engine", id=engine.id), id=f"E_PARAM_INVALID:{engine.id}:{key}",
                                        fixes=[Fix(id="engines", label="Open engine settings", kind="navigate", to="engines")]))
        rule_ctx = _rules.Context(
            params=dict(params), free_bonds=free_counts, ligand_atoms=[r.heavy_atoms for r in rows if r.heavy_atoms is not None],
            n_molecules=len(active), box_size=list(box.size) if box is not None else None,
            has_reference=bool((receptor is not None and receptor.has_reference) or draft.pocket.reference_file_id),
            receptor_chains=len(receptor.chains) if receptor is not None and receptor.chains else 1,
            receptor_chain_used=receptor.chains[0] if receptor is not None and receptor.chains else None,
            workers=ed.workers or 1, cpu_count=os.cpu_count(), online=not _settings.work_offline(),
            msa_choice=_rules.msa_choice_of(params) if engine.id == "boltz2" else None)
        engine_rules = _rule_notices(engine, rule_ctx, next(i for i, e in enumerate(draft.engines) if e.id == engine.id), seeds[engine.id])
        said = {n.id for n in engine_rules}                           # the engine's own check of its schema (`ligandry.engines.params`) says a value first, and in its own words
        named = {field for n in engine_rules if n.severity == "blocker" for field in _rules.RULE_META.get(n.code, {}).get("fields", ())}   # a rule that names the field says it with its fix
        for own in own_blockers:
            if (own.id in said or (own.code == "E_SEED_RANGE" and f"E_PARAM_INVALID:{engine.id}:seed" in said)
                    or (own.code == "E_PARAM_INVALID" and own.id.rsplit(":", 1)[-1] in named)):
                continue                                              # never the same blocker twice; the plan's seed check still covers an engine whose schema has no seed range
            notices.append(own)
        rule_blockers = {n.code for n in engine_rules if n.severity == "blocker"}
        if rule_blockers:                                             # the engine's own check of its settings and one of its rules can say the same thing: the rule says it with its fix
            notices[:] = [n for n in notices if not (n.code == "E_ENGINE_PARAMS" and n.subject is not None and n.subject.id == engine.id
                                                     and engine.rule_covers(n.title, rule_blockers))]
        notices.extend(engine_rules)                                  # blockers end up in `plan.blockers`, heads-ups in `plan.notices`
        formats = reads[engine.id]
        reads_file = formats[0] if formats else "smiles"
        honours = dict(HONOURS.get(engine.id, {}).get(reads_file) or (HONOURS.get(engine.id, {}).get("pdbqt") if formats else INTERNAL) or INTERNAL)
        counts = EngineCounts()
        flex_counts = PerEngineFlex(estimated=reads_file not in ("pdbqt",) and bool(formats))
        docked_free: List[int] = []                                 # the free bonds of the molecules this engine will dock: they set its time
        for row in rows:
            kind = row.cells.get(engine.id, ("pending", ""))[0]
            if kind in DOCKED_KINDS:
                counts.will_dock += 1
                if row.free is not None:
                    docked_free.append(row.free)
            if kind in ("ok", "supplied", "rigid"):
                flex_counts.ok += 1
            elif kind == "caution":
                counts.caution += 1
                flex_counts.caution += 1
            elif kind == "needs_you":
                counts.needs_decision += 1
                flex_counts.needs_you += 1
            elif kind == "ring_fixed":
                counts.changed += 1
                flex_counts.changed += 1
            elif kind == "decides":
                counts.engine_decides += 1
                flex_counts.engine_decides += 1
            elif kind == "skipped":
                counts.skipped += 1
                flex_counts.skipped += 1
            elif kind == "left_out":
                counts.excluded += 1
            elif kind == "blocked":
                counts.blocked += 1
                flex_counts.blocked += 1
            elif kind == "failed":
                counts.failed += 1
                flex_counts.failed += 1
            elif kind in ("pending", "later"):
                counts.pending += 1
                flex_counts.pending += 1
            elif kind == "will_fail":
                flex_counts.failed += 1
        per_engine_flex[engine.id] = flex_counts
        r = seconds_per_molecule(engine.id, pid, docked_free)       # by free-bond bucket: a peptide is not a drug-like molecule
        protein, molecule_line = copy.ENGINE_SENTENCES.get(engine.id, (copy.PROTEIN_RIGID, ""))
        n_docked = counts.will_dock or len(active)
        if r:
            basis = "measured on 31 drug-like molecules on the thesis protein (engine-params.md)"
            if r[2] != rate(engine.id, pid)[2]:                     # type: ignore[index]  some molecules fall in a bucket the preset only infers
                basis += ("; the molecules with 16 or more free bonds are timed from single peptides at 20 runs (engine-params.md 3.1.3), "
                          "which this preset was not measured on, and are not verified")
            estimate = EngineEstimate(seconds=Range(low=r[0] * n_docked * ed.replicates, high=r[1] * n_docked * ed.replicates),
                                      per_ligand_s=Range(low=r[0], high=r[1]), evidence=r[2], basis=basis)      # type: ignore[arg-type]
        else:
            estimate = EngineEstimate(seconds=None, per_ligand_s=None, evidence="unverified", basis=copy.NO_ESTIMATE)
        per_engine_estimate[engine.id] = PerEngineEstimate(seconds=estimate.seconds, per_ligand_s=estimate.per_ligand_s,
                                                           batches=None, evidence=estimate.evidence)
        blocked_by = next((n for n in notices if n.severity == "blocker" and n.subject and n.subject.kind in ("engine", "box")
                           and (n.subject.id == engine.id or n.subject.kind == "box") and "needs_grid_maps" in engine.capabilities
                           or (n.severity == "blocker" and n.subject and n.subject.kind == "engine" and n.subject.id == engine.id)), None)
        if not installed:
            status, reason = "not_installed", message or "not installed"
        elif blocked_by is not None:
            status, reason = "blocked", blocked_by.title
        elif any(engine.id in d.affects.engines for d in open_):
            status, reason = "needs_decision", f"{sum(1 for d in open_ if engine.id in d.affects.engines)} decision(s) concern this engine"
        else:
            status, reason = "ready", None
        if reads_file == "pdbqt":
            reads_reason = "Reads the prepared PDBQT with its torsion tree: the free bonds it moves are the audited ones."
        elif reads_file == "smiles":
            reads_reason = "Reads the SMILES; the engine decides how the molecule moves."
        else:
            reads_reason = copy.GNINA_SDF_NOTE if engine.id == "gnina" else f"Reads the {reads_file.upper()} file and perceives rotatable bonds itself."
        chosen = ed.params
        if engine.id == "boltz2" and affinity_derived:
            chosen = {k: v for k, v in ed.params.items() if k != "predict_affinity"}
        if msa_from_answer:
            chosen = {**chosen, "msa": params["msa"]}                 # the person's answer, shown as chosen
        effective = _effective(engine, params, chosen, from_preset, seed_status, device_key)
        if engine.id == "boltz2" and affinity_derived:
            effective["predict_affinity"].provenance = "derived"
        diff = [{"key": k, "preset": from_preset[k], "value": v} for k, v in chosen.items() if k in from_preset and from_preset[k] != v]
        command = _command(engine, params, box)
        band_values = bucket_settings(engine.id, pid, buckets)       # the bands run different values: each band's batches run their own command
        for i, bucket in enumerate(buckets if band_values else []):
            bucket["command"] = _command(engine, bucket_overlay(params, band_values["bucket_params"], i), box)
        engine_plans.append(EnginePlan(
            id=engine.id, name=engine.name, use=True, installed=installed, status=status, reason=reason,   # type: ignore[arg-type]
            preset=PresetDoc(id=pid, name=PRESET_NAMES[pid], diff=diff),                                   # type: ignore[arg-type]
            effective_params=effective, params=params,
            workers=ed.workers or 1, batch_size=ed.batch_size,
            batch_rule="sized so a batch lasts a few minutes" if ed.batch_size is None else f"{ed.batch_size} molecules per batch",
            timeout_s=ed.timeout_s, buckets=[Bucket(**b) for b in buckets] or None, command=command, honours=honours,
            limits=_limits_model(limits_by_engine.get(engine.id)), reads_file=reads_file, reads_file_reason=reads_reason,   # type: ignore[arg-type]
            count_basis="n/a" if not formats else ("estimated" if reads_file != "pdbqt" else "engine"),
            device=DeviceDoc(id=ed.device, index_for_engine=device, name=None), seeds=seeds[engine.id], seed=seed_value,
            replicates=ed.replicates, protein=protein, molecule=molecule_line, counts=counts, estimate=estimate, rules=engine_rules,
            evidence="unverified" if engine.id in UNVERIFIED_ENGINES else "estimate",
            seconds_per_molecule=estimate.per_ligand_s, quality_bands=_bands_model(bands.get(engine.id))))
        commands.append(CommandDoc(engine=engine.id, argv=command, cwd=None, env=sorted(engine.environment(ctx.prefix)) if installed else [],
                                   sample_ligand=sample_name))
        role = PRESET_NAMES[pid] if engine.id != "gnina" else ("re-scoring" if ed.params.get("cnn_scoring", "rescore") == "rescore" else PRESET_NAMES[pid])
        facts_engines.append((engine.name, role))
        (response_methods if "cell_response" in engine.capabilities else engine_methods).append(
            (engine_label(engine, engine_versions.get(f"engine:{engine.id}")),             # what sets the search, not only what was chosen
             f"{PRESET_NAMES[pid]}: " + _search_text(engine, params, buckets, band_values, audit_mode == "sample")))
        any_chosen_engine = any_chosen_engine or pid != "balanced" or bool(chosen)

    # ---- flexibility summary ----------------------------------------------------------------------
    audited_rows = [r for r in rows if r.free is not None]
    frees = [r.free for r in audited_rows]
    histogram = Histogram(edges=list(range((max(frees) + 2) if frees else 1)), counts=[0] * ((max(frees) + 1) if frees else 0))
    for f in frees:
        histogram.counts[f] += 1
    changed_from_defaults = [k for k in ("amides", "macrocycles", "macrocycle_allow_aromatic_cut", "polar_h_rotors", "symmetric_tops", "esters", "ring_opening")
                             if flex.get(k) != DEFAULT_FLEXIBILITY[k]] + (["freeze"] if flex["freeze"] else []) + (["mode"] if flex["mode"] != "flexible" else [])
    rules_changed = len([k for k in changed_from_defaults if k != "mode"])
    frozen_by_user = sum(r.frozen_by_user for r in rows)
    rigid_bodies = sum(1 for r in rows if r.rigid_choice or any(kind == "rigid" for kind, _ in r.cells.values()))
    chemistry_rigid = sum(1 for r in rows if r.free == 0 and not r.candidates and not r.supplied)
    needs_you = len(open_)
    mode_shown = flex["mode"] if ack_ok or flex["mode"] != "rigid" else "custom"
    head, clause = headline(len(active), mode_shown, statistics.median(frees) if frees else None, max(frees) if frees else None,
                            rigid_bodies, needs_you, frozen_by_user, rules_changed, len(audited_rows),
                            "default" if is_default_flexibility(flex) else "chosen")
    # What happens to the molecules the audit did not check is what the Decision was answered with, by the draft or by a named Policy: the run reads
    # this (`planner.remainder_policy_of`), so a Policy's answer has to be here too. Without a Decision (a full audit) it is whatever the draft holds.
    remainder_decision = next((d for d in decisions if d.id == "over_limit_remainder" and d.answered_by is not None), None)
    remaining_policy = (remainder_decision.answered_by.option if remainder_decision is not None
                        else answers.get("over_limit_remainder").option if answers.get("over_limit_remainder") else draft.over_limit_remainder)
    audit_doc = AuditDoc(status=audit_status, job_id=job.id if job else None, audited=len(audited_names), of=len(active),   # type: ignore[arg-type]
                         method="full" if audit_mode == "full" else SAMPLE_METHOD,                                       # type: ignore[arg-type]
                         seed=draft.audit.seed if audit_mode == "sample" else None, remaining_policy=remaining_policy,
                         seconds=audit_seconds(job), message=audit_message,
                         pending=len([r for r in rows if r.state == "pending"]), failed=len(failures))
    conformer_text = (f"your 3D file, or ETKDGv3 seed {seed} + {'MMFF94' if optimize else 'no minimisation'}" if conformer.method == "file_or_build"
                      else f"ETKDGv3 seed {seed} + {'MMFF94' if optimize else 'no minimisation'} for every molecule")
    band_engine = next((e.id for e, _, _, _ in engine_rows if bands.get(e.id) and reads[e.id]), None)
    gnina_input = None
    if gnina_row is not None:
        gnina_input = GninaInput(effective="sdf" if gnina_sdf else "pdbqt",
                                 reason=copy.GNINA_SDF_NOTE if gnina_sdf else "The effective flexibility settings differ from plain defaults, "
                                 "or you asked for it: GNINA reads the audited PDBQT so the bonds it moves are the audited ones.")
    flex_plan = FlexPlan(options={**flex, "meeko": (versions or {}).get("meeko"), "rdkit": (versions or {}).get("rdkit"), "gnina_input": draft.flexibility.gnina_input},
                         changed_from_defaults=changed_from_defaults, headline=head, headline_plain=plain(head), mode=flex["mode"],
                         ack=ack if ack_ok else None, stamp="rigid_body" if ack_ok and rigid_requested else None, histogram=histogram,
                         median=statistics.median(frees) if frees else None, max=max(frees) if frees else None, rigid_bodies=rigid_bodies,
                         chemistry_rigid=chemistry_rigid, supplied=sum(1 for r in rows if r.supplied), needs_decision=needs_you,
                         flagged=sum(1 for r in rows if r.flags), quality_bands=_bands_model(bands.get(band_engine)) if band_engine else None,
                         limits={eid: _limits_model(lim) for eid, lim in limits_by_engine.items() if lim},
                         per_engine=per_engine_flex, not_sampled=copy.NOT_SAMPLED, audit=audit_doc, gnina_input=gnina_input,
                         rules_changed=rules_changed, frozen_by_user=frozen_by_user, per_bond_kcal=AD4_TORSIONAL_KCAL_PER_BOND,
                         conformer=conformer_text)

    # ---- steps and estimates ----------------------------------------------------------------------
    steps: List[Step] = []
    total_low, total_high, total_known = 0.0, 0.0, True
    disk_mb = 0.0
    if receptor is not None:
        reused_receptor = receptor.prepared_sha is not None
        protein_detail = ("Coordinates, charges and atom types kept from the supplied PDBQT." if receptor.as_supplied
                          else f"hydrogens {'kept' if draft.target.hydrogens == 'keep' else 'added at pH ' + str(draft.target.ph) if draft.target.hydrogens == 'add' else 'kept when the file has them, else added at pH ' + str(draft.target.ph)}")
        steps.append(Step(id="prepare_receptor", title="Use prepared protein" if receptor.as_supplied else "Prepare the protein",
                          seconds=Range(low=0 if reused_receptor else 5, high=1 if reused_receptor else 90),
                          evidence="estimate", reuse="already prepared: reused" if reused_receptor else None,
                          detail=protein_detail))
        total_low, total_high = total_low + (0 if reused_receptor else 5), total_high + (1 if reused_receptor else 90)
    maps_engines = [e for e, ed, _, _ in engine_rows if "needs_grid_maps" in e.capabilities and not ed.params.get("maps_fld")]
    reuse: Dict[str, Any] = {"prepared_ligands": len(cached), "maps": {"cached": False, "key": None}}
    for eid, sha in supplied_grids.items():
        steps.append(Step(id="supplied_maps", engine=eid, title="Use supplied AutoGrid maps",
                          seconds=Range(low=0, high=0), evidence="measured_here",
                          detail=f"SHA-256 of the field and its referenced files · {sha}"))
    if maps_engines and box is not None:
        spec = GridSpec.from_box(box, draft.pocket.spacing)
        volume = spec.size[0] * spec.size[1] * spec.size[2]
        maps_seconds = MAPS_SECONDS_PER_A3 * volume
        disk_mb += MAPS_MB_PER_A3_PER_TYPE * volume * 10
        key = None
        prepared_pdbqt = receptor.prepared_path if receptor and receptor.prepared_path else (receptor.path if receptor and receptor.path.suffix.lower() == ".pdbqt" else None)
        if prepared_pdbqt is not None and Path(prepared_pdbqt).is_file():
            key = grid_key(Path(prepared_pdbqt), spec, DEFAULT_LIGAND_TYPES)
        reused_maps = bool(key) and (ctx.prefix / "cache" / "grids" / key).is_dir()
        reuse["maps"] = {"cached": reused_maps, "key": key if reused_maps else None}
        steps.append(Step(id="build_maps", engine=maps_engines[0].id, title="Build maps",
                          seconds=Range(low=0 if reused_maps else maps_seconds * 0.7, high=1 if reused_maps else maps_seconds * 1.5),
                          evidence="estimate", reuse="maps for this protein and box exist: reused" if reused_maps else None))
        total_low, total_high = total_low + (0 if reused_maps else maps_seconds * 0.7), total_high + (1 if reused_maps else maps_seconds * 1.5)
    remaining = max(0, len(active) - len(cached))
    measured = [r.prep_seconds for r in rows if r.prep_seconds]
    if measured and len(measured) >= 5:
        per = statistics.median(measured)
        prep_range, prep_evidence = (per * 0.7 * remaining, per * 1.5 * remaining), "measured_here"
    else:
        prep_range, prep_evidence = (PREP_SECONDS_DEFAULT[0] * remaining, PREP_SECONDS_DEFAULT[1] * remaining), "estimate"
    steps.append(Step(id="prepare_ligands", title=f"Prepare {fmt_molecules(len(active))}", seconds=Range(low=prep_range[0], high=prep_range[1]),
                      evidence=prep_evidence, reuse=f"{len(cached):,} already prepared and audited" if cached else None))   # type: ignore[arg-type]
    total_low, total_high = total_low + prep_range[0], total_high + prep_range[1]
    disk_mb += 0.01 * len(active)
    for ep in engine_plans:
        n_docked = ep.counts.will_dock or len(active)
        if ep.estimate.seconds is not None:
            steps.append(Step(id="dock", engine=ep.id, title=f"Dock: {ep.name}", seconds=ep.estimate.seconds, evidence=ep.estimate.evidence))
            total_low, total_high = total_low + ep.estimate.seconds.low, total_high + ep.estimate.seconds.high
        else:
            steps.append(Step(id="dock", engine=ep.id, title=f"Dock: {ep.name}", seconds=None, evidence="unverified", detail=copy.NO_ESTIMATE))
            total_known = False
        disk_mb += OUTPUT_MB_PER_RESULT * n_docked * ep.replicates
    steps.append(Step(id="rank", title="Rank and save", seconds=Range(low=2, high=30), evidence="estimate"))
    total_low, total_high = total_low + 2, total_high + 30
    # the total is as sure as its least sure part: a dock step the preset only infers (peptides in a bucket it was not measured on) is not verified
    total_evidence = "estimate" if total_known and not any(s.evidence == "unverified" for s in steps if s.seconds is not None) else "unverified"
    estimates = Estimates(seconds=Range(low=total_low, high=total_high) if total_known and engine_plans else None, disk_bytes=int(disk_mb * 1_000_000),
                          disk_mb=round(disk_mb, 1), vram_bytes=None, vram_mb=None, evidence=total_evidence,       # type: ignore[arg-type]
                          per_engine=per_engine_estimate)

    # ---- the Sentence -----------------------------------------------------------------------------
    removed_phrases: List[str] = []
    kept: List[str] = []
    selected_waters: List[str] = []
    if receptor is not None:
        water_choice = receptor.water_choice if receptor.id else draft.target.waters
        if water_choice == "selected":
            selected_waters = list(receptor.selected_waters if receptor.id else draft.target.selected_waters)
        hetero_answers = receptor.hetero_choices if receptor.as_supplied else {**receptor.hetero_choices, **draft.target.hetero}
        removed_groups = [g for g, choice in sorted(hetero_answers.items()) if choice == "remove"]
        kept = [g for g, choice in sorted(hetero_answers.items()) if choice == "keep"]
        if receptor.waters:
            (kept if water_choice in ("keep", "selected") else removed_phrases).append(
                "selected waters" if water_choice == "selected" else "waters"
            )
        if receptor.additives:
            (kept if receptor.as_supplied or draft.target.additives == "keep" else removed_phrases).extend(receptor.additives)
        if removed_groups:
            removed_phrases.append(", ".join(removed_groups))
    seed_values = {ep.seed for ep in engine_plans if ep.seed is not None}
    shared_seed = next(iter(seed_values)) if len(seed_values) == 1 else None
    policy_texts = []
    for applied in policies_applied:
        kind = next((d.kind for d in decisions if d.id == applied["decision_id"]), "")
        if kind in ("over_limit", "over_limit_remainder"):
            policy_texts.append(f"Over-limit molecules: {applied['option'].replace('_', ' ')} (your policy '{applied['policy_name']}').")
        else:
            policy_texts.append(f"{kind.replace('_', ' ').capitalize()}: {applied['option'].replace('_', ' ')} (your policy '{applied['policy_name']}').")
    remainder = None
    if audit_mode == "sample":
        answer = next((d.answered_by for d in decisions if d.id == "over_limit_remainder" and d.answered_by), None)
        # what the run does with each answer (`runner.Campaign._run_engine`), in the words of the answer and nothing the run does not do; the question
        # is about free bonds (`copy.REMAINDER_QUESTION`), the one limit the run checks before it hands a molecule to the engine
        handling = {"skip_and_list": "skipped and listed for the engine whose limit they exceed",
                    "fail_visibly": "failed visibly, with the engine's own refusal"}.get(answer.option) if answer else None
        if handling:
            remainder = "Molecules found over an engine's free-bond limit while preparing: " + handling + "."
    # an engine that never reads the protein changes nothing for the others: only when every engine is like that is the protein "not used"
    protein_modes = {getattr(e, "protein_treatment", "rigid") for e, _, _, _ in engine_rows} - {"not_used"}
    if protein_unused:
        protein_treatment = copy.PROTEIN_NOT_USED
    elif protein_modes == {"predicted"}:
        protein_treatment = "The protein is predicted together with each ligand."
    elif protein_modes == {"moves"}:
        protein_treatment = "The protein can move during coordinate prediction."
    elif protein_modes & {"predicted", "moves"}:
        protein_treatment = "Protein treatment varies by engine."
    else:
        protein_treatment = copy.PROTEIN_RIGID
    prep_ph = (
        receptor.ph if receptor is not None and not receptor.as_supplied
        and (receptor.hydrogens == "added" or (receptor.hydrogens == "auto" and receptor.hydrogens_will_add is not False and draft.target.hydrogens != "keep"))
        else None
    )
    facts = {"n": len(active), "flex_clause": clause, "needs_box": needs_box_any, "chains": f"chains {join_names(receptor.chains)}" if receptor and receptor.chains else None,
             "receptor": receptor.name if receptor else None, "box": (box.size, box.center) if box else None, "engines": facts_engines,
             "protein": protein_treatment, "removed": removed_phrases, "kept": kept, "selected_waters": selected_waters, "seed": shared_seed,
             "seed_status": "chosen" if any(ed.seed is not None or _seed_in(ed.params) is not None for ed in draft.engines) else "default",
             "estimate": (total_high, total_evidence) if total_known and engine_plans else None, "policies": policy_texts, "remainder": remainder,
             "engines_status": "chosen" if any_chosen_engine else "default", "rigid_ack": ack_ok and rigid_requested,
             "hetero_status": "decision" if any(d.kind == "hetero_group" for d in open_) else ("chosen" if (draft.target.hetero or (receptor and receptor.hetero_choices)) else "default"),
             "tools": versions, "conformer": conformer_text, "flex_text": _flex_text(flex), "spacing": draft.pocket.spacing,
             "protein_prep": "prepared PDBQT used as supplied" if receptor and receptor.as_supplied else None,
             "prep_ph": prep_ph, "prep_tools": dict(receptor.tool_versions) if receptor else {}, "histidine_overrides": dict(receptor.histidines) if receptor else {},
             "supplied_ligands": len(supplied_all) if supplied_answer and supplied_answer.option == "dock_as_is" else 0,
             "supplied_grids": supplied_grids, "engine_methods": engine_methods, "response_methods": response_methods, "cell_only": cell_only,
             "metal_treatments": metal_treatments, "na_tz_retype": na_tz.facts if na_tz is not None else None}
    tokens, sentence_plain = sentence(facts, "future")
    _, sentence_past = sentence(facts, "past")

    # ---- validity, readiness, the Start label -----------------------------------------------------
    blockers = [n for n in notices if n.severity == "blocker"]
    others = [n for n in notices if n.severity != "blocker"]
    valid = not blockers and receptor is not None and bool(active) and bool(engine_rows)
    audit_ready = audit_doc.status in ("complete", "sampled")
    remainder_ok = audit_mode != "sample" or not any(d.id == "over_limit_remainder" and d.answered_by is None for d in decisions)
    can_start = valid and not open_ and audit_ready and remainder_ok and all(inst for _, _, inst, _ in engine_rows) and not failures
    skipped_for: Dict[str, int] = {}
    for row in rows:
        for eid, (kind, _) in row.cells.items():
            if kind == "skipped":
                skipped_for[eid] = skipped_for.get(eid, 0) + 1
    if can_start:
        label = f"Start screening {fmt_molecules(len(active))}"
        if skipped_for:
            label += " (" + "; ".join(f"{n} will be skipped for {engine_names.get(eid, eid)}" for eid, n in skipped_for.items()) + ")"
        else:
            label += f" · {len(engine_plans)} engine{'s' if len(engine_plans) != 1 else ''}"
            if estimates.seconds:
                label += f" · about {fmt_duration(estimates.seconds.high)}" + (" (not verified)" if estimates.evidence == "unverified" else "")
    elif audit_doc.status == "running":
        label = "Checking the plan..."
    else:
        parts = []
        if open_:
            parts.append(f"{len(open_)} decision{'s' if len(open_) != 1 else ''} to make")
        missing_engines = [e.name for e, _, inst, _ in engine_rows if not inst]
        if missing_engines:
            parts.append(f"{len(missing_engines)} engine{'s' if len(missing_engines) != 1 else ''} missing")
        for b in blockers:
            if b.code not in ("E_ENGINE_NOT_INSTALLED",):
                parts.append(b.title.rstrip("."))
        if audit_doc.status == "failed" and active:
            parts.append("the molecules could not be audited")
        if failures and not open_:
            parts.append(f"{len(failures)} molecule{'s' if len(failures) != 1 else ''} could not be prepared")
        label = "Start blocked: " + (", ".join(parts) if parts else "the plan is not complete")
    readiness = _readiness(receptor, box, needs_box_any, active, engine_rows, open_, blockers, audit_doc, failures, decisions, estimates)

    redock_available = bool((receptor and receptor.has_reference) or draft.pocket.reference_file_id)
    if redock_available:
        redock_doc: Dict[str, Any] = {"available": True, "seconds": (receptor.redock or {}).get("seconds") if receptor else 20, "reason": None}
        if receptor and receptor.redock:
            redock_doc["result"] = receptor.redock
    else:
        redock_doc = {"available": False, "seconds": None, "reason": "No reference molecule in this plan."}

    plan = Plan(
        plan_id=plan_id, plan_hash=plan_hash, draft_id=draft.id, draft_hash=dhash, created_at=now(), created=now(), valid=valid,
        can_start=can_start, start_label=label, blockers=blockers, notices=others, decisions=decisions, sentence=tokens,
        sentence_plain=sentence_plain, sentence_past=sentence_past, readiness=readiness,
        target=_target_doc(receptor, draft, copy.PROTEIN_NOT_USED if protein_unused else copy.PROTEIN_RIGID) if receptor else None,
        box=_box_doc(box, draft) if box else None, box_check=None,
        molecules=PlanMolecules(library_id=draft.molecules.library_id, name=mol_ref.name, sha256=mol_ref.sha256, total=set_total,
                                selected=len(active), selection=draft.molecules.selection or {"kind": "all", "count": len(active), "total": set_total,
                                                                                               "names": None, "filter": None, "q": None, "n": None, "seed": None, "recorded": True},
                                controls=list(draft.molecules.controls), supplied_pdbqt=len(supplied_all), shape=draft.molecules.shape,
                                shape_seed=draft.molecules.shape_seed, protonation_note=PROTONATION_NOTE, drawn_neutral=len(neutral_ionisable)) if (ligands or draft.molecules.library_id) else None,
        engines=engine_plans, flexibility=flex_plan, steps=steps, estimates=estimates, reuse=reuse,
        reproducibility=Reproducibility(versions={**(versions or {}), **engine_versions},
                                        limits={eid: _limits_model(lim) for eid, lim in limits_by_engine.items() if lim},
                                        hashes={"receptor": receptor.sha256 if receptor else None, "prepared_receptor": receptor.prepared_sha if receptor else None,
                                                "library": mol_ref.sha256, "options": okey,
                                                **{f"supplied_maps:{eid}": sha for eid, sha in supplied_grids.items()},
                                                **({"na_tz_retype": na_tz.doc.retype.sha256} if na_tz is not None and na_tz.retype else {})}, seeds=seeds,
                                        device={"id": d, "name": d} if (d := next((ed.device for _, ed, _, _ in engine_rows if ed.device), None)) else None),
        policies_applied=policies_applied, commands=commands, methods=methods(facts),
        trust_checks=TrustChecksDoc(redock=redock_doc,
                                    controls=len(draft.molecules.controls),
                                    controls_first=bool(draft.trust_checks.controls_first),
                                    pilot=draft.trust_checks.pilot),
        legacy=ctx.legacy, name=draft.name,
        inputs={"receptor": InputRef(kind="receptor", id=receptor.id, name=receptor.name, sha256=receptor.sha256) if receptor else InputRef(kind="receptor"),
                "molecules": mol_ref}, seeds=seeds, audit=audit_doc, na_tz=na_tz.doc if na_tz is not None else None)
    ledger = [ledger_row(r, plan_id).model_dump() for r in rows]
    private = {"receptor_path": str(receptor.path) if receptor else None,
               "receptor_path_sha256": file_sha(receptor.path) if receptor and Path(receptor.path).is_file() else None,
               "prepared_receptor_path": str(receptor.prepared_path) if receptor and receptor.prepared_path else None,
               "prepared_receptor_sha256": (file_sha(receptor.prepared_path) if receptor and receptor.prepared_path and Path(receptor.prepared_path).is_file()
                                            else None),            # the file the engines read: the gate compares it when the run starts
               "receptor_id": receptor.id if receptor else None, "library_id": draft.molecules.library_id,
               "ligands": [{"name": l.name, "smiles": l.smiles, "sequence": l.sequence, "path": str(l.path) if l.path else None,
                            "files": {f: str(p) for f, p in l.files.items()}} for l in ligands],
               "ligand_dir": str(directory), "set_hash": set_key, "options_key": okey, "flexibility": flex, "overrides": overrides,
               "seed": seed, "optimize": optimize, "reads_file": {e.id: (reads[e.id][0] if reads[e.id] else "smiles") for e, _, _, _ in engine_rows},
               "left_out": left_out, "audit_mode": audit_mode, "scope": [l.name for l in scope],
               "skips": {ep.id: {r.name: r.cells[ep.id][1] for r in rows if r.cells.get(ep.id, ("", ""))[0] in ("skipped", "left_out")} for ep in engine_plans},
               "engine_params": {ep.id: ep.params for ep in engine_plans}, "box": {"center": list(box.center), "size": list(box.size)} if box else None,
               "ph": draft.target.ph, "spacing": draft.pocket.spacing, "controls": list(draft.molecules.controls), "control_roles": control_roles,
               "controls_first": bool(draft.trust_checks.controls_first), "redock": bool(draft.trust_checks.redock),
               "keep_waters": (receptor.water_choice in ("keep", "selected")) if receptor else (draft.target.waters in ("keep", "selected")),
               "histidines": dict(receptor.histidines) if receptor else {},
               "needs_audit": needs_audit, "versions": versions, "supplied_grids": supplied_grids,
               "retype": dict(na_tz.retype) if na_tz is not None else {},
               "retype_rule": draft.molecules.retype_rule if na_tz is not None else None}
    return plan, ledger, private


def _bands_model(band: Optional[dict]) -> Optional[QualityBands]:
    if not band:
        return None
    return QualityBands(caution_torsions=band["caution"], unreliable_torsions=band["unreliable"],
                        source="the engine's README and the owner's seed-to-seed measurement", evidence=band["evidence"])


def _readiness(receptor, box, needs_box: bool, active, engine_rows, open_, blockers, audit_doc: AuditDoc, failures, decisions, estimates) -> Dict[str, Readiness]:
    def r(status: str, text: str) -> Readiness:
        return Readiness(status=status, text=text)                   # type: ignore[arg-type]
    target_open = [d for d in open_ if d.step == "target"]
    out: Dict[str, Readiness] = {}
    if receptor is None:
        out["target"] = r("missing", "No protein chosen yet.")
    elif target_open:
        out["target"] = r("needs_you", f"{len(target_open)} decision{'s' if len(target_open) != 1 else ''} about the protein.")
    elif engine_rows and all(getattr(e, "protein_treatment", "rigid") == "not_used" for e, _, _, _ in engine_rows):
        out["target"] = r("ok", f"{receptor.name}: not used by the chosen engines.")
    else:
        out["target"] = r("ok", f"{receptor.name}: held rigid.")
    if any(b.code in ("ADG-BOX-MAX", "ADG-SPACING") for b in blockers):
        out["pocket"] = r("blocked", next(b.title for b in blockers if b.code in ("ADG-BOX-MAX", "ADG-SPACING")))
    elif box is None and needs_box:
        out["pocket"] = r("missing", "No pocket chosen yet.")
    elif box is None:
        out["pocket"] = r("note", "No box needed by the chosen engines.")
    else:
        out["pocket"] = r("ok", f"{box.size[0]:.1f} × {box.size[1]:.1f} × {box.size[2]:.1f} Å box.")
    mol_open = [d for d in open_ if d.step in ("molecules", "flexibility") and d.kind in ("supplied_pdbqt", "rigid_body_found", "prep_failed")]
    if not active:
        out["molecules"] = r("missing", "No molecules yet.")
    elif mol_open:
        out["molecules"] = r("needs_you", f"{len(mol_open)} decision{'s' if len(mol_open) != 1 else ''} about supplied or failed molecules.")
    elif failures:
        out["molecules"] = r("note", f"{len(failures)} molecule{'s' if len(failures) != 1 else ''} could not be prepared.")
    else:
        out["molecules"] = r("ok", f"{fmt_molecules(len(active))}.")
    missing_engines = [e.name for e, _, inst, _ in engine_rows if not inst]
    engine_open = [d for d in open_ if d.kind in ("over_limit", "engine_cannot_honour", "msa_server", "box_conflict")]
    if not engine_rows:
        out["engines"] = r("missing", "No engine chosen yet.")
    elif missing_engines:
        out["engines"] = r("blocked", f"Not installed: {', '.join(missing_engines)}.")
    elif engine_open:
        out["engines"] = r("needs_you", f"{len(engine_open)} decision{'s' if len(engine_open) != 1 else ''} about the engines.")
    else:
        out["engines"] = r("ok", ", ".join(e.name for e, _, _, _ in engine_rows) + ".")
    flex_open = [d for d in open_ if d.kind in ("rigid_ack", "over_limit_remainder")]
    if audit_doc.status == "running":
        out["flexibility"] = r("note", audit_doc.message or "Auditing the molecules.")
    elif audit_doc.status == "failed":
        out["flexibility"] = r("blocked", audit_doc.message or "The molecules could not be audited.")
    elif flex_open:
        out["flexibility"] = r("needs_you", f"{len(flex_open)} decision{'s' if len(flex_open) != 1 else ''} about how the molecules move.")
    else:
        out["flexibility"] = r("ok", f"{audit_doc.audited:,} of {audit_doc.of:,} molecules audited.")
    out["disk"] = r("note", f"About {estimates.disk_mb:g} MB of output (estimate). Free space is not checked here.")
    out["gpu"] = r("note", "GPU use is checked when the engine starts (its self-test is on the Engines page).")
    needs_net = any(d.kind == "msa_server" for d in decisions)
    out["network"] = r("note" if needs_net else "ok", "Boltz-2's alignment may contact api.colabfold.com." if needs_net else "Nothing in this plan needs the internet.")
    return out


def _flex_text(flex: dict) -> str:
    if flex["mode"] == "rigid":
        return "rigid bodies (your choice)"
    changed = [f"{k} {v}" for k, v in flex.items() if k not in ("mode", "freeze") and v != DEFAULT_FLEXIBILITY[k]]
    if flex["freeze"]:
        changed.append(f"{len(flex['freeze'])} freeze rule(s)")
    return "Meeko defaults (amides frozen, large rings opened, polar-H rotors free)" if not changed else ", ".join(changed)


def _apply_cells(rows: List[_Row], decisions: List[Decision], names: Dict[str, str]) -> None:
    """Turn answered Decisions into the words of the per-engine status cells (UX_SPEC 5.5)."""
    for decision in decisions:
        if decision.answered_by is None:
            continue
        option = decision.answered_by.option
        affected = set(decision.affected or decision.ligands)       # every molecule it is about; `ligands` is only the short list a page shows
        for row in rows:
            if decision.kind == "over_limit" and row.name in affected:
                for eid in decision.affects.engines:
                    if option == "skip_engine":
                        row.cells[eid] = _cell("skipped")
                    elif option == "fail_visibly":
                        what = decision.id.split(":")[2] if decision.id.count(":") == 2 else "free bonds"
                        limit = decision.question.split("The limit here is ")[-1].split(" ")[0] if "The limit here is " in decision.question else "the limit"
                        row.cells[eid] = _cell("will_fail", n=row.free if what == "free bonds" else row.atoms, what=what, limit=limit)
                if option == "skip_all":
                    row.cells = {eid: _cell("skipped") for eid in row.cells}
            elif decision.kind == "engine_cannot_honour" and row.name in affected:
                for eid in decision.affects.engines:
                    if option == "run_with_change":
                        row.cells[eid] = _cell("ring_fixed", engine=names.get(eid, eid)) if eid == "gnina" else _cell("decides")
                    elif option == "skip_engine":
                        row.cells[eid] = _cell("skipped")
            elif decision.kind == "supplied_pdbqt" and row.name in affected:
                for eid, (kind, _) in list(row.cells.items()):
                    if kind == "needs_you" and f"over_limit:{eid}" not in row.decision_ids:
                        row.cells[eid] = {"dock_as_is": _cell("supplied"), "re_prepare": _cell("pending"), "leave_out": _cell("left_out")}[option]
            elif decision.kind == "rigid_body_found" and row.name in affected:
                for eid, (kind, _) in list(row.cells.items()):
                    if kind == "needs_you" and f"over_limit:{eid}" not in row.decision_ids:
                        row.cells[eid] = {"dock_rigid": _cell("rigid"), "re_prepare": _cell("pending"), "leave_out": _cell("left_out")}[option]
                if option == "dock_rigid":
                    row.rigid_choice = True
            elif decision.kind == "prep_failed" and row.name in affected and option == "leave_out":
                row.cells = {eid: _cell("left_out") for eid in row.cells}
                row.state = "left_out"
