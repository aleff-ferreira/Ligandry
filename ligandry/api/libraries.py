"""Ligand libraries: upload files or point at server-side paths, ingest them, list and page through the ligands."""

from __future__ import annotations

import json
import re
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel, Field

from ..engines.base import Ligand
from ..installer import get_home
from ..library import Library, LibraryError, UnsafeArchive, ingest
from ..peptides import generate_kmers

router = APIRouter(prefix="/api/libraries", tags=["libraries"])
_LOCK = threading.Lock()


def _root() -> Path:
    return get_home() / "libraries"


def _dir(library_id: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{12}", library_id):
        raise HTTPException(404, f"Unknown library '{library_id}'")
    d = _root() / library_id
    if not (d / "library.json").is_file():
        raise HTTPException(404, f"Unknown library '{library_id}'")
    return d


def save_library(lib: Library, name: str, directory: Path) -> str:
    """Persist an ingested library (paths relative to its directory so the folder can be moved or synced)."""
    rows = []
    for l in lib.ligands:
        rows.append({"name": l.name, "smiles": l.smiles, "sequence": l.sequence,
                     "files": {fmt: str(Path(p).resolve().relative_to(directory.resolve())) for fmt, p in l.files.items()},
                     "is_3d": lib.meta.get(l.name, {}).get("is_3d")})
    (directory / "library.json").write_text(json.dumps({
        "id": directory.name, "name": name, "created": time.time(), "molecule_class": lib.molecule_class,
        "formats": lib.formats, "errors": lib.errors, "ligands": rows}))
    return directory.name


def load_ligands(library_id: str) -> List[Ligand]:
    d = _dir(library_id)
    doc = json.loads((d / "library.json").read_text())
    return [Ligand(r["name"], smiles=r["smiles"], sequence=r["sequence"], files={f: d / p for f, p in r["files"].items()})
            for r in doc["ligands"]]


def _summary(doc: Dict[str, Any], preview: int = 20) -> Dict[str, Any]:
    return {"id": doc["id"], "name": doc["name"], "created": doc["created"], "total": len(doc["ligands"]),
            "molecule_class": doc["molecule_class"], "formats": doc["formats"], "errors": doc["errors"][:50],
            "n_errors": len(doc["errors"]), "preview": doc["ligands"][:preview]}


def _new_dir() -> Path:
    d = _root() / uuid.uuid4().hex[:12]
    d.mkdir(parents=True)
    return d


def _ingest_into(d: Path, files: List[Path], name: str) -> Dict[str, Any]:
    try:
        lib = ingest(files, d / "staged")
    except UnsafeArchive as exc:
        shutil.rmtree(d, ignore_errors=True)
        raise HTTPException(400, str(exc))
    except LibraryError as exc:
        shutil.rmtree(d, ignore_errors=True)
        raise HTTPException(422, str(exc))
    if not lib.ligands:
        shutil.rmtree(d, ignore_errors=True)
        raise HTTPException(422, "No ligands found: " + ("; ".join(lib.errors[:3]) or "empty input"))
    save_library(lib, name, d)
    return _summary(json.loads((d / "library.json").read_text()))


@router.post("", status_code=201)
def upload_library(files: List[UploadFile] = File(...)) -> dict:
    """Upload one or more library files (SMILES, SDF, MOL2, FASTA, PDB/PDBQT, zip/tar)."""
    d = _new_dir()
    saved: List[Path] = []
    for up in files:
        target = d / "uploads" / (Path(up.filename or "upload").name or "upload")
        target.parent.mkdir(exist_ok=True)
        with target.open("wb") as out:
            shutil.copyfileobj(up.file, out)
        saved.append(target)
    return _ingest_into(d, saved, ", ".join(p.name for p in saved)[:120])


class PathsIn(BaseModel):
    paths: List[str] = Field(min_length=1)
    name: Optional[str] = None


@router.post("/paths", status_code=201)
def library_from_paths(body: PathsIn) -> dict:
    """Ingest files that already exist on the machine running the API (the usual case for a local install)."""
    missing = [p for p in body.paths if not Path(p).is_file()]
    if missing:
        raise HTTPException(422, f"File not found: {missing[0]}")
    return _ingest_into(_new_dir(), [Path(p) for p in body.paths], body.name or Path(body.paths[0]).name)


class KmerIn(BaseModel):
    fasta: str = Field(min_length=1, description="FASTA text of the source proteins")
    min_len: int = Field(3, ge=1, le=50)
    max_len: int = Field(9, ge=1, le=50)
    step: int = Field(1, ge=1)
    remove_duplicates: bool = True
    name: Optional[str] = None


@router.post("/kmers", status_code=201)
def library_from_kmers(body: KmerIn) -> dict:
    """The thesis' sliding-window peptide library: all min_len..max_len fragments of the given proteins."""
    try:
        res = generate_kmers(body.fasta, body.min_len, body.max_len, body.step, body.remove_duplicates)
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    if not res.fragments:
        raise HTTPException(422, "No fragments: the sequences are shorter than min_len")
    lib = Library(ligands=res.ligands(), formats=["fasta"])
    lib.meta = {f.name: {"format": "fasta", "is_3d": None} for f in res.fragments}
    d = _new_dir()
    save_library(lib, body.name or f"{res.num_source_proteins} protein(s), {body.min_len}-{body.max_len}-mers", d)
    return {**_summary(json.loads((d / "library.json").read_text())), "total_generated": res.total_generated,
            "duplicates_removed": res.duplicates_removed, "length_distribution": res.length_distribution}


@router.get("")
def list_libraries() -> list:
    out = []
    for f in sorted(_root().glob("*/library.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        doc = json.loads(f.read_text())
        out.append({k: v for k, v in _summary(doc, 0).items() if k != "preview"})
    return out


@router.get("/{library_id}")
def get_library(library_id: str, offset: int = 0, limit: int = 100) -> dict:
    doc = json.loads((_dir(library_id) / "library.json").read_text())
    limit = max(1, min(limit, 1000))
    return {**{k: v for k, v in _summary(doc, 0).items() if k != "preview"}, "offset": offset, "limit": limit,
            "ligands": doc["ligands"][max(0, offset):max(0, offset) + limit]}


@router.delete("/{library_id}")
def delete_library(library_id: str) -> dict:
    shutil.rmtree(_dir(library_id))
    return {"ok": True}
