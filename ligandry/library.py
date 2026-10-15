"""Ligand library intake: detect formats, split multi-compound files and archives, give every compound a name.

Ported from VS_UI's `library_parser`. Splitting is pure Python (VS_UI started an Open Babel process per compound just
to read its metadata) and archives are extracted with path-traversal and size guards. The result is a list of
`Ligand` objects: SMILES and peptide sequences carry no file, structure files are written one per compound into the
staging directory. Preparation (3D, PDBQT, ...) is the engines' business and happens later, in `ligandry.prep`.
"""

from __future__ import annotations

import csv
import re
import shutil
import tarfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from .engines.base import Ligand

AMINO_ACIDS = frozenset("ACDEFGHIKLMNPQRSTVWY")
EXTENSIONS = {
    ".sdf": "sdf", ".sd": "sdf", ".mol": "mol", ".mol2": "mol2", ".pdb": "pdb", ".pdbqt": "pdbqt",
    ".smi": "smi", ".smiles": "smi", ".txt": "smi", ".fasta": "fasta", ".fa": "fasta", ".fna": "fasta", ".pep": "fasta",
    ".zip": "archive", ".tar": "archive", ".tgz": "archive", ".gz": "archive",
}
MAX_ARCHIVE_BYTES = 4 << 30                        # refuse archives that unpack to more than 4 GiB
_NAME_TAGS = ("NAME", "Name", "name", "ID", "Id", "id", "TITLE", "Title", "COMPOUND_ID", "Compound")
_UNSAFE = re.compile(r"[^A-Za-z0-9_.-]+")


class LibraryError(ValueError):
    """The input cannot be read as a ligand library (unknown format, not an archive, ...)."""


class UnsafeArchive(LibraryError):
    """An archive that would write outside the staging directory or unpack to an absurd size; never skipped silently."""


@dataclass
class Library:
    ligands: List[Ligand] = field(default_factory=list)
    meta: Dict[str, dict] = field(default_factory=dict)          # name -> {"format": ..., "is_3d": ...}
    errors: List[str] = field(default_factory=list)              # entries that were skipped, with the reason
    formats: List[str] = field(default_factory=list)             # formats seen, in order of appearance

    @property
    def molecule_class(self) -> str:
        """"peptide" (sequences), "pre_prepared" (all PDBQT) or "small_molecule"."""
        kinds = [m["format"] for m in self.meta.values()]
        if kinds and all(k == "fasta" for k in kinds):
            return "peptide"
        if kinds and all(k == "pdbqt" for k in kinds):
            return "pre_prepared"
        return "small_molecule"


def detect_format(sample: str, filename: str = "") -> str:
    """File format from the extension, falling back to the content of the first few kilobytes."""
    ext = Path(filename).suffix.lower()
    if ext == ".gz" and filename.lower().endswith(".tar.gz"):
        return "archive"
    fmt = EXTENSIONS.get(ext)
    if fmt == "pdb" and ("TORSDOF" in sample or "ROOT" in sample):          # PDBQT saved under a .pdb name
        return "pdbqt"
    if fmt == "smi" and sample.lstrip().startswith(">"):                  # FASTA saved as .txt
        return "fasta"
    if fmt:
        return fmt
    if "$$$$" in sample or "V2000" in sample or "V3000" in sample:
        return "sdf"
    if "@<TRIPOS>MOLECULE" in sample:
        return "mol2"
    if "TORSDOF" in sample or "ENDBRANCH" in sample:
        return "pdbqt"
    if re.search(r"^(ATOM|HETATM)\s+", sample, re.MULTILINE):
        return "pdb"
    if sample.lstrip().startswith(">"):
        return "fasta"
    if re.search(r"[=#()]|c1|C1", sample):
        return "smi"
    raise LibraryError(f"cannot tell the format of {filename or 'the input'}")


def _short_name(raw: str, fallback: str) -> str:
    """A filesystem-safe name from a header or title: its first word, up to any ';' (so VS_UI's
    `fragment_1;4E0V_1|Chains A, B|...` headers become `fragment_1` and `sp|P12345|X_HUMAN` stays unique)."""
    head = re.split(r"\s", raw.strip(), maxsplit=1)[0].split(";")[0]
    return _UNSAFE.sub("_", head).strip("._") or fallback


class _Names:
    """Hands out unique names within one library (duplicates get __2, __3, ...)."""

    def __init__(self) -> None:
        self.used: Dict[str, int] = {}

    def unique(self, name: str) -> str:
        n = self.used.get(name, 0) + 1
        self.used[name] = n
        return name if n == 1 else f"{name}__{n}"


# ---- format readers ------------------------------------------------------------------------------
def read_smiles(path: Path) -> List[Tuple[str, Optional[str]]]:
    """(smiles, name) pairs from a .smi file: `SMILES name`, whitespace-, tab- or comma-separated, '#' comments, optional header."""
    out: List[Tuple[str, Optional[str]]] = []
    for line in Path(path).read_text(errors="ignore").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        # SMILES never contain commas, so a comma means CSV; otherwise the name is whatever follows the first blank
        parts = [c.strip() for c in next(csv.reader([line]))] if "," in line else line.split(None, 1)
        smiles, name = parts[0].strip(), (parts[1].strip() if len(parts) > 1 and parts[1].strip() else None)
        if not out and smiles.lower() in ("smiles", "smile", "canonical_smiles", "isomeric_smiles"):
            continue                                                          # header row
        out.append((smiles, name))
    return out


def parse_fasta(text: str) -> List[Tuple[str, str]]:
    """(header, sequence) pairs from FASTA text. Sequences are upper-cased and stripped of gaps, stops and digits;
    a bare sequence without a header gets a generic one."""
    entries: List[Tuple[str, str]] = []
    header, chunks = "", []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith(">"):
            if header and chunks:
                entries.append((header, "".join(chunks)))
            header, chunks = line[1:].strip(), []
        else:
            chunks.append(re.sub(r"[^A-Za-z]", "", line).upper())
    if header and chunks:
        entries.append((header, "".join(chunks)))
    elif not header and chunks:
        entries.append(("peptide", "".join(chunks)))
    return entries


def read_fasta(path: Path) -> List[Tuple[str, str]]:
    return parse_fasta(Path(path).read_text(errors="ignore"))


def _sdf_is_3d(record: str) -> bool:
    lines = record.splitlines()
    try:
        natoms = int(lines[3][:3])
        return any(abs(float(l[20:30])) > 1e-4 for l in lines[4:4 + natoms])
    except (IndexError, ValueError):
        return False


def _sdf_name(record: str) -> str:
    lines = record.splitlines()
    if lines and lines[0].strip():
        return lines[0].strip()
    for tag in _NAME_TAGS:
        m = re.search(rf"^>\s*<{re.escape(tag)}>[^\n]*\n([^\n]+)", record, re.MULTILINE)
        if m and m.group(1).strip():
            return m.group(1).strip()
    return ""


def split_sdf(path: Path) -> List[Tuple[str, str]]:
    """(name, record text) for each compound of an SDF; the record keeps its trailing `$$$$`."""
    records = []
    for chunk in re.split(r"^\$\$\$\$[ \t]*\r?\n?", Path(path).read_text(errors="ignore"), flags=re.MULTILINE):
        if chunk.strip():
            records.append((_sdf_name(chunk), chunk.rstrip("\n") + "\n$$$$\n"))
    return records


def split_mol2(path: Path) -> List[Tuple[str, str]]:
    records = []
    for block in re.split(r"(?m)^(?=@<TRIPOS>MOLECULE)", Path(path).read_text(errors="ignore")):
        if block.strip().startswith("@<TRIPOS>MOLECULE"):
            lines = block.strip().splitlines()
            records.append((lines[1].strip() if len(lines) > 1 else "", block.rstrip("\n") + "\n"))
    return records


# ---- archives ------------------------------------------------------------------------------------
def _safe_extract(archive: Path, dest: Path) -> List[Path]:
    dest.mkdir(parents=True, exist_ok=True)
    root = dest.resolve()

    def check(name: str) -> None:
        if not (root / name).resolve().is_relative_to(root):
            raise UnsafeArchive(f"unsafe archive entry (path traversal): {name}")

    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as zf:
            if sum(i.file_size for i in zf.infolist()) > MAX_ARCHIVE_BYTES:
                raise UnsafeArchive(f"{archive.name} unpacks to more than {MAX_ARCHIVE_BYTES >> 30} GiB")
            for member in zf.namelist():
                check(member)
            zf.extractall(dest)
    elif tarfile.is_tarfile(archive):
        with tarfile.open(archive) as tf:
            members = tf.getmembers()
            if sum(m.size for m in members) > MAX_ARCHIVE_BYTES:
                raise UnsafeArchive(f"{archive.name} unpacks to more than {MAX_ARCHIVE_BYTES >> 30} GiB")
            for m in members:
                check(m.name)
                if m.issym() or m.islnk() or m.isdev():
                    raise UnsafeArchive(f"unsafe archive entry (link or device): {m.name}")
            tf.extractall(dest, members=[m for m in members if m.isfile() or m.isdir()])
    else:
        raise LibraryError(f"{archive.name} is not a zip or tar archive")
    return sorted(p for p in dest.rglob("*") if p.is_file())


# ---- ingestion -----------------------------------------------------------------------------------
def ingest(files: Sequence[Path], staging: Path, _names: Optional[_Names] = None, _depth: int = 0) -> Library:
    """Read one or more library files (and archives) into ligands. Structure files are staged under `staging`."""
    if _depth > 3:
        raise LibraryError("archives nested too deeply")
    staging.mkdir(parents=True, exist_ok=True)
    names = _names or _Names()
    lib = Library()

    def add(fmt: str, ligand: Ligand, is_3d: Optional[bool] = None) -> None:
        lib.ligands.append(ligand)
        lib.meta[ligand.name] = {"format": fmt, "is_3d": is_3d}
        if fmt not in lib.formats:
            lib.formats.append(fmt)

    for file in map(Path, files):
        if not file.is_file():
            lib.errors.append(f"{file}: not a file")
            continue
        with file.open("r", errors="ignore") as fh:
            sample = fh.read(8192)
        try:
            fmt = detect_format(sample, file.name)
        except LibraryError as exc:
            lib.errors.append(str(exc))
            continue
        stem = _short_name(file.stem, "compound")
        if fmt == "archive":
            try:
                unpacked = _safe_extract(file, staging / f"unpacked_{stem}")
            except UnsafeArchive:
                raise                                                         # never import part of a hostile archive
            except LibraryError as exc:
                lib.errors.append(str(exc))
                continue
            sub = ingest(unpacked, staging, names, _depth + 1)
            lib.ligands += sub.ligands
            lib.meta.update(sub.meta)
            lib.errors += sub.errors
            lib.formats += [f for f in sub.formats if f not in lib.formats]
        elif fmt == "smi":
            for i, (smiles, name) in enumerate(read_smiles(file), 1):
                nm = names.unique(_short_name(name or "", f"{stem}_{i}"))
                add("smi", Ligand(nm, smiles=smiles))
        elif fmt == "fasta":
            for i, (header, seq) in enumerate(read_fasta(file), 1):
                nm = names.unique(_short_name(header, f"{stem}_{i}"))
                bad = sorted(set(seq) - AMINO_ACIDS)
                if not seq or bad:
                    lib.errors.append(f"{nm}: " + ("empty sequence" if not seq else f"non-standard residues {', '.join(bad)}"))
                    continue
                add("fasta", Ligand(nm, sequence=seq))
        elif fmt in ("sdf", "mol2"):
            records = split_sdf(file) if fmt == "sdf" else split_mol2(file)
            for i, (title, text) in enumerate(records, 1):
                nm = names.unique(_short_name(title, f"{stem}_{i}"))
                path = staging / f"{nm}.{fmt}"
                path.write_text(text)
                is_3d = _sdf_is_3d(text) if fmt == "sdf" else None
                add(fmt, Ligand(nm, path=path), is_3d)
        elif fmt in ("mol", "pdb", "pdbqt"):
            nm = names.unique(stem)
            dest = staging / f"{nm}{file.suffix.lower()}"
            shutil.copy2(file, dest)
            add(fmt, Ligand(nm, path=dest))
    return lib
