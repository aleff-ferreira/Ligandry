"""Molecule sets (the API says libraries): upload, intake funnel, the paged store, problems with line numbers,
descriptors and pre-checks from the long-lived RDKit worker, 2D depictions, subsets with a recorded seed, selection,
per-molecule roles and tags, peptide pieces from a sequence, and deletion that refuses while a screen uses the set
(API_CONTRACT 6, UX_SPEC 4.3, 7.5).

Every endpoint of the first API keeps its path, status and fields (`POST /api/libraries` answers 201 with the summary;
`GET /api/libraries/{id}?offset&limit` keeps the legacy envelope); the contract's fields are added beside them.
The rows live in `set.sqlite` (`ligandry.libstore`), so a 100,000-row set pages in milliseconds; `library.json` is kept
as an export of the selected rows for `load_ligands` (the runner, the planner and the CLI read it).

Validation (is the SMILES valid, is it a salt, descriptors, the pre-check flags) runs in the `rdkit-meeko` environment
through `ligandry.prep.depict` when that environment exists; without it the set is still created, the SMILES are
syntax-checked at intake and the funnel says `validator: "syntax"`. Sets below `VALIDATE_SYNC_MAX` rows are validated
before the answer; larger ones validate as a job (`validation: JobRef`) and the funnel's `valid` and `unique` stay
null until it finishes (contract 6.1 [D]). A check that is cancelled, fails or stops with the server leaves the set
`validator: "pending"` with null counts, and `POST /{id}/validate` checks the rows it never reached; an edit never
declares a check done (`_seal` refreshes the identity and the export, only `_finish` records the end of a check).
Everything that changes a set holds that set's lock (`_set_lock`), and only the most recently used sets keep their files
open (`MAX_OPEN_STORES`).
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import random
import re
import shutil
import threading
import time
import urllib.error
import urllib.parse
import uuid
from collections import OrderedDict
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path, PureWindowsPath
from typing import Any, Dict, Iterator, List, Literal, Optional, Sequence, Tuple, Union

from fastapi import APIRouter, File, Form, Query, Request, UploadFile
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ..csvtext import csv_text_cell
from ..engines import REGISTRY
from ..engines.base import Ligand
from ..installer import get_home
from ..paths import get_data
from ..timestamps import iso_z
from ..libstore import SELECTABLE, LibStore, StoreError, parse_filter
from ..library import Library, LibraryError, NeedsMapping, UnsafeArchive, csv_columns, ingest, read_csv, smiles_syntax_problem, with_selection_coverage
from ..peptides import generate_kmers
from ..prep import depict
from ..prep.meeko_worker import read_pdbqt
from . import answers, capabilities, jobs, outbound, serverpaths
from .errors import Fix, LigandryError, Subject
from .problem import Notice, api_error

router = APIRouter(prefix="/api/libraries", tags=["libraries"])
ID_RE = re.compile(r"[0-9a-f]{12}")
_SAFE = re.compile(r"[^A-Za-z0-9_.-]")                 # the runner's file-safe renaming [code: runner.sanitize_ligand_names]
VALIDATE_SYNC_MAX = 2000                               # rows validated before the answer; above, a job (contract 6.1 [D])
DEPICT_MAX = 50
DRAWING_VERSION = 2                                    # 1: before the drawings carried wedge and hash bonds (no stamp); 2: with them
PREVIEW = 20
MAX_UPLOAD_BYTES = 2 << 30
PAGE_DEFAULT, PAGE_LIMIT = 200, 1000
PUBCHEM_CID_URL = (
    "https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/{cid}"
    "/property/IsomericSMILES,CanonicalSMILES,ConnectivitySMILES,InChIKey,MolecularFormula,MolecularWeight,Title/JSON"
)
PUBCHEM_NAME_URL = (
    "https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/{query}"
    "/property/IsomericSMILES,CanonicalSMILES,ConnectivitySMILES,InChIKey,MolecularFormula,MolecularWeight,Title/JSON"
)
_LOCK = threading.Lock()
_STORES: Dict[Path, LibStore] = {}                     # one object per set; it holds its files open only while it is among the recent ones
_OPEN: "OrderedDict[Path, LibStore]" = OrderedDict()   # the sets that were used last, oldest first: the ones that may hold a connection
MAX_OPEN_STORES = 24                                   # a connection is three file handles (database, -wal, -shm): 72 at most
_SET_LOCKS: Dict[str, "threading.RLock"] = {}          # one per molecule set: the edits, the check's start and its end take turns
PRECHECK_TEXT = {
    "SALT": "This entry has {fragments} separate pieces (a salt or a mixture). Keep the largest, or reject it.",
    "ELEMENT": "Contains {elements}: not every engine has parameters for it.",
    "ATOMTYPE_NO_MAP": "Halogens and phosphorus need extra affinity maps; the grid step adds them.",
    "IONISABLE_DRAWN_NEUTRAL": "An acid or amine is drawn neutral. It will be docked neutral.",
    "NO_STRUCTURE": "No structure could be read from this entry.",
    "SUPPLIED_PDBQT": "Prepared elsewhere: Ligandry will not remake it.",
    "RIGID_BODY": "This prepared file has no free bond (0 BRANCH) although {candidate_bonds} bonds could rotate.",
    "SUPPLIED_FILE_UNAUDITED": "This prepared file has no free bond and no SMILES to compare with.",
    "TOO_MANY_ATOMS": "{atoms} atoms: {engine} accepts at most {max_atoms}.",
    "NAME_COLLISION": "After file-safe renaming this name becomes '{safe}', the same as {others}.",
    "INVALID": "The SMILES could not be read: {reason}",
}
PROBLEM_TEXT = {"INVALID": "the SMILES could not be read", "EMPTY": "the entry is empty", "NONSTANDARD_RESIDUE": "non-standard residues",
                "NOT_A_FILE": "not a file", "UNKNOWN_FORMAT": "the format could not be told", "NOT_AN_ARCHIVE": "not an archive",
                "MULTIPLE_MODELS": "the file holds several models",
                "UNREADABLE": "the file could not be read", "UNKNOWN_COLUMN": "the named column does not exist"}


# ---- models ---------------------------------------------------------------------------------------------
class SourceRef(BaseModel):
    file: Optional[str] = None
    line: Optional[int] = None
    record: Optional[int] = None
    format: Optional[str] = None


class Descriptors(BaseModel):
    mw: Optional[float] = None
    heavy_atoms: Optional[int] = None
    atoms: Optional[int] = None
    rotatable_bonds_rdkit: Optional[int] = None
    hbd: Optional[int] = None
    hba: Optional[int] = None
    logp: Optional[float] = None
    charge: Optional[int] = None
    formula: Optional[str] = None
    longest_A: Optional[float] = None
    charge_ph7: Optional[int] = Field(None, description="peptide pieces: the estimate of ligandry.peptides")
    state: Literal["done", "estimated", "pending", "unavailable", "failed"] = "done"


class Precheck(BaseModel):
    code: str
    engine: Optional[str] = None
    text: str
    values: Dict[str, Any] = Field(default_factory=dict)


class Supplied(BaseModel):
    format: Literal["pdbqt"] = "pdbqt"
    free: int
    torsdof: Optional[int] = None
    atoms: int
    atom_types: List[str]
    remark_smiles: Optional[str] = None
    candidate_bonds: Optional[int] = None
    flags: List[str]


class Shape(BaseModel):
    kind: Literal["3d_from_file", "will_be_built", "prepared_elsewhere", "none"]
    method: Optional[str] = None
    seed: Optional[int] = None


class Provenance(BaseModel):
    source: str
    start: int
    end: int
    length: int


class LigandRow(BaseModel):
    """One molecule (contract 6.2). `files` keeps its relative staged paths: a documented legacy field."""
    name: str
    smiles: Optional[str] = None
    sequence: Optional[str] = None
    files: Dict[str, str] = Field(default_factory=dict)
    is_3d: Optional[bool] = None
    canonical_smiles: Optional[str] = None
    source: SourceRef
    descriptors: Optional[Descriptors] = None
    role: Optional[Literal["control_binder", "control_nonbinder"]] = None
    tags: List[str] = Field(default_factory=list)
    selected: bool = True
    prechecks: List[Precheck] = Field(default_factory=list)
    supplied: Optional[Supplied] = None
    shape: Shape
    thumbnail_ready: bool = False
    name_as_given: Optional[str] = None
    duplicate_of: Optional[str] = None
    salt_choice: Optional[Literal["largest", "reject"]] = None
    provenance: Optional[Provenance] = None


class FileResult(BaseModel):
    name: str
    format: Optional[str] = None
    read: int = 0
    problems: int = 0
    bytes: int = 0
    needs_mapping: bool = False


class Funnel(BaseModel):
    read: int
    valid: Optional[int] = None
    unique: Optional[int] = None
    selected: Optional[int] = None
    problems: int
    duplicates: Optional[int] = None
    salts: int = 0


class MappingNeed(BaseModel):
    file: str
    columns: List[str]
    suggested: Dict[str, Optional[str]]


class NameCollision(BaseModel):
    safe: str
    names: List[str]


class SuppliedSummary(BaseModel):
    count: int
    zero_free_bonds: int
    with_remark_smiles: int


class RunRef(BaseModel):
    run_id: str
    name: str


class SelectionDoc(BaseModel):
    kind: Literal["all", "names", "query", "random"] = "all"
    count: int
    total: int
    names: Optional[List[str]] = None
    filter: Optional[str] = None
    q: Optional[str] = None
    n: Optional[int] = None
    seed: Optional[int] = None
    recorded: Literal[True] = True


class LibrarySummary(BaseModel):
    """The set's summary (contract 6.1): the first API's fields plus the intake funnel and its provenance."""
    id: str
    name: str
    created: float
    created_at: str
    total: int = Field(description="rows that were read as molecules (valid entries, duplicates included)")
    molecule_class: Literal["small_molecule", "peptide", "pre_prepared"]
    formats: List[str]
    errors: List[str] = Field(description="legacy: the first 50 problem sentences")
    n_errors: int
    preview: List[LigandRow] = Field(default_factory=list)
    sha256: str
    files: List[FileResult]
    funnel: Funnel
    validation: Optional[jobs.JobRef] = None
    validator: Literal["rdkit", "syntax", "pending"] = "syntax"
    needs_mapping: List[MappingNeed] = Field(default_factory=list)
    name_collisions: List[NameCollision] = Field(default_factory=list)
    supplied_pdbqt: Optional[SuppliedSummary] = None
    descriptors_ready: bool = False
    used_by: List[RunRef] = Field(default_factory=list)
    is_example: bool = False
    derived_from: Optional[Dict[str, Any]] = None
    selection: Optional[SelectionDoc] = None
    source: Dict[str, Any] = Field(default_factory=dict)


class KmerSummary(LibrarySummary):
    total_generated: int
    duplicates_removed: int
    length_distribution: Dict[int, int]
    provenance_ready: Literal[True] = True


class Applied(BaseModel):
    sort: str
    filter: str
    q: str


class LigandPage(BaseModel):
    rows: List[Dict[str, Any]]
    next_cursor: Optional[str]
    total: int
    total_is_estimate: bool = False
    applied: Applied


class LegacyLibraryPage(LibrarySummary):
    offset: int
    limit: int
    ligands: List[LigandRow]
    next_cursor: Optional[str] = Field(description="continues after this window: `?cursor=<next_cursor>&limit=…` answers the next page "
                                                   "(`Page<LigandRow>`, by `seq`); null when the window reaches the end of the set")
    applied: Applied = Field(description="the view `next_cursor` belongs to: the plain one, by `seq`, with no filter or search")


class LibraryPage(BaseModel):
    rows: List[LibrarySummary]
    next_cursor: Optional[str]
    total: int
    total_is_estimate: bool = False
    applied: Applied


class ByReason(BaseModel):
    code: str
    count: int
    text: str


class FunnelDoc(BaseModel):
    funnel: Funnel
    by_reason: List[ByReason]
    selection: SelectionDoc
    validator: str


class ProblemRow(BaseModel):
    file: Optional[str]
    line: Optional[int]
    text: str
    code: str
    reason: str
    choice: List[Fix] = Field(default_factory=list)
    name: Optional[str] = None


class ProblemPage(BaseModel):
    rows: List[ProblemRow]
    next_cursor: Optional[str]
    total: int
    total_is_estimate: bool = False
    applied: Applied


class MappingIn(BaseModel):
    file: str
    smiles_column: str
    name_column: Optional[str] = None


class DepictionsIn(BaseModel):
    names: List[str] = Field(min_length=1)


class DrawingAtom(BaseModel):
    i: int
    el: str
    x: float
    y: float
    charge: int = 0
    h: int = 0


class DrawingBond(BaseModel):
    a: int
    b: int
    order: Any
    state: Literal["free", "frozen", "cut", "plain"] = "plain"
    reason: Optional[str] = None
    ring: bool = False
    wedge: Optional[str] = None


class Drawing(BaseModel):
    atoms: List[DrawingAtom]
    bonds: List[DrawingBond]
    viewBox: str


class DepictionsOut(BaseModel):
    depictions: Dict[str, Optional[Drawing]]
    worker: Dict[str, Any] = Field(default_factory=dict)


class SubsetIn(BaseModel):
    kind: Literal["random", "selection", "query"]
    n: Optional[int] = Field(None, ge=1)
    seed: Optional[int] = None
    names: Optional[List[str]] = None
    filter: Optional[str] = None
    q: Optional[str] = None
    name: Optional[str] = None


class SelectionIn(BaseModel):
    kind: Literal["all", "names", "query", "random"]
    names: Optional[List[str]] = None
    filter: Optional[str] = None
    q: Optional[str] = None
    n: Optional[int] = Field(None, ge=1)
    seed: Optional[int] = None


class LigandPatch(BaseModel):
    role: Optional[Literal["control_binder", "control_nonbinder"]] = None
    clear_role: bool = False
    tags: Optional[List[str]] = None
    rename: Optional[str] = Field(None, min_length=1, max_length=120)
    salt_choice: Optional[Literal["largest", "reject"]] = None


class FilterPreviewIn(BaseModel):
    filter: str
    q: Optional[str] = None


class FilterPreviewOut(BaseModel):
    would_remove: int
    would_keep: int
    sample: List[str]


class PathsIn(BaseModel):
    paths: List[str] = Field(min_length=1)
    name: Optional[str] = None


class KmerIn(BaseModel):
    fasta: str = Field(min_length=1, description="FASTA text of the source proteins")
    min_len: int = Field(3, ge=1, le=50)
    max_len: int = Field(9, ge=1, le=50)
    step: int = Field(1, ge=1)
    remove_duplicates: bool = True
    name: Optional[str] = None
    preview: bool = False
    source_names: bool = True


class KmerPreview(BaseModel):
    total_generated: int
    unique: int
    duplicates_removed: int
    length_distribution: Dict[int, int]
    per_source: List[Dict[str, Any]]


class Deleted(BaseModel):
    ok: bool = True


# ---- storage ----------------------------------------------------------------------------------------------
def _root() -> Path:
    """Beside the run store (`runstate.data_dir()`, the data folder of API_CONTRACT 1.9) so `used_by` and the sets move together."""
    return get_data() / "libraries"


def _not_found(library_id: str) -> LigandryError:
    return api_error(404, "E_NOT_FOUND", f"No molecule set '{library_id}' exists.",
                     effect="Nothing was changed.", subject=Subject(kind="library", id=library_id))


def _dir(library_id: str) -> Path:
    if not ID_RE.fullmatch(library_id):
        raise _not_found(library_id)
    d = _root() / library_id
    if not (d / "library.json").is_file() and not (d / "set.sqlite").is_file():
        raise _not_found(library_id)
    return d


def _store(d: Path) -> LibStore:
    """The set's store. Its object is kept, but only the most recently used `MAX_OPEN_STORES` hold their files open: the connection of
    an older one is released (idle ones only) and opens again by itself when the set is used. A server with hundreds of sets
    would otherwise run out of file handles on a listing."""
    path = d / "set.sqlite"
    with _LOCK:
        store = _STORES.get(path)
        if store is None:
            if not path.is_file() and (d / "library.json").is_file():
                store = _import_legacy(d)
            else:
                store = LibStore(path)
            _STORES[path] = store
        _OPEN[path] = store
        _OPEN.move_to_end(path)
        excess = len(_OPEN) - MAX_OPEN_STORES
        stale = [(p, s) for p, s in _OPEN.items() if p != path][:excess] if excess > 0 else []
    for p, s in stale:
        if s.close_if_idle():
            with _LOCK:
                if _OPEN.get(p) is s:
                    del _OPEN[p]
    return store


def _set_lock(library_id: str) -> "threading.RLock":
    """The lock of one set. Whatever changes the set (an edit, a selection, an append, the start and the end of its check) holds it,
    so two requests on the same set never interleave; it is re-entrant, and no request holds two sets' locks."""
    with _LOCK:
        lock = _SET_LOCKS.get(library_id)
        if lock is None:
            lock = _SET_LOCKS[library_id] = threading.RLock()
        return lock


def _close(d: Path) -> None:
    with _LOCK:
        store = _STORES.pop(d / "set.sqlite", None)
        _OPEN.pop(d / "set.sqlite", None)
    if store is not None:
        store.close()


def _discard(d: Path) -> None:
    """Remove a set folder that was never finished, with its open store; never raises."""
    try:
        _close(d)
    except Exception:                                                     # noqa: BLE001  cleaning up must not hide the real error
        pass
    shutil.rmtree(d, ignore_errors=True)


def _import_legacy(d: Path) -> LibStore:
    """A set written by the first API (`library.json` only) becomes a store on first use; nothing is lost."""
    doc = json.loads((d / "library.json").read_text())
    store = LibStore(d / "set.sqlite")
    store.insert([{"name": r["name"], "smiles": r.get("smiles"), "smiles_as_written": r.get("smiles"), "sequence": r.get("sequence"),
                   "format": next(iter(r.get("files") or {}), "smi" if r.get("smiles") else "fasta" if r.get("sequence") else None),
                   "files": r.get("files") or {}, "is_3d": r.get("is_3d"), "source_file": None, "line": None}
                  for r in doc.get("ligands", [])])
    store.add_problems([{"file": None, "line": None, "text": "", "reason": e, "code": "LEGACY"} for e in doc.get("errors", [])])
    for key in ("name", "created", "molecule_class", "formats"):
        store.set_meta(key, doc.get(key))
    store.set_meta("created_at", _iso(doc.get("created") or time.time()))
    store.set_meta("validation", {"state": "done", "validator": "legacy", "job_id": None})
    store.set_meta("source", {"kind": "legacy"})
    store.mark_duplicates()
    return store


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds")


def _new_dir() -> Path:
    d = _root() / uuid.uuid4().hex[:12]
    d.mkdir(parents=True)
    return d


def _relative(path: Path, d: Path) -> str:
    try:
        return str(Path(path).resolve().relative_to(d.resolve()))
    except ValueError:
        return Path(path).name


def referenced_by(library_id: str, usage: Any = None) -> List[Dict[str, str]]:
    """Runs whose stored configuration names this set. Pass the `usage` (`targets.run_usage()`) of a request that summarises several sets."""
    from ..targets import run_usage                                       # one reader of the run store for both stores
    return [{"run_id": run["id"], "name": run["name"]} for run in (usage or run_usage()).of_library(library_id)]


# ---- rows and summaries -------------------------------------------------------------------------------
def _rows_from_library(lib: Library, d: Path) -> List[Dict[str, Any]]:
    rows = []
    for lig in lib.ligands:
        meta = lib.meta.get(lig.name, {})
        files = {fmt: _relative(p, d) for fmt, p in lig.files.items()}
        prov = None
        if meta.get("provenance"):
            prov = meta["provenance"]
        rows.append({"name": lig.name, "name_as_given": meta.get("name_as_given"), "smiles": lig.smiles,
                     "smiles_as_written": meta.get("smiles_as_written", lig.smiles), "sequence": lig.sequence,
                     "format": meta.get("format"), "files": files, "is_3d": meta.get("is_3d"),
                     "source_file": meta.get("source_file"), "line": meta.get("line"), "record": meta.get("record"),
                     "provenance": prov, "mw": meta.get("mw"), "charge": meta.get("charge"),
                     "descriptors_state": "estimated" if meta.get("mw") is not None else "pending"})
    return rows


def _prechecks(r: Dict[str, Any]) -> List[Dict[str, Any]]:
    out = []
    audit = r.get("pdbqt_audit") or {}
    for code in r.get("flags") or []:
        engine = None
        values: Dict[str, Any] = {}
        if isinstance(code, dict):                                    # {"code", "engine", "values"} for engine-bound flags
            engine, values, code = code.get("engine"), code.get("values", {}), code["code"]
        if code == "SALT":
            values.setdefault("fragments", r.get("fragments"))
        elif code == "RIGID_BODY":
            values.setdefault("candidate_bonds", audit.get("candidate_bonds"))
        elif code == "ELEMENT":
            odd = [e for e in (r.get("elements") or []) if e not in ("C", "H", "N", "O", "S", "P", "F", "Cl", "Br", "I")]
            values.setdefault("elements", ", ".join(odd) if odd else "an element outside the common set")
        text = PRECHECK_TEXT.get(code, code)
        try:
            text = text.format(**{k: ("?" if v is None else v) for k, v in values.items()})
        except (KeyError, IndexError):
            pass
        out.append({"code": code, "engine": engine, "text": text, "values": values})
    return out


def _row_out(r: Dict[str, Any], thumbnails: Optional[set] = None) -> Dict[str, Any]:
    state = r.get("descriptors_state") or "pending"
    descriptors = None
    if state in ("done", "estimated"):
        descriptors = {"mw": r.get("mw"), "heavy_atoms": r.get("heavy_atoms"), "atoms": r.get("atoms"),
                       "rotatable_bonds_rdkit": r.get("rotatable_bonds"), "hbd": r.get("hbd"), "hba": r.get("hba"),
                       "logp": r.get("logp"), "charge": r.get("charge"), "formula": r.get("formula"), "longest_A": r.get("longest_A"),
                       "charge_ph7": r.get("charge") if r.get("sequence") else None, "state": state}
    audit = r.get("pdbqt_audit")
    supplied = None
    if audit:
        supplied = {"format": "pdbqt", "free": audit.get("branches", 0), "torsdof": audit.get("torsdof"), "atoms": audit.get("atoms", 0),
                    "atom_types": audit.get("types", []), "remark_smiles": audit.get("smiles"),
                    "candidate_bonds": audit.get("candidate_bonds"),
                    "flags": [f if isinstance(f, str) else f["code"] for f in r.get("flags") or [] if (f if isinstance(f, str) else f["code"]) in ("RIGID_BODY", "SUPPLIED_FILE_UNAUDITED", "SUPPLIED_PDBQT")]}
    if r.get("format") == "pdbqt":
        shape = {"kind": "prepared_elsewhere", "method": "supplied PDBQT", "seed": None}
    elif r.get("is_3d"):
        shape = {"kind": "3d_from_file", "method": "your 3D file, used as is", "seed": None}
    elif r.get("smiles") or r.get("sequence") or (r.get("files") and not r.get("is_3d")):
        shape = {"kind": "will_be_built", "method": "ETKDGv3, MMFF94", "seed": 42}
    else:
        shape = {"kind": "none", "method": None, "seed": None}
    smiles = r.get("smiles")
    if r.get("salt_choice") == "largest" and r.get("largest"):
        smiles = r["largest"]
    return {"name": r["name"], "smiles": smiles, "sequence": r.get("sequence"), "files": r.get("files") or {}, "is_3d": r.get("is_3d"),
            "canonical_smiles": r.get("canonical"), "source": {"file": r.get("source_file"), "line": r.get("line"), "record": r.get("record"),
                                                               "format": r.get("format")},
            "descriptors": descriptors, "role": r.get("role"), "tags": r.get("tags") or [], "selected": bool(r.get("selected")),
            "prechecks": _prechecks(r), "supplied": supplied, "shape": shape,
            "thumbnail_ready": (r["name"] in thumbnails) if thumbnails is not None else False,
            "name_as_given": r.get("name_as_given"), "duplicate_of": r.get("duplicate_of"), "salt_choice": r.get("salt_choice"),
            "provenance": r.get("provenance")}


def _problem_sentence(p: Dict[str, Any]) -> str:
    where = (p.get("source_file") or p.get("file") or "input") + (f" line {p['line']}" if p.get("line") is not None else "")
    text = p.get("text") or ""
    return f"{where}: {p.get('reason') or ''}" + (f" ('{text[:60]}')" if text else "")


def _problem_out(p: Dict[str, Any], library_id: str) -> Dict[str, Any]:
    code = p.get("code") or "PROBLEM"
    choice: List[Dict[str, Any]] = []
    if code == "INVALID":
        # A `link` fix to a path under /api/ is a download (apps/web/src/shared/shell/fixes.tsx); the bare file name it carried named nothing.
        choice.append({"id": "download_problems", "label": "Download the list", "kind": "link", "to": f"/api/libraries/{library_id}/problems?format=csv"})
    return {"file": p.get("source_file") or p.get("file"), "line": p.get("line"), "text": p.get("text") or "", "code": code,
            "reason": p.get("reason") or PROBLEM_TEXT.get(code, code), "choice": choice, "name": p.get("name")}


def _selection_doc(store: LibStore) -> Dict[str, Any]:
    doc = store.get_meta("selection") or {"kind": "all", "names": None, "filter": None, "q": None, "n": None, "seed": None}
    total = store.count("duplicate_of IS NULL")
    return {**doc, "count": store.count("selected=1"), "total": total, "recorded": True}


def _validation_state(store: LibStore) -> Tuple[Dict[str, Any], str, Optional[jobs.Job]]:
    """(the stored note, the state, the job) of a set's check. The states: `done`; `running` (its job is alive); `cancelled`,
    `failed` and `pending` (a check that did not finish, none runs); `interrupted`: the note says `running` but its job is gone or
    ended without writing its end, which is what a server restart in the middle of a check leaves."""
    validation = store.get_meta("validation") or {"state": "pending", "validator": "pending", "job_id": None}
    job = jobs.get(validation["job_id"]) if validation.get("job_id") else None
    state = validation.get("state") or "pending"
    if state == "running" and (job is None or job.finished):
        state = "interrupted"
    return validation, state, job


def _summary(d: Path, store: LibStore, preview: int = PREVIEW, usage: Any = None) -> Dict[str, Any]:
    funnel = store.funnel()
    validation, state, job = _validation_state(store)
    pending = state != "done"                      # until a check ends well the counts are not known and nothing is called valid
    rows = store.rows(limit=preview) if preview else []
    thumbs = set(store.depictions([r["name"] for r in rows])) if rows else set()
    problems = store.problems(limit=50)
    job_ref = jobs.ref_of(job).model_dump() if job is not None else None
    audits = store.rows("pdbqt_audit IS NOT NULL")
    supplied = None
    if audits:
        supplied = {"count": len(audits), "zero_free_bonds": sum(1 for r in audits if (r["pdbqt_audit"] or {}).get("branches", 0) == 0),
                    "with_remark_smiles": sum(1 for r in audits if (r["pdbqt_audit"] or {}).get("smiles"))}
    return {"id": d.name, "name": store.get_meta("name") or d.name, "created": store.get_meta("created") or 0.0,
            "created_at": iso_z(store.get_meta("created_at") or store.get_meta("created") or 0.0), "total": funnel["valid"],   # the stored form is read, the contract's is sent
            "molecule_class": store.get_meta("molecule_class") or "small_molecule", "formats": store.get_meta("formats") or [],
            "errors": [_problem_sentence(p) for p in problems], "n_errors": funnel["problems"],
            "preview": [_row_out(r, thumbs) for r in rows], "sha256": store.get_meta("sha256") or "",
            "files": [{"name": f["name"], "format": f.get("format"), "read": f.get("read", 0), "problems": f.get("problems", 0),
                       "bytes": f.get("bytes", 0), "needs_mapping": bool(f.get("needs_mapping"))} for f in store.files()],
            "funnel": {"read": funnel["read"], "valid": None if pending else funnel["valid"], "unique": None if pending else funnel["unique"],
                       "selected": None if pending else funnel["selected"], "problems": funnel["problems"],
                       "duplicates": None if pending else funnel["duplicates"], "salts": funnel["salts"]},
            "validation": job_ref if pending or job_ref else None,
            "validator": "pending" if pending else ("rdkit" if validation.get("validator") == "rdkit" else "syntax"),
            "needs_mapping": store.get_meta("needs_mapping") or [], "name_collisions": store.get_meta("name_collisions") or [],
            "supplied_pdbqt": supplied, "descriptors_ready": (not pending) and funnel["pending"] == 0 and validation.get("validator") == "rdkit",
            "used_by": referenced_by(d.name, usage), "is_example": bool(store.get_meta("is_example")),
            "derived_from": store.get_meta("derived_from"), "selection": _selection_doc(store),
            "source": with_selection_coverage(store.get_meta("source") or {})}


def _export(d: Path, store: LibStore) -> None:
    """`library.json`: the summary plus the selected rows, the shape `load_ligands` and the first API read."""
    rows = store.iter_columns(("name", "smiles", "sequence", "files", "is_3d", "largest", "salt_choice"), "selected=1")
    doc = {"id": d.name, "name": store.get_meta("name"), "created": store.get_meta("created"), "created_at": store.get_meta("created_at"),
           "molecule_class": store.get_meta("molecule_class"), "formats": store.get_meta("formats") or [],
           "errors": [_problem_sentence(p) for p in store.problems(limit=50)], "sha256": store.get_meta("sha256"),
           "ligands": [{"name": name, "smiles": (largest if salt_choice == "largest" and largest else smiles), "sequence": sequence,
                        "files": json.loads(files) if files else {}, "is_3d": None if is_3d is None else bool(is_3d)}
                       for name, smiles, sequence, files, is_3d, largest, salt_choice in rows]}
    tmp = d / f"library.json.{uuid.uuid4().hex[:8]}.tmp"               # a name of its own: two writers never meet on one temp file
    try:
        with tmp.open("w", encoding="utf-8") as fh:
            fh.write(json.dumps(doc))
            fh.flush()
            os.fsync(fh.fileno())                                      # on disk before it replaces the old export
        os.replace(tmp, d / "library.json")
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _sha256(d: Path, store: LibStore) -> str:
    """The set's identity for Records: every row's name and content (SMILES, sequence or the staged file's bytes)."""
    h = hashlib.sha256()
    for name, smiles, sequence, files in store.iter_columns(("name", "smiles", "sequence", "files")):
        h.update(name.encode())
        h.update(b"\0")
        if smiles:
            h.update(smiles.encode())
        elif sequence:
            h.update(sequence.encode())
        if files and files != "{}":
            for fmt, rel in sorted(json.loads(files).items()):
                p = d / rel
                if p.is_file():
                    h.update(hashlib.sha256(p.read_bytes()).digest())
        h.update(b"\n")
    return h.hexdigest()


# ---- validation (the chem worker) -------------------------------------------------------------------------
_LIMITS_CACHE: Dict[str, Tuple[float, List[Tuple[str, int, str]]]] = {}
LIMITS_TTL_S = 300.0


def _engine_atom_limits(prefix: Path) -> List[Tuple[str, int, str]]:
    """(engine id, max atoms, source) for every engine that states an atom ceiling; never a literal of this module.
    Cached per prefix for a few minutes: the engine may be asked its version, which starts the binary."""
    cached = _LIMITS_CACHE.get(str(prefix))
    if cached and time.time() - cached[0] < LIMITS_TTL_S:
        return cached[1]
    out: List[Tuple[str, int, str]] = []
    _LIMITS_CACHE[str(prefix)] = (time.time(), out)
    try:
        from ..plan import limits as plan_limits
    except Exception:                                                     # noqa: BLE001  no plan package: no ceilings known
        return out
    from ..paths import get_data
    for eid in REGISTRY:
        try:
            lim = plan_limits.engine_limits(prefix, get_data(), eid, probe=False)
        except Exception:                                                 # noqa: BLE001  an engine that cannot say is skipped
            continue
        if lim is not None and getattr(lim, "max_atoms", None):
            out.append((eid, int(lim.max_atoms), str(getattr(lim, "source", "unknown"))))
    return out


def _with_atom_limits(flags: Optional[Sequence[Any]], atoms: int, limits: Sequence[Tuple[str, int, str]]) -> List[Any]:
    """The row's flags with TOO_MANY_ATOMS recomputed for `atoms` against every engine ceiling."""
    out = [f for f in (flags or []) if isinstance(f, str) or f.get("code") != "TOO_MANY_ATOMS"]
    for eid, max_atoms, source in limits:
        if atoms > max_atoms:
            out.append({"code": "TOO_MANY_ATOMS", "engine": eid, "values": {"atoms": atoms, "max_atoms": max_atoms, "engine": eid, "source": source}})
    return out


def _audit_pdbqt(d: Path, r: Dict[str, Any]) -> Dict[str, Any]:
    rel = (r.get("files") or {}).get("pdbqt")
    text = (d / rel).read_text(errors="ignore") if rel and (d / rel).is_file() else ""
    audit = read_pdbqt(text)
    audit["candidate_bonds"] = None
    return audit


def _validate(d: Path, store: LibStore, prefix: Path, ctx: Optional[jobs.JobContext] = None) -> str:
    """Validate, describe and flag every pending row; returns the validator used (`rdkit` or `syntax`)."""
    worker = depict.get_worker(prefix)
    rows = store.rows("descriptors_state IN ('pending', 'estimated')") if worker is not None else []
    total = len(rows)
    done = 0
    if ctx:
        ctx.progress("validating", 0, total)
    updates: List[Tuple[str, Dict[str, Any]]] = []
    removed: List[Dict[str, Any]] = []
    pdbqt_rows = store.rows("format='pdbqt' AND descriptors_state IN ('pending', 'estimated')")
    for r in pdbqt_rows:
        audit = _audit_pdbqt(d, r)
        flags = ["SUPPLIED_PDBQT"]
        fields: Dict[str, Any] = {"pdbqt_audit": audit, "atoms": audit["atoms"],
                                  "descriptors_state": "pending" if (worker is not None and audit.get("smiles")) else "done"}
        if audit.get("smiles"):
            fields["smiles"] = fields["smiles_as_written"] = audit["smiles"]
        if audit["branches"] == 0:
            flags.append("SUPPLIED_FILE_UNAUDITED" if not audit.get("smiles") else "RIGID_BODY")   # refined below when the worker counts
        fields["flags"] = flags
        updates.append((r["name"], fields))
    if updates:
        store.update_many(updates)
        updates = []
    validator = "syntax"
    if worker is not None:
        validator = "rdkit"
        batches: Dict[str, List[Dict[str, Any]]] = {"describe": [], "peptide": [], "read": []}
        for r in rows:
            if r.get("format") == "pdbqt":
                audit = _audit_pdbqt(d, r)
                if audit.get("smiles"):
                    batches["describe"].append({"key": r["name"], "smiles": audit["smiles"]})
                continue
            if r.get("smiles"):
                batches["describe"].append({"key": r["name"], "smiles": r["smiles"]})
            elif r.get("sequence"):
                batches["peptide"].append({"key": r["name"], "sequence": r["sequence"]})
            else:
                rel = next(iter((r.get("files") or {}).values()), None)
                if rel:
                    batches["read"].append({"key": r["name"], "path": str(d / rel)})
        by_name = {r["name"]: r for r in rows}
        for op, items in batches.items():
            for start in range(0, len(items), depict.BATCH):
                chunk = items[start:start + depict.BATCH]
                if ctx:
                    ctx.check_cancel()
                try:
                    results = worker.call(op, chunk)
                except depict.WorkerError as exc:                   # the caller's `_validation_attempt` records that the check failed
                    raise api_error(503, "E_WORKER_UNAVAILABLE", "The chemistry worker stopped answering.", cause=str(exc),
                                    effect="The set was created; descriptors and validation are missing.",
                                    fixes=[Fix(id="install_rdkit", label="Install the RDKit environment", kind="install", component="rdkit-meeko")])
                for res in results:
                    r = by_name.get(res.get("key"))
                    if r is None:
                        continue
                    if not res.get("ok"):
                        if r.get("format") == "pdbqt":
                            continue
                        removed.append({"file": r.get("source_file"), "line": r.get("line"), "name": r["name"],
                                        "text": r.get("smiles") or r.get("sequence") or next(iter((r.get("files") or {}).values()), ""),
                                        "reason": res.get("reason") or "RDKit could not read this entry", "code": "INVALID", "raw": res.get("raw")})
                        continue
                    flags = list(res.get("flags") or [])
                    fields = {"canonical": res.get("canonical"), "fragments": res.get("fragments"), "largest": res.get("largest"),
                              "mw": res.get("mw"), "heavy_atoms": res.get("heavy_atoms"), "atoms": res.get("atoms_with_h"),
                              "rotatable_bonds": res.get("rotatable_bonds"), "hbd": res.get("hbd"), "hba": res.get("hba"),
                              "logp": res.get("logp"), "charge": res.get("charge"), "formula": res.get("formula"),
                              "descriptors_state": "done", "descriptors_note": None}
                    if op == "read":
                        fields["smiles"] = res.get("canonical")
                        fields["is_3d"] = res.get("is_3d")
                    if r.get("format") == "pdbqt":
                        audit = dict(r.get("pdbqt_audit") or _audit_pdbqt(d, r))
                        audit["candidate_bonds"] = res.get("rotatable_bonds")
                        fields["pdbqt_audit"] = audit
                        fields["atoms"] = audit["atoms"]
                        flags = ["SUPPLIED_PDBQT"] + [f for f in flags if f != "SALT"]
                        if audit["branches"] == 0:
                            flags.append("RIGID_BODY" if (res.get("rotatable_bonds") or 0) > 0 else "SUPPLIED_FILE_UNAUDITED")
                    if res.get("elements"):
                        fields["elements"] = res["elements"]
                    fields["flags"] = flags
                    updates.append((r["name"], fields))
                done += len(chunk)
                if ctx:
                    ctx.progress("validating", done, total)
                if len(updates) >= depict.BATCH:
                    store.update_many(updates)
                    updates = []
    else:
        store.update_where("descriptors_state='pending' AND (format IS NULL OR format != 'pdbqt')", (), descriptors_state="unavailable",
                           descriptors_note="the rdkit-meeko environment is not installed: SMILES were syntax-checked only")
    if updates:
        store.update_many(updates)
    if removed:
        store.delete([p["name"] for p in removed])
        store.add_problems(removed)
        per_file: Dict[str, int] = {}
        for p in removed:
            per_file[p.get("file") or ""] = per_file.get(p.get("file") or "", 0) + 1
        for f in store.files():
            if f["name"] in per_file:
                store.set_file(f["name"], read=max(0, (f.get("read") or 0) - per_file[f["name"]]),
                               problems=(f.get("problems") or 0) + per_file[f["name"]])
    # engine atom ceilings (read from the engines, never typed here)
    limits = _engine_atom_limits(prefix) if store.count("atoms IS NOT NULL") else []
    if limits:
        extra: List[Tuple[str, Dict[str, Any]]] = []
        for r in store.rows("atoms IS NOT NULL"):
            flags = _with_atom_limits(r.get("flags"), r["atoms"], limits)
            if flags != (r.get("flags") or []):
                extra.append((r["name"], {"flags": flags}))
        if extra:
            store.update_many(extra)
    with _set_lock(d.name):                                                   # the check ends while edits may arrive: take turns with them
        store.mark_duplicates()
        _apply_selection(store, store.get_meta("selection"))
        store.set_meta("name_collisions", _name_collisions(store))
    return validator


def _name_collisions(store: LibStore) -> List[Dict[str, Any]]:
    groups: Dict[str, List[str]] = {}
    for name in store.names():
        groups.setdefault(_SAFE.sub("_", name).strip("._") or "ligand", []).append(name)
    out = [{"safe": safe, "names": names} for safe, names in groups.items() if len(names) > 1]
    flagged = {n for g in out for n in g["names"]}
    updates = []
    for r in store.rows("flags LIKE '%NAME_COLLISION%'"):
        if r["name"] not in flagged:
            updates.append((r["name"], {"flags": [f for f in r["flags"] if (f if isinstance(f, str) else f.get("code")) != "NAME_COLLISION"]}))
    for g in out:
        for name in g["names"]:
            r = store.get(name)
            flags = [f for f in (r.get("flags") or []) if (f if isinstance(f, str) else f.get("code")) != "NAME_COLLISION"]
            flags.append({"code": "NAME_COLLISION", "engine": None, "values": {"safe": g["safe"], "others": ", ".join(n for n in g["names"] if n != name)}})
            updates.append((name, {"flags": flags}))
    if updates:
        store.update_many(updates)
    return out


def _seal(d: Path, store: LibStore) -> None:
    """Refresh what is derived from the rows: the set's identity (`sha256`) and the export `load_ligands` and the planner read.
    An edit calls this. It says nothing about the check: only `_finish` records that one ended well."""
    store.set_meta("sha256", _sha256(d, store))
    _export(d, store)


def _finish(d: Path, store: LibStore, validator: str, job_id: Optional[str] = None) -> None:
    """A check ran to its end: seal the set, then note it as done. (A crash between the two leaves a note that is not `done`, and the
    check is run again; the other order could call an unfinished set finished.)"""
    with _set_lock(d.name):
        _seal(d, store)
        store.set_meta("validation", {"state": "done", "validator": validator, "job_id": job_id})


def _record_validation(d: Path, store: LibStore, state: str, job_id: Optional[str] = None, error: Optional[str] = None) -> None:
    with _set_lock(d.name):
        store.set_meta("validation", {"state": state, "validator": "pending", "job_id": job_id, **({"error": error} if error else {})})


@contextmanager
def _validation_attempt(d: Path, store: LibStore, job_id: Optional[str] = None) -> Iterator[None]:
    """Note how a check ended when it did not end well, so the set says `cancelled` or `failed` (and `POST /{id}/validate` runs the
    rows it never reached) instead of `running` for ever. The rows the check did reach keep what it wrote."""
    try:
        yield
    except jobs.JobCancelled:
        _record_validation(d, store, "cancelled", job_id)
        raise
    except BaseException as exc:
        _record_validation(d, store, "failed", job_id, error=getattr(getattr(exc, "error", None), "cause", None) or str(exc))
        raise


def _start_validation(d: Path, store: LibStore, prefix: Path, wait: bool) -> Optional[jobs.Job]:
    """Check the rows that were never checked: now when the set is small or the caller waits; otherwise as a job the summary points at."""
    if wait or store.count() <= VALIDATE_SYNC_MAX:
        with _validation_attempt(d, store):
            validator = _validate(d, store, prefix)
        _finish(d, store, validator)
        return None

    def work(ctx: jobs.JobContext) -> str:
        with _validation_attempt(d, store, ctx.id):
            validator = _validate(d, store, prefix, ctx)
        _finish(d, store, validator, ctx.id)
        return f"/api/libraries/{d.name}"

    with _set_lock(d.name):          # the job's end and its failure notes wait for this block, so none of them can be overwritten by the note below
        store.set_meta("validation", {"state": "running", "validator": "pending", "job_id": None})
        job = jobs.start("library.validate", work, title=f"Checking {store.get_meta('name') or d.name}")
        note = store.get_meta("validation") or {}
        if note.get("state") == "running" and not note.get("job_id"):
            store.set_meta("validation", {**note, "job_id": job.id})
        _export(d, store)
    return job


def save_library(lib: Library, name: str, directory: Path, *, prefix: Optional[Path] = None, source: Optional[Dict[str, Any]] = None,
                 is_example: bool = False, derived_from: Optional[Dict[str, Any]] = None, wait: Optional[bool] = None,
                 validate: bool = True) -> str:
    """Persist an ingested library: the store, the problems, the per-file results, then validation and the export.
    `wait=None` validates before returning when the set is small (contract 6.1 [D]); True always waits.
    When the rows cannot be stored the folder is removed. A check that fails afterwards leaves the set, noted as failed."""
    store = _store(directory)
    try:
        now = time.time()
        store.set_meta_many({"name": name, "created": now, "created_at": _iso(now), "molecule_class": lib.molecule_class,
                             "formats": list(lib.formats), "source": source or {"kind": "upload"}, "is_example": is_example,
                             "derived_from": derived_from, "needs_mapping": list(lib.needs_mapping)})
        store.insert(_rows_from_library(lib, directory))
        store.add_problems(lib.problems)
        for f in lib.files:
            store.set_file(f["name"], format=f.get("format"), bytes=f.get("bytes", 0), read=f.get("read", 0), problems=f.get("problems", 0),
                           needs_mapping=json.dumps(True) if f.get("needs_mapping") else None)
    except BaseException:
        _discard(directory)
        raise
    if validate:
        _start_validation(directory, store, prefix or get_home(), bool(wait))
    else:
        _finish(directory, store, "syntax")
    return directory.name


def load_ligands(library_id: str, selected_only: bool = True) -> List[Ligand]:
    """The set as `Ligand` objects for the runner and the planner: the selection (never 'the first N'), salts as chosen."""
    d = _dir(library_id)
    store = _store(d)
    out = []
    for r in store.rows("selected=1" if selected_only else ""):
        smiles = r["largest"] if r.get("salt_choice") == "largest" and r.get("largest") else r.get("smiles")
        out.append(Ligand(r["name"], smiles=smiles, sequence=r.get("sequence"), files={f: d / p for f, p in (r.get("files") or {}).items()}))
    return out


def _apply_selection(store: LibStore, selection: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Set `selected` on every row from a SelectionDoc; repeats and rejected salts never enter a selection, whatever its kind
    (a name that is asked for and rejected is left out, as a repeat is)."""
    sel = selection or {"kind": "all"}
    kind = sel.get("kind", "all")
    store.update_where("", (), selected=0)
    if kind == "all":
        store.update_where(SELECTABLE, (), selected=1)
    elif kind == "names":
        names = list(sel.get("names") or [])
        for start in range(0, len(names), 500):
            chunk = names[start:start + 500]
            store.update_where(f"name IN ({', '.join('?' * len(chunk))}) AND {SELECTABLE}", chunk, selected=1)
    elif kind == "query":
        names = store.names_filtered(sel.get("filter"), sel.get("q"))
        for start in range(0, len(names), 500):
            chunk = names[start:start + 500]
            store.update_where(f"name IN ({', '.join('?' * len(chunk))}) AND {SELECTABLE}", chunk, selected=1)
    elif kind == "random":
        pool = store.names(SELECTABLE)
        n = min(int(sel.get("n") or len(pool)), len(pool))
        chosen = sorted(random.Random(int(sel.get("seed"))).sample(pool, n)) if n < len(pool) else pool
        sel["names"] = chosen if len(chosen) <= 1000 else None
        for start in range(0, len(chosen), 500):
            chunk = chosen[start:start + 500]
            store.update_where(f"name IN ({', '.join('?' * len(chunk))})", chunk, selected=1)
    store.set_meta("selection", {"kind": kind, "names": sel.get("names"), "filter": sel.get("filter"), "q": sel.get("q"),
                                 "n": sel.get("n"), "seed": sel.get("seed")})
    return _selection_doc(store)


# ---- intake --------------------------------------------------------------------------------------------------
def _ingest_into(d: Path, files: List[Path], name: str, mapping: Optional[Dict[str, Dict[str, Optional[str]]]] = None,
                 source: Optional[Dict[str, Any]] = None, source_names: Optional[Dict[Path, str]] = None) -> Dict[str, Any]:
    """A new set in the folder `d`. When it cannot be made the folder and its store are removed, so no ghost set stays in the list;
    a check of the rows that fails afterwards leaves the set, noted as failed (see `save_library`)."""
    try:
        try:
            lib = ingest(files, d / "staged", mapping=mapping, source_names=source_names)
        except UnsafeArchive as exc:
            raise api_error(400, "E_UNSAFE_ARCHIVE", str(exc), effect="Nothing was imported from it.")
        except LibraryError as exc:
            raise api_error(422, "E_NO_MOLECULES", str(exc))
        if not lib.ligands and not lib.needs_mapping:
            reasons = "; ".join(lib.errors[:3]) or "empty input"
            raise api_error(422, "E_NO_MOLECULES", "No ligands found: " + reasons,
                            effect="The set was not created.", raw="\n".join(lib.errors[:10]) or None)
    except BaseException:
        _discard(d)
        raise
    save_library(lib, name, d, source=source)
    store = _store(d)
    if store.count() == 0 and not store.get_meta("needs_mapping") and _validation_state(store)[1] == "done":
        # intake only checked the syntax; the check by RDKit then refused every row. That is the same answer as a file whose
        # SMILES are plainly broken: no set, and the reasons, not an empty set that can never be screened.
        problems = store.problems(limit=10)
        _discard(d)
        raise api_error(422, "E_NO_MOLECULES", "No ligands found: " + "; ".join(_problem_sentence(p) for p in problems[:3]),
                        effect="The set was not created.", raw="\n".join(_problem_sentence(p) for p in problems) or None)
    return _summary(d, store)


UPLOAD_NAME_MAX = 200                                  # bytes: a file system takes 255, and `__N` and an extension may follow


def _upload_name(filename: Optional[str]) -> str:
    """The name an uploaded part is stored under: the last component of what the client sent (either kind of separator), without
    control characters, with an over-long stem cut, and never '', '.' or '..' (the last two name a folder, not a file)."""
    name = "".join("_" if ord(c) < 32 or c == "\x7f" else c for c in PureWindowsPath(filename or "").name).strip()
    if name in ("", ".", ".."):
        return "upload"
    if len(name.encode("utf-8")) > UPLOAD_NAME_MAX:
        stem, ext = _split_extensions(name)
        ext = ext[-20:]
        stem = stem.encode("utf-8")[:UPLOAD_NAME_MAX - len(ext.encode("utf-8"))].decode("utf-8", errors="ignore")
        name = stem + ext
    return name


def _split_extensions(name: str) -> Tuple[str, str]:
    """('a', '.smi.gz') for `a.smi.gz`, ('a', '.smi') for `a.smi`, ('noext', '') for `noext`."""
    if name.lower().endswith(".gz") and len(name) > 3:
        stem, ext = os.path.splitext(name[:-3])
        return stem, ext + name[-3:]
    return os.path.splitext(name)


def _numbered(name: str, n: int) -> str:
    """`a.smi` -> `a__2.smi`: the same scheme as the names of repeated molecules."""
    stem, ext = _split_extensions(name)
    return f"{stem}__{n}{ext}"


def _save_parts(directory: Path, parts: Sequence[UploadFile]) -> Tuple[List[Path], Dict[str, str]]:
    """Store the uploaded parts in `directory`, each under its own name. A name that is taken, by an earlier part of the request or by a
    file the set already holds, becomes `a__2.smi`, `a__3.smi`: no part replaces another and none is read twice. Returns the paths
    and, for each part that had to be renamed, `{stored name: name the client sent}`. Nothing stays behind when one part fails."""
    directory.mkdir(parents=True, exist_ok=True)
    saved: List[Path] = []
    renamed: Dict[str, str] = {}
    try:
        for part in parts:
            wanted = _upload_name(part.filename)
            target, n = directory / wanted, 1
            while target.exists():
                n += 1
                target = directory / _numbered(wanted, n)
            with target.open("wb") as out:
                shutil.copyfileobj(part.file, out)
            saved.append(target)
            if target.name != wanted:
                renamed[target.name] = wanted
    except BaseException:
        for path in saved:
            path.unlink(missing_ok=True)
        raise
    return saved, renamed


def _mapping_for_renamed(parsed: Optional[Dict[str, Dict[str, Optional[str]]]], renamed: Dict[str, str]) -> Optional[Dict[str, Dict[str, Optional[str]]]]:
    """The column mapping the client gave for `a.smi` also applies to `a__2.smi`, the second file it sent under that name."""
    if not parsed or not renamed:
        return parsed
    out = dict(parsed)
    for stored, given in renamed.items():
        if given in parsed and stored not in out:
            out[stored] = parsed[given]
    return out


def _parse_mapping(raw: Optional[str]) -> Optional[Dict[str, Dict[str, Optional[str]]]]:
    if not raw:
        return None
    try:
        items = json.loads(raw)
    except ValueError:
        raise api_error(422, "E_VALIDATION", "`mapping` must be JSON: a list of {file, smiles_column, name_column}.")
    if isinstance(items, dict):
        items = [{"file": k, **v} for k, v in items.items()]
    out = {}
    for item in items:
        if not isinstance(item, dict) or "file" not in item or "smiles_column" not in item:
            raise api_error(422, "E_VALIDATION", "Each mapping names `file` and `smiles_column`.")
        out[item["file"]] = {"smiles_column": item["smiles_column"], "name_column": item.get("name_column")}
    return out


@router.post("", status_code=201, response_model=LibrarySummary,
             responses=answers.errors(400, 413, 422, s400="`E_UNSAFE_ARCHIVE`: an archive holds an absolute path, a `..` or a link; nothing was imported.",
                                      s413="`E_UPLOAD_TOO_LARGE`: more than the 2 GB limit; refused before it is parsed when the body is over the limit, "
                                           "declared or not (`fixes`: upload the set in parts).",
                                      s422="Validation, or `E_NO_MOLECULES`: nothing in the files is a molecule; the reasons name each file and line."))
async def upload_library(request: Request, files: List[UploadFile] = File(...), name: Optional[str] = Form(None),
                         mapping: Optional[str] = Form(None)) -> Dict[str, Any]:
    """Upload one or more files (SMILES, CSV, SDF, MOL2, FASTA, PDB, PDBQT, zip or tar; any of them gzipped).
    Every SMILES is checked at intake and problems carry their line number; a CSV without a recognisable structure
    column is kept and answered with `needs_mapping` (then `POST /api/libraries/{id}/mapping`)."""
    length = request.headers.get("content-length")
    if length and length.isdigit() and int(length) > MAX_UPLOAD_BYTES:
        raise api_error(413, "E_UPLOAD_TOO_LARGE", f"This upload is larger than the {MAX_UPLOAD_BYTES >> 30} GB limit.",
                        effect="Nothing was uploaded.", fixes=[Fix(id="split", label="Upload the set in parts", kind="navigate", to="molecules")])
    if sum(up.size or 0 for up in files) > MAX_UPLOAD_BYTES:                 # a body that did not declare its length: the size the parser counted
        raise api_error(413, "E_UPLOAD_TOO_LARGE", f"This upload is larger than the {MAX_UPLOAD_BYTES >> 30} GB limit.",
                        effect="Nothing was uploaded.", fixes=[Fix(id="split", label="Upload the set in parts", kind="navigate", to="molecules")])
    return await run_in_threadpool(_upload_request, files, name, mapping)           # saving, reading and checking the molecules: not on the event loop


def _upload_request(files: List[UploadFile], name: Optional[str], mapping: Optional[str]) -> Dict[str, Any]:
    d = _new_dir()
    try:
        saved, renamed = _save_parts(d / "uploads", files)
        parsed = _mapping_for_renamed(_parse_mapping(mapping), renamed)
    except BaseException:
        _discard(d)
        raise
    return _ingest_into(d, saved, (name or ", ".join(p.name for p in saved))[:120], parsed,
                        source={"kind": "upload", "files": [p.name for p in saved], **({"renamed": renamed} if renamed else {})})


@router.post("/paths", status_code=201, response_model=LibrarySummary, deprecated=True,
             responses=answers.errors(403, 422, s403="Settings, Advanced: allow_server_paths is off (`E_SERVER_PATHS_OFF`); nothing was read."))
def library_from_paths(body: PathsIn) -> Dict[str, Any]:
    """Deprecated (SEC-8): ingest files that already exist on the machine running the API. Refused with 403
    `E_SERVER_PATHS_OFF` once Settings, Advanced turns `allow_server_paths` off (it is on by default until the folder
    chooser has shipped everywhere); the chooser (`POST /api/storage/pick`) and uploads are the doors that stay open."""
    serverpaths.require("the molecule set", to="molecules")
    missing = [p for p in body.paths if not Path(p).is_file()]
    if missing:
        raise api_error(422, "E_FILE_NOT_FOUND", f"File not found: {missing[0]}")
    return _ingest_into(_new_dir(), [Path(p) for p in body.paths], body.name or Path(body.paths[0]).name,
                        source={"kind": "paths", "files": [Path(p).name for p in body.paths]})


def library_from_files(files: List[Path], name: str, source: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """A new set from files the caller was allowed to read: the sandboxed chooser (`POST /api/storage/pick`, SEC-8) has
    already resolved them inside a listed folder. The summary is the one an upload answers with, and so is the size
    limit (413 `E_UPLOAD_TOO_LARGE`), checked before anything is read."""
    files = [Path(p) for p in files]
    if sum(p.stat().st_size for p in files) > MAX_UPLOAD_BYTES:
        raise api_error(413, "E_UPLOAD_TOO_LARGE", f"These files are larger than the {MAX_UPLOAD_BYTES >> 30} GB limit.",
                        effect="Nothing was imported.", fixes=[Fix(id="split", label="Choose the set in parts", kind="navigate", to="molecules")])
    return _ingest_into(_new_dir(), files, name[:120] or "Molecule set", source=source)


@router.post("/kmers", status_code=201, response_model=KmerSummary, responses={200: {"model": KmerPreview}})
def library_from_kmers(body: KmerIn) -> Any:
    """The thesis' sliding-window peptide pieces of the given proteins. `preview: true` answers the counts without
    creating a set; otherwise each piece carries its provenance (source, start, end) and the mass and charge estimates."""
    try:
        res = generate_kmers(body.fasta, body.min_len, body.max_len, body.step, body.remove_duplicates)
    except ValueError as exc:
        raise api_error(422, "E_VALIDATION", str(exc))
    if not res.fragments:
        raise api_error(422, "E_NO_MOLECULES", "No fragments: the sequences are shorter than min_len")
    if body.preview:
        per_source: Dict[str, int] = {}
        for f in res.fragments:
            per_source[f.source] = per_source.get(f.source, 0) + 1
        preview = KmerPreview(total_generated=res.total_generated, unique=res.unique_count, duplicates_removed=res.duplicates_removed,
                              length_distribution=res.length_distribution, per_source=[{"source": s, "windows": n} for s, n in per_source.items()])
        return JSONResponse(preview.model_dump(), status_code=200)
    lib = Library(ligands=res.ligands(), formats=["fasta"])
    lib.meta = {f.name: {"format": "fasta", "is_3d": None, "source_file": f.source if body.source_names else None, "line": None,
                         "record": f.start, "provenance": {"source": f.source, "start": f.start, "end": f.end, "length": f.length},
                         "mw": f.mw, "charge": f.charge_ph7} for f in res.fragments}
    d = _new_dir()
    save_library(lib, body.name or f"{res.num_source_proteins} protein(s), {body.min_len}-{body.max_len}-mers", d,
                 source={"kind": "kmers", "min_len": body.min_len, "max_len": body.max_len, "step": body.step,
                         "remove_duplicates": body.remove_duplicates, "proteins": res.num_source_proteins})
    return {**_summary(d, _store(d)), "total_generated": res.total_generated, "duplicates_removed": res.duplicates_removed,
            "length_distribution": res.length_distribution, "provenance_ready": True}


class LookupIn(BaseModel):
    query: str = Field(min_length=1, max_length=256)


class LookupOut(BaseModel):
    query: str
    cid: int
    name: str
    smiles: str
    inchikey: Optional[str] = None
    formula: Optional[str] = None
    mw: Optional[float] = None
    source: Literal["pubchem"] = "pubchem"


@router.post("/lookup", response_model=LookupOut, responses=answers.errors(404, 409, 422))
def lookup_compound(body: LookupIn) -> Dict[str, Any]:
    """Resolve a compound name, CAS number, or PubChem CID through PubChem PUG REST on the server."""
    q = body.query.strip()
    if not q:
        raise api_error(422, "E_VALIDATION", "Enter a compound name, CAS number, or PubChem CID.")
    outbound.require("compound_lookup")                    # Work offline or Settings, Privacy: the name leaves this computer only if both allow it
    url = (
        PUBCHEM_CID_URL.format(cid=q)
        if (q.isascii() and q.isdigit())
        else PUBCHEM_NAME_URL.format(query=urllib.parse.quote(q, safe=""))
    )
    try:
        with outbound.open_url(url, timeout=15) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise api_error(
                404,
                "E_NOT_FOUND",
                f"No compound matching '{q}' was found in PubChem.",
                cause=f"PubChem answered 404 for '{q}'.",
                effect="Nothing was added.",
            )
        raise api_error(
            409,
            "E_OFFLINE",
            "PubChem could not be reached right now.",
            cause=f"PubChem answered HTTP {exc.code}.",
            effect="Nothing was added.",
        )
    except (urllib.error.URLError, OSError, TimeoutError) as exc:
        raise api_error(
            409,
            "E_OFFLINE",
            "Needs the internet. PubChem could not be reached.",
            cause=str(getattr(exc, "reason", exc)),
            effect="Nothing was added.",
        )
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise api_error(409, "E_OFFLINE", "PubChem returned an unreadable response.", cause=str(exc), effect="Nothing was added.")
    if not isinstance(payload, dict):
        raise api_error(409, "E_OFFLINE", "PubChem returned an unreadable response.", cause="Unexpected JSON root type.", effect="Nothing was added.")
    table = payload.get("PropertyTable")
    if table is not None and not isinstance(table, dict):
        raise api_error(409, "E_OFFLINE", "PubChem returned an unreadable response.", cause="Unexpected PropertyTable type.", effect="Nothing was added.")
    props = (table or {}).get("Properties") or []
    if not props or not isinstance(props, list):
        raise api_error(404, "E_NOT_FOUND", f"No compound matching '{q}' was found in PubChem.", effect="Nothing was added.")
    prop = props[0]
    if not isinstance(prop, dict):
        raise api_error(404, "E_NOT_FOUND", f"No compound matching '{q}' was found in PubChem.", effect="Nothing was added.")
    cid = prop.get("CID")
    try:
        cid_int = int(cid) if cid is not None and not isinstance(cid, bool) else 0
    except (TypeError, ValueError):
        cid_int = 0
    smiles = (
        prop.get("IsomericSMILES")
        or prop.get("SMILES")
        or prop.get("CanonicalSMILES")
        or prop.get("ConnectivitySMILES")
    )
    if not cid_int or not smiles:
        raise api_error(404, "E_NOT_FOUND", f"No SMILES structure was returned for '{q}'.", effect="Nothing was added.")
    mw_raw = prop.get("MolecularWeight")
    try:
        mw = float(mw_raw) if mw_raw is not None else None
    except (TypeError, ValueError):
        mw = None
    name = str(prop.get("Title") or q).strip() or q
    return {
        "query": q,
        "cid": cid_int,
        "name": name,
        "smiles": str(smiles).strip(),
        "inchikey": str(prop["InChIKey"]).strip() if prop.get("InChIKey") else None,
        "formula": str(prop["MolecularFormula"]).strip() if prop.get("MolecularFormula") else None,
        "mw": mw,
        "source": "pubchem",
    }


# ---- listing and paging --------------------------------------------------------------------------------------
def _set_dirs() -> List[Path]:
    """The folders of the sets, the most recently changed first."""
    root = _root()
    if not root.is_dir():
        return []

    def changed(folder: Path) -> float:
        """When the export was last written (a set is exported when it is made and when an edit changes it). The database file is not
        a clock: closing a connection checkpoints its WAL into it, which would move a set to the top of the list."""
        for name in ("library.json", "set.sqlite"):
            try:
                return (folder / name).stat().st_mtime
            except OSError:                                               # absent, or gone between the listing and now
                continue
        return 0.0

    dirs = [p for p in root.iterdir() if p.is_dir() and ((p / "set.sqlite").is_file() or (p / "library.json").is_file())]
    return sorted(dirs, key=changed, reverse=True)


def _summaries(dirs: Sequence[Path]) -> List[Dict[str, Any]]:
    from ..targets import run_usage
    usage = run_usage()                                                   # the screens that use each set: one read of the run store for the list
    return [{k: v for k, v in _summary(d, _store(d), preview=0, usage=usage).items() if k != "preview"} for d in dirs]


@router.get("", response_model=Union[List[LibrarySummary], LibraryPage],
            responses=answers.errors(422, s422="`E_CURSOR`: the cursor belongs to another view; `E_VALIDATION` for a limit outside 1..1000"))
def list_libraries(cursor: Optional[str] = None, limit: Optional[int] = Query(None, ge=1, le=PAGE_LIMIT), q: Optional[str] = None) -> Any:
    """The sets, newest first, without previews. With `cursor` or `limit`: a `Page`, and only the sets on that page are summarised."""
    dirs = _set_dirs()
    if q:
        needle = q.lower()
        dirs = [d for d in dirs if needle in d.name or needle in str(_store(d).get_meta("name") or d.name).lower()]
    if cursor is None and limit is None:
        return _summaries(dirs)
    size = limit or PAGE_DEFAULT
    offset = jobs.decode_cursor(cursor, "libraries") if cursor else 0
    return {"rows": _summaries(dirs[offset:offset + size]),
            "next_cursor": jobs.encode_cursor(offset + size, "libraries") if offset + size < len(dirs) else None,
            "total": len(dirs), "total_is_estimate": False, "applied": {"sort": "-created_at", "filter": "", "q": q or ""}}


def _project(row: Dict[str, Any], fields: Optional[str]) -> Dict[str, Any]:
    if not fields:
        return row
    wanted = {f.strip() for f in fields.split(",") if f.strip()} | {"name"}
    return {k: v for k, v in row.items() if k in wanted}


@router.get("/{library_id}", response_model=Union[LigandPage, LegacyLibraryPage],
            responses=answers.errors(404, 422, s422="`E_CURSOR` (the cursor belongs to another view) or `E_VALIDATION` (the filter, sort or selection is not understood)"))
def get_library(library_id: str, offset: int = 0, limit: Optional[int] = None, cursor: Optional[str] = None,
                sort: Optional[str] = None, filter: Optional[str] = None, q: Optional[str] = None, fields: Optional[str] = None,
                selection: Optional[str] = None) -> Any:
    """The set with a page of its molecules. `offset`/`limit` keep the first API's envelope; `cursor`, `sort`, `filter`
    (UX_SPEC 2.4 DSL), `q`, `fields` or `selection` answer a `Page<LigandRow>` (cursor paging, contract 1.4). The envelope also
    says where to continue (`next_cursor`, with the `applied` view it belongs to), so `limit` alone pages a set of any size."""
    d = _dir(library_id)
    store = _store(d)
    paged = any(v is not None for v in (cursor, sort, filter, q, fields, selection))
    size = max(1, min(limit or (PAGE_DEFAULT if paged else 100), PAGE_LIMIT))
    if paged:
        try:
            page = store.page(cursor=cursor or None, limit=size, sort=sort or "seq", filter_text=filter, q=q, selection=selection)
        except StoreError as exc:
            raise api_error(422, exc.code, str(exc))
        thumbs = set(store.depictions([r["name"] for r in page["rows"]]))
        return {"rows": [_project(_row_out(r, thumbs), fields) for r in page["rows"]], "next_cursor": page["next_cursor"],
                "total": page["total"], "total_is_estimate": False, "applied": page["applied"]}
    rows = store.rows(limit=size, offset=max(0, offset))
    thumbs = set(store.depictions([r["name"] for r in rows]))
    summary = {k: v for k, v in _summary(d, store, preview=0).items() if k != "preview"}
    more = bool(rows) and max(0, offset) + len(rows) < summary["total"]          # `total` counts every row of the set
    return {**summary, "offset": offset, "limit": size, "ligands": [_row_out(r, thumbs) for r in rows],
            "next_cursor": store.cursor_after(rows[-1]["seq"]) if more else None, "applied": {"sort": "seq", "filter": "", "q": ""}}


@router.get("/{library_id}/funnel", response_model=FunnelDoc)
def funnel(library_id: str) -> Dict[str, Any]:
    """Read, valid, unique, selected, with the problems by reason and the recorded selection."""
    d = _dir(library_id)
    store = _store(d)
    s = _summary(d, store, preview=0)
    codes = store.problem_codes()
    return {"funnel": s["funnel"], "by_reason": [{"code": code or "PROBLEM", "count": n, "text": PROBLEM_TEXT.get(code, code or "problem")}
                                                  for code, n in sorted(codes.items(), key=lambda kv: -kv[1])],
            "selection": s["selection"], "validator": s["validator"]}


@router.get("/{library_id}/problems", response_model=ProblemPage)
def problems(library_id: str, cursor: Optional[str] = None, limit: int = Query(PAGE_DEFAULT, ge=1, le=PAGE_LIMIT),
             q: Optional[str] = None, format: Literal["json", "csv"] = "json") -> Any:
    """Every skipped entry with its file, line, text and reason; `format=csv` downloads the whole list."""
    d = _dir(library_id)
    store = _store(d)
    if format == "csv":
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["file", "line", "text", "code", "reason"])
        for p in store.problems():                                   # a file name, a line of the file and a reason are the person's text: a spreadsheet must not run them
            w.writerow([csv_text_cell(p.get("source_file") or ""), p.get("line") if p.get("line") is not None else "", csv_text_cell(p.get("text") or ""),
                        csv_text_cell(p.get("code") or ""), csv_text_cell(p.get("reason") or "")])
        return Response(buf.getvalue(), media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{library_id}-problems.csv"'})
    try:
        page = store.problems_page(cursor=cursor, limit=limit, q=q)
    except StoreError as exc:
        raise api_error(422, exc.code, str(exc))
    return {**page, "rows": [_problem_out(p, library_id) for p in page["rows"]]}


@router.post("/{library_id}/mapping", response_model=LibrarySummary)
def set_mapping(library_id: str, body: List[MappingIn]) -> Dict[str, Any]:
    """Name the structure (and name) column of a CSV that intake could not read on its own; its rows are ingested now."""
    with _set_lock(library_id):
        d = _dir(library_id)
        store = _store(d)
        needs = {m["file"]: m for m in (store.get_meta("needs_mapping") or [])}
        for item in body:
            if item.file not in needs:
                raise api_error(422, "E_VALIDATION", f"'{item.file}' is not waiting for a column mapping.",
                                fields=[{"type": "value_error", "loc": ["body", "file"], "msg": "unknown file", "input": item.file}])
            path = d / "uploads" / item.file
            if not path.is_file():
                path = next((p for p in (d / "uploads").rglob("*") if p.name == item.file), None) if (d / "uploads").is_dir() else None
            if path is None:
                raise api_error(422, "E_VALIDATION", f"The uploaded file '{item.file}' is no longer on disk.")
            columns, _ = csv_columns(path)
            for col in (item.smiles_column, item.name_column):
                if col and col not in columns:
                    raise api_error(422, "E_VALIDATION", f"'{item.file}' has no column '{col}'.", cause=f"Its columns are {', '.join(columns)}.",
                                    fields=[{"type": "value_error", "loc": ["body", "smiles_column" if col == item.smiles_column else "name_column"],
                                             "msg": "unknown column", "input": col}])
            _append_files(d, store, [path], mapping={item.file: {"smiles_column": item.smiles_column, "name_column": item.name_column}},
                          source_names={path: item.file})
            needs.pop(item.file, None)
            store.set_file(item.file, needs_mapping=None)
        store.set_meta("needs_mapping", list(needs.values()))
        _seal(d, store)
        return _summary(d, store)


@router.post("/{library_id}/validate", response_model=LibrarySummary,
             responses=answers.errors(404, 503, s503="`E_WORKER_UNAVAILABLE`: the chemistry worker stopped answering; the rows it reached keep their results."))
def revalidate(library_id: str) -> Dict[str, Any]:
    """Check again the rows that were never checked: after a check that was cancelled, failed or stopped with the server (the summary
    says `validator: "pending"`). It runs the way the first check does, before the answer for a small set and as a job (`validation`)
    for a large one. While a check runs, and when every row has been checked, nothing is started and the summary comes back."""
    d = _dir(library_id)
    store = _store(d)
    with _set_lock(library_id):
        _, state, _ = _validation_state(store)
        if state == "running" or (state == "done" and not store.count("descriptors_state IN ('pending', 'estimated')")):
            return _summary(d, store)
        _start_validation(d, store, get_home(), wait=False)
    return _summary(d, store)


def _append_files(d: Path, store: LibStore, files: List[Path], mapping=None, source_names=None, forget: Sequence[Path] = ()) -> None:
    """Read `files` into the set. The rows, their problems and the file results go in together or not at all; when they do not,
    the structure files this call staged and the `forget` files (the uploads it was handed) are removed, so a retry starts clean."""
    from ..library import _Names
    names = _Names()
    for n in store.names():
        names.unique(n)
    staged: List[Path] = []
    try:
        try:
            lib = ingest(files, d / "staged", _names=names, mapping=mapping, source_names=source_names)
        except UnsafeArchive as exc:
            raise api_error(400, "E_UNSAFE_ARCHIVE", str(exc), effect="Nothing was imported from it.")
        except LibraryError as exc:
            raise api_error(422, "E_NO_MOLECULES", str(exc))
        staged = [Path(p) for lig in lib.ligands for p in lig.files.values()]
        with store.transaction():
            store.insert(_rows_from_library(lib, d))
            store.add_problems(lib.problems)
            for f in lib.files:
                store.set_file(f["name"], format=f.get("format"), bytes=f.get("bytes", 0), read=f.get("read", 0), problems=f.get("problems", 0),
                               needs_mapping=json.dumps(True) if f.get("needs_mapping") else None)
            if lib.needs_mapping:
                store.set_meta("needs_mapping", (store.get_meta("needs_mapping") or []) + list(lib.needs_mapping))
            formats = store.get_meta("formats") or []
            store.set_meta("formats", formats + [f for f in lib.formats if f not in formats])
            kinds = set(store.distinct("format"))
            store.set_meta("molecule_class", "peptide" if kinds == {"fasta"} else "pre_prepared" if kinds == {"pdbqt"} else "small_molecule")
    except BaseException:
        for path in [*staged, *map(Path, forget)]:
            path.unlink(missing_ok=True)
        raise
    with _validation_attempt(d, store):                                   # the rows are in: a failure from here keeps them (and their files)
        validator = _validate(d, store, get_home())
    _finish(d, store, validator)


def _refuse_if_referenced(library_id: str, what: str) -> None:
    users = referenced_by(library_id)
    if users:
        names = ", ".join(u["name"] for u in users)
        raise LigandryError(409, "REFERENCED", f"This molecule set is used by {len(users)} screen{'s' if len(users) != 1 else ''}: {names}.",
                            effect=f"{what} would change what those screens recorded.", subject=Subject(kind="library", id=library_id),
                            fixes=[Fix(id="subset", label="Make a copy as a new set", kind="navigate", to="molecules")],
                            current={"used_by": users})


@router.post("/{library_id}/files", response_model=LibrarySummary,
             responses=answers.errors(400, 404, 409, 413, 422, s400="`E_UNSAFE_ARCHIVE`: an archive holds an absolute path, a `..` or a link; nothing was added.",
                                      s409="`REFERENCED`: a screen used this set, so adding molecules would change what it recorded (`fixes`: make a copy).",
                                      s413="`E_UPLOAD_TOO_LARGE`: more than the 2 GB limit in one request; refused before it is parsed when the body is "
                                           "over the limit, declared or not.",
                                      s422="Validation, or `E_NO_MOLECULES`: nothing in the files is a molecule."))
async def append_files(library_id: str, files: List[UploadFile] = File(...), mapping: Optional[str] = Form(None)) -> Dict[str, Any]:
    """Add more files to an existing set (the second part of a large upload)."""
    return await run_in_threadpool(_append_request, library_id, files, mapping)        # it waits for the set's lock: not on the event loop


def _append_request(library_id: str, files: List[UploadFile], mapping: Optional[str]) -> Dict[str, Any]:
    with _set_lock(library_id):
        d = _dir(library_id)
        _refuse_if_referenced(library_id, "Adding molecules")
        store = _store(d)
        saved, renamed = _save_parts(d / "uploads", files)
        try:
            parsed = _mapping_for_renamed(_parse_mapping(mapping), renamed)
        except BaseException:
            for path in saved:
                path.unlink(missing_ok=True)
            raise
        _append_files(d, store, saved, mapping=parsed, forget=saved)
        return _summary(d, store)


@router.post("/{library_id}/depictions", response_model=DepictionsOut)
def depictions(library_id: str, body: DepictionsIn) -> Dict[str, Any]:
    """2D coordinates and bond lists for up to 50 molecules, drawn by the long-lived RDKit worker and cached."""
    d = _dir(library_id)
    if len(body.names) > DEPICT_MAX:
        raise api_error(422, "E_VALIDATION", f"Ask for at most {DEPICT_MAX} drawings at a time ({len(body.names)} requested).",
                        fields=[{"type": "too_long", "loc": ["body", "names"], "msg": f"at most {DEPICT_MAX}", "input": len(body.names)}])
    store = _store(d)
    cached = {n: drawing for n, drawing in store.depictions(body.names).items()
              if drawing is None or drawing.get("v") == DRAWING_VERSION}          # a drawing of an earlier version (no wedges) is drawn again
    missing = [n for n in body.names if n not in cached]
    out: Dict[str, Any] = {n: cached.get(n) for n in body.names if n in cached}
    info: Dict[str, Any] = {}
    if missing:
        worker = depict.get_worker(get_home())
        if worker is None:
            raise api_error(503, "E_WORKER_UNAVAILABLE", "Drawings need the RDKit environment, which is not installed.",
                            effect="The table shows names without thumbnails.",
                            fixes=[Fix(id="install_rdkit", label="Install the RDKit environment", kind="install", component="rdkit-meeko")])
        items = []
        for n in missing:
            r = store.get(n)
            if r is None:
                out[n] = None
                continue
            smiles = r.get("canonical") or r.get("smiles")
            if not smiles and r.get("pdbqt_audit"):
                smiles = r["pdbqt_audit"].get("smiles")
            if not smiles and r.get("sequence"):
                items.append({"key": n, "sequence": r["sequence"]})
                continue
            if not smiles:
                out[n] = None
                continue
            items.append({"key": n, "smiles": smiles})
        drawn: Dict[str, Any] = {}
        try:
            seq_items = [i for i in items if "sequence" in i]
            if seq_items:
                for res in worker.call("peptide", seq_items):
                    if res.get("ok"):
                        items.append({"key": res["key"], "smiles": res["canonical"]})
            results = worker.call("depict", [i for i in items if "smiles" in i])
            info = worker.call("ping")
        except depict.WorkerError as exc:
            raise api_error(503, "E_WORKER_UNAVAILABLE", "The chemistry worker stopped answering.", cause=str(exc))
        for res in results:
            if not res.get("ok"):
                drawn[res["key"]] = None
                continue
            drawn[res["key"]] = {"v": DRAWING_VERSION,
                                 "atoms": [{"i": a["i"], "el": a["el"], "x": a["x"], "y": a["y"], "charge": a.get("charge", 0), "h": a.get("h", 0)}
                                           for a in res["atoms"]],
                                 "bonds": [{"a": b["a"], "b": b["b"], "order": "aromatic" if b.get("aromatic") else b["order"], "state": "plain",
                                            "reason": None, "ring": bool(b.get("ring")), "wedge": b.get("wedge")} for b in res["bonds"]],
                                 "viewBox": res["viewBox"]}
        store.set_depictions({k: v for k, v in drawn.items() if v is not None})
        out.update(drawn)
    return {"depictions": {n: out.get(n) for n in body.names}, "worker": info}


def _inherit_protonation_receipt(parent: Path, child: Path, parent_id: str, names: set) -> None:
    """A set the protonation page saved keeps the record of how its states were chosen (`protonation.json`: the analysis, the pH, the
    model, the populations). A subset holds some of those states, so it keeps the record, restricted to them, and says whose subset it
    is; the Methods text and the sealed record of a screen on it then say how its states were chosen, as for the set it came from."""
    path = parent / "protonation.json"
    if not path.is_file():
        return
    try:
        receipt = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    kept = [s for s in (receipt.get("selected") or []) if s.get("name") in names]
    if receipt.get("kind") == "protonation" and kept:
        (child / "protonation.json").write_text(
            json.dumps(with_selection_coverage({**receipt, "selected": kept, "subset_of": parent_id}), indent=2), encoding="utf-8")


@router.post("/{library_id}/subset", status_code=201, response_model=LibrarySummary)
def subset(library_id: str, body: SubsetIn) -> Dict[str, Any]:
    """A new set from a random sample (seed shown and recorded), a list of names or a query; never 'the first N'.
    A rejected salt is never drawn at random; one that a name or a query asks for is copied, unselected."""
    with _set_lock(library_id):                                           # the parent does not change while it is copied
        return _make_subset(library_id, body)


def _make_subset(library_id: str, body: SubsetIn) -> Dict[str, Any]:
    d = _dir(library_id)
    store = _store(d)
    pool = store.names("duplicate_of IS NULL")
    seed = body.seed
    if body.kind == "random":
        if not body.n:
            raise api_error(422, "E_VALIDATION", "A random subset needs `n`.", fields=[{"type": "missing", "loc": ["body", "n"], "msg": "required"}])
        seed = random.SystemRandom().randrange(1, 1_000_000) if seed is None else seed
        drawable = store.names(SELECTABLE)
        n = min(body.n, len(drawable))
        chosen = sorted(random.Random(seed).sample(drawable, n))
    elif body.kind == "selection":
        wanted = set(body.names or [])
        chosen = [n for n in pool if n in wanted]
        unknown = sorted(wanted - set(pool))
        if unknown:
            raise api_error(422, "E_VALIDATION", f"{len(unknown)} name{'s are' if len(unknown) != 1 else ' is'} not in this set: {', '.join(unknown[:5])}.")
    else:
        if not body.filter and not body.q:
            raise api_error(422, "E_VALIDATION", "A query subset needs `filter` or `q`.")
        try:
            chosen = [n for n in store.names_filtered(body.filter, body.q) if n in set(pool)]
        except StoreError as exc:
            raise api_error(422, exc.code, str(exc))
    if not chosen:
        raise api_error(422, "E_NO_MOLECULES", "The subset would be empty.")
    new = _new_dir()
    try:
        new_store = _store(new)
        now = time.time()
        parent_name = store.get_meta("name") or library_id
        label = body.name or (f"{parent_name}: random {len(chosen)}, seed {seed}" if body.kind == "random" else f"{parent_name}: {len(chosen)} selected")
        parent_note, parent_state, _ = _validation_state(store)
        for key, value in (("name", label), ("created", now), ("created_at", _iso(now)), ("molecule_class", store.get_meta("molecule_class")),
                           ("formats", store.get_meta("formats")),
                           ("is_example", store.get_meta("is_example")), ("source", {"kind": "subset", "library_id": library_id}),
                           ("derived_from", {"library_id": library_id, "kind": body.kind, "seed": seed, "n": body.n, "filter": body.filter, "q": body.q})):
            new_store.set_meta(key, value)
        rows = []
        chosen_set = set(chosen)
        for r in store.rows():
            if r["name"] not in chosen_set:
                continue
            files = {}
            for fmt, rel in (r.get("files") or {}).items():
                src = d / rel
                if src.is_file():
                    dest = new / "staged" / Path(rel).name
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, dest)
                    files[fmt] = _relative(dest, new)
            row = {k: v for k, v in r.items() if k != "seq"}
            row["files"], row["duplicate_of"] = files, None
            row["selected"] = 0 if r.get("salt_choice") == "reject" else 1        # a rejected salt travels with its choice and stays unselected
            rows.append(row)
        new_store.insert(rows)
        new_store.set_file(f"subset of {library_id}", format="subset", bytes=0, read=len(rows), problems=0)
        _inherit_protonation_receipt(d, new, library_id, chosen_set)
        if parent_state == "done":
            _finish(new, new_store, parent_note.get("validator", "syntax"))
        else:                                                                 # its rows were not all checked in the parent: they are not here either
            new_store.set_meta("validation", {"state": "pending", "validator": "pending", "job_id": None})
            _seal(new, new_store)
        return _summary(new, new_store)
    except BaseException:
        _discard(new)
        raise


NEEDS_THE_CHECK = {"mw", "heavy_atoms", "atoms", "rotatable_bonds", "hbd", "hba", "logp", "charge", "longest_a", "formula", "fragments", "described",
                   "flag", "flags", "precheck", "prechecks"}       # the fields a filter reads that the check of the set fills (the others are known from the intake)


def _require_the_check(store: LibStore, filter_text: Optional[str]) -> None:
    """Refuse a filter on properties the set does not have yet (N066). While its check runs, or did not finish, a row has no molecular weight, no atom count
    and no flag, and a missing value fails every clause: "would remove all of them" and a selection of none were computed from nothing. A filter on what the
    intake knows (name, role, tags, format, file) is as good as ever."""
    needs = sorted({field for field, _, _ in parse_filter(filter_text) if field.lower() in NEEDS_THE_CHECK})
    if not needs:
        return
    _, state, _ = _validation_state(store)
    waiting = store.count("descriptors_state = 'pending'")
    if state == "done" and not waiting:
        return
    raise api_error(409, "E_DESCRIPTORS_PENDING", "The properties of this molecule set are not ready",
                    cause=f"The check of the set is {state} and {waiting:,} of its molecules have no properties yet (pending), so a filter on {', '.join(needs)} "
                          "would count them as failing it.",
                    effect="Nothing was counted or selected.", current={"state": state, "pending": waiting, "fields": needs})


@router.post("/{library_id}/selection", response_model=SelectionDoc)
def set_selection(library_id: str, body: SelectionIn) -> Dict[str, Any]:
    """What a Plan will use: everything, named molecules, a query, or a random sample with a recorded seed."""
    with _set_lock(library_id):
        d = _dir(library_id)
        store = _store(d)
        if body.kind == "query":
            try:
                _require_the_check(store, body.filter)
            except StoreError as exc:
                raise api_error(422, exc.code, str(exc))
        sel = body.model_dump()
        if body.kind == "random":
            if not body.n:
                raise api_error(422, "E_VALIDATION", "A random selection needs `n`.")
            sel["seed"] = random.SystemRandom().randrange(1, 1_000_000) if body.seed is None else body.seed
        if body.kind == "names":
            unknown = [n for n in (body.names or []) if not store.exists(n)]
            if unknown:
                raise api_error(422, "E_VALIDATION", f"Not in this set: {', '.join(unknown[:5])}.")
        if body.kind == "query":
            try:
                store.count_filtered(body.filter, body.q)
            except StoreError as exc:
                raise api_error(422, exc.code, str(exc))
        doc = _apply_selection(store, sel)
        _export(d, store)
        return doc


def _rename_in_selection(store: LibStore, old: str, new: str) -> None:
    """A recorded selection names its molecules (`names`, and the sample a random selection drew): follow a rename, or the next check,
    which applies the record again, would leave the renamed molecule out."""
    selection = store.get_meta("selection")
    if selection and old in (selection.get("names") or []):
        store.set_meta("selection", {**selection, "names": [new if n == old else n for n in selection["names"]]})


def _renamed_in_draft(doc: Dict[str, Any], old: str, new: str) -> Optional[Dict[str, Any]]:
    """`doc` (a stored draft) with the molecule `old` called `new` wherever the draft names it, or None when it does not name it: the molecules it selects
    (`molecules.selection.names`) or leaves out (`exclude`, `selection.exclude`), its controls and its retype answers, the answer about the molecule's own
    rigid-body Decision and its flexibility overrides."""
    out = json.loads(json.dumps(doc))
    touched = False

    def swap(names: Any) -> Any:
        nonlocal touched
        if isinstance(names, list) and old in names:
            touched = True
            return [new if n == old else n for n in names]
        return names

    def rekey(mapping: Any) -> Any:
        nonlocal touched
        if isinstance(mapping, dict) and old in mapping:
            touched = True
            return {(new if k == old else k): v for k, v in mapping.items()}
        return mapping

    molecules = out.get("molecules") or {}
    for key in ("exclude", "controls"):
        if key in molecules:
            molecules[key] = swap(molecules[key])
    if isinstance(molecules.get("selection"), dict):
        for key in ("names", "exclude"):
            if key in molecules["selection"]:
                molecules["selection"][key] = swap(molecules["selection"][key])
    if "retype" in molecules:
        molecules["retype"] = rekey(molecules["retype"])
    flexibility = out.get("flexibility") or {}
    for key in ("ligands", "per_ligand"):
        if key in flexibility:
            flexibility[key] = rekey(flexibility[key])
    decisions, own = out.get("decisions"), f"rigid_body_found:{old}"
    if isinstance(decisions, dict) and own in decisions:
        out["decisions"] = {(f"rigid_body_found:{new}" if key == own else key): value for key, value in decisions.items()}
        touched = True
    return out if touched else None


def _rename_in_drafts(library_id: str, old: str, new: str) -> None:
    """The drafts that use this set name its molecules too: follow a rename, or the plan of such a draft no longer finds the molecule and leaves it out
    without a word (N074). A draft that started a screen keeps what that screen was sealed with. A draft that is open in a tab meets the change as any other
    edit made elsewhere: its ETag moved."""
    from ..plan.store import DraftStore, NotFound, data_dir as drafts_dir
    store = DraftStore(drafts_dir())
    for summary in store.list():
        try:
            doc, _ = store.get(summary["id"])
        except NotFound:
            continue
        if doc.get("status") == "started" or (doc.get("molecules") or {}).get("library_id") != library_id:
            continue
        renamed = _renamed_in_draft(doc, old, new)
        if renamed is not None:
            store.replace(summary["id"], renamed, None)


STRUCTURE_FORMATS = ("sdf", "mol2", "pdb")             # the structure files the preparation builds from (`prep.ligands.BUILDABLE`)
DESCRIBED_FLAGS = ("SALT", "ELEMENT", "ATOMTYPE_NO_MAP", "IONISABLE_DRAWN_NEUTRAL")      # the flags the worker derives from the structure


def _largest_fields(d: Path, row: Dict[str, Any]) -> Dict[str, Any]:
    """What changes in a row when its largest piece becomes the molecule (UX_SPEC 4.3, 'keep the largest').

    The descriptors, the pre-check flags and the atom-ceiling flags are those of that piece, not of the whole mixture (LE, LLE, the
    charge and the filters read them). A molecule that comes from a structure file gets a file that holds only that piece, with
    its coordinates: the preparation builds from the file when there is one, and Meeko refuses a file with several pieces.
    Needs the RDKit worker; nothing is changed when it cannot answer."""
    name, largest = row["name"], row.get("largest")
    if not largest:
        raise api_error(422, "E_VALIDATION", f"'{name}' has no largest piece on record: check the set again first.")
    worker = depict.get_worker(get_home())
    if worker is None:
        raise api_error(503, "E_WORKER_UNAVAILABLE", "Keeping the largest piece needs the RDKit environment, which is not installed.",
                        effect="The molecule was not changed.",
                        fixes=[Fix(id="install_rdkit", label="Install the RDKit environment", kind="install", component="rdkit-meeko")])
    files = dict(row.get("files") or {})
    rel = next((files[f] for f in STRUCTURE_FORMATS if f in files), None)
    try:
        (res,) = worker.call("describe", [{"key": name, "smiles": largest}])
        if not res.get("ok"):
            raise api_error(422, "E_VALIDATION", f"RDKit cannot read the largest piece of '{name}': {res.get('reason')}")
        fields: Dict[str, Any] = {"mw": res.get("mw"), "heavy_atoms": res.get("heavy_atoms"), "atoms": res.get("atoms_with_h"),
                                  "rotatable_bonds": res.get("rotatable_bonds"), "hbd": res.get("hbd"), "hba": res.get("hba"),
                                  "logp": res.get("logp"), "charge": res.get("charge"), "formula": res.get("formula"),
                                  "elements": res.get("elements"), "descriptors_state": "done", "descriptors_note": None}
        flags = [f for f in (row.get("flags") or []) if not (isinstance(f, str) and f in DESCRIBED_FLAGS)]
        flags = ["SALT"] + [f for f in res.get("flags") or [] if f != "SALT"] + flags        # it was a salt: the pre-check keeps saying so
        limits = _engine_atom_limits(get_home())
        fields["flags"] = _with_atom_limits(flags, res["atoms_with_h"], limits) if limits else flags
        if rel:
            src = d / rel
            dest = src.with_suffix(".sdf")
            part = dest.with_name(dest.name + ".part")
            (done,) = worker.call("desalt", [{"key": name, "name": name, "path": str(src), "out": str(part)}])
            if not done.get("ok"):
                part.unlink(missing_ok=True)
                raise api_error(422, "E_VALIDATION", f"The structure file of '{name}' could not be reduced to its largest piece: {done.get('reason')}")
            os.replace(part, dest)
            files = {k: v for k, v in files.items() if k not in STRUCTURE_FORMATS}
            files["sdf"] = _relative(dest, d)
            fields["files"] = files
    except depict.WorkerError as exc:
        raise api_error(503, "E_WORKER_UNAVAILABLE", "The chemistry worker stopped answering.", cause=str(exc), effect="The molecule was not changed.")
    return fields


@router.patch("/{library_id}/ligands/{name}", response_model=LigandRow)
def patch_ligand(library_id: str, name: str, body: LigandPatch) -> Dict[str, Any]:
    """Mark a control (known binder or non-binder), tag, rename, or choose what to do with a salt."""
    with _set_lock(library_id):                                           # two edits of one set take turns
        d = _dir(library_id)
        store = _store(d)
        row = store.get(name)
        if row is None:
            raise api_error(404, "E_NOT_FOUND", f"No molecule named '{name}' in this set.", subject=Subject(kind="ligand", id=name))
        if body.rename or body.salt_choice:
            _refuse_if_referenced(library_id, "Renaming or changing a molecule")
        new_name = body.rename if body.rename and body.rename != name else None
        if new_name and store.exists(new_name):                           # refused before anything is written
            raise api_error(422, "E_VALIDATION", f"A molecule named '{new_name}' already exists in this set.",
                            fields=[{"type": "value_error", "loc": ["body", "rename"], "msg": "duplicate name", "input": new_name}])
        fields: Dict[str, Any] = {}
        if body.clear_role:
            fields["role"] = None
        elif body.role is not None:
            fields["role"] = body.role
        if body.tags is not None:
            fields["tags"] = sorted({t.strip() for t in body.tags if t.strip()})
        if body.salt_choice is not None:
            if (row.get("fragments") or 1) <= 1:
                raise api_error(422, "E_VALIDATION", f"'{name}' is one piece: there is no salt choice to make.")
            if body.salt_choice == "largest":
                fields.update(_largest_fields(d, row))
            fields["salt_choice"] = body.salt_choice
            fields["selected"] = 0 if body.salt_choice == "reject" else (0 if row.get("duplicate_of") else 1)
        renamed_from = name
        with store.transaction():                                         # the fields, the new name and the records that name it: all or none
            if fields:
                store.update(name, **fields)
            if new_name:
                store.rename(name, new_name)
                _rename_in_selection(store, name, new_name)
                name = new_name
                store.set_meta("name_collisions", _name_collisions(store))
        if new_name:
            _rename_in_drafts(library_id, renamed_from, new_name)         # the drafts that name the molecule follow it (N074)
        if new_name or body.salt_choice is not None:                      # a role or a tag is in neither the set's identity nor its export
            _seal(d, store)
        return _row_out(store.get(name), set(store.depictions([name])))


@router.post("/{library_id}/filters/preview", response_model=FilterPreviewOut)
def filter_preview(library_id: str, body: FilterPreviewIn) -> Dict[str, Any]:
    """'Would remove N' before a filter is turned on: how many selected molecules fail it, with a sample of names."""
    d = _dir(library_id)
    store = _store(d)
    try:
        _require_the_check(store, body.filter)
        keep = set(store.names_filtered(body.filter, body.q, selection="selected"))
    except StoreError as exc:
        raise api_error(422, exc.code, str(exc))
    selected = store.names("selected=1")
    removed = [n for n in selected if n not in keep]
    return {"would_remove": len(removed), "would_keep": len(selected) - len(removed), "sample": removed[:20]}


class FlexSampleIn(BaseModel):
    n: Optional[int] = Field(None, ge=1, description="how many molecules to check")
    seed: Optional[int] = Field(None, description="the sample is stratified and reproducible from this seed")
    engines: Optional[List[str]] = Field(None, description="engines whose limits the sample is compared with")


@router.post("/{library_id}/flex-sample", status_code=202, response_model=jobs.JobRef,
             responses=answers.errors(404, 501, s501="Reserved: while it answers 501 `E_NOT_AVAILABLE` nothing is checked and no job exists."))
def flex_sample(library_id: str, body: Optional[FlexSampleIn] = None) -> Any:
    """Check free bonds on a sample of the set (contract 6.3): 202 with a `JobRef` once built. Reserved today: it
    answers 501 `E_NOT_AVAILABLE` after checking that the set exists, and the Plan's own audit (`POST /api/plan`)
    is where every selected molecule is checked."""
    _dir(library_id)
    raise api_error(501, "E_NOT_AVAILABLE", "Not available yet in this version.",
                    cause="Checking free bonds on a sample of a molecule set is not built yet.",
                    effect="Nothing was checked. The Flexibility step checks every selected molecule of the Plan instead.")


@router.delete("/{library_id}", response_model=Deleted)
def delete_library(library_id: str) -> Dict[str, Any]:
    """Delete a set; refused (409 `REFERENCED`, naming the screens) while a stored screen uses it."""
    with _set_lock(library_id):
        d = _dir(library_id)
        _refuse_if_referenced(library_id, "Deleting the set")
        _close(d)
        shutil.rmtree(d)
    with _LOCK:
        _SET_LOCKS.pop(library_id, None)
    return {"ok": True}


capabilities.enable("csv_gz_intake")
try:
    depict.find_tool(get_home(), "meeko-python")
    capabilities.enable("depictions")
except depict.PrepError:
    pass
