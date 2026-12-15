"""Campaign preparation stage: work out what each engine needs and prepare exactly that, with an audit for every molecule.

    engine capability / attribute        prepared from the campaign inputs
    ligand_formats ("pdbqt", "sdf", ...) SMILES or structure files, via Meeko (torsion trees, 3D coordinates), audited
    receptor_format == "pdbqt"           the receptor PDB, via PDB2PQR (if it has no hydrogens) and Meeko
    needs_grid_maps (and no maps_fld)    AutoGrid4 maps for the docking box, cached under <prefix>/cache/grids

Failures are split by who they hurt: a ligand that cannot be prepared fails only for the engines that need the file,
while a broken receptor or grid fails the engine for the whole library. No ligand is ever prepared without its audit
(FX-7), and an engine that can read the audited PDBQT gets it whenever the flexibility settings differ from plain
defaults (UX_SPEC 5.8), so what the audit says and what the engine moves are the same thing.
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from ..engines.base import Box, Engine, Ligand
from .grid import GridSpec, ensure_grid, pdbqt_atom_types
from .ligands import PrepResult, adopt_prepared, expected_hash, is_2d_sdf, prepare_ligands, tool_versions, worker_python, worker_script
from .meeko_worker import effective_flexibility, is_default_flexibility
from .receptor import apply_chosen_histidines, cleaned_id_map, has_hydrogens, prepare_receptor, protonate_pdb, warnings_to_file
from .tools import PrepError, find_tool

Log = Callable[[str], None]


@dataclass
class EngineInputs:
    receptor: Path
    params: Dict[str, Any]
    reads_file: Optional[str] = None                        # "pdbqt", "sdf", ... or "smiles": what this engine reads
    ligand_formats: Optional[Tuple[str, ...]] = None        # preferred formats when they differ from engine.ligand_formats (5.8)
    ligand_files: Dict[str, Path] = field(default_factory=dict)  # per-ligand exceptions: name -> the file this engine must read


@dataclass
class Prepared:
    ligands: List[Ligand]
    ligand_errors: Dict[str, str] = field(default_factory=dict)     # ligand name -> why it could not be prepared
    ligand_error_codes: Dict[str, str] = field(default_factory=dict)
    engine_errors: Dict[str, str] = field(default_factory=dict)     # engine id -> why it cannot run at all
    engine_inputs: Dict[str, EngineInputs] = field(default_factory=dict)
    audits: Dict[str, dict] = field(default_factory=dict)           # ligand name -> FlexAudit
    flags: Dict[str, List[str]] = field(default_factory=dict)       # ligand name -> flexibility flags
    prep_seconds: Dict[str, float] = field(default_factory=dict)
    reused: List[str] = field(default_factory=list)                 # files adopted from an earlier attempt (same options_hash)
    # What this call spent on the receptor and the maps, measured with a monotonic clock around the work itself (the runner reports them as
    # `prep.receptor` and `prep.maps`): 0.0 for a receptor file adopted from an earlier attempt, and the time to find maps in the cache.
    receptor_seconds: float = 0.0
    maps_seconds: float = 0.0
    maps_built: bool = False                                        # AutoGrid ran in this call (False: every map set came from the cache)


def ligand_event(record: dict) -> dict:
    """The `prep.ligand` event payload (UX_SPEC 11.3) for one worker record."""
    audit = record.get("audit") or {}
    event = {"name": record["name"], "ok": bool(record.get("ok")), "seconds": record.get("seconds"),
             "free_bonds": audit.get("counts", {}).get("free") if record.get("ok") else None,
             "flags": list(audit.get("flags", [])) if record.get("ok") else []}
    if not record.get("ok"):
        event["error"] = record.get("error")
        event["code"] = record.get("code", "PREP_FAILED")
    if record.get("rdkit_strict") is not None:
        event["audit_only"] = True
    return event


def engine_file_formats(engine: Engine, flex: dict, overrides: Dict[str, dict], reads_file: Dict[str, str]
                        ) -> Optional[Tuple[str, ...]]:
    """The formats an engine should read, best first, or None for a SMILES-only engine.

    An engine whose first choice is not the PDBQT but which can read one (GNINA) is handed the audited PDBQT whenever the
    effective settings differ from plain defaults, a molecule has its own settings, or the user asked for it (5.8).
    """
    formats = tuple(engine.ligand_formats)
    if not formats or formats[0] == "pdbqt" or "pdbqt" not in formats:
        return formats or None
    audited = not is_default_flexibility(flex) or bool(overrides) or reads_file.get(engine.id) == "pdbqt"
    if audited:
        return ("pdbqt",) + tuple(f for f in formats if f != "pdbqt")
    return formats


def prepare_inputs(engines: Sequence[Tuple[Engine, Dict[str, Any]]], receptor: Path, ligands: Sequence[Ligand],
                   box: Optional[Box], prefix: Path, workdir: Path, log: Optional[Log] = None,
                   spacing: float = 0.375, ph: float = 7.4, workers: Optional[int] = None,
                   flexibility: Optional[dict] = None, overrides: Optional[Dict[str, dict]] = None,
                   on_ligand: Optional[Callable[[dict], None]] = None, reads_file: Optional[Dict[str, str]] = None,
                   ligand_dir: Optional[Path] = None, timeout: Optional[float] = None, seed: int = 42,
                   keep_waters: bool = False, histidines: Optional[Dict[str, str]] = None) -> Prepared:
    """`engines` is a list of (engine, params) pairs. Everything lands under `workdir/prep` unless `ligand_dir` points at
    files already prepared for this plan (they are adopted only when their options_hash matches, I8).

    `flexibility` is the screen's flexibility object (plain defaults when None), `overrides` per-ligand settings by name,
    `reads_file` the user's per-engine file choice ({"gnina": "pdbqt"}), `on_ligand` receives one `prep.ligand` event per
    molecule as it is prepared.
    """
    say = log or (lambda _: None)
    prep_dir = Path(workdir) / "prep"
    ligand_dir = Path(ligand_dir) if ligand_dir else prep_dir / "ligands"
    overrides, reads_file = overrides or {}, reads_file or {}
    try:
        flex = effective_flexibility(flexibility)
    except ValueError as exc:
        raise PrepError(f"invalid flexibility settings: {exc}") from None
    orig_by_name = {l.name: l for l in ligands}
    result = Prepared(list(ligands))
    formats_by_engine = {e.id: engine_file_formats(e, flex, overrides, reads_file) for e, _ in engines}

    # ---- earlier files of this plan or run: reused only with the same options_hash -------------
    versions = None
    try:
        versions = tool_versions(worker_python(prefix), worker_script())
    except PrepError:
        pass                                                          # no preparation environment: nothing to adopt
    if versions:
        def expected(lig: Ligand) -> Optional[str]:
            return expected_hash(lig, flex, overrides.get(lig.name), versions, seed, True)
        result.ligands, adopted = adopt_prepared(result.ligands, ligand_dir, expected)
        result.audits.update(adopted)
        result.flags.update({name: list(a.get("flags", [])) for name, a in adopted.items()})
        result.reused = sorted(adopted)

    # ---- ligand files ---------------------------------------------------------------------------
    def _has_usable_format(lig: Ligand, fmts: Sequence[str]) -> bool:
        chosen = lig.file_for(fmts)
        if chosen is None:
            return False
        if lig.files.get("sdf") == chosen and is_2d_sdf(chosen):
            return any(fmt != "sdf" and fmt in lig.files for fmt in fmts)
        return True

    wanted: Dict[str, List[Ligand]] = {}
    for engine, _ in engines:
        formats = formats_by_engine[engine.id]
        if formats:
            wanted.setdefault(formats[0], []).extend(l for l in result.ligands if not _has_usable_format(l, formats))
            if formats != tuple(engine.ligand_formats):          # switched to the audited PDBQT: keep its own format too,
                own = engine.ligand_formats[0]                   # an opened ring's glue atoms only AutoDock-GPU can read
                wanted.setdefault(own, []).extend(
                    l for l in result.ligands if own not in l.files or (own == "sdf" and is_2d_sdf(l.files["sdf"]))
                )
        if "needs_smiles" in engine.capabilities:                # e.g. a peptide given as a sequence, or an SDF library
            wanted.setdefault("smiles", []).extend(l for l in result.ligands if not l.smiles)
    unaudited = [l for l in result.ligands if l.name not in result.audits and any(formats_by_engine.values())]
    if wanted or unaudited:
        by_name = {l.name: orig_by_name[l.name] for ls in wanted.values() for l in ls}
        by_name.update({l.name: orig_by_name[l.name] for l in unaudited})  # every molecule an engine docks gets an audit (FX-7)
        formats = tuple(sorted(set(wanted) | ({"pdbqt"} if unaudited else set())))
        say(f"preparing {len(by_name)} ligand(s) as {', '.join(formats)}")
        prepared: PrepResult = prepare_ligands(
            list(by_name.values()), ligand_dir, prefix, formats, workers=workers, log=log, timeout=timeout, seed=seed,
            flexibility=flex, overrides=overrides, on_ligand=(lambda rec: on_ligand(ligand_event(rec))) if on_ligand else None)
        result.ligand_errors.update(prepared.errors)
        result.ligand_error_codes.update(prepared.codes)
        result.audits.update(prepared.audits)
        result.flags.update(prepared.flags)
        result.prep_seconds.update(prepared.seconds)
        result.reused = sorted(set(result.reused) | set(prepared.reused))
        done = {l.name: l for l in prepared.ligands}
        merged_ligands: List[Ligand] = []
        for l in result.ligands:
            dl = done.get(l.name)
            if dl is None:
                merged_ligands.append(l)
            else:
                merged_files = {**l.files, **dl.files}
                new_path = (
                    dl.files["sdf"]
                    if l.path is not None and l.files.get("sdf") == l.path and "sdf" in dl.files
                    else (dl.path or l.path)
                )
                merged_ligands.append(replace(dl, files=merged_files, path=new_path))
        result.ligands = merged_ligands

    # ---- receptor and grids ---------------------------------------------------------------------
    needs_pdbqt = [e for e, params in engines
                   if e.receptor_format == "pdbqt" or ("needs_grid_maps" in e.capabilities and not params.get("maps_fld"))]
    receptor_pdbqt: Optional[Path] = None
    receptor_error: Optional[str] = None
    if needs_pdbqt:
        try:
            rec_in = Path(receptor)
            rec_outdir = prep_dir / "receptor"
            target = rec_outdir / f"{rec_in.stem}.pdbqt"
            target_h = rec_outdir / f"{rec_in.stem}_h.pdbqt"
            existing = next((p for p in (target_h, target) if p.is_file() and p.stat().st_mtime >= rec_in.stat().st_mtime), None)
            if existing is not None:
                receptor_pdbqt = existing
            else:
                say(f"preparing receptor {rec_in.name}")
                t_receptor = time.monotonic()
                try:
                    if rec_in.suffix.lower() == ".pdb" and histidines:
                        import shutil
                        rec_outdir.mkdir(parents=True, exist_ok=True)
                        staged_rec = rec_outdir / rec_in.name
                        shutil.copy2(rec_in, staged_rec)
                        if not has_hydrogens(staged_rec):
                            staged_rec = protonate_pdb(staged_rec, rec_outdir, prefix, ph=ph, keep_waters=keep_waters, log=log)
                        id_map = cleaned_id_map(rec_in)
                        _, unmatched, overrides = apply_chosen_histidines(staged_rec, histidines, rec_in, id_map)
                        for his_id in unmatched:
                            say(f"histidine {his_id}: not found in the receptor, the form you chose was not applied")
                        warnings_to_file(overrides, id_map)
                        for warning in overrides:
                            say(warning["text"])
                        receptor_pdbqt = prepare_receptor(staged_rec, rec_outdir, prefix, ph=ph, keep_waters=keep_waters, log=log)
                    else:
                        receptor_pdbqt = prepare_receptor(rec_in, rec_outdir, prefix, ph=ph, keep_waters=keep_waters, log=log)
                finally:
                    result.receptor_seconds = time.monotonic() - t_receptor        # also the time until it gave up
        except (PrepError, OSError) as exc:
            receptor_error = f"receptor preparation failed: {exc}"

    for engine, params in engines:
        params = dict(params)
        if receptor_error and engine in needs_pdbqt:
            result.engine_errors[engine.id] = receptor_error
            continue
        if "needs_grid_maps" in engine.capabilities and not params.get("maps_fld"):
            if box is None:
                result.engine_errors[engine.id] = "a docking box is required to build the grid maps"
                continue
            try:
                types = {t for l in result.ligands if "pdbqt" in l.files for t in pdbqt_atom_types(l.files["pdbqt"])}
                t_maps = time.monotonic()
                try:
                    cache = Path(os.environ["LIGANDRY_DATA"]) if os.environ.get("LIGANDRY_HOSTED") == "1" else Path(prefix)
                    maps = ensure_grid(receptor_pdbqt, GridSpec.from_box(box, spacing), cache / "cache" / "grids",
                                       find_tool(prefix, "autogrid4"), extra_types=types, log=log)
                finally:
                    result.maps_seconds += time.monotonic() - t_maps                 # building them, or finding them in the cache; also until it gave up
                result.maps_built = result.maps_built or maps.built
                params["maps_fld"] = str(maps.fld)
            except PrepError as exc:
                result.engine_errors[engine.id] = f"grid maps failed: {exc}"
                continue
        use_pdbqt = engine.receptor_format == "pdbqt" and receptor_pdbqt is not None
        formats = formats_by_engine[engine.id]
        inputs = EngineInputs(receptor_pdbqt if use_pdbqt else Path(receptor), params,
                              reads_file=formats[0] if formats else "smiles",
                              ligand_formats=formats if formats != tuple(engine.ligand_formats) else None)
        if formats and formats[0] == "pdbqt" and tuple(engine.ligand_formats)[:1] != ("pdbqt",):
            for lig in result.ligands:                               # an opened ring's glue atoms are only for AutoDock-GPU
                audit = result.audits.get(lig.name)
                if audit and audit.get("counts", {}).get("cut") and "sdf" in lig.files:
                    inputs.ligand_files[lig.name] = lig.files["sdf"]
        result.engine_inputs[engine.id] = inputs
    return result
