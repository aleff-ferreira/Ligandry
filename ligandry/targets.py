"""Targets (receptors): storage, analysis, choices, Decisions, notices, cleaning, preparation and named boxes.

One target lives in `<home>/targets/<id>/`:

    original.<ext>     the file as uploaded or fetched (never changed; its sha256 is the target identity)
    target.json        this document: analysis, choices, decisions, prepared card, saved pockets, reference files
    cleaned.pdb        the structure after the choices (the viewer's "As prepared" view, the preparation input)
    cleaned.json       what was changed to make it, the id map of chains and residues the PDB format could not hold, and the
                       hash of the choices it was made for
    atoms.json         the atom table the box tools read (`ligandry.pocket.AtomTable`), made with cleaned.pdb: the same model,
                       chains and residues, with the file's own ids
    prepared/          `<stem>.pdbqt` written by `ligandry.prep.receptor.prepare_receptor`, plus PDB2PQR output
    references/        reference molecule files placed in the protein frame (box suggestion, GNINA autobox, redock)
    pockets.json       the geometric pocket scan, once run

Rules from UX_SPEC 4.1 and 4.7: water and the listed additives default to Remove and are named; every other
non-protein group and every non-standard residue is a Decision with no default; hydrogens are kept when the file
has them (the 20 percent rule of `prep/receptor.py`), else added at the chosen pH; the file is never changed in place.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import uuid
import zlib
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .paths import get_data, get_home
from .pocket import AtomTable
from .prep import receptor_analysis as ra
from .prep.receptor import (MIN_H_FRACTION, apply_chosen_histidines, apply_histidine_states, has_hydrogens, histidine_states,
                            metal_override_warnings, prepare_receptor, protonate_pdb, replace_guard_warnings, warnings_to_file)
from .prep.tools import PrepError, find_tool, run_tool

WORKER = Path(ra.__file__)
MAX_UPLOAD_BYTES = 64 << 20
ID_RE = re.compile(r"[0-9a-f]{12}")
DEFAULT_PH = 7.4
RECOMMENDED_PH = (6.0, 8.0)
HIS_STATES = ("HID", "HIE", "HIP")
RIGID_ENGINES = "AutoDock-GPU, Vina-GPU and GNINA"
CLEAN_VERSION = 2                    # bump when the cleaned structure or its sidecars change: older ones are rebuilt on next use
_LOCK = threading.Lock()
_TABLES: Dict[str, Tuple[Tuple[int, int], AtomTable]] = {}
_BUILD_LOCKS: Dict[str, threading.Lock] = {}


class TargetError(Exception):
    """A request about a target that cannot be honoured; carries the stable code and the HTTP status."""

    def __init__(self, status: int, code: str, title: str, cause: Optional[str] = None, effect: Optional[str] = None,
                 line: Optional[int] = None, fixes: Optional[List[Dict[str, Any]]] = None, current: Any = None,
                 fields: Optional[List[Dict[str, Any]]] = None):
        super().__init__(title)
        self.status, self.code, self.title, self.cause, self.effect, self.line = status, code, title, cause, effect, line
        self.fixes, self.current, self.fields = fixes or [], current, fields


def root() -> Path:
    """Targets live in the data folder (OD6), never in the software prefix."""
    return get_data() / "targets"


def target_dir(target_id: str) -> Path:
    if not ID_RE.fullmatch(target_id) or not (root() / target_id / "target.json").is_file():
        raise TargetError(404, "E_NOT_FOUND", f"No target '{target_id}' exists.", effect="Nothing was changed.")
    return root() / target_id


def load(target_id: str) -> Dict[str, Any]:
    return json.loads((target_dir(target_id) / "target.json").read_text())


def save(doc: Dict[str, Any]) -> None:
    """Atomic write; a preparation job and a request may save the same target, so each writer has its own temporary
    file and the rename happens under the lock. The write is atomic, not the read-change-write around it: a writer that
    loads the document, changes it and saves it must hold `doc_lock(id)` for all three (or use `update`), or the last
    writer silently undoes the other's change."""
    d = root() / doc["id"]
    doc["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    tmp = d / f"target.json.{threading.get_ident()}.tmp"
    with _LOCK:
        tmp.write_text(json.dumps(doc))
        tmp.replace(d / "target.json")


_DOC_LOCKS: Dict[str, threading.RLock] = {}


def doc_lock(target_id: str) -> "threading.RLock":
    """The lock of one target's document: held while loading it, changing it and saving it, so two writers (a request and a
    preparation job, two requests) never overwrite each other's change. Re-entrant; never held across a long tool run."""
    with _LOCK:
        return _DOC_LOCKS.setdefault(target_id, threading.RLock())


def update(target_id: str, change: Any) -> Dict[str, Any]:
    """Load the target's document, apply `change(doc)` and save it, all under `doc_lock`; returns the saved document."""
    with doc_lock(target_id):
        doc = load(target_id)
        change(doc)
        save(doc)
        return doc


def list_targets() -> List[Dict[str, Any]]:
    usage = run_usage()                                            # one read of the run store for every target of the list
    out = []
    for f in sorted(root().glob("*/target.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        out.append(summary(json.loads(f.read_text()), usage))
    return out


def summary(doc: Dict[str, Any], usage: Optional["RunUsage"] = None) -> Dict[str, Any]:
    a = doc.get("analysis") or {}
    return {"id": doc["id"], "name": doc["name"], "created": doc["created"], "created_at": doc["created_at"],
            "format": doc["format"], "sha256": doc["sha256"], "bytes": doc["bytes"], "source": doc["source"],
            "chains": len(a.get("chains", [])), "residues": a.get("residues", 0), "atoms": (a.get("atoms") or {}).get("total", 0),
            "status": doc["status"], "prepared": bool(doc.get("prepared") and doc["prepared"].get("state") == "done"),
            "open_decisions": sum(1 for d in doc.get("decisions", []) if not d.get("answered_by")),
            "saved_boxes": len(doc.get("saved_boxes", [])), "used_by": referenced_by(doc["id"], usage)}


# ---- intake ----------------------------------------------------------------------------------------
def detect_format(filename: str, data: bytes) -> Tuple[str, bool]:
    """(`pdb`|`pdbqt`|`cif`, gzipped) from the name, else from the content."""
    name = filename.lower()
    gz = name.endswith(".gz") or data[:2] == b"\x1f\x8b"
    if gz:
        name = name[:-3] if name.endswith(".gz") else name
    for ext, fmt in ((".pdbqt", "pdbqt"), (".pdb", "pdb"), (".ent", "pdb"), (".cif", "cif"), (".mmcif", "cif")):
        if name.endswith(ext):
            return fmt, gz
    head = data[:4096]
    if gz and data[:2] == b"\x1f\x8b":                       # the first bytes of a stream only: a partial gzip is no error here
        try:
            head = zlib.decompressobj(31).decompress(data[:4096 + 1024], 4096)
        except zlib.error:
            head = b""                                       # a damaged stream is refused by the analysis, with its own words
    try:
        text = head.decode("utf-8", errors="replace")
    except Exception:            # noqa: BLE001
        text = ""
    if "data_" in text[:200] or "_atom_site." in text:
        return "cif", gz
    if "TORSDOF" in text or re.search(r"^(ATOM|HETATM).{70}\s*[-+]?\d\.\d{3} ", text, re.M):
        return "pdbqt", gz
    return "pdb", gz


def create(filename: str, data: bytes, source: Dict[str, Any], prefix: Optional[Path] = None,
           name: Optional[str] = None, is_example: bool = False, keep_blocked: bool = False) -> Dict[str, Any]:
    """Store a receptor file, analyse it and write the first document.

    A file that cannot be a docking target (unreadable, empty, a small molecule, no protein, backbone only) raises the
    `T-*` blocker as an error and leaves nothing behind (API_CONTRACT 5.1); `keep_blocked` keeps the document with the
    blocker as a notice instead (the CLI's "show me what you found" path).
    """
    if len(data) > MAX_UPLOAD_BYTES:
        raise TargetError(413, "T-TOO-BIG", f"This file is larger than the {MAX_UPLOAD_BYTES >> 20} MB limit.")
    if not data.strip():
        raise TargetError(422, "T-EMPTY", "No atoms were found in this file.")
    fmt, gz = detect_format(filename, data)
    target_id = uuid.uuid4().hex[:12]
    d = root() / target_id
    d.mkdir(parents=True)
    original = d / f"original.{fmt}{'.gz' if gz else ''}"
    original.write_bytes(data)
    doc: Dict[str, Any] = {
        "id": target_id, "name": name or Path(filename).name or "target", "filename": Path(filename).name,
        "created": time.time(), "created_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "format": fmt, "gzipped": gz,
        "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), "source": source, "status": "analysing",
        "analysis": None, "choices": None, "decisions": [], "notices": [], "prepared": None, "saved_boxes": [],
        "pockets": None, "analysis_backend": None, "is_example": is_example, "references": [], "prepare_job": None,
    }
    try:
        analysis, backend = analyse(original, prefix)
        doc["analysis"], doc["analysis_backend"] = analysis, backend
        doc["choices"] = default_choices(analysis, fmt)
        doc["status"] = "ready"
    except ra.TooBig as exc:                                  # a gzip that unpacks to more than any structure: 413, like an upload that is too big
        shutil.rmtree(d, ignore_errors=True)
        raise TargetError(413, "T-TOO-BIG", f"This file is larger than the {ra.MAX_UNCOMPRESSED_BYTES >> 20} MB limit once uncompressed.",
                          effect="Nothing was stored.") from exc
    except ra.Unreadable as exc:
        if not keep_blocked:
            shutil.rmtree(d, ignore_errors=True)
            raise TargetError(415, "T-UNREADABLE", f"That file is not a protein structure we can read: line {exc.line or '?'}: {exc.reason}.",
                              cause=f"line {exc.line or '?'}: {exc.reason}", effect="Nothing was stored.", line=exc.line)
        doc["status"] = "error"
        doc["notices"] = [_notice("T-UNREADABLE", "blocker",
                                  f"That file is not a protein structure we can read: line {exc.line or '?'}: {exc.reason}.")]
        save(doc)
        return doc
    refresh(doc)
    blockers = [n for n in doc["notices"] if n["severity"] == "blocker"]
    if blockers and not keep_blocked:
        shutil.rmtree(d, ignore_errors=True)
        b = blockers[0]
        raise TargetError(422, b["code"], b["title"], cause=b.get("cause"), effect="Nothing was stored.",
                          fixes=b.get("fixes") or [])
    save(doc)
    return doc


def analyse(original: Path, prefix: Optional[Path]) -> Tuple[Dict[str, Any], str]:
    """The analysis document; the worker env when present, else in-process. The atom table the box tools read is not made
    here: it is a by-product of cleaning (`cleaned_pdb`), so it always describes the structure the choices give."""
    python = _worker_python(prefix)
    if python and not original.name.startswith("original.pdbqt"):
        proc = subprocess.run([str(python), str(WORKER), "analyse", str(original)], capture_output=True,
                              text=True, timeout=600)
        if proc.returncode != 0 or not proc.stdout.strip():
            raise ra.Unreadable("the analysis worker failed: " + " | ".join(proc.stderr.strip().splitlines()[-2:]))
        out = json.loads(proc.stdout.splitlines()[-1])
        if not out.get("ok"):
            raise (ra.TooBig if out.get("code") == ra.TooBig.code else ra.Unreadable)(out.get("reason", "unreadable"), out.get("line"))
        analysis, backend = out["analysis"], "worker"
    else:
        analysis, backend = ra.analyse_file(original), "in-process"
    return analysis, backend


def _worker_python(prefix: Optional[Path]) -> Optional[Path]:
    try:
        return find_tool(prefix or get_home(), "meeko-python")
    except PrepError:
        return None


def atom_table(doc: Dict[str, Any], prefix: Optional[Path] = None) -> AtomTable:
    """The atoms the box tools read, as arrays: the model, chains, residues and groups the choices give (what is prepared and
    docked, plus the hetero groups taken out, which a box can still surround), with the file's own chain ids and residue
    numbers. Rebuilt with `cleaned_pdb` whenever the choices that change the structure change; cached per file version."""
    cleaned_pdb(doc, prefix)                                       # makes atoms.json for the current choices when it is out of date
    path = root() / doc["id"] / "atoms.json"
    st = path.stat()
    stamp = (st.st_mtime_ns, st.st_size)
    with _LOCK:
        cached = _TABLES.get(doc["id"])
        if cached and cached[0] == stamp:
            return cached[1]
    table = AtomTable(json.loads(path.read_text()))
    with _LOCK:
        _TABLES[doc["id"]] = (stamp, table)
    return table


# ---- choices, decisions and notices ------------------------------------------------------------------
def default_choices(analysis: Dict[str, Any], fmt: str) -> Dict[str, Any]:
    """Safe, reversible, recorded defaults (4.7); anything without a safe value is left `null` (a Decision)."""
    # The protein chains, and the chains that hold no polymer at all (an ion, a cofactor or the waters in a chain id of their own):
    # those hold what a Decision is about, so they start kept; taking such a chain off takes its groups with it, like any chain.
    protein_chains = [c["id"] for c in analysis["chains"] if c["kind"] in ("protein", "peptide")]
    protein_chains += [c["id"] for c in analysis["chains"] if c["kind"] == "other"]
    additives = {g["resname"]: "remove" for g in analysis["hetero_groups"] if g.get("additive")}
    hetero: Dict[str, Optional[str]] = {g["resname"]: None for g in analysis["hetero_groups"] if not g.get("additive")}
    hetero.update({g["resname"]: None for g in analysis["ions"]})
    return {"chains": protein_chains, "model": analysis.get("model_used", 1), "altloc": "highest_occupancy",
            "waters": "remove", "selected_waters": [], "additives": additives, "hetero": hetero,
            "nonstandard": {r["resname"]: None for r in analysis["nonstandard_residues"]},
            "ph": DEFAULT_PH, "histidines": {}, "as_is": fmt == "pdbqt"}


def _notice(code: str, severity: str, title: str, cause: Optional[str] = None, effect: Optional[str] = None,
            fixes: Optional[List[Dict[str, Any]]] = None, evidence: Optional[str] = None, persistent: bool = False) -> Dict[str, Any]:
    return {"id": code, "code": code, "severity": severity, "title": title, "cause": cause, "effect": effect, "raw": None,
            "subject": None, "fixes": fixes or [], "evidence": evidence, "persistent": persistent}


def _fix(fix_id: str, label: str, patch: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {"id": fix_id, "label": label, "kind": "apply", "patch": patch}


def _plural(n: int, word: str) -> str:
    return f"{n:,} {word}{'' if n == 1 else 's'}"


def waters_in_kept_chains(a: Dict[str, Any], kept_chains: set) -> int:
    """How many waters keeping all of them keeps: those of kept chains, and those that name no chain (what the cleaner does)."""
    w = a.get("waters") or {}
    by_chain = w.get("by_chain")
    if by_chain is None:                                              # an analysis made before the count by chain: the whole count
        return int(w.get("count", 0))
    return sum(n for c, n in by_chain.items() if not c or c in kept_chains)


def _water_instances(a: Dict[str, Any]) -> Optional[List[Dict[str, Any]]]:
    """The waters the analysis lists, when the list is the whole set (it holds the 120 nearest the protein, and says when it left some out)."""
    w = a.get("waters") or {}
    instances = w.get("instances")
    return None if instances is None or w.get("instances_truncated") else list(instances)


def known_water_ids(a: Dict[str, Any]) -> Optional[set]:
    """Every name a water of the file answers to in a choice of selected waters; None when the analysis cannot say."""
    instances = _water_instances(a)
    if instances is None:
        return None
    return set().union(*(ra.water_aliases(i["resname"], i["chain"], i["resseq"], i.get("icode", "")) for i in instances)) if instances else set()


def selected_waters_kept(a: Dict[str, Any], selected: Sequence[str], kept_chains: set) -> Tuple[int, List[str]]:
    """`(how many waters a choice of selected waters keeps, the chosen names that match no water of a kept chain)`. When the
    analysis lists only some of the waters the names cannot be checked: every one counts."""
    instances = _water_instances(a)
    if instances is None:
        return len(selected), []
    chosen, hit, kept = set(selected), set(), 0
    for inst in instances:
        if inst.get("chain") and inst["chain"] not in kept_chains:
            continue
        got = ra.water_aliases(inst["resname"], inst["chain"], inst["resseq"], inst.get("icode", "")) & chosen
        if got:
            kept += 1
            hit |= got
    return kept, [s for s in selected if s not in hit]


def refresh(doc: Dict[str, Any]) -> None:
    """Recompute notices and Decisions from the analysis and the current choices."""
    a, ch = doc["analysis"], doc["choices"]
    notices: List[Dict[str, Any]] = []
    decisions: List[Dict[str, Any]] = []
    polymer = [c for c in a["chains"] if c["kind"] in ("protein", "peptide", "nucleic")]
    protein = [c for c in a["chains"] if c["kind"] in ("protein", "peptide")]
    small = [g for g in a["hetero_groups"] if g["heavy_atoms_each"] < 100]
    if a["atoms"]["total"] == 0:
        notices.append(_notice("T-EMPTY", "blocker", "No atoms were found in this file."))
    elif not polymer and len(a["hetero_groups"]) + len(a["ions"]) >= 1 and len(small) == len(a["hetero_groups"]):
        notices.append(_notice("T-NOT-PROTEIN", "blocker",
                               "This file looks like a small molecule, not a protein. Add it in the Molecules step.",
                               fixes=[{"id": "molecules", "label": "Add it in the Molecules step", "kind": "navigate", "to": "molecules"}]))
    elif not protein:
        others = len(a["hetero_groups"]) + len(a["ions"])
        nucleic = sum(1 for c in a["chains"] if c["kind"] == "nucleic")
        notices.append(_notice("T-NO-PROTEIN", "blocker",
                               f"No protein found in this file: it contains {_plural(nucleic, 'DNA or RNA chain')} and "
                               f"{_plural(others, 'other group')}. Ligandry docks into proteins."))
    elif a["ca_only"]:
        notices.append(_notice("T-CA-ONLY", "blocker", "Only backbone atoms were found. Docking needs side chains."))
    if a["models"] > 1:
        notices.append(_notice("T-NMR", "heads_up", f"This file holds {a['models']} models of the same protein. Using model {ch['model']}.",
                               fixes=[_fix("choose-model", "Choose another", [{"op": "replace", "path": "/model", "value": ch["model"]}])]))
    if a["altlocs"]["atoms"]:
        which = "the more likely one (A)" if ch["altloc"] == "highest_occupancy" else f"position {ch['altloc']}"
        n_alt = a["altlocs"]["atoms"]
        notices.append(_notice("T-ALTLOC", "info", f"{n_alt:,} atom{' has' if n_alt == 1 else 's have'} two possible positions. Using {which}."))
    kept_chains = set(ch.get("chains") or [])
    if a["waters"]["count"]:
        remove_fix = [_fix("remove-waters", "Remove waters", [{"op": "replace", "path": "/waters", "value": "remove"}])]
        if ch["waters"] == "remove":
            n_water = a["waters"]["count"]
            notices.append(_notice("T-WATER", "info", f"{n_water:,} water{' is' if n_water == 1 else 's are'} removed. Keep crystallographic waters "
                                   "only if you know a bridging water matters.",
                                   fixes=[_fix("keep-waters", "Keep waters", [{"op": "replace", "path": "/waters", "value": "keep"}])]))
        elif ch["waters"] == "selected":
            sel = list(ch.get("selected_waters") or [])
            preview = ", ".join(sel[:5]) + ("..." if len(sel) > 5 else "")
            found, missing = selected_waters_kept(a, sel, kept_chains)
            text = f"{found:,} selected water(s) kept as part of the protein ({preview or 'none'})."
            if missing:
                text += f" Not among the waters of the kept chains: {', '.join(missing[:5])}{'...' if len(missing) > 5 else ''}."
            notices.append(_notice("T-WATER", "heads_up", text, fixes=remove_fix))
        else:
            n_kept = waters_in_kept_chains(a, kept_chains)
            if n_kept:
                notices.append(_notice("T-WATER", "heads_up", f"{n_kept:,} water{' is' if n_kept == 1 else 's are'} kept as part of the protein.", fixes=remove_fix))
            else:
                notices.append(_notice("T-WATER", "info", "The waters of this file belong to chains you removed, so none are kept.",
                                       fixes=remove_fix))
    additives_by_name: Dict[str, Dict[str, Any]] = {}
    for g in a["hetero_groups"]:
        if not g.get("additive"):
            continue
        if g.get("chain") and kept_chains and g["chain"] not in kept_chains:
            continue
        rn = g["resname"]
        if rn not in additives_by_name:
            additives_by_name[rn] = {"resname": rn, "role": g["role"], "count": g["count"]}
        else:
            additives_by_name[rn]["count"] += g["count"]
    additives = list(additives_by_name.values())
    removed = [g for g in additives if ch["additives"].get(g["resname"], "remove") == "remove"]
    kept = [g for g in additives if ch["additives"].get(g["resname"]) == "keep"]
    if removed:
        names = ", ".join(f"{g['role']['label']} ({g['resname']}) x{g['count']}" for g in removed)
        notices.append(_notice("T-ADDITIVES", "info", f"Removed as crystallisation additives: {names}.",
                               fixes=[_fix(f"keep-{g['resname']}", f"Keep {g['resname']}",
                                           [{"op": "add", "path": f"/additives/{g['resname']}", "value": "keep"}]) for g in removed]))
    if kept:
        names = ", ".join(f"{g['role']['label']} ({g['resname']}) x{g['count']}" for g in kept)
        notices.append(_notice("T-ADDITIVES-KEPT", "heads_up", f"Kept although usually an additive: {names}."))
    hetero_by_name: Dict[str, Dict[str, Any]] = {}
    for g in list(a["hetero_groups"]) + list(a["ions"]):
        if g.get("additive"):
            continue
        if g.get("chain") and kept_chains and g["chain"] not in kept_chains:
            continue
        rn = g["resname"]
        if rn not in hetero_by_name:
            hetero_by_name[rn] = {"resname": rn, "count": g["count"], "role": g["role"]}
        else:
            hetero_by_name[rn]["count"] += g["count"]
    for rn, g in hetero_by_name.items():
        answer = ch["hetero"].get(g["resname"])
        role = g["role"]
        what = f"{role['label']}" + (" (guess)" if role.get("guess") else "")
        lead = "Cofactors shape many pockets. " if role["kind"] in ("cofactor", "nucleotide") else (
            "Metal ions often sit in the active site. " if role["kind"] == "ion" else "")
        decisions.append({
            "id": f"hetero_group:{g['resname']}", "kind": "hetero_group",
            "question": f"{g['resname']} x{g['count']} found ({what}). {lead}Keep {'it' if g['count'] == 1 else 'them'} as part of the protein?",
            "required": True,
            "options": [
                {"id": "keep", "label": "Keep as part of the protein",
                 "consequence": "AutoDock-GPU, GNINA, Vina-GPU: part of the receptor · DynamicBind: always removes them · "
                                "Boltz-2: reads the sequence only, ignores them. Not verified: how receptor preparation treats kept cofactors.",
                 "patch": [{"op": "add", "path": f"/hetero/{g['resname']}", "value": "keep"}]},
                {"id": "remove", "label": "Remove",
                 "consequence": "The pocket is searched as if the group were absent.",
                 "patch": [{"op": "add", "path": f"/hetero/{g['resname']}", "value": "remove"}]}],
            "affects": {"ligands": 0, "engines": ["autodock-gpu", "gnina", "vina-gpu"]},
            "answered_by": {"option": answer, "at": ch.get("answered_at", {}).get(f"hetero:{g['resname']}", "")} if answer else None})
        if answer == "keep":
            notices.append(_notice("T-HETERO-KEEP-UNVERIFIED", "heads_up",
                                   f"{g['resname']} is kept as part of the protein. Not verified: how receptor preparation treats kept cofactors.",
                                   evidence="unverified", persistent=True))
    for r in a["nonstandard_residues"]:
        answer = ch["nonstandard"].get(r["resname"])
        treat = r.get("treat_as")
        label = {"MET": "methionine", "SER": "serine", "THR": "threonine", "TYR": "tyrosine", "CYS": "cysteine",
                 "PRO": "proline", "LYS": "lysine", "GLU": "glutamate", "ALA": "alanine"}.get(treat or "", treat or "the standard residue")
        decisions.append({
            "id": f"nonstandard_residue:{r['resname']}", "kind": "nonstandard_residue",
            "question": f"{r['resname']} x{r['count']} found. Treat them as {label}?", "required": True,
            "options": [
                {"id": "treat", "label": f"Treat as {label}",
                 "consequence": (f"The residue is renamed {treat}, and the atoms {treat} does not have are dropped"
                                 + (" (its selenium becomes sulfur)." if r["resname"] == "MSE" else ".")),
                 "patch": [{"op": "add", "path": f"/nonstandard/{r['resname']}", "value": treat}]},
                {"id": "remove", "label": "Remove", "consequence": "The residue is deleted, leaving a gap in the chain.",
                 "patch": [{"op": "add", "path": f"/nonstandard/{r['resname']}", "value": "remove"}]}],
            "affects": {"ligands": 0, "engines": ["autodock-gpu", "gnina", "vina-gpu"]},
            "answered_by": {"option": "treat" if answer and answer != "remove" else answer,
                            "at": ch.get("answered_at", {}).get(f"nonstandard:{r['resname']}", "")} if answer else None})
    for gap in a["gaps"]:
        if gap["source"] == "numbering":
            notices.append(_notice("T-GAPS", "heads_up", f"Chain {gap['chain']}: residues {gap['after'] + 1} to {gap['before'] - 1} are missing in the file."))
        else:
            notices.append(_notice("T-GAPS", "heads_up", f"Chain {gap['chain']}: the chain breaks between residues {gap['after']} and "
                                   f"{gap['before']} ({gap['ca_distance_angstrom']} Å between their backbones)."))
    h = a["hydrogens"]
    if doc["format"] == "pdbqt":
        notices.append(_notice("T-PDBQT-AS-IS", "info", "This file is already prepared (PDBQT). Ligandry uses it as it is: "
                               "its hydrogens, charges and atom types are kept."))
    elif h["present"]:
        notices.append(_notice("T-HYDROGENS", "info", f"Found in your file ({h['count']:,}). Kept as they are. "
                               "Your file already has hydrogens, so pH is not used."))
    else:
        notices.append(_notice("T-HYDROGENS", "info", f"Hydrogens will be added at pH {ch['ph']:g} with PDB2PQR and PROPKA."))
    active_his = active_histidines(doc)
    if active_his and doc["format"] != "pdbqt":                        # applied whether or not the file brought its hydrogens
        when = "applied after hydrogens are added." if not h["present"] else "applied to the hydrogens of your file."
        notices.append(_notice("T-HIS-OVERRIDE", "info", f"{_plural(len(active_his), 'histidine form')} chosen by you; {when}"))
    if not ch["chains"] and protein:
        notices.append(_notice("T-CHAINS-NONE", "blocker", "Keep at least one protein chain."))
    nucleic = [c["id"] for c in a["chains"] if c["kind"] == "nucleic"]
    if nucleic and protein:
        notices.append(_notice("T-NUCLEIC", "info", f"DNA or RNA chain{'s' if len(nucleic) > 1 else ''} {', '.join(nucleic)} "
                               "listed separately, off."))
    notices.append(_notice("X-REC-RIGID", "info", f"The protein is held still for {RIGID_ENGINES}. Flexible side chains are not "
                           "available yet.", persistent=True))
    if doc.get("prepared") and doc["prepared"].get("state") == "done":
        if doc["prepared"].get("hydrogens_added"):
            notices.append(_notice("T-NOH-ADDED", "info", "Hydrogens were added."))
        for w in doc["prepared"].get("metal_warnings") or []:
            notices.append(_notice(w["code"], "heads_up", w["text"]))
    doc["notices"], doc["decisions"] = notices, decisions
    blockers = [n for n in notices if n["severity"] == "blocker"]
    doc["status"] = "blocked" if blockers else "needs_you" if any(not d["answered_by"] for d in decisions) else "ready"


def apply_choices(doc: Dict[str, Any], patch: Dict[str, Any]) -> Dict[str, Any]:
    """Merge a choices patch (validated) into the document; invalidates the prepared receptor when something changed."""
    a, ch = doc["analysis"], dict(doc["choices"])
    before = json.dumps(doc["choices"], sort_keys=True)
    now = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    answered = dict(ch.get("answered_at") or {})
    if "chains" in patch:
        chains = list(patch["chains"] or [])
        known = {c["id"] for c in a["chains"]}
        bad = [c for c in chains if c not in known]
        if bad:
            raise TargetError(422, "T-CHAIN-UNKNOWN", f"No chain {', '.join(bad)} in this file.")
        if not any(c["id"] in chains and c["kind"] in ("protein", "peptide") for c in a["chains"]):
            raise TargetError(422, "T-CHAINS-NONE", "Keep at least one protein chain.")
        ch["chains"] = chains
    if "model" in patch:
        model = int(patch["model"])
        if not (1 <= model <= a["models"]):
            raise TargetError(422, "T-MODEL", f"This file holds {a['models']} model{'s' if a['models'] != 1 else ''}.")
        ch["model"] = model
    if "altloc" in patch:
        alt = str(patch["altloc"])
        if alt != "highest_occupancy" and alt not in a["altlocs"]["labels"]:
            raise TargetError(422, "T-ALTLOC-UNKNOWN", f"No alternate position '{alt}' in this file.")
        ch["altloc"] = alt
    if "waters" in patch:
        if patch["waters"] not in ("remove", "keep", "selected"):
            raise TargetError(422, "T-WATER-CHOICE", "Waters can be 'remove', 'keep', or 'selected'.")
        ch["waters"] = patch["waters"]
    if "selected_waters" in patch:
        chosen = [str(w).strip() for w in (patch.get("selected_waters") or []) if str(w).strip()]
        known = known_water_ids(a)
        unknown = [w for w in chosen if known is not None and w not in known]
        if unknown:
            raise TargetError(422, "T-WATER-UNKNOWN", f"No water {', '.join(unknown[:3])}{'...' if len(unknown) > 3 else ''} in this file.",
                              effect="Nothing was changed.")
        ch["selected_waters"] = chosen
    for field, allowed, known_names, prefix in (
            ("additives", ("keep", "remove"), {g["resname"] for g in a["hetero_groups"] if g.get("additive")}, "additives"),
            ("hetero", ("keep", "remove"), {g["resname"] for g in a["hetero_groups"] if not g.get("additive")} | {g["resname"] for g in a["ions"]}, "hetero")):
        for resname, value in (patch.get(field) or {}).items():
            resname = resname.upper()
            if resname not in known_names:
                raise TargetError(422, "T-GROUP-UNKNOWN", f"No group {resname} in this file.")
            if value not in allowed:
                raise TargetError(422, "T-GROUP-CHOICE", f"{resname} can be {' or '.join(allowed)}.")
            ch[field] = {**ch[field], resname: value}
            answered[f"{prefix}:{resname}"] = now
    for resname, value in (patch.get("nonstandard") or {}).items():
        resname = resname.upper()
        known = {r["resname"]: r for r in a["nonstandard_residues"]}
        if resname not in known:
            raise TargetError(422, "T-RESIDUE-UNKNOWN", f"No residue {resname} in this file.")
        treat = known[resname].get("treat_as")
        if value in ("treat", "map"):                                   # the contract's word is `map`
            value = treat
        if value not in ("remove", treat):
            raise TargetError(422, "T-RESIDUE-CHOICE", f"{resname} can be treated as {treat} or removed.")
        ch["nonstandard"] = {**ch["nonstandard"], resname: value}
        answered[f"nonstandard:{resname}"] = now
    if "ph" in patch:
        ph = float(patch["ph"])
        if not (0.0 <= ph <= 14.0):
            raise TargetError(422, "T-PH", "pH must be between 0 and 14 (6.0 to 8.0 is recommended).")
        ch["ph"] = ph
    for his_id, state in (patch.get("histidines") or {}).items():
        known_his = {h["id"] for h in a["histidines"]}
        if his_id not in known_his:
            raise TargetError(422, "T-HIS-UNKNOWN", f"No histidine {his_id} in this file.")
        if state is None:
            ch["histidines"] = {k: v for k, v in ch["histidines"].items() if k != his_id}
            continue
        if state not in HIS_STATES:
            raise TargetError(422, "T-HIS-STATE", f"A histidine can be {', '.join(HIS_STATES)}.")
        ch["histidines"] = {**ch["histidines"], his_id: state}
    ch["answered_at"] = answered
    doc["choices"] = ch
    if json.dumps(ch, sort_keys=True) != before:
        if doc.get("prepared") and doc["prepared"].get("state") == "done":
            doc["prepared"] = {"state": "stale", "text": "The choices changed after the protein was prepared. Prepare it again."}
        drop_derived(doc["id"])
    refresh(doc)
    return doc


def drop_derived(target_id: str) -> None:
    """Forget what was made from the earlier choices: the cleaned structure and its record, the pocket scan and the P2Rank
    predictions. (The atom table is replaced, never removed, when the cleaned structure is made again; each of these also
    carries the hash of the choices it was made for, so a stale one is never served even if this is missed.)"""
    d = root() / target_id
    for name in ("cleaned.pdb", "cleaned.json", "pockets.json"):
        (d / name).unlink(missing_ok=True)
    for p2 in d.glob("p2rank-*.json"):
        p2.unlink(missing_ok=True)
    with _LOCK:
        _TABLES.pop(target_id, None)


# ---- cleaning and preparation ---------------------------------------------------------------------------
def clean_choices(doc: Dict[str, Any]) -> Dict[str, Any]:
    ch = doc["choices"]
    hetero = {**{k: v for k, v in ch["hetero"].items() if v}, **{k: v for k, v in ch["additives"].items()}}
    for g in doc["analysis"]["hetero_groups"]:
        if g.get("additive"):
            hetero.setdefault(g["resname"], "remove")
    return {
        "model": ch["model"],
        "chains": ch["chains"],
        "altloc": ch["altloc"],
        "waters": ch["waters"],
        "selected_waters": list(ch.get("selected_waters") or []),
        "hetero": hetero,
        "nonstandard": {k: v for k, v in ch["nonstandard"].items() if v},
    }


def original_path(doc: Dict[str, Any]) -> Path:
    d = root() / doc["id"]
    return next(d.glob("original.*"))


def supplied_pdbqt(doc: Dict[str, Any]) -> Path:
    """Use an already prepared file byte-for-byte, uncompressing gzip containers."""
    source = original_path(doc)
    if not doc.get("gzipped"):
        return source
    dst = source.with_name("supplied.pdbqt")
    data = gunzip(source.read_bytes())
    if not dst.exists() or dst.read_bytes() != data:
        from tempfile import NamedTemporaryFile
        with NamedTemporaryFile(dir=dst.parent, delete=False) as handle:
            handle.write(data)
            staged = Path(handle.name)
        staged.replace(dst)
    return dst


def gunzip(data: bytes) -> bytes:
    """The bytes of a gzip file of a target, bounded (`ra.gunzip`); a stored file that cannot be unpacked is a `TargetError`."""
    try:
        return ra.gunzip(data)
    except ra.Unreadable as exc:
        raise TargetError(413 if exc.code == ra.TooBig.code else 422, exc.code or "T-UNREADABLE", f"This file cannot be unpacked: {exc.reason}.",
                          effect="Nothing was changed.") from exc


def _without_paths(text: str, prefix: Optional[Path] = None) -> str:
    # Process complete paths before taking a diagnostic excerpt. Otherwise
    # even a short error can expose the suffix of a long workspace path.
    folders = ((root(), "<data>/targets"), (prefix or get_home(), "<prefix>"), (Path.home(), "~"))
    for folder, name in sorted(folders, key=lambda item: len(str(item[0])), reverse=True):
        text = text.replace(str(folder), name)
    return text


def cleaning_hash(doc: Dict[str, Any]) -> str:
    """What `cleaned.pdb`, its atom table and the pocket scan depend on: the cleaning choices of the file. The pH and the histidine
    forms change the preparation, not the geometry, so they are not in it (`options_hash` has them)."""
    body = {"clean": clean_choices(doc), "format": doc["format"], "version": CLEAN_VERSION}
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:16]


def _build_lock(target_id: str) -> threading.Lock:
    with _LOCK:
        return _BUILD_LOCKS.setdefault(target_id, threading.Lock())


def _clean_failure(reason: str, code: Optional[str], stderr: str, prefix: Optional[Path], what: str) -> TargetError:
    """The refusal for a cleaning that did not produce a structure: nothing left, too many chains, or a tool failure."""
    reason = (reason or "").strip()
    if "no atoms remain" in reason.lower():
        return TargetError(422, "T-EMPTY", reason or "Cleaning removed all atoms.")
    if code == ra.ChainLimit.code:
        return TargetError(422, code, "This structure has more kept chains than the PDB format has letters for.", cause=reason,
                           effect="Nothing was changed.")
    cause = _without_paths(reason, prefix) if reason else _without_paths((stderr or "").strip(), prefix)[-400:]
    return TargetError(500, "E_CLEAN_FAILED", what, cause=cause)


def _run_cleaner(doc: Dict[str, Any], choices: Dict[str, Any], out: Path, atoms_out: Optional[Path], prefix: Optional[Path],
                 what: str = "Cleaning the structure failed.") -> Dict[str, Any]:
    """Clean the original structure with `choices` into the PDB file `out` (and the box tools' atom table into `atoms_out`) and
    return the "what we changed" record. The worker env reads mmCIF; without it the in-process reader does PDB. Each output is
    written under a temporary name and moved into place, so a reader never meets a half-written file."""
    original = original_path(doc)
    python = _worker_python(prefix)
    tag = f"{os.getpid()}-{threading.get_ident()}"
    tmp_out = out.with_name(f"{out.name}.{tag}.tmp")
    tmp_atoms = atoms_out.with_name(f"{atoms_out.name}.{tag}.tmp") if atoms_out is not None else None
    choices_file = out.with_name(f"choices-{tag}.json")
    try:
        if python and doc["format"] != "pdbqt":
            choices_file.write_text(json.dumps(choices))
            cmd = [str(python), str(WORKER), "clean", str(original), str(choices_file), str(tmp_out)] + ([str(tmp_atoms)] if tmp_atoms else [])
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
            if proc.returncode != 0 or not proc.stdout.strip():
                raise TargetError(500, "E_CLEAN_FAILED", what, cause=_without_paths((proc.stderr or "").strip(), prefix)[-400:])
            try:
                payload = json.loads(proc.stdout.splitlines()[-1])
            except ValueError:
                payload = {"ok": False, "reason": "invalid worker output"}
            if not isinstance(payload, dict):
                payload = {"ok": False, "reason": "invalid worker output"}
            if not payload.get("ok") or "changes" not in payload:
                raise _clean_failure(str(payload.get("reason") or ""), payload.get("code"), proc.stderr, prefix, what)
            changes = payload["changes"]
        else:
            try:
                changes = ra.clean_file(original, choices, tmp_out, tmp_atoms)
            except ra.Unreadable as exc:
                raise _clean_failure(str(exc.reason or ""), exc.code, "", prefix, what) from exc
        tmp_out.replace(out)
        if tmp_atoms is not None:
            tmp_atoms.replace(atoms_out)
        return changes
    finally:
        for leftover in (tmp_out, tmp_atoms, choices_file):
            if leftover is not None:
                leftover.unlink(missing_ok=True)


def cleaned_pdb(doc: Dict[str, Any], prefix: Optional[Path] = None) -> Tuple[Path, Dict[str, Any]]:
    """The structure after the choices, with the "what we changed" record (rebuilt when the choices changed).

    `cleaned.pdb` is what the viewer shows and the preparation reads; `cleaned.json` is the record, with the map of the
    chains and residues the PDB format could not hold as they were (`changes["id_map"]`) and the hash of the choices it was
    made for; `atoms.json` is the box tools' atom table of the same result. They are made together, and a set made for other
    choices is never served."""
    d = root() / doc["id"]
    out, changes_file, atoms_file = d / "cleaned.pdb", d / "cleaned.json", d / "atoms.json"
    want = cleaning_hash(doc)

    def current() -> Optional[Dict[str, Any]]:
        if out.is_file() and changes_file.is_file() and atoms_file.is_file():
            try:
                changes = json.loads(changes_file.read_text())
            except ValueError:
                return None
            if isinstance(changes, dict) and changes.get("cleaning_hash") == want:
                return changes
        return None

    changes = current()
    if changes is not None:
        return out, changes
    with _build_lock(doc["id"]):
        changes = current()                                            # another request may have made it while this one waited
        if changes is not None:
            return out, changes
        changes = _run_cleaner(doc, clean_choices(doc), out, atoms_file, prefix)
        changes["cleaning_hash"] = want
        tmp = changes_file.with_name(f"cleaned.json.{os.getpid()}-{threading.get_ident()}.tmp")
        tmp.write_text(json.dumps(changes))
        tmp.replace(changes_file)                                      # last: its presence says the other two are complete
        return out, changes


def open_decisions(doc: Dict[str, Any]) -> List[str]:
    return [d["id"] for d in doc.get("decisions", []) if not d.get("answered_by")]


def active_histidines(doc: Dict[str, Any]) -> Dict[str, str]:
    """The histidine forms the user chose for histidines of kept chains (a choice for a removed chain changes nothing)."""
    a, ch = doc.get("analysis") or {}, doc.get("choices") or {}
    kept_chains = set(ch.get("chains") or [])
    kept = {hs["id"] for hs in a.get("histidines", []) if not (hs.get("chain") and kept_chains and hs["chain"] not in kept_chains)}
    return {k: v for k, v in (ch.get("histidines") or {}).items() if v and k in kept}


def _refuse_unanswered(doc: Dict[str, Any]) -> None:
    """What stops a protein from being prepared: a Decision that has no answer, or a blocker the analysis found."""
    open_ids = open_decisions(doc)
    if open_ids:
        raise TargetError(409, "DECISIONS_OPEN", f"{len(open_ids)} decision{'s' if len(open_ids) != 1 else ''} to make first.",
                          effect="The protein is not prepared until every non-protein group has a Keep or Remove answer.",
                          cause="Open: " + ", ".join(open_ids), current={"decisions": open_ids})
    blockers = [n for n in doc["notices"] if n["severity"] == "blocker"]
    if blockers:
        raise TargetError(409, blockers[0]["id"], blockers[0]["title"])


def _require_tools(prefix: Path) -> None:
    """The preparation tools must be installed (the same refusal `POST /prepare` gives, with the install fix)."""
    try:
        find_tool(prefix, "mk_prepare_receptor")
    except PrepError as exc:
        raise TargetError(503, "E_WORKER_UNAVAILABLE", "Preparing a protein needs the rdkit-meeko environment, which is not installed.",
                          cause=str(exc), effect="Nothing was prepared.",
                          fixes=[{"id": "install_rdkit", "label": "Install the RDKit environment", "kind": "install",
                                  "component": "rdkit-meeko"}])


def _swap_in(staging: Path, final: Path) -> None:
    """Make the whole `staging` folder the folder `final` in one rename (the old one is set aside and removed after), so the files
    that finished screens point at (`final/<file>`) are never missing while a new preparation runs, and a preparation that fails
    leaves them as they were."""
    trash = final.with_name(f"{final.name}.{uuid.uuid4().hex[:8]}.old")
    with _LOCK:
        if final.exists():
            final.rename(trash)
        try:
            staging.rename(final)
        except OSError:
            if trash.exists():
                trash.rename(final)                                    # put the earlier preparation back
            raise
    shutil.rmtree(trash, ignore_errors=True)


def _finish_preparation(target_id: str, options: str, card: Dict[str, Any]) -> Dict[str, Any]:
    """Merge the outcome of a preparation into the target's document as it is *now*: only `prepared` (and the job) are the
    preparation's to write, so a choice, a saved pocket or a reference file saved while it ran is kept. A result made for choices
    that are no longer the document's is stored as out of date, not passed off as current."""
    with doc_lock(target_id):
        fresh = load(target_id)
        if card["state"] == "done" and options_hash(fresh) != options:
            fresh["prepared"] = {"state": "stale", "text": "The choices changed while the protein was being prepared. Prepare it again."}
        else:
            fresh["prepared"] = card
        if card["state"] == "done":
            fresh["prepare_job"] = None
        refresh(fresh)
        save(fresh)
        return fresh


def prepare(doc: Dict[str, Any], prefix: Optional[Path] = None, log: Optional[Any] = None) -> Dict[str, Any]:
    """Prepare the receptor with the choices applied; the prepared card says exactly what changed.

    `doc` is the document as it was when the preparation began. The work is made in a folder of its own and swapped in when it is
    whole (a failed preparation leaves the previous files), and the outcome is merged into the stored document (`_finish_preparation`),
    which is returned."""
    _refuse_unanswered(doc)
    prefix = prefix or get_home()
    options = options_hash(doc)
    d = root() / doc["id"]
    outdir = d / f"prepared.{uuid.uuid4().hex[:8]}.tmp"
    t0 = time.monotonic()                                            # the seconds shown on the prepared card: a clock that does not step back
    running = {"state": "running", "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "job_id": doc.get("prepare_job")}
    update(doc["id"], lambda fresh: fresh.update(prepared=running))
    pdb_source: Optional[str] = None
    his_unmatched: List[str] = []
    try:
        if doc["format"] == "pdbqt":
            original = original_path(doc)
            src = outdir / f"{Path(doc['filename']).stem or 'receptor'}.pdbqt"
            outdir.mkdir(parents=True)
            src.write_bytes(gunzip(original.read_bytes()) if doc["gzipped"] else original.read_bytes())
            pdbqt = prepare_receptor(src, outdir, prefix, log=log)
            changes, hydrogens_added, his_applied, his_propka, metal_warnings = {"as_is": True}, False, {}, {}, []
        else:
            cleaned, changes = cleaned_pdb(doc, prefix)
            stem = re.sub(r"[^A-Za-z0-9_-]", "_", Path(doc["filename"]).stem) or "receptor"
            source = outdir / f"{stem}.pdb"
            outdir.mkdir(parents=True)
            shutil.copy2(cleaned, source)
            keep_waters = doc["choices"].get("waters") in ("keep", "selected")
            hydrogens_added = not has_hydrogens(source)
            his_applied: Dict[str, str] = {}
            his_propka: Dict[str, str] = {}
            metal_warnings: List[Dict[str, str]] = []
            id_map = ra.IdMap(changes.get("id_map"))                    # the file's chain and residue ids <-> the cleaned structure's
            if hydrogens_added:
                source = protonate_pdb(source, outdir, prefix, ph=doc["choices"]["ph"], keep_waters=keep_waters,
                                       log=log, metal_warnings=metal_warnings)
                his_propka = {id_map.id_to_file(k) or k: v for k, v in histidine_states(source).items()}
            chosen = active_histidines(doc)
            if chosen:
                his_applied, his_unmatched, overrides = apply_chosen_histidines(source, chosen, cleaned, id_map)
                replace_guard_warnings(metal_warnings, overrides)
            warnings_to_file(metal_warnings, id_map)
            pdbqt = prepare_receptor(source, outdir, prefix, ph=doc["choices"]["ph"], keep_waters=keep_waters,
                                     log=log, metal_warnings=metal_warnings)
            pdb_source = source.name
        data = pdbqt.read_bytes()
        _swap_in(outdir, d / "prepared")
    except (PrepError, OSError, TargetError) as exc:
        shutil.rmtree(outdir, ignore_errors=True)
        return _finish_preparation(doc["id"], options, {"state": "failed", "error": str(exc), "text": f"Preparation failed: {exc}"})
    lines = [l for l in data.decode(errors="ignore").splitlines() if l.startswith(("ATOM", "HETATM"))]
    atom_types = [pdbqt_atom_type(l) for l in lines]
    types = sorted(set(atom_types) - {""})
    actions = changed_actions(doc, changes, hydrogens_added, his_applied, his_unmatched)
    for w in metal_warnings:
        if w.get("text") and w["text"] not in actions:
            actions.append(w["text"])
    card = {
        "state": "done", "file": pdbqt.name, "sha256": hashlib.sha256(data).hexdigest(), "atoms": len(lines),
        "atom_types": types, "polar_hydrogens": sum(1 for t in atom_types if t == "HD"),
        "hydrogens_added": hydrogens_added, "ph_used": doc["choices"]["ph"] if hydrogens_added else None,
        "histidines_applied": his_applied, "histidines_propka": his_propka, "metal_warnings": metal_warnings,
        "changes": changes, "seconds": round(time.monotonic() - t0, 2),
        "text": what_we_changed(doc, changes, hydrogens_added, hashlib.sha256(data).hexdigest(), his_applied, his_unmatched),
        "actions": actions,
        "finished_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "evidence": "measured_here", "options_hash": options,
        "tool_versions": tool_versions(prefix), "log_tail": [], "pdb_file": pdb_source,
    }
    return _finish_preparation(doc["id"], options, card)


def pdbqt_atom_type(line: str) -> str:
    """The AutoDock type of one PDBQT atom line: its last field (columns 78-79 in a file Meeko writes; the last token
    whatever the writer's spacing, so a hand-aligned file reads the same)."""
    parts = line[54:].split()
    return parts[-1] if len(parts) >= 3 else (line[77:79].strip() if len(line) > 77 else "")


def options_hash(doc: Dict[str, Any]) -> str:
    """What the prepared file depends on: the cleaning choices, the pH and the histidine forms (contract 5.2)."""
    ch = doc["choices"]
    body = {"clean": clean_choices(doc), "ph": ch["ph"], "histidines": ch["histidines"], "format": doc["format"]}
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def tool_versions(prefix: Path) -> Dict[str, Optional[str]]:
    """Versions of the tools the preparation used, read from their environments (None when unknown)."""
    out: Dict[str, Optional[str]] = {"pdb2pqr": None, "propka": None, "meeko": None}
    python = _worker_python(prefix)
    if python:
        try:
            proc = subprocess.run([str(python), "-c", "import json\nout={}\nfor m in ('meeko','pdb2pqr','propka'):\n try:\n  out[m]=__import__(m).__version__\n except Exception:\n  out[m]=None\nprint(json.dumps(out))"],
                                  capture_output=True, text=True, timeout=60)
            if proc.returncode == 0 and proc.stdout.strip():
                out.update(json.loads(proc.stdout.strip().splitlines()[-1]))
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
    return out


def changed_actions(doc: Dict[str, Any], changes: Dict[str, Any], hydrogens_added: bool,
                    histidines: Optional[Dict[str, str]] = None, unmatched: Sequence[str] = ()) -> List[str]:
    """The parts of the "what we changed" sentence as a list (contract `PreparedReceptor.actions`)."""
    sentence = what_we_changed(doc, changes, hydrogens_added, "0" * 64, histidines, unmatched)
    body = sentence[len("What we changed: "):].rsplit(". Prepared protein sha256", 1)[0]
    return [p.strip() for p in body.split(";") if p.strip()]


def what_we_changed(doc: Dict[str, Any], changes: Dict[str, Any], hydrogens_added: bool, sha: str,
                    histidines: Optional[Dict[str, str]] = None, unmatched: Sequence[str] = ()) -> str:
    """`What we changed: removed 312 waters and 4 additives; kept FAD x2, NDP x2; kept your hydrogens. Prepared protein sha256 c41a...`

    `histidines` are the forms that were set (`{his_id: state}`) and `unmatched` the ids that could not be; without them the
    sentence reports the forms the user chose, as it did before a preparation tells which of them took effect."""
    if changes.get("as_is"):
        return f"What we changed: nothing, the file was already prepared. Prepared protein sha256 {sha[:8]}..."
    a = doc["analysis"]
    additive_names = {g["resname"] for g in a["hetero_groups"] if g.get("additive")}
    removed: List[str] = []
    if changes.get("removed_waters"):
        removed.append(_plural(changes["removed_waters"], "water"))
    n_add = sum(v for k, v in changes.get("removed_groups", {}).items() if k in additive_names)
    if n_add:
        removed.append(_plural(n_add, "additive"))
    other = [f"{k} x{v}" for k, v in changes.get("removed_groups", {}).items() if k not in additive_names]
    if other:
        removed.append(", ".join(other))
    if changes.get("removed_chains"):
        removed.append("chain" + ("s " if len(changes["removed_chains"]) > 1 else " ") + ", ".join(changes["removed_chains"]))
    for k, v in changes.get("removed_residues", {}).items():
        removed.append(f"{k} x{v}")
    kept = [f"{k} x{v}" for k, v in changes.get("kept_groups", {}).items()]
    if changes.get("kept_waters"):
        kept.append(_plural(changes["kept_waters"], "water"))
    parts = []
    parts.append("removed " + " and ".join(removed) if removed else "removed nothing")
    if kept:
        parts.append("kept " + ", ".join(kept))
    for k, v in changes.get("converted_residues", {}).items():
        dropped = (changes.get("trimmed_atoms") or {}).get(k)
        parts.append(f"treated {k} x{v} as {doc['choices']['nonstandard'].get(k)}"
                     + (f" (dropped {_plural(dropped, 'extra atom')})" if dropped else ""))
    if changes.get("altloc_atoms_resolved"):
        parts.append(f"chose one position for {_plural(changes['altloc_atoms_resolved'], 'atom')} with alternates")
    id_map = changes.get("id_map") or {}
    if id_map.get("chains"):
        parts.append("renamed " + ", ".join(f"chain {k} as {v}" for k, v in id_map["chains"].items())
                     + " (the PDB format holds one letter)")
    renumbered = list(dict.fromkeys(row[0] for row in id_map.get("residues") or []))
    if renumbered:
        parts.append(f"renumbered chain{'s' if len(renumbered) > 1 else ''} {', '.join(renumbered)} from 1 "
                     "(the PDB format holds residue numbers from -999 to 9999)")
    parts.append(f"added hydrogens at pH {doc['choices']['ph']:g}" if hydrogens_added else "kept your hydrogens")
    chosen = histidines if histidines is not None else active_histidines(doc)
    if chosen:
        parts.append(f"set {_plural(len(chosen), 'histidine form')} as you chose")
    if unmatched:
        parts.append(f"could not set {', '.join(unmatched)} (not found in the prepared structure)")
    return "What we changed: " + "; ".join(parts) + f". Prepared protein sha256 {sha[:8]}..."


def _protonate(pdb: Path, outdir: Path, prefix: Path, ph: float, log: Optional[Any],
               keep_waters: bool = False) -> Path:
    """PDB2PQR/PROPKA as `prep/receptor.py` runs it, so a histidine override can be applied before Meeko."""
    return protonate_pdb(pdb, outdir, prefix, ph=ph, keep_waters=keep_waters, log=log)


# ---- named pockets and reference files ------------------------------------------------------------------------
def add_box(doc: Dict[str, Any], name: str, center: List[float], size: List[float], spacing: float, source: str,
            note: Optional[str] = None, evidence: str = "your_history", size_as_given: Optional[List[float]] = None,
            padding: Optional[float] = None) -> Dict[str, Any]:
    """Save a named pocket (a box) for reuse; the name is unique within the target (422 otherwise). It is added to the stored
    document as it is now (under its lock), and `doc` follows it."""
    with doc_lock(doc["id"]):
        fresh = load(doc["id"])
        if any(b["name"].strip().lower() == name.strip().lower() for b in fresh.get("saved_boxes", [])):
            raise TargetError(422, "E_VALIDATION", f"A pocket named '{name}' already exists on this target.",
                              fields=[{"type": "value_error", "loc": ["body", "name"], "msg": "duplicate name", "input": name}])
        box = {"id": "pk_" + uuid.uuid4().hex[:8], "name": name, "center": center, "size": size, "size_as_given": size_as_given or size,
               "spacing": spacing, "padding": padding, "source": source, "note": note, "evidence": evidence,
               "created_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
        fresh.setdefault("saved_boxes", []).append(box)
        save(fresh)
        doc["saved_boxes"], doc["updated_at"] = fresh["saved_boxes"], fresh["updated_at"]
    return box


def add_reference(doc: Dict[str, Any], filename: str, data: bytes) -> Dict[str, Any]:
    """Store a reference molecule file (SDF, PDB, MOL2) already placed in the protein frame; returns its entry."""
    from .pocket import BoxError, reference_coordinates
    text = data.decode("utf-8", errors="ignore")
    try:
        xyz = reference_coordinates(text, filename)
    except BoxError as exc:
        raise TargetError(415, exc.code, str(exc), effect="The file was not stored.")
    except (ValueError, IndexError) as exc:
        raise TargetError(415, "BOX-REF-UNREADABLE", "The reference file is not an SDF, PDB or MOL2 file we can read.", cause=str(exc)[:200])
    ext = Path(filename).suffix.lower().lstrip(".") or "sdf"
    ref_id = "ref_" + uuid.uuid4().hex[:8]
    d = root() / doc["id"] / "references"
    d.mkdir(exist_ok=True)
    (d / f"{ref_id}.{ext}").write_bytes(data)
    lo, hi = xyz.min(axis=0), xyz.max(axis=0)
    entry = {"id": ref_id, "filename": Path(filename).name, "format": {"sd": "sdf", "mol": "sdf"}.get(ext, ext), "atoms": int(len(xyz)),
             "extent": [round(float(v), 3) for v in (hi - lo)], "centroid": [round(float(v), 3) for v in xyz.mean(axis=0)],
             "sha256": hashlib.sha256(data).hexdigest(), "created_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "file": f"{ref_id}.{ext}"}
    with doc_lock(doc["id"]):                                            # added to the stored document as it is now; `doc` follows it
        fresh = load(doc["id"])
        fresh.setdefault("references", []).append(entry)
        save(fresh)
        doc["references"], doc["updated_at"] = fresh["references"], fresh["updated_at"]
    return entry


def reference_entry(doc: Dict[str, Any], ref_id: str) -> Dict[str, Any]:
    for entry in doc.get("references", []):
        if entry["id"] == ref_id:
            return entry
    raise TargetError(422, "BOX-REF-UNKNOWN", f"No reference file '{ref_id}' on this target.",
                      fields=[{"type": "value_error", "loc": ["body", "reference_file_id"], "msg": "unknown reference", "input": ref_id}])


def reference_xyz(doc: Dict[str, Any], ref_id: str):
    from .pocket import reference_coordinates
    entry = reference_entry(doc, ref_id)
    path = root() / doc["id"] / "references" / entry["file"]
    return reference_coordinates(path.read_text(errors="ignore"), entry["filename"]), entry


def _run_db() -> Path:
    """The run database the run APIs see: the data folder's. (A legacy layout keeps it in the prefix, and then the data folder *is* the
    prefix; with the data folder elsewhere, a `ligandry.db` left in the prefix belongs to no run API and is not read.)"""
    return get_data() / "ligandry.db"


def _read_runs(columns: str, json_paths: Sequence[str] = ()) -> Tuple[List[str], List[Tuple[Any, ...]]]:
    """`(column names, rows)` of the runs of the data folder, newest first, read through a read-only connection: no schema work, no
    journal-mode change, no write of any kind, and nothing at all when there is no run database yet. `columns` are plain columns of
    `runs` (those the file does not have yet, as in a database from before they were added, read as 0/NULL); `json_paths` are keys of
    the run's `config`, taken by SQLite so the rows stay small (and, where SQLite has no JSON functions, by Python)."""
    db = _run_db()
    if not db.is_file():
        return [], []
    con = sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True, timeout=5.0)
    try:
        have = {r[1] for r in con.execute("PRAGMA table_info(runs)")}
        if not have:                                                       # a database that exists but holds no `runs` table (yet): no runs
            return [], []
        wanted = [c.strip() for c in columns.split(",") if c.strip()]
        select = [c if c in have else f"NULL AS {c}" for c in wanted]
        names = list(wanted)
        try:
            for key in json_paths:
                select.append(f"CASE WHEN json_valid(config) THEN json_extract(config, '$.{key}') END")
                names.append(f"config.{key}")
            rows = con.execute(f"SELECT {', '.join(select)} FROM runs ORDER BY created DESC").fetchall()
        except sqlite3.OperationalError:                                   # no JSON functions in this SQLite: parse the config here
            rows = con.execute(f"SELECT {', '.join([c if c in have else f'NULL AS {c}' for c in wanted] + ['config'])} FROM runs "
                               "ORDER BY created DESC").fetchall()
            parsed = []
            for row in rows:
                try:
                    cfg = json.loads(row[-1]) if row[-1] else {}
                except ValueError:
                    cfg = {}
                parsed.append(tuple(row[:-1]) + tuple((cfg or {}).get(key) if isinstance(cfg, dict) else None for key in json_paths))
            rows = parsed
        return names, rows
    finally:
        con.close()


def run_configs() -> List[Dict[str, Any]]:
    """Every stored run of the data folder with its configuration, newest first: `id`, `name`, `status`, `created`, `started`,
    `finished`, `is_trust_check` and the parsed `config` (the record and the run's meta are not read). Read-only."""
    names, rows = _read_runs("id, name, status, created, started, finished, is_trust_check, config")
    out = []
    for row in rows:
        run = dict(zip(names, row))
        try:
            run["config"] = json.loads(run["config"]) if run.get("config") else {}
        except ValueError:
            run["config"] = {}
        run["is_trust_check"] = bool(run.get("is_trust_check"))
        out.append(run)
    return out


class RunUsage:
    """Which stored runs name which target and which molecule set, from one pass over the run store.

    A listing used to open the run database for every target and every set it summarised (a schema write transaction and a read of every
    run's configuration, record and meta each time: twelve seconds for a few dozen sets beside 331 runs). One `RunUsage` is built
    per request (`run_usage()`) and answers every target and set of it. Runs come newest first."""

    def __init__(self, rows: Sequence[Tuple[Any, ...]] = ()):
        self.runs: List[Dict[str, Any]] = []
        self._by_id: Dict[str, List[int]] = {}
        self._by_folder: Dict[str, List[int]] = {}
        self._by_library: Dict[str, List[int]] = {}
        for pos, (rid, name, status, trust, target_id, receptor_id, receptor, library_id) in enumerate(rows):
            self.runs.append({"id": rid, "name": name or rid, "status": status or "", "trust": bool(trust)})
            for key in {target_id, receptor_id}:
                if key:
                    self._by_id.setdefault(str(key), []).append(pos)
            if receptor:                                                   # a receptor path inside the target's folder names the target too
                text = str(receptor)
                self._by_folder.setdefault(text, []).append(pos)
                for parent in Path(text).parents:
                    self._by_folder.setdefault(str(parent), []).append(pos)
            if library_id:
                self._by_library.setdefault(str(library_id), []).append(pos)

    def of_target(self, target_id: str) -> List[Dict[str, str]]:
        """`[{id, name, status}]` of the screens that use the target (trust checks are not screens), newest first."""
        if not ID_RE.fullmatch(target_id):
            return []
        folder = str((root() / target_id).resolve())
        hits = set(self._by_id.get(target_id, ())) | set(self._by_folder.get(folder, ()))
        return [{"id": r["id"], "name": r["name"], "status": r["status"]} for r in (self.runs[p] for p in sorted(hits)) if not r["trust"]]

    def of_library(self, library_id: str) -> List[Dict[str, str]]:
        """`[{id, name, status}]` of the stored runs whose configuration names the molecule set, newest first."""
        return [{"id": r["id"], "name": r["name"], "status": r["status"]} for r in (self.runs[p] for p in self._by_library.get(library_id, ()))]


def run_usage() -> RunUsage:
    """The reverse index of the runs of the data folder: one read-only pass (`RunUsage`)."""
    _, rows = _read_runs("id, name, status, is_trust_check", ("target_id", "receptor_id", "receptor", "library_id"))
    return RunUsage(rows)


def referenced_by(target_id: str, usage: Optional[RunUsage] = None) -> List[Dict[str, str]]:
    """Runs whose stored configuration names this target (by id, or by a receptor path inside its folder). Pass the `usage` of
    the request when summarising several targets."""
    if not ID_RE.fullmatch(target_id):                                  # not an id of ours: no run names it (and no path is resolved)
        return []
    return (usage or run_usage()).of_target(target_id)


def folder_bytes(target_id: str) -> int:
    return sum(p.stat().st_size for p in target_dir(target_id).rglob("*") if p.is_file())


def delete(target_id: str) -> int:
    """Remove a target and everything under it; returns the bytes freed. Refused while a screen references it."""
    target_dir(target_id)                                               # the id is validated first: a malformed one is a 404, nothing else
    users = referenced_by(target_id)
    if users:
        names = ", ".join(u["name"] for u in users)
        raise TargetError(409, "REFERENCED", f"This target is used by {_plural(len(users), 'screen')}: {names}.",
                          effect="Delete those screens first, or keep the target.",
                          current={"used_by": [{"run_id": u["id"], "name": u["name"]} for u in users]})
    freed = folder_bytes(target_id)
    shutil.rmtree(target_dir(target_id))
    with _LOCK:
        _TABLES.pop(target_id, None)
    return freed


def materialize_variant(
    target_id: str,
    waters: str = "remove",
    selected_waters: Sequence[str] = (),
    prefix: Optional[Path] = None,
    prepare_pdbqt: bool = True,
) -> Dict[str, Any]:
    """Materialize and cache a deterministic receptor water-treatment variant under `targets/<id>/variants/<hash>/`.

    The variant is keyed on everything its files depend on: the file, the cleaning choices with the water treatment, and for
    a structure that is prepared (not a supplied PDBQT) the pH and the histidine forms. With `prepare_pdbqt` the protein
    must be preparable the way `prepare` needs it (every Decision answered, no blocker, the tools installed), and a
    preparation that fails is an error, never a variant without its PDBQT."""
    if waters not in ("remove", "keep", "selected"):
        raise TargetError(422, "T-WATER-CHOICE", "Waters can be 'remove', 'keep', or 'selected'.")
    doc = load(target_id)
    prefix = prefix or get_home()
    ch = doc.get("choices") or {}
    if prepare_pdbqt:
        _refuse_unanswered(doc)
        if doc["format"] != "pdbqt":
            _require_tools(prefix)
    sel_clean = sorted({str(w).strip() for w in selected_waters if str(w).strip()})
    base_choices = clean_choices(doc)
    base_choices["waters"] = waters
    base_choices["selected_waters"] = sel_clean if waters == "selected" else []
    key_body: Dict[str, Any] = {"sha256": doc["sha256"], "choices": base_choices}
    if doc["format"] != "pdbqt":
        key_body["ph"] = float(ch.get("ph", DEFAULT_PH))
        key_body["histidines"] = active_histidines(doc)
    variant_key = hashlib.sha256(json.dumps(key_body, sort_keys=True).encode("utf-8")).hexdigest()[:16]
    vdir = root() / target_id / "variants" / variant_key
    cleaned_out = vdir / "cleaned.pdb"
    pdbqt_out = vdir / "receptor.pdbqt"
    meta_file = vdir / "variant.json"

    was_cached = cleaned_out.is_file() and meta_file.is_file()
    if was_cached:
        meta = json.loads(meta_file.read_text())
    else:
        vdir.mkdir(parents=True, exist_ok=True)
        if doc["format"] == "pdbqt":
            src = supplied_pdbqt(doc)
            shutil.copy2(src, cleaned_out)
            changes = {"as_is": True, "kept_waters": 0, "removed_waters": 0}
        else:
            changes = _run_cleaner(doc, base_choices, cleaned_out, None, prefix, what="Cleaning the receptor variant failed.")
        (vdir / "cleaned.json").write_text(json.dumps(changes))        # beside cleaned.pdb, as for the target: the id map travels with it
        meta = {
            "target_id": target_id,
            "variant_id": variant_key,
            "waters": waters,
            "selected_waters": sel_clean if waters == "selected" else [],
            "waters_kept": int(changes.get("kept_waters", 0)),
            "waters_removed": int(changes.get("removed_waters", 0)),
            "id_map": changes.get("id_map"),
        }
        meta_file.write_text(json.dumps(meta))

    if prepare_pdbqt and not pdbqt_out.is_file():
        if doc["format"] == "pdbqt":
            shutil.copy2(cleaned_out, pdbqt_out)
        else:
            keep_w = waters in ("keep", "selected")
            ph = float(ch.get("ph", DEFAULT_PH))
            prep_dir = vdir / "prep"
            shutil.rmtree(prep_dir, ignore_errors=True)                  # nothing of an earlier attempt is reused
            metal_warnings: List[Dict[str, str]] = []
            his_applied: Dict[str, str] = {}
            his_unmatched: List[str] = []
            try:
                prep_dir.mkdir(parents=True)
                source = prep_dir / "receptor_in.pdb"
                shutil.copy2(cleaned_out, source)                        # the cached cleaned file is never edited
                if not has_hydrogens(source):
                    source = protonate_pdb(source, prep_dir, prefix, ph=ph, keep_waters=keep_w, metal_warnings=metal_warnings)
                id_map = ra.IdMap(meta.get("id_map"))
                chosen = active_histidines(doc)
                if chosen:
                    his_applied, his_unmatched, overrides = apply_chosen_histidines(source, chosen, cleaned_out, id_map)
                    replace_guard_warnings(metal_warnings, overrides)
                warnings_to_file(metal_warnings, id_map)
                built = prepare_receptor(source, prep_dir, prefix, ph=ph, keep_waters=keep_w, metal_warnings=metal_warnings)
                shutil.copy2(built, pdbqt_out)
            except (PrepError, OSError) as exc:
                raise TargetError(500, "E_PREPARE_FAILED", "Preparing the receptor variant failed.",
                                  cause=_without_paths(str(exc), prefix)[-400:],
                                  effect="No prepared receptor was stored for this variant.") from exc
            meta = {**meta, "ph": ph, "histidines_applied": his_applied, "histidines_unmatched": his_unmatched,
                    "metal_warnings": metal_warnings}
            meta_file.write_text(json.dumps(meta))
    return {
        **meta,
        "cleaned_pdb": str(cleaned_out),
        "pdbqt": str(pdbqt_out) if pdbqt_out.is_file() else None,
        "cached": was_cached,
    }
