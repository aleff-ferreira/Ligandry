"""Targets (receptors): storage, analysis, choices, Decisions, notices, cleaning, preparation and named boxes.

One target lives in `<home>/targets/<id>/`:

    original.<ext>     the file as uploaded or fetched (never changed; its sha256 is the target identity)
    target.json        this document: analysis, choices, decisions, prepared card, saved pockets, reference files
    atoms.json         the atom table the box tools read (`ligandry.pocket.AtomTable`)
    cleaned.pdb        the structure after the choices (the viewer's "As prepared" view, the preparation input)
    prepared/          `<stem>.pdbqt` written by `ligandry.prep.receptor.prepare_receptor`, plus PDB2PQR output
    references/        reference molecule files placed in the protein frame (box suggestion, GNINA autobox, redock)
    pockets.json       the geometric pocket scan, once run

Rules from UX_SPEC 4.1 and 4.7: water and the listed additives default to Remove and are named; every other
non-protein group and every non-standard residue is a Decision with no default; hydrogens are kept when the file
has them (the 20 percent rule of `prep/receptor.py`), else added at the chosen pH; the file is never changed in place.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .paths import get_data, get_home
from .pocket import AtomTable
from .prep import receptor_analysis as ra
from .prep.receptor import MIN_H_FRACTION, has_hydrogens, histidine_states, prepare_receptor, protonate_pdb
from .prep.tools import PrepError, find_tool, run_tool

WORKER = Path(ra.__file__)
MAX_UPLOAD_BYTES = 64 << 20
ID_RE = re.compile(r"[0-9a-f]{12}")
DEFAULT_PH = 7.4
RECOMMENDED_PH = (6.0, 8.0)
HIS_STATES = ("HID", "HIE", "HIP")
RIGID_ENGINES = "AutoDock-GPU, Vina-GPU and GNINA"
_LOCK = threading.Lock()
_TABLES: Dict[str, Tuple[float, AtomTable]] = {}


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
    file and the rename happens under the lock."""
    d = root() / doc["id"]
    doc["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    tmp = d / f"target.json.{threading.get_ident()}.tmp"
    with _LOCK:
        tmp.write_text(json.dumps(doc))
        tmp.replace(d / "target.json")


def list_targets() -> List[Dict[str, Any]]:
    out = []
    for f in sorted(root().glob("*/target.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        out.append(summary(json.loads(f.read_text())))
    return out


def summary(doc: Dict[str, Any]) -> Dict[str, Any]:
    a = doc.get("analysis") or {}
    return {"id": doc["id"], "name": doc["name"], "created": doc["created"], "created_at": doc["created_at"],
            "format": doc["format"], "sha256": doc["sha256"], "bytes": doc["bytes"], "source": doc["source"],
            "chains": len(a.get("chains", [])), "residues": a.get("residues", 0), "atoms": (a.get("atoms") or {}).get("total", 0),
            "status": doc["status"], "prepared": bool(doc.get("prepared") and doc["prepared"].get("state") == "done"),
            "open_decisions": sum(1 for d in doc.get("decisions", []) if not d.get("answered_by")),
            "saved_boxes": len(doc.get("saved_boxes", [])), "used_by": referenced_by(doc["id"])}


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
    head = (gzip.decompress(data[:4096 + 1024]) if gz and data[:2] == b"\x1f\x8b" else data[:4096])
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
    """The analysis document plus the atom table on disk; the worker env when present, else in-process."""
    python = _worker_python(prefix)
    if python and not original.name.startswith("original.pdbqt"):
        proc = subprocess.run([str(python), str(WORKER), "analyse", str(original), "--atoms"], capture_output=True,
                              text=True, timeout=600)
        if proc.returncode != 0 or not proc.stdout.strip():
            raise ra.Unreadable("the analysis worker failed: " + " | ".join(proc.stderr.strip().splitlines()[-2:]))
        out = json.loads(proc.stdout.splitlines()[-1])
        if not out.get("ok"):
            raise ra.Unreadable(out.get("reason", "unreadable"), out.get("line"))
        analysis, backend = out["analysis"], "worker"
    else:
        analysis, backend = ra.analyse_file(original, with_atoms=True), "in-process"
    (original.parent / "atoms.json").write_text(json.dumps(analysis.pop("atom_table")))
    return analysis, backend


def _worker_python(prefix: Optional[Path]) -> Optional[Path]:
    try:
        return find_tool(prefix or get_home(), "meeko-python")
    except PrepError:
        return None


def atom_table(doc: Dict[str, Any]) -> AtomTable:
    """The target's atoms as arrays, cached per file version."""
    path = root() / doc["id"] / "atoms.json"
    stamp = path.stat().st_mtime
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
    protein_chains = [c["id"] for c in analysis["chains"] if c["kind"] in ("protein", "peptide")]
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
        notices.append(_notice("T-ALTLOC", "info", f"{a['altlocs']['atoms']} atoms have two possible positions. Using {which}."))
    if a["waters"]["count"]:
        if ch["waters"] == "remove":
            notices.append(_notice("T-WATER", "info", f"{a['waters']['count']:,} waters are removed. Keep crystallographic waters "
                                   "only if you know a bridging water matters.",
                                   fixes=[_fix("keep-waters", "Keep waters", [{"op": "replace", "path": "/waters", "value": "keep"}])]))
        elif ch["waters"] == "selected":
            sel = list(ch.get("selected_waters") or [])
            preview = ", ".join(sel[:5]) + ("..." if len(sel) > 5 else "")
            notices.append(_notice("T-WATER", "heads_up",
                                   f"{len(sel):,} selected water(s) kept as part of the protein ({preview or 'none'}).",
                                   fixes=[_fix("remove-waters", "Remove waters", [{"op": "replace", "path": "/waters", "value": "remove"}])]))
        else:
            notices.append(_notice("T-WATER", "heads_up", f"{a['waters']['count']:,} waters are kept as part of the protein.",
                                   fixes=[_fix("remove-waters", "Remove waters", [{"op": "replace", "path": "/waters", "value": "remove"}])]))
    kept_chains = set(ch.get("chains") or [])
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
                 "consequence": f"The residue is renamed {treat} and its extra atom replaced (MSE: selenium becomes sulfur).",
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
    kept_his_ids = {hs["id"] for hs in a.get("histidines", [])
                    if not (hs.get("chain") and kept_chains and hs["chain"] not in kept_chains)}
    active_his = {k: v for k, v in (ch.get("histidines") or {}).items() if k in kept_his_ids}
    if active_his and not h["present"]:
        notices.append(_notice("T-HIS-OVERRIDE", "info", f"{len(active_his)} histidine forms chosen by you; applied after "
                               "hydrogens are added."))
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
        ch["selected_waters"] = [str(w).strip() for w in (patch.get("selected_waters") or []) if str(w).strip()]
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
        for stale in ("cleaned.pdb", "cleaned.json"):
            p = root() / doc["id"] / stale
            if p.exists():
                p.unlink()
    refresh(doc)
    return doc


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
    data = gzip.decompress(source.read_bytes())
    if not dst.exists() or dst.read_bytes() != data:
        from tempfile import NamedTemporaryFile
        with NamedTemporaryFile(dir=dst.parent, delete=False) as handle:
            handle.write(data)
            staged = Path(handle.name)
        staged.replace(dst)
    return dst


def _without_paths(text: str, prefix: Optional[Path] = None) -> str:
    for folder, name in ((root(), "<data>/targets"), (prefix or get_home(), "<prefix>"), (Path.home(), "~")):
        text = text.replace(str(folder), name)
    return text


def cleaned_pdb(doc: Dict[str, Any], prefix: Optional[Path] = None) -> Tuple[Path, Dict[str, Any]]:
    """The structure after the choices (rebuilt when the choices changed), with the "what we changed" counts."""
    d = root() / doc["id"]
    out = d / "cleaned.pdb"
    changes_file = d / "cleaned.json"
    if out.is_file() and changes_file.is_file():
        return out, json.loads(changes_file.read_text())
    original = original_path(doc)
    python = _worker_python(prefix)
    choices = clean_choices(doc)
    if python and doc["format"] != "pdbqt":
        cj = d / "choices.json"
        cj.write_text(json.dumps(choices))
        proc = subprocess.run([str(python), str(WORKER), "clean", str(original), str(cj), str(out)], capture_output=True,
                              text=True, timeout=600)
        if proc.returncode != 0 or not proc.stdout.strip():
            raise TargetError(
                500,
                "E_CLEAN_FAILED",
                "Cleaning the structure failed.",
                cause=_without_paths((proc.stderr or "").strip()[-400:], prefix),
            )
        try:
            payload = json.loads(proc.stdout.splitlines()[-1])
        except ValueError:
            payload = {"ok": False, "reason": "invalid worker output"}
        if not isinstance(payload, dict):
            payload = {"ok": False, "reason": "invalid worker output"}
        if not payload.get("ok") or "changes" not in payload:
            reason = str(payload.get("reason") or "").strip()
            if "no atoms remain" in reason.lower():
                raise TargetError(422, "T-EMPTY", reason or "Cleaning removed all atoms.")
            raise TargetError(
                500,
                "E_CLEAN_FAILED",
                "Cleaning the structure failed.",
                cause=_without_paths(reason or (proc.stderr or "").strip()[-400:], prefix),
            )
        changes = payload["changes"]
    else:
        try:
            changes = ra.clean_file(original, choices, out)
        except ra.Unreadable as exc:
            reason = str(exc.reason or "").strip()
            if "no atoms remain" in reason.lower():
                raise TargetError(422, "T-EMPTY", reason or "Cleaning removed all atoms.") from exc
            raise TargetError(
                500,
                "E_CLEAN_FAILED",
                "Cleaning the structure failed.",
                cause=_without_paths(reason, prefix),
            ) from exc
    changes_file.write_text(json.dumps(changes))
    return out, changes


def open_decisions(doc: Dict[str, Any]) -> List[str]:
    return [d["id"] for d in doc.get("decisions", []) if not d.get("answered_by")]


def prepare(doc: Dict[str, Any], prefix: Optional[Path] = None, log: Optional[Any] = None) -> Dict[str, Any]:
    """Prepare the receptor with the choices applied; the prepared card says exactly what changed."""
    if open_decisions(doc):
        raise TargetError(409, "DECISIONS_OPEN", f"{len(open_decisions(doc))} decision{'s' if len(open_decisions(doc)) != 1 else ''} "
                          "to make first.", effect="The protein is not prepared until every non-protein group has a Keep or Remove answer.",
                          cause="Open: " + ", ".join(open_decisions(doc)), current={"decisions": open_decisions(doc)})
    blockers = [n for n in doc["notices"] if n["severity"] == "blocker"]
    if blockers:
        raise TargetError(409, blockers[0]["id"], blockers[0]["title"])
    prefix = prefix or get_home()
    options = options_hash(doc)
    d = root() / doc["id"]
    outdir = d / "prepared"
    shutil.rmtree(outdir, ignore_errors=True)
    t0 = time.monotonic()                                            # the seconds shown on the prepared card: a clock that does not step back
    doc["prepared"] = {"state": "running", "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "job_id": doc.get("prepare_job")}
    save(doc)
    pdb_source: Optional[str] = None
    try:
        if doc["format"] == "pdbqt":
            original = original_path(doc)
            src = outdir / f"{Path(doc['filename']).stem or 'receptor'}.pdbqt"
            outdir.mkdir(parents=True)
            src.write_bytes(gzip.decompress(original.read_bytes()) if doc["gzipped"] else original.read_bytes())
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
            if hydrogens_added:
                source = protonate_pdb(source, outdir, prefix, ph=doc["choices"]["ph"], keep_waters=keep_waters,
                                       log=log, metal_warnings=metal_warnings)
                his_propka = histidine_states(source)
            if doc["choices"]["histidines"]:
                his_applied = apply_histidine_states(source, doc["choices"]["histidines"])
            pdbqt = prepare_receptor(source, outdir, prefix, ph=doc["choices"]["ph"], keep_waters=keep_waters,
                                     log=log, metal_warnings=metal_warnings)
            pdb_source = source.name
    except (PrepError, OSError, TargetError) as exc:
        doc["prepared"] = {"state": "failed", "error": str(exc), "text": f"Preparation failed: {exc}"}
        refresh(doc)
        save(doc)
        return doc
    data = pdbqt.read_bytes()
    lines = [l for l in data.decode(errors="ignore").splitlines() if l.startswith(("ATOM", "HETATM"))]
    atom_types = [pdbqt_atom_type(l) for l in lines]
    types = sorted(set(atom_types) - {""})
    actions = changed_actions(doc, changes, hydrogens_added)
    for w in metal_warnings:
        if w.get("text") and w["text"] not in actions:
            actions.append(w["text"])
    doc["prepared"] = {
        "state": "done", "file": pdbqt.name, "sha256": hashlib.sha256(data).hexdigest(), "atoms": len(lines),
        "atom_types": types, "polar_hydrogens": sum(1 for t in atom_types if t == "HD"),
        "hydrogens_added": hydrogens_added, "ph_used": doc["choices"]["ph"] if hydrogens_added else None,
        "histidines_applied": his_applied, "histidines_propka": his_propka, "metal_warnings": metal_warnings,
        "changes": changes, "seconds": round(time.monotonic() - t0, 2),
        "text": what_we_changed(doc, changes, hydrogens_added, hashlib.sha256(data).hexdigest()),
        "actions": actions,
        "finished_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "evidence": "measured_here", "options_hash": options,
        "tool_versions": tool_versions(prefix), "log_tail": [], "pdb_file": pdb_source,
    }
    doc["prepare_job"] = None
    refresh(doc)
    save(doc)
    return doc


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


def changed_actions(doc: Dict[str, Any], changes: Dict[str, Any], hydrogens_added: bool) -> List[str]:
    """The parts of the "what we changed" sentence as a list (contract `PreparedReceptor.actions`)."""
    sentence = what_we_changed(doc, changes, hydrogens_added, "0" * 64)
    body = sentence[len("What we changed: "):].rsplit(". Prepared protein sha256", 1)[0]
    return [p.strip() for p in body.split(";") if p.strip()]


def what_we_changed(doc: Dict[str, Any], changes: Dict[str, Any], hydrogens_added: bool, sha: str) -> str:
    """`What we changed: removed 312 waters and 4 additives; kept FAD x2, NDP x2; kept your hydrogens. Prepared protein sha256 c41a...`"""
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
    parts = []
    parts.append("removed " + " and ".join(removed) if removed else "removed nothing")
    if kept:
        parts.append("kept " + ", ".join(kept))
    for k, v in changes.get("converted_residues", {}).items():
        parts.append(f"treated {k} x{v} as {doc['choices']['nonstandard'].get(k)}")
    if changes.get("altloc_atoms_resolved"):
        parts.append(f"chose one position for {_plural(changes['altloc_atoms_resolved'], 'atom')} with alternates")
    parts.append(f"added hydrogens at pH {doc['choices']['ph']:g}" if hydrogens_added else "kept your hydrogens")
    if doc["choices"]["histidines"]:
        parts.append(f"set {_plural(len(doc['choices']['histidines']), 'histidine form')} as you chose")
    return "What we changed: " + "; ".join(parts) + f". Prepared protein sha256 {sha[:8]}..."


def _protonate(pdb: Path, outdir: Path, prefix: Path, ph: float, log: Optional[Any],
               keep_waters: bool = False) -> Path:
    """PDB2PQR/PROPKA as `prep/receptor.py` runs it, so a histidine override can be applied before Meeko."""
    return protonate_pdb(pdb, outdir, prefix, ph=ph, keep_waters=keep_waters, log=log)


def apply_histidine_states(pdb: Path, states: Dict[str, str]) -> Dict[str, str]:
    """Rewrite the ring hydrogens of chosen histidines in place (HID: HD1 only, HIE: HE2 only, HIP: both).

    A missing ring hydrogen is placed 1.01 Å from its nitrogen, in the ring plane, away from the two ring neighbours.
    The residue is named HIS so Meeko reads the form from the hydrogens, as it does for files that bring their own.
    """
    lines = pdb.read_text().splitlines()
    applied: Dict[str, str] = {}
    by_res: Dict[str, List[int]] = {}
    for i, line in enumerate(lines):
        if line.startswith(("ATOM", "HETATM")) and line[17:20] in ("HIS", "HID", "HIE", "HIP", "HSD", "HSE", "HSP"):
            by_res.setdefault(f"{line[21].strip()}:{int(line[22:26])}{line[26].strip()}", []).append(i)
    out = list(lines)
    for his_id, state in states.items():
        idx = by_res.get(his_id)
        if not idx:
            continue
        atoms = {lines[i][12:16].strip(): i for i in idx}
        want = {"HD1": state in ("HID", "HIP"), "HE2": state in ("HIE", "HIP")}
        for i in idx:
            out[i] = out[i][:17] + "HIS" + out[i][20:]
        for hname, keep in want.items():
            if not keep and hname in atoms:
                out[atoms[hname]] = None                                   # type: ignore[call-overload]
            elif keep and hname not in atoms:
                n_name, nb = ("ND1", ("CG", "CE1")) if hname == "HD1" else ("NE2", ("CD2", "CE1"))
                if n_name in atoms and all(n in atoms for n in nb):
                    n_line = lines[atoms[n_name]]
                    pos = _place_ring_h(n_line, lines[atoms[nb[0]]], lines[atoms[nb[1]]])
                    new = (f"ATOM  {0:5d}  {hname:<3s} HIS {n_line[21]}{n_line[22:27]}   {pos[0]:8.3f}{pos[1]:8.3f}{pos[2]:8.3f}"
                           f"  1.00  0.00           H")
                    out[atoms[n_name]] = out[atoms[n_name]] + "\n" + new
        applied[his_id] = state
    text = "\n".join(l for l in out if l is not None) + "\n"
    pdb.write_text(_renumber(text))
    return applied


def _xyz(line: str) -> Tuple[float, float, float]:
    return float(line[30:38]), float(line[38:46]), float(line[46:54])


def _place_ring_h(n_line: str, a_line: str, b_line: str, length: float = 1.01) -> Tuple[float, float, float]:
    n, a, b = _xyz(n_line), _xyz(a_line), _xyz(b_line)
    ua = [(n[i] - a[i]) for i in range(3)]
    ub = [(n[i] - b[i]) for i in range(3)]
    for u in (ua, ub):
        norm = math.sqrt(sum(c * c for c in u)) or 1.0
        for i in range(3):
            u[i] /= norm
    d = [ua[i] + ub[i] for i in range(3)]
    norm = math.sqrt(sum(c * c for c in d)) or 1.0
    return tuple(n[i] + length * d[i] / norm for i in range(3))       # type: ignore[return-value]


def _renumber(text: str) -> str:
    out, serial = [], 0
    for line in text.splitlines():
        if line.startswith(("ATOM", "HETATM")):
            serial += 1
            line = line[:6] + f"{serial % 100000:5d}" + line[11:]
        out.append(line)
    return "\n".join(out) + "\n"


# ---- named pockets and reference files ------------------------------------------------------------------------
def add_box(doc: Dict[str, Any], name: str, center: List[float], size: List[float], spacing: float, source: str,
            note: Optional[str] = None, evidence: str = "your_history", size_as_given: Optional[List[float]] = None,
            padding: Optional[float] = None) -> Dict[str, Any]:
    """Save a named pocket (a box) for reuse; the name is unique within the target (422 otherwise)."""
    if any(b["name"].strip().lower() == name.strip().lower() for b in doc.get("saved_boxes", [])):
        raise TargetError(422, "E_VALIDATION", f"A pocket named '{name}' already exists on this target.",
                          fields=[{"type": "value_error", "loc": ["body", "name"], "msg": "duplicate name", "input": name}])
    box = {"id": "pk_" + uuid.uuid4().hex[:8], "name": name, "center": center, "size": size, "size_as_given": size_as_given or size,
           "spacing": spacing, "padding": padding, "source": source, "note": note, "evidence": evidence,
           "created_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    doc.setdefault("saved_boxes", []).append(box)
    save(doc)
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
    doc.setdefault("references", []).append(entry)
    save(doc)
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


def run_configs() -> List[Dict[str, Any]]:
    """Every stored run with its configuration, from the run store wherever it lives (the data folder, or the prefix
    for a legacy layout)."""
    from .runstore import RunStore                                      # local import: the store opens the file
    seen, out = set(), []
    for db in (get_data() / "ligandry.db", get_home() / "ligandry.db"):
        if not db.is_file() or db.resolve() in seen:
            continue
        seen.add(db.resolve())
        st = RunStore(db)
        try:
            out.extend(st.list_runs())
        finally:
            st.close()
    return out


def referenced_by(target_id: str) -> List[Dict[str, str]]:
    """Runs whose stored configuration names this target (by id, or by a receptor path inside its folder)."""
    folder = str((root() / target_id).resolve())
    out = []
    for run in run_configs():
        if run.get("is_trust_check"):
            continue
        cfg = run.get("config") or {}
        receptor = str(cfg.get("receptor") or "")
        if cfg.get("target_id") == target_id or cfg.get("receptor_id") == target_id or receptor.startswith(folder):
            out.append({"id": run["id"], "name": run.get("name") or run["id"], "status": run.get("status") or ""})
    return out


def folder_bytes(target_id: str) -> int:
    return sum(p.stat().st_size for p in target_dir(target_id).rglob("*") if p.is_file())


def delete(target_id: str) -> int:
    """Remove a target and everything under it; returns the bytes freed. Refused while a screen references it."""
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
    """Materialize and cache a deterministic receptor water-treatment variant under `targets/<id>/variants/<hash>/`."""
    if waters not in ("remove", "keep", "selected"):
        raise TargetError(422, "T-WATER-CHOICE", "Waters can be 'remove', 'keep', or 'selected'.")
    doc = load(target_id)
    prefix = prefix or get_home()
    sel_clean = sorted({str(w).strip() for w in selected_waters if str(w).strip()})
    base_choices = clean_choices(doc)
    base_choices["waters"] = waters
    base_choices["selected_waters"] = sel_clean if waters == "selected" else []
    variant_key = hashlib.sha256(
        json.dumps({"sha256": doc["sha256"], "choices": base_choices}, sort_keys=True).encode("utf-8")
    ).hexdigest()[:16]
    vdir = root() / target_id / "variants" / variant_key
    cleaned_out = vdir / "cleaned.pdb"
    pdbqt_out = vdir / "receptor.pdbqt"
    meta_file = vdir / "variant.json"

    was_cached = cleaned_out.is_file() and meta_file.is_file()
    if was_cached:
        meta = json.loads(meta_file.read_text())
    else:
        vdir.mkdir(parents=True, exist_ok=True)
        original = original_path(doc)
        python = _worker_python(prefix)
        if doc["format"] == "pdbqt":
            src = supplied_pdbqt(doc)
            shutil.copy2(src, cleaned_out)
            changes = {"as_is": True, "kept_waters": 0, "removed_waters": 0}
        elif python:
            cj = vdir / "choices.json"
            cj.write_text(json.dumps(base_choices))
            proc = subprocess.run([str(python), str(WORKER), "clean", str(original), str(cj), str(cleaned_out)],
                                  capture_output=True, text=True, timeout=600)
            if proc.returncode != 0 or not proc.stdout.strip():
                raise TargetError(500, "E_CLEAN_FAILED", "Cleaning the receptor variant failed.",
                                  cause=_without_paths((proc.stderr or "").strip()[-400:], prefix))
            payload = json.loads(proc.stdout.splitlines()[-1])
            if not payload.get("ok"):
                raise TargetError(422, "T-EMPTY", str(payload.get("reason") or "Cleaning removed all atoms."))
            changes = payload["changes"]
        else:
            changes = ra.clean_file(original, base_choices, cleaned_out)
        meta = {
            "target_id": target_id,
            "variant_id": variant_key,
            "waters": waters,
            "selected_waters": sel_clean if waters == "selected" else [],
            "waters_kept": int(changes.get("kept_waters", 0)),
            "waters_removed": int(changes.get("removed_waters", 0)),
        }
        meta_file.write_text(json.dumps(meta))

    if prepare_pdbqt and not pdbqt_out.is_file():
        if doc["format"] == "pdbqt":
            shutil.copy2(cleaned_out, pdbqt_out)
        else:
            keep_w = waters in ("keep", "selected")
            try:
                prep_dir = vdir / "prep"
                prep_dir.mkdir(parents=True, exist_ok=True)
                ph = float((doc.get("choices") or {}).get("ph", DEFAULT_PH))
                source = cleaned_out
                if not has_hydrogens(cleaned_out):
                    source = protonate_pdb(cleaned_out, prep_dir, prefix, ph=ph, keep_waters=keep_w)
                his_choices = (doc.get("choices") or {}).get("histidines") or {}
                if his_choices:
                    from .prep.receptor import apply_histidine_states
                    apply_histidine_states(source, his_choices)
                built = prepare_receptor(source, prep_dir, prefix, ph=ph, keep_waters=keep_w)
                if built.is_file():
                    shutil.copy2(built, pdbqt_out)
            except PrepError:
                pass
    return {
        **meta,
        "cleaned_pdb": str(cleaned_out),
        "pdbqt": str(pdbqt_out) if pdbqt_out.is_file() else None,
        "cached": was_cached,
    }
