"""Compute the immutable Plan of a draft: the one authority on what is valid and what will happen (UX_SPEC 4.6, 11.4, L11).

`compute_plan` validates the draft, resolves its inputs, reads or starts the flexibility audit, checks every molecule
against every engine's probed limits, raises Decisions (never answering one itself) and writes the Sentence, the steps,
the estimates and the per-engine effective parameters. Everything a page shows about a screen before Start is in the
returned Plan and ledger; the browser computes nothing (FX-13).
"""

from __future__ import annotations

import hashlib
import json
import random
import statistics
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from ..engines import REGISTRY, BatchEngine, BatchSpec, Box, Engine, JobSpec, Ligand
from ..installer import get_home
from ..prep.grid import GridSpec, grid_key
from ..prep.ligands import tool_versions, worker_python, worker_script
from ..prep.meeko_worker import AD4_TORSIONAL_KCAL_PER_BOND, DEFAULT_FLEXIBILITY, effective_flexibility, is_default_flexibility
from ..prep.stage import engine_file_formats
from ..prep.tools import PrepError
from . import copy, decisions as D
from .audit import (FULL_AUDIT_MAX, SAMPLE_METHOD, AuditJob, JOBS, cached_audits, expected_for, ligand_dir, options_key,
                    set_hash, start_audit, stratified_sample)
from .limits import MAX_SPACING, QUALITY_BANDS, Limits, engine_limits
from .models import (Ack, AuditState, Bucket, Completeness, Decision, Draft, EnginePlan, Estimates, Fix, FlexPlan, InputRef,
                     LedgerRow, LimitsModel, Notice, Plan, Range, SentenceToken, StatusCounts, Step, Subject, RIGID_ACK_TEXT_VERSION)
from .policies import PolicyStore, apply_policies
from .presets import PRESET_NAMES, effective_params, rate
from .sentence import fmt_duration, headline, join_names, methods, plain, sentence
from .store import content_hash

BIG_BOX_EDGE = 60.0                     # above this edge AutoGrid takes minutes and scores change meaning (UX_SPEC 4.2, [N])
MAPS_SECONDS_PER_A3 = 9.0 / 27000       # 30 A box: 9 s on the thesis protein [N]
MAPS_MB_PER_A3_PER_TYPE = 4.0 / 27000   # 36 MB for 9 maps of a 30 A box [N]
OUTPUT_MB_PER_RESULT = 0.06
PREP_SECONDS_DEFAULT = (0.5, 3.0)       # small molecules and short peptides; long peptides are measured from the audit
HONOURS: Dict[str, Dict[str, Dict[str, str]]] = {   # engine -> reads_file -> request -> honoured | changed | n/a (UX_SPEC 5.8)
    "autodock-gpu": {"pdbqt": {"free_bonds": "honoured", "opened_rings": "honoured", "frozen_bonds": "honoured", "rigid_body": "honoured"}},
    "gnina": {"pdbqt": {"free_bonds": "honoured", "opened_rings": "changed", "frozen_bonds": "honoured", "rigid_body": "honoured"},
              "sdf": {"free_bonds": "changed", "opened_rings": "changed", "frozen_bonds": "changed", "rigid_body": "changed"}},
    "vina-gpu": {"pdbqt": {"free_bonds": "honoured", "opened_rings": "changed", "frozen_bonds": "honoured", "rigid_body": "honoured"}},
}
INTERNAL = {"free_bonds": "n/a", "opened_rings": "n/a", "frozen_bonds": "n/a", "rigid_body": "n/a"}
UNVERIFIED_ENGINES = {"vina-gpu", "boltz2", "dynamicbind"}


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


def file_sha(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def default_receptor_resolver(target) -> Optional[ReceptorInfo]:
    """The legacy path, or a receptor saved by the receptors API under `<data dir>/receptors/<id>/` (B4's store: an
    `index.json` naming the file, else the first structure file). Chains and hetero groups come from `index.json`."""
    if target.receptor_id:
        d = get_home() / "receptors" / target.receptor_id
        index = d / "index.json"
        info: Dict[str, Any] = json.loads(index.read_text()) if index.is_file() else {}
        path = d / info["file"] if info.get("file") else next((p for p in sorted(d.glob("*")) if p.suffix.lower() in (".pdb", ".pdbqt", ".cif")), None)
        if path is None or not path.is_file():
            return None
        return ReceptorInfo(path, info.get("name", path.name), file_sha(path), target.receptor_id, info.get("chains", []),
                            info.get("hetero_groups", []), info.get("nonstandard", []), info.get("waters", 0), info.get("additives", []))
    if target.path and Path(target.path).is_file():
        return ReceptorInfo(Path(target.path), Path(target.path).name, file_sha(Path(target.path)))
    return None


def default_library_loader(library_id: str) -> Tuple[List[Ligand], str, str]:
    from ..api.libraries import _dir, load_ligands
    doc_path = _dir(library_id) / "library.json"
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


def default_context() -> PlanContext:
    home = get_home()
    return PlanContext(prefix=home, data_dir=home)


def draft_hash(draft: Draft) -> str:
    return content_hash(draft.model_dump(exclude={"created", "updated", "version"}))


def _notice(id_: str, severity: str, title: str, **kw) -> Notice:
    return Notice(id=id_, severity=severity, title=title, **kw)       # type: ignore[arg-type]


def _group(notices: List[Notice], id_: str, severity: str, names: List[str], title: str, **kw) -> None:
    if names:
        notices.append(_notice(id_, severity, title, count=len(names), ligands=names[:50], **kw))


def resolve_molecules(draft: Draft, ctx: PlanContext) -> Tuple[List[Ligand], InputRef, List[Notice]]:
    notices: List[Notice] = []
    m = draft.molecules
    ligands: List[Ligand] = []
    ref = InputRef(kind="molecules")
    if m.library_id:
        try:
            ligands, sha, name = ctx.load_library(m.library_id)
            ref = InputRef(kind="molecules", id=m.library_id, name=name, sha256=sha)
        except Exception as exc:                                  # noqa: BLE001  an unknown or unreadable library
            notices.append(_notice("E_NO_MOLECULES", "blocker", "The molecule set could not be read.", cause=str(exc),
                                   fixes=[Fix(id="molecules", label="Choose molecules", kind="navigate", to="molecules")]))
    elif m.ligands:
        ligands = [Ligand(l.name, l.smiles, Path(l.path) if l.path else None, sequence=l.sequence) for l in m.ligands]
        ref = InputRef(kind="molecules", id=None, name="molecules in this draft")
    excluded = set(m.exclude)
    ligands = [l for l in ligands if l.name not in excluded]
    if m.sample and m.sample.n < len(ligands):
        rng = random.Random(m.sample.seed)
        ligands = sorted(rng.sample(ligands, m.sample.n), key=lambda l: l.name)
    ref.count = len(ligands)
    if not ligands and not notices:
        notices.append(_notice("E_NO_MOLECULES", "blocker", "No molecules yet.",
                               effect="There is nothing to dock.", fixes=[Fix(id="molecules", label="Add molecules", kind="navigate", to="molecules")]))
    if ref.sha256 is None and ligands:
        ref.sha256 = set_hash(ligands)
    return ligands, ref, notices


def _box(draft: Draft) -> Optional[Box]:
    p = draft.pocket
    if p.center and p.size:
        return Box(tuple(float(c) for c in p.center), tuple(float(s) for s in p.size))
    return None


def _engine_seed(draft: Draft, engine_id: str, given: Optional[int]) -> Tuple[int, str]:
    """A concrete seed: the user's, else one chosen for this draft and recorded (UX_SPEC 4.4, L9)."""
    if given is not None:
        return given, "chosen"
    return random.Random(f"{draft.id or draft_hash(draft)}:{engine_id}").randint(1, 99999), "default"


def _device_index(device: Optional[str], engine_id: str) -> Optional[int]:
    """`gpu:N` from `GET /api/devices` to the index base each engine uses: AutoDock-GPU counts from 1, GNINA from 0."""
    if not device or not device.startswith("gpu:"):
        return None
    try:
        n = int(device.split(":", 1)[1])
    except ValueError:
        return None
    return n + 1 if engine_id == "autodock-gpu" else n


def _limits_model(limits: Optional[Limits]) -> Optional[LimitsModel]:
    return LimitsModel(**limits.to_dict()) if limits else None


def _command(engine: Engine, params: Dict[str, Any], box: Optional[Box]) -> List[str]:
    exe = Path(f"<{engine.id}>")
    try:
        if isinstance(engine, BatchEngine):
            return engine.build_batch_command(BatchSpec(Path("<receptor>"), [], Path("<workdir>"), box, dict(params)), exe)
        return engine.build_command(JobSpec(Path("<receptor>"), Ligand("<molecule>", path=Path("<molecule file>")),
                                            Path("<workdir>"), box, dict(params)), exe)
    except (ValueError, KeyError, TypeError) as exc:
        return [f"<command not available: {exc}>"]


def compute_plan(draft: Draft, ctx: PlanContext) -> Tuple[Plan, List[dict], Dict[str, Any]]:
    """Returns (plan, ledger rows, private facts the API keeps out of public responses: paths, library id, audit dir)."""
    notices: List[Notice] = []
    decisions: List[Decision] = []
    dhash = draft_hash(draft)
    answers = draft.decisions

    # ---- target ---------------------------------------------------------------------------------
    receptor = ctx.resolve_receptor(draft.target)
    if receptor is None:
        notices.append(_notice("E_NO_TARGET", "blocker", "No protein chosen yet.", effect="Nothing can be docked without a protein.",
                               fixes=[Fix(id="target", label="Choose a protein", kind="navigate", to="target")]))
    else:
        for group in receptor.hetero_groups:
            if group["id"] not in draft.target.hetero:
                decisions.append(D.hetero_group(group["id"], group.get("count", 1), group.get("role")))
        for res in receptor.nonstandard:
            decisions.append(D.nonstandard_residue(res["id"], res.get("count", 1), res.get("standard")))

    # ---- molecules --------------------------------------------------------------------------------
    ligands, mol_ref, mol_notices = resolve_molecules(draft, ctx)
    notices.extend(mol_notices)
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

    # ---- engines ----------------------------------------------------------------------------------
    engine_rows: List[Tuple[Engine, Any, bool]] = []
    for ed in draft.engines:
        engine = ctx.engines.get(ed.id)
        if engine is None:
            notices.append(_notice("E_UNKNOWN_ENGINE", "blocker", f"Unknown engine '{ed.id}'.", subject=Subject(kind="engine", id=ed.id)))
            continue
        status = engine.detect(ctx.prefix)
        if not status.installed:
            notices.append(_notice("E_ENGINE_NOT_INSTALLED", "blocker", f"{engine.name} is not installed.",
                                   cause=status.message or None, subject=Subject(kind="engine", id=engine.id),
                                   fixes=[Fix(id=f"install:{engine.id}", label=f"Install {engine.name}", kind="command",
                                              command={"text": f"ligandry install --with {engine.component}", "needs_root": False})]))
        engine_rows.append((engine, ed, status.installed))
    if not engine_rows:
        notices.append(_notice("E_NO_ENGINES", "blocker", "No engine chosen yet.",
                               fixes=[Fix(id="engines", label="Choose an engine", kind="navigate", to="engines")]))

    # ---- box --------------------------------------------------------------------------------------
    box = _box(draft)
    limits_by_engine: Dict[str, Optional[Limits]] = {e.id: engine_limits(ctx.prefix, ctx.data_dir, e.id) for e, _, _ in engine_rows}
    for engine, ed, _ in engine_rows:
        caps = engine.capabilities
        needs_box = "needs_box" in caps or "needs_grid_maps" in caps or ("needs_box_or_reference" in caps and not ed.params.get("autobox_ligand"))
        if needs_box and box is None:
            notices.append(_notice("BOX-MISSING", "blocker", f"{engine.name} needs a pocket.", effect="The step stays incomplete until a box exists.",
                                   subject=Subject(kind="engine", id=engine.id), fixes=[Fix(id="pocket", label="Choose a pocket", kind="navigate", to="pocket")]))
        if "needs_box_or_reference" in caps and ed.params.get("autobox_ligand") and box is not None:
            decisions.append(D.box_conflict(engine.id, engine.name))
        if engine.id == "boltz2" and not ed.params.get("msa") and not ed.params.get("use_msa_server"):
            decisions.append(D.msa_server(engine.id))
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
        overrides = {name: effective_flexibility(flex, o) and o for name, o in draft.flexibility.per_ligand.items()}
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

    # ---- the audit --------------------------------------------------------------------------------
    versions: Optional[Dict[str, str]] = None
    audit_state = AuditState(state="none")
    try:
        versions = tool_versions(worker_python(ctx.prefix), worker_script())
    except PrepError as exc:
        if any(l.name not in result_names(supplied_all) for l in active):
            notices.append(_notice("E_PREP_MISSING", "blocker", "The preparation tools are not installed.", cause=str(exc),
                                   fixes=[Fix(id="install:rdkit-meeko", label="Install RDKit and Meeko", kind="command",
                                              command={"text": "ligandry install --with rdkit-meeko", "needs_root": False})]))
        audit_state = AuditState(state="unavailable", message=str(exc))
    set_key = set_hash(active) if active else "empty"
    okey = options_key(flex, overrides, seed, optimize, versions or {})
    directory = ligand_dir(ctx.data_dir, set_key, okey)
    expected = (lambda lig: expected_for(lig, flex, overrides, versions, seed, optimize)) if versions else (lambda lig: None)
    cached = cached_audits(active, directory, expected) if active else {}
    audit_mode = draft.audit.mode if draft.audit.mode != "auto" else ("full" if len(active) <= FULL_AUDIT_MAX else "sample")
    scope = active if audit_mode == "full" else stratified_sample(active, draft.audit.sample_size, draft.audit.seed)
    job: Optional[AuditJob] = None
    failures: Dict[str, Tuple[str, str]] = {}
    if versions and active and not flex_errors:
        missing = [l for l in scope if l.name not in cached]
        if missing:
            key = f"{set_key[:16]}:{okey[:16]}"
            if ctx.start_jobs:
                job = start_audit(key, missing, directory, ctx.prefix, flex, overrides, seed, optimize, ctx.workers)
                if ctx.wait:
                    job.wait()
            else:
                job = JOBS.get(key)
        if job is not None:
            if job.state in ("queued", "running"):
                audit_state = AuditState(state="running", job_id=job.id, message=f"Auditing molecule {job.done} of {job.total}")
            elif job.state == "failed":
                audit_state = AuditState(state="failed", job_id=job.id, message=job.error)
            else:
                cached = cached_audits(active, directory, expected)
                audit_state = AuditState(state="complete", job_id=job.id)
            if job.result:
                failures = {name: (job.result.errors[name], job.result.codes.get(name, "PREP_FAILED")) for name in job.result.errors}
        elif scope:
            audit_state = AuditState(state="complete")
    audited_names = [l.name for l in scope if l.name in cached]

    # ---- per-molecule rows and per-engine statuses ------------------------------------------------
    rows: List[LedgerRow] = []
    flagged: Dict[str, List[str]] = {}
    over: Dict[str, Dict[str, List[Tuple[str, int]]]] = {}       # engine -> what -> [(name, value)]
    rings_in: Dict[str, List[str]] = {}
    internal_in: Dict[str, List[str]] = {}
    rigid_found: List[Tuple[Ligand, dict]] = []
    bands = {e.id: QUALITY_BANDS.get(e.id) for e, _, _ in engine_rows}
    reads: Dict[str, Optional[Tuple[str, ...]]] = {
        e.id: engine_file_formats(e, flex, overrides, {ed.id: ed.reads_file for ed in draft.engines if ed.reads_file})
        for e, ed, _ in engine_rows}
    for lig in ligands:
        audit = cached.get(lig.name)
        in_scope = any(l.name == lig.name for l in scope)
        if lig.name in left_out:
            row = LedgerRow(name=lig.name, source=_source_kind(lig), state="supplied", engines={e.id: "left out (your choice)" for e, _, _ in engine_rows})
            rows.append(row)
            continue
        if audit is None:
            if lig.name in failures:
                error, code = failures[lig.name]
                row = LedgerRow(name=lig.name, source=_source_kind(lig), state="failed", error=error, error_code=code,
                                engines={e.id: "failed" for e, _, _ in engine_rows})
            else:
                row = LedgerRow(name=lig.name, source=_source_kind(lig), state="pending",
                                engines={e.id: ("pending" if in_scope else "checked when prepared") for e, _, _ in engine_rows})
            rows.append(row)
            continue
        counts = audit["counts"]
        flags = list(audit.get("flags", []))
        supplied = audit.get("source", {}).get("kind") == "supplied_pdbqt"
        frozen_top = sorted(((k, v) for k, v in counts.get("frozen_by_reason", {}).items()), key=lambda kv: -kv[1])[:3]
        row = LedgerRow(name=lig.name, source=_source_kind(lig), state="supplied" if supplied else "audited",
                        atoms=counts.get("atoms"), heavy_atoms=counts.get("heavy_atoms"), free=counts["free"],
                        rdkit=counts.get("rdkit_strict"), frozen=counts.get("frozen"), prep_seconds=audit.get("prep_seconds"),
                        frozen_top=[f"{v} {k}" for k, v in frozen_top], options_hash=audit.get("options_hash"))
        if audit.get("penalty_kcal", {}).get("total", 0) > copy.PENALTY_FLAG_KCAL:
            flags.append("PENALTY")
        rigid_choice = ack_ok and (flex["mode"] == "rigid" or overrides.get(lig.name, {}).get("mode") == "rigid")
        if "RIGID_BODY" in flags:
            rigid_found.append((lig, audit))
        for engine, ed, installed in engine_rows:
            formats = reads[engine.id]
            if not formats:                                       # SMILES engines decide flexibility internally
                row.count_basis[engine.id] = "n/a"
                if not is_default_flexibility(flex) or lig.name in overrides or supplied:
                    internal_in.setdefault(engine.id, []).append(lig.name)
                    row.engines[engine.id] = "needs you"
                else:
                    row.engines[engine.id] = "the engine decides"
                continue
            basis = "estimated" if formats[0] != "pdbqt" else "engine"
            row.count_basis[engine.id] = basis
            cell = "ok"
            limits = limits_by_engine.get(engine.id)
            if limits:
                checks = (("free bonds", counts["free"], limits.max_torsions), ("atoms", counts.get("atoms") or 0, limits.max_atoms),
                          ("atom types", counts.get("atom_types") or 0, limits.max_atom_types or 10 ** 6))
                for what, value, maximum in checks:
                    if value > maximum:
                        over.setdefault(engine.id, {}).setdefault(what, []).append((lig.name, value))
                        flags.append(f"OVER_LIMIT({engine.id})")
                        cell = "needs you"
            if counts.get("cut") and engine.id == "gnina":
                rings_in.setdefault(engine.id, []).append(lig.name)
                flags.append(f"ENGINE_CANNOT_HONOUR({engine.id})")
                cell = "needs you" if cell == "ok" else cell
            if "RIGID_BODY" in flags or (supplied and not answers.get("supplied_pdbqt") and not answers.get(f"rigid_body_found:{lig.name}")):
                cell = "needs you"
            band = bands.get(engine.id)
            if cell == "ok" and band and counts["free"] > band["caution"]:
                cell = "ok (caution)"
                if "HIGH_TORSIONS" not in flags:
                    flags.append("HIGH_TORSIONS")
                if counts["free"] >= band["unreliable"] and "ADG-TORS-UNRELIABLE" not in flags:
                    flags.append("ADG-TORS-UNRELIABLE")
            if rigid_choice and cell == "ok":
                cell = "rigid body (your choice)"
            if supplied and cell == "ok":
                cell = "ok (prepared elsewhere)"
            if not installed:
                cell = "blocked"
            row.engines[engine.id] = cell
        row.flags = sorted(set(flags))
        flagged[lig.name] = row.flags
        rows.append(row)

    # ---- Decisions from the audit ----------------------------------------------------------------
    for lig, audit in rigid_found:
        has_structure = bool(lig.smiles or lig.sequence or any(f in lig.files for f in ("sdf", "mol2", "pdb")))
        cause = None
        if audit.get("source", {}).get("kind") != "supplied_pdbqt":
            cause = "Your flexibility rules froze every bond that could twist."
        decisions.append(D.rigid_body_found(lig.name, audit["counts"].get("candidates") or 0, has_structure, cause))
    plain_supplied = [l for l in supplied_all if l.name not in left_out
                      and not any(l.name == x.name for x, _ in rigid_found)]
    if plain_supplied or (supplied_answer and supplied_all):
        names = [l.name for l in plain_supplied] or [l.name for l in supplied_all]
        zero = sum(1 for n in names if cached.get(n, {}).get("counts", {}).get("free") == 0)
        no_structure = sum(1 for l in supplied_all if l.name in names and not (l.smiles or l.sequence or
                                                                              any(f in l.files for f in ("sdf", "mol2", "pdb"))))
        cands = sorted(c for n in names for c in [cached.get(n, {}).get("counts", {}).get("candidates")] if c)
        ranges = f"{cands[0]} to {cands[-1]}" if cands else None
        decisions.append(D.supplied_pdbqt(names, zero, no_structure, ranges))
    for engine, ed, _ in engine_rows:
        limits = limits_by_engine.get(engine.id)
        for what, hits in over.get(engine.id, {}).items():
            maximum = {"free bonds": limits.max_torsions, "atoms": limits.max_atoms, "atom types": limits.max_atom_types}[what]
            decisions.append(D.over_limit(engine.id, engine.name, [n for n, _ in hits], what, maximum, max(v for _, v in hits),
                                          limits.checked_at, limits.source))
        if engine.id in rings_in:
            decisions.append(D.engine_cannot_honour_rings(engine.id, engine.name, rings_in[engine.id]))
        if engine.id in internal_in:
            decisions.append(D.engine_cannot_honour_internal(engine.id, engine.name, internal_in[engine.id]))
    if audit_mode == "sample" and any(limits_by_engine.get(e.id) for e, _, _ in engine_rows):
        named = [(e.name, limits_by_engine[e.id].max_torsions) for e, _, _ in engine_rows if limits_by_engine.get(e.id)]
        decisions.append(D.over_limit_remainder(join_names([n for n, _ in named]), join_names([str(v) for _, v in named])))

    # ---- answers and Policies ---------------------------------------------------------------------
    problems = D.apply_answers(decisions, answers, ack)
    for problem in problems:
        notices.append(_notice("E_DECISION_ANSWER", "blocker", "An answer does not match its Decision.", cause=problem))
    policies = PolicyStore(ctx.data_dir).load()
    policies_applied = apply_policies(decisions, policies, draft.policies)
    for pid in draft.policies:
        if pid not in policies:
            notices.append(_notice("E_POLICY_UNKNOWN", "heads_up", f"The policy '{pid}' no longer exists.", subject=Subject(kind="plan", id=pid)))
    _apply_cells(rows, decisions, engine_rows)
    open_ = D.open_decisions(decisions)

    # ---- grouped heads-ups ------------------------------------------------------------------------
    def with_flag(flag: str) -> List[str]:
        return [n for n, fl in flagged.items() if flag in fl]
    for engine, _, _ in engine_rows:
        band = bands.get(engine.id)
        if band:
            many = [n for n, fl in flagged.items() if "HIGH_TORSIONS" in fl]
            _group(notices, "HIGH_TORSIONS", "heads_up", many, f"{len(many):,} molecules have {band['caution'] + 1}+ free bonds: "
                   "scores may move 1 kcal/mol between seeds.", evidence=band["evidence"], persistent=True)
            break
    _group(notices, "ADG-TORS-UNRELIABLE", "heads_up", with_flag("ADG-TORS-UNRELIABLE"), copy.FLAGS["ADG-TORS-UNRELIABLE"][1], persistent=True)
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
    for name, (error, code) in failures.items():
        by_code.setdefault(code, []).append(name)
    for code, names in by_code.items():
        sample_error = failures[names[0]][0]
        _group(notices, f"E_PREP_FAILED:{code}", "failure", names, f"{len(names):,} molecule{'s' if len(names) != 1 else ''} could not be prepared.",
               cause=sample_error, effect="Not docked by any engine; listed as failed. No rigid file was made.",
               fixes=[Fix(id="leave_out", label="Leave them out", kind="apply",
                          patch=[{"op": "add", "path": "/molecules/exclude", "value": names}])])
    gnina_sdf = next((e for e, _, _ in engine_rows if e.id == "gnina" and reads["gnina"] and reads["gnina"][0] != "pdbqt"), None)
    if gnina_sdf:
        idx = next(i for i, ed in enumerate(draft.engines) if ed.id == "gnina")
        notices.append(_notice("GN-ESTIMATED", "info", copy.GNINA_SDF_NOTE, subject=Subject(kind="engine", id="gnina"),
                               fixes=[Fix(id="gnina_pdbqt", label="Use the prepared PDBQT for GNINA", kind="apply",
                                          patch=[{"op": "add", "path": f"/engines/{idx}/reads_file", "value": "pdbqt"}])]))
    for engine, _, _ in engine_rows:
        if engine.id in UNVERIFIED_ENGINES:
            notices.append(_notice(f"X-NOT-VERIFIED:{engine.id}", "info", f"{engine.name} was never run on this computer: no time estimate "
                                   "and every claim about it is marked Not verified.", subject=Subject(kind="engine", id=engine.id), evidence="unverified"))
    if receptor is not None:
        notices.append(_notice("X-PROTEIN-RIGID", "info", copy.PROTEIN_RIGID, subject=Subject(kind="target", id=receptor.name)))
    if audit_mode == "sample":
        notices.append(_notice("X-SAMPLED-AUDIT", "info", copy.SAMPLED_AUDIT.format(audited=len(audited_names), of=len(active), seed=draft.audit.seed)))

    # ---- engines: effective parameters, commands, honours ------------------------------------------
    free_counts = [r.free for r in rows if r.free is not None]
    engine_plans: List[EnginePlan] = []
    seeds: Dict[str, List[int]] = {}
    facts_engines: List[Tuple[str, str]] = []
    engine_methods: List[Tuple[str, str]] = []
    any_chosen_engine = False
    for engine, ed, installed in engine_rows:
        seed_value, seed_status = _engine_seed(draft, engine.id, ed.seed)
        params, buckets = effective_params(engine.id, ed.preset, ed.params, seed_value, free_counts)
        device = _device_index(ed.device, engine.id)
        if device is not None:
            params["device"] = device
        seeds[engine.id] = [seed_value + i for i in range(ed.replicates)]
        formats = reads[engine.id]
        reads_file = formats[0] if formats else "smiles"
        honours = HONOURS.get(engine.id, {}).get(reads_file) or (HONOURS.get(engine.id, {}).get("pdbqt") if formats else INTERNAL) or INTERNAL
        statuses = StatusCounts()
        for row in rows:
            cell = row.engines.get(engine.id, "")
            key = ("needs_you" if cell == "needs you" else "caution" if cell == "ok (caution)" else "changed" if "fixed in" in cell
                   else "skipped" if "skipped" in cell or "left out" in cell else "blocked" if cell == "blocked" else "failed" if cell == "failed"
                   else "pending" if cell in ("pending", "checked when prepared") else "decides" if "decides" in cell
                   else "ok" if cell.startswith("ok") or "rigid body" in cell or "will fail" in cell else "pending")
            setattr(statuses, key, getattr(statuses, key) + 1)
        r = rate(engine.id, ed.preset)
        protein, molecules_line = copy.ENGINE_SENTENCES.get(engine.id, (copy.PROTEIN_RIGID, ""))
        engine_plans.append(EnginePlan(
            id=engine.id, name=engine.name, installed=installed, preset=PRESET_NAMES[ed.preset], effective_params=params,
            command=_command(engine, params, box), honours=dict(honours), limits=_limits_model(limits_by_engine.get(engine.id)),
            reads_file=reads_file, count_basis="n/a" if not formats else ("estimated" if reads_file != "pdbqt" else "engine"),
            seed=seed_value, replicates=ed.replicates, device=ed.device, protein=protein, molecules=molecules_line,
            statuses=statuses, buckets=[Bucket(**b) for b in buckets],
            evidence="unverified" if engine.id in UNVERIFIED_ENGINES else "estimate",
            seconds_per_molecule=Range(low=r[0], high=r[1]) if r else None, quality_bands=bands.get(engine.id)))
        role = PRESET_NAMES[ed.preset] if engine.id != "gnina" else ("re-scoring" if ed.params.get("cnn_scoring", "rescore") == "rescore" else PRESET_NAMES[ed.preset])
        facts_engines.append((engine.name, role))
        engine_methods.append((engine.name, f"{PRESET_NAMES[ed.preset]}: " + ", ".join(f"{k} {v}" for k, v in sorted(params.items()) if k not in ("maps_fld",))))
        any_chosen_engine = any_chosen_engine or ed.preset != "balanced" or bool(ed.params)

    # ---- flexibility summary ----------------------------------------------------------------------
    audited_rows = [r for r in rows if r.free is not None and r.state != "supplied"] + [r for r in rows if r.state == "supplied" and r.free is not None]
    frees = [r.free for r in audited_rows]
    histogram = [0] * (max(frees) + 1 if frees else 1)
    for f in frees:
        histogram[f] += 1
    rules_changed = sum(1 for k in ("amides", "macrocycles", "macrocycle_allow_aromatic_cut", "polar_h_rotors", "symmetric_tops", "esters", "ring_opening")
                        if flex.get(k) != DEFAULT_FLEXIBILITY[k]) + (1 if flex["freeze"] else 0)
    frozen_by_user = sum(len(a.get("requested", {}).get("freeze_applied", [])) for a in cached.values())
    rigid_bodies = sum(1 for r in rows if any("rigid body" in c for c in r.engines.values()))
    needs_you = len(open_)
    head, clause = headline(len(active), flex["mode"] if ack_ok or flex["mode"] != "rigid" else "custom",
                            statistics.median(frees) if frees else None, max(frees) if frees else None, rigid_bodies, needs_you,
                            frozen_by_user, rules_changed, len(audited_rows), "default" if is_default_flexibility(flex) else "chosen")
    completeness = Completeness(audited=len(audited_names), of=len(active), method="full audit" if audit_mode == "full" else SAMPLE_METHOD,
                                seed=draft.audit.seed if audit_mode == "sample" else None,
                                remaining_policy=(answers.get("over_limit_remainder").option if answers.get("over_limit_remainder") else None),
                                pending=len([r for r in rows if r.state == "pending"]), failed=len(failures))
    conformer_text = (f"your 3D file, or ETKDGv3 seed {seed} + {'MMFF94' if optimize else 'no minimisation'}" if conformer.method == "file_or_build"
                      else f"ETKDGv3 seed {seed} + {'MMFF94' if optimize else 'no minimisation'} for every molecule")
    flex_plan = FlexPlan(headline=head, headline_plain=plain(head), mode=flex["mode"], ack=ack if ack_ok else None, histogram=histogram,
                         median=statistics.median(frees) if frees else None, max=max(frees) if frees else None, completeness=completeness,
                         rules_changed=rules_changed, frozen_by_user=frozen_by_user, rigid_bodies=rigid_bodies, needs_you=needs_you,
                         effective=flex, not_sampled=copy.NOT_SAMPLED, per_bond_kcal=AD4_TORSIONAL_KCAL_PER_BOND, conformer=conformer_text)

    # ---- steps and estimates ----------------------------------------------------------------------
    steps, total_low, total_high, total_known = [], 0.0, 0.0, True
    disk_mb = 0.0
    if receptor is not None:
        steps.append(Step(id="prepare_protein", title="Prepare the protein", seconds=Range(low=5, high=90), evidence="estimate",
                          detail=f"hydrogens {'kept' if draft.target.hydrogens == 'keep' else 'added at pH ' + str(draft.target.ph) if draft.target.hydrogens == 'add' else 'kept when the file has them, else added at pH ' + str(draft.target.ph)}"))
        total_low, total_high = total_low + 5, total_high + 90
    maps_engines = [e for e, _, _ in engine_rows if "needs_grid_maps" in e.capabilities]
    reuse: Dict[str, Any] = {"prepared": len(cached), "maps": None}
    if maps_engines and box is not None:
        spec = GridSpec.from_box(box, draft.pocket.spacing)
        volume = spec.size[0] * spec.size[1] * spec.size[2]
        maps_seconds = MAPS_SECONDS_PER_A3 * volume
        disk_mb += MAPS_MB_PER_A3_PER_TYPE * volume * 10
        reused_maps = (receptor is not None and receptor.path.suffix.lower() == ".pdbqt"
                       and (ctx.prefix / "cache" / "grids" / grid_key(receptor.path, spec, ("A", "C", "HD", "N", "NA", "OA", "S", "SA"))).is_dir())
        reuse["maps"] = "maps for this protein and box exist: reused" if reused_maps else "built once, then cached"
        steps.append(Step(id="build_maps", title="Build maps", seconds=Range(low=0 if reused_maps else maps_seconds * 0.7, high=1 if reused_maps else maps_seconds * 1.5),
                          evidence="estimate", reuse=reuse["maps"] if reused_maps else None))
        total_low, total_high = total_low + (0 if reused_maps else maps_seconds * 0.7), total_high + (1 if reused_maps else maps_seconds * 1.5)
    remaining = len(active) - len(cached)
    measured = [r.prep_seconds for r in rows if r.prep_seconds]
    if measured and len(measured) >= 5:
        per = statistics.median(measured)
        prep_range, prep_evidence = (per * 0.7 * remaining, per * 1.5 * remaining), "measured_here"
    else:
        prep_range, prep_evidence = (PREP_SECONDS_DEFAULT[0] * remaining, PREP_SECONDS_DEFAULT[1] * remaining), "estimate"
    steps.append(Step(id="prepare_molecules", title=f"Prepare {len(active):,} molecules", seconds=Range(low=prep_range[0], high=prep_range[1]),
                      evidence=prep_evidence, reuse=f"{len(cached):,} already prepared and audited" if cached else None))
    total_low, total_high = total_low + prep_range[0], total_high + prep_range[1]
    disk_mb += 0.01 * len(active)
    for ep in engine_plans:
        n_docked = sum(1 for r in rows if r.engines.get(ep.id, "").startswith(("ok", "rigid body", "the engine", "will fail")) or "fixed in" in r.engines.get(ep.id, ""))
        n_docked = n_docked or len(active)
        if ep.seconds_per_molecule:
            low, high = ep.seconds_per_molecule.low * n_docked * ep.replicates, ep.seconds_per_molecule.high * n_docked * ep.replicates
            steps.append(Step(id=f"dock:{ep.id}", title=f"Dock: {ep.name}", seconds=Range(low=low, high=high), evidence="estimate"))
            total_low, total_high = total_low + low, total_high + high
        else:
            steps.append(Step(id=f"dock:{ep.id}", title=f"Dock: {ep.name}", seconds=None, evidence="unverified", detail=copy.NO_ESTIMATE))
            total_known = False
        disk_mb += OUTPUT_MB_PER_RESULT * n_docked * ep.replicates
    steps.append(Step(id="rank_and_save", title="Rank and save", seconds=Range(low=2, high=30), evidence="estimate"))
    total_low, total_high = total_low + 2, total_high + 30
    estimates = Estimates(seconds=Range(low=total_low, high=total_high) if total_known else None, disk_mb=round(disk_mb, 1),
                          evidence="estimate" if total_known else "unverified")

    # ---- the Sentence -----------------------------------------------------------------------------
    removed_phrases = []
    kept = []
    if receptor is not None:
        if draft.target.waters == "remove":
            removed_phrases.append("waters")
        if receptor.additives and draft.target.additives == "remove":
            removed_phrases.append(join_names(receptor.additives))
        removed_groups = [g for g, choice in sorted(draft.target.hetero.items()) if choice == "remove"]
        kept = [g for g, choice in sorted(draft.target.hetero.items()) if choice == "keep"]
        if removed_groups:
            removed_phrases.append(", ".join(removed_groups))
    seed_values = {ep.seed for ep in engine_plans if ep.seed is not None}
    shared_seed = next(iter(seed_values)) if len(seed_values) == 1 else None
    policy_texts = []
    for applied in policies_applied:
        kind = next((d.kind for d in decisions if d.id == applied["decision"]), "")
        if kind == "over_limit":
            policy_texts.append(f"Over-limit molecules: {applied['option'].replace('_', ' ')} (your policy '{applied['name']}').")
        else:
            policy_texts.append(f"{kind.replace('_', ' ').capitalize()}: {applied['option'].replace('_', ' ')} (your policy '{applied['name']}').")
    remainder = None
    if audit_mode == "sample":
        answer = next((d.answered_by for d in decisions if d.id == "over_limit_remainder" and d.answered_by), None)
        if answer:
            remainder = "Molecules found over a limit while preparing: " + {"skip_and_list": "skipped and listed", "fail_visibly": "failed visibly",
                                                                            "pause_and_ask": "the screen pauses and asks you"}[answer.option] + "."
    facts = {"n": len(active), "flex_clause": clause, "chains": f"chains {join_names(receptor.chains)}" if receptor and receptor.chains else None,
             "receptor": receptor.name if receptor else None, "box": (box.size, box.center) if box else None, "engines": facts_engines,
             "protein": copy.PROTEIN_RIGID, "removed": removed_phrases, "kept": kept, "seed": shared_seed,
             "seed_status": "chosen" if any(ed.seed is not None for ed in draft.engines) else "default",
             "estimate": (total_high, "estimate") if total_known and engine_plans else None, "policies": policy_texts, "remainder": remainder,
             "engines_status": "chosen" if any_chosen_engine else "default", "rigid_ack": ack_ok and rigid_requested,
             "hetero_status": "decision" if any(d.kind == "hetero_group" for d in open_) else ("chosen" if draft.target.hetero else "default"),
             "tools": versions, "conformer": conformer_text, "flex_text": _flex_text(flex), "spacing": draft.pocket.spacing,
             "engine_methods": engine_methods}
    tokens, sentence_plain = sentence(facts, "future")
    _, sentence_past = sentence(facts, "past")

    # ---- validity, the Start label, the hash --------------------------------------------------------
    blockers = [n for n in notices if n.severity == "blocker"]
    valid = not blockers and receptor is not None and bool(active) and bool(engine_rows)
    audit_ready = audit_state.state == "complete" or (audit_state.state == "none" and not active)
    can_start = valid and not open_ and audit_ready and all(installed for _, _, installed in engine_rows)
    skipped_for = {}
    for row in rows:
        for eid, cell in row.engines.items():
            if "skipped" in cell:
                skipped_for[eid] = skipped_for.get(eid, 0) + 1
    if can_start:
        label = f"Start screening {len(active):,} molecules"
        if skipped_for:
            label += " (" + "; ".join(f"{n} will be skipped for {next(e.name for e, _, _ in engine_rows if e.id == eid)}" for eid, n in skipped_for.items()) + ")"
        else:
            label += f" · {len(engine_plans)} engine{'s' if len(engine_plans) != 1 else ''}"
            if estimates.seconds:
                label += f" · about {fmt_duration(estimates.seconds.high)}"
    elif audit_state.state == "running":
        label = "Checking the plan..."
    else:
        parts = []
        if open_:
            parts.append(f"{len(open_)} decision{'s' if len(open_) != 1 else ''} to make")
        missing_engines = [e.name for e, _, installed in engine_rows if not installed]
        if missing_engines:
            parts.append(f"{len(missing_engines)} engine{'s' if len(missing_engines) != 1 else ''} missing")
        for b in blockers:
            if b.id not in ("E_ENGINE_NOT_INSTALLED",):
                parts.append(b.title.rstrip("."))
        if audit_state.state in ("failed", "unavailable") and active:
            parts.append("the molecules could not be audited")
        label = "Start blocked: " + (", ".join(parts) if parts else "the plan is not complete")

    plan_dict = {
        "plan_id": "", "plan_hash": "", "draft_id": draft.id, "draft_hash": dhash, "created": now(), "valid": valid,
        "can_start": can_start, "start_label": label, "sentence": [t.model_dump() for t in tokens], "sentence_plain": sentence_plain,
        "sentence_past": sentence_past, "notices": [n.model_dump() for n in notices], "decisions": [d.model_dump() for d in decisions],
        "steps": [s.model_dump() for s in steps], "estimates": estimates.model_dump(), "engines": [e.model_dump() for e in engine_plans],
        "flexibility": flex_plan.model_dump(), "policies_applied": policies_applied, "reuse": reuse,
        "inputs": {"receptor": InputRef(kind="receptor", id=receptor.id, name=receptor.name, sha256=receptor.sha256).model_dump() if receptor else
                   InputRef(kind="receptor").model_dump(), "molecules": mol_ref.model_dump()},
        "audit": audit_state.model_dump(), "methods": methods(facts),
        "box": {"center": list(box.center), "size": list(box.size), "spacing": draft.pocket.spacing} if box else None, "seeds": seeds,
    }
    hashed = {k: v for k, v in plan_dict.items() if k not in ("plan_id", "plan_hash", "created", "audit")}
    plan_dict["plan_hash"] = content_hash(hashed)
    plan_dict["plan_id"] = plan_dict["plan_hash"][:12]
    private = {"receptor_path": str(receptor.path) if receptor else None, "library_id": draft.molecules.library_id,
               "ligand_dir": str(directory), "set_hash": set_key, "options_key": okey, "flexibility": flex, "overrides": overrides,
               "seed": seed, "optimize": optimize, "reads_file": {e.id: (reads[e.id][0] if reads[e.id] else "smiles") for e, _, _ in engine_rows},
               "left_out": left_out, "audit_mode": audit_mode, "scope": [l.name for l in scope]}
    return Plan(**plan_dict), [r.model_dump() for r in rows], private


def result_names(ligands: Sequence[Ligand]) -> set:
    return {l.name for l in ligands}


def _source_kind(lig: Ligand) -> str:
    if "pdbqt" in lig.files:
        return "supplied PDBQT"
    if lig.sequence:
        return "sequence"
    if lig.smiles and not lig.files:
        return "SMILES"
    return "/".join(sorted(lig.files)).upper() or "SMILES"


def _flex_text(flex: dict) -> str:
    if flex["mode"] == "rigid":
        return "rigid bodies (your choice)"
    changed = [f"{k} {v}" for k, v in flex.items() if k not in ("mode", "freeze") and v != DEFAULT_FLEXIBILITY[k]]
    if flex["freeze"]:
        changed.append(f"{len(flex['freeze'])} freeze rule(s)")
    return "Meeko defaults (amides frozen, large rings opened, polar-H rotors free)" if not changed else ", ".join(changed)


def _apply_cells(rows: List[LedgerRow], decisions: List[Decision], engine_rows) -> None:
    """Turn answered Decisions into the words of the per-engine status cells (UX_SPEC 5.5)."""
    names = {e.id: e.name for e, _, _ in engine_rows}
    for decision in decisions:
        if decision.answered_by is None:
            continue
        option = decision.answered_by.option
        affected = set(decision.ligands)
        for row in rows:
            if decision.kind == "over_limit" and decision.id != "over_limit_remainder" and row.name in affected:
                for eid in decision.affects.engines:
                    if option == "skip_engine":
                        row.engines[eid] = "skipped (your choice)"
                    elif option == "fail_visibly":
                        row.engines[eid] = f"will fail ({row.free} > limit)"
                if option == "skip_all":
                    row.engines = {eid: "skipped (your choice)" for eid in row.engines}
            elif decision.kind == "engine_cannot_honour" and row.name in affected:
                for eid in decision.affects.engines:
                    if option == "run_with_change":
                        row.engines[eid] = f"ring fixed in {names.get(eid, eid)}" if eid == "gnina" else "the engine decides"
                    elif option == "skip_engine":
                        row.engines[eid] = "skipped (your choice)"
            elif decision.kind == "supplied_pdbqt" and row.name in affected:
                for eid, cell in row.engines.items():
                    if cell == "needs you":
                        row.engines[eid] = {"dock_as_is": "ok (prepared elsewhere)", "re_prepare": "pending", "leave_out": "left out (your choice)"}[option]
            elif decision.kind == "rigid_body_found" and row.name in affected:
                for eid, cell in row.engines.items():
                    if cell == "needs you":
                        row.engines[eid] = {"dock_rigid": "rigid body (your choice)", "re_prepare": "pending", "leave_out": "left out (your choice)"}[option]
