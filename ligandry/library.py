"""Ligand library intake: detect formats, split multi-compound files and archives, give every compound a name.

Splitting is pure Python (no subprocess per compound just to read metadata) and archives are extracted with
path-traversal and size guards. The result is a list of `Ligand` objects: SMILES and peptide sequences carry no file,
structure files are written one per compound into the staging directory. Preparation (3D, PDBQT, ...) is the engines'
business and happens later, in `ligandry.prep`.

What this module records besides the ligands (API_CONTRACT 6.1, UX_SPEC 4.3): where every molecule came from
(`meta[name]["source_file"]`, `line`, `record`), every entry that was skipped as a *problem* with its line number
(`Library.problems`; the flat `errors` list of sentences is kept for the callers that read it), a result per file
(`Library.files`) and, for a CSV whose structure column cannot be inferred, the columns it offers (`needs_mapping`).
Gzip is read transparently (`.smi.gz`, `.sdf.gz`, `.csv.gz`, `.txt.gz`, `.pdb.gz` ...); `.tar.gz` stays an archive.
Chemistry (is the SMILES valid, is it a salt) is the RDKit worker's business (`prep/depict.py`), after intake.
"""

from __future__ import annotations

import csv
import gzip
import io
import json
import re
import shutil
import tarfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from .engines.base import Ligand


def with_selection_coverage(receipt: dict) -> dict:
    """Label the full enumeration and the saved selection separately, including missing predictions."""
    if receipt.get("kind") != "protonation" or "selected" not in receipt:
        return receipt
    values = [state.get("probability") for state in receipt["selected"]]
    reported = sum(value for value in values if value is not None)
    missing = values.count(None)
    return {**receipt, "enumerated_population": receipt.get("retained_population"),
            "selected_population": None if missing else reported,
            "selected_reported_population": reported, "selected_unreported_count": missing}


def protonation_receipt(data_dir: Path, library_id: Optional[str]) -> Optional[dict]:
    """Read the workbench's saved state selection for this molecule set."""
    if not isinstance(library_id, str) or not re.fullmatch(r"[0-9a-f]{12}", library_id):
        return None
    path = data_dir / "libraries" / library_id / "protonation.json"
    return with_selection_coverage(json.loads(path.read_text(encoding="utf-8"))) if path.is_file() else None


AMINO_ACIDS = frozenset("ACDEFGHIKLMNPQRSTVWY")
EXTENSIONS = {
    ".sdf": "sdf", ".sd": "sdf", ".mol": "mol", ".mol2": "mol2", ".pdb": "pdb", ".pdbqt": "pdbqt",
    ".smi": "smi", ".smiles": "smi", ".txt": "smi", ".fasta": "fasta", ".fa": "fasta", ".fna": "fasta", ".pep": "fasta",
    ".csv": "csv", ".tsv": "csv",
    ".zip": "archive", ".tar": "archive", ".tgz": "archive", ".gz": "archive",
}
MAX_ARCHIVE_BYTES = 4 << 30                        # refuse archives that unpack to more than 4 GiB
_NAME_TAGS = ("NAME", "Name", "name", "ID", "Id", "id", "TITLE", "Title", "COMPOUND_ID", "Compound")
_UNSAFE = re.compile(r"[^A-Za-z0-9_.-]+")
# CSV column names that hold the structure, in the order they are tried (API_CONTRACT 6.1 [D]); matched case-insensitively
SMILES_COLUMNS = ("smiles", "canonical_smiles", "isomeric_smiles", "smi", "structure", "smile")
NAME_COLUMNS = ("name", "id", "title", "compound_id", "compound", "molecule", "mol_id", "zinc_id", "chembl_id", "identifier")
# a plain SMILES has only these characters; anything else is a problem at intake with its line number (the worker's
# verdict replaces this syntax check when the rdkit-meeko environment exists)
_SMILES_CHARS = re.compile(r"^[A-Za-z0-9@+\-\[\]\(\)\\/%=#$:.*~]+$")


class LibraryError(ValueError):
    """The input cannot be read as a ligand library (unknown format, not an archive, ...)."""


class UnsafeArchive(LibraryError):
    """An archive that would write outside the staging directory or unpack to an absurd size; never skipped silently."""


class NeedsMapping(LibraryError):
    """A CSV without a recognisable structure column: the caller asks the user which column holds it."""

    def __init__(self, filename: str, columns: List[str], suggested_name: Optional[str]):
        super().__init__(f"{filename}: which column holds the structure? Columns: {', '.join(columns)}")
        self.filename, self.columns, self.suggested_name = filename, columns, suggested_name


@dataclass
class Library:
    ligands: List[Ligand] = field(default_factory=list)
    meta: Dict[str, dict] = field(default_factory=dict)          # name -> {"format", "is_3d", "source_file", "line", "record", ...}
    errors: List[str] = field(default_factory=list)              # entries that were skipped, with the reason (sentences)
    formats: List[str] = field(default_factory=list)             # formats seen, in order of appearance
    problems: List[dict] = field(default_factory=list)           # {file, line, text, reason, code, name}
    files: List[dict] = field(default_factory=list)              # {name, format, read, problems, bytes}
    needs_mapping: List[dict] = field(default_factory=list)      # {file, columns, suggested: {smiles, name}}

    @property
    def molecule_class(self) -> str:
        """"peptide" (sequences), "pre_prepared" (all PDBQT) or "small_molecule"."""
        kinds = [m["format"] for m in self.meta.values()]
        if kinds and all(k == "fasta" for k in kinds):
            return "peptide"
        if kinds and all(k == "pdbqt" for k in kinds):
            return "pre_prepared"
        return "small_molecule"

    def problem(self, file: str, line: Optional[int], text: str, reason: str, code: str, name: Optional[str] = None) -> None:
        """Record one skipped entry both as a problem row (with its line) and as the sentence older callers read."""
        self.problems.append({"file": file, "line": line, "text": text[:500], "reason": reason, "code": code, "name": name})
        where = f"{file}" + (f" line {line}" if line is not None else "")
        self.errors.append(f"{where}: {reason}" + (f" ({text[:60]})" if text and text not in reason else ""))


def detect_format(sample: str, filename: str = "") -> str:
    """File format from the extension, falling back to the content of the first few kilobytes."""
    ext = Path(filename).suffix.lower()
    if ext == ".gz" and filename.lower().endswith(".tar.gz"):
        return "archive"
    if ext == ".gz":                                                      # `.smi.gz`: the inner name decides
        inner = Path(filename[:-3]).suffix.lower()
        if inner in EXTENSIONS and EXTENSIONS[inner] != "archive":
            return "gzip"
    fmt = EXTENSIONS.get(ext)
    if fmt == "pdb" and ("TORSDOF" in sample or "ROOT" in sample):          # PDBQT saved under a .pdb name
        return "pdbqt"
    if fmt in ("smi", "csv") and sample.lstrip().startswith(">"):         # FASTA saved as .txt
        return "fasta"
    if fmt == "smi" and ext == ".txt" and _looks_like_csv(sample):
        return "csv"
    if fmt:
        return fmt
    if sample[:2] == "\x1f\x8b":
        return "gzip"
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
    raise LibraryError("the first line does not look like SMILES, SDF, MOL2, FASTA, PDB or PDBQT")      # said, never quoted: the file is the person's


def _looks_like_csv(sample: str) -> bool:
    """A `.txt` whose header names a structure column that is not simply `SMILES name` is a CSV with several columns."""
    first = next((l for l in sample.splitlines() if l.strip() and not l.startswith("#")), "")
    if not re.search(r"[,\t;]", first):
        return False
    cells = [c.strip().lower() for c in re.split(r"[,\t;]", first)]
    return len(cells) > 2 and any(c in SMILES_COLUMNS for c in cells)


def _short_name(raw: str, fallback: str) -> str:
    """A filesystem-safe name from a FASTA header: its first word, up to any ';' (so
    `fragment_1;4E0V_1|Chains A, B|...` headers become `fragment_1` and `sp|P12345|X_HUMAN` stays unique). A header is an id
    followed by a description, which is why only its first word is the name; every other format uses `_clean_name`."""
    head = re.split(r"\s", raw.strip(), maxsplit=1)[0].split(";")[0]
    return _UNSAFE.sub("_", head).strip("._") or fallback


NAME_MAX = 120                                                  # the longest name a molecule is given (a rename may not be longer either)


def _clean_name(raw: str, fallback: str) -> str:
    """A filesystem-safe name from a title or a name column: all of it, so that `Quercetin 3-glucoside` and `Quercetin
    3-rhamnoside` stay two molecules instead of becoming `Quercetin` and `Quercetin__2`. Runs of other characters become one `_`;
    what the user wrote is kept in `name_as_given`."""
    return _UNSAFE.sub("_", raw.strip()).strip("._")[:NAME_MAX].strip("._") or fallback


class _Names:
    """Hands out unique names within one library (repeats get __2, __3, ...). Every name it returns, the generated ones
    too, is remembered: a file that already holds `x__2` next to two `x` gets `x`, `x__3` and `x__2`, never `x__2` twice."""

    def __init__(self) -> None:
        self.taken: set = set()
        self.last: Dict[str, int] = {}                 # a name -> the highest suffix handed out for it

    def unique(self, name: str) -> str:
        if name not in self.taken:
            self.taken.add(name)
            return name
        n = self.last.get(name, 1)
        while True:
            n += 1
            candidate = f"{name}__{n}"
            if candidate not in self.taken:
                break
        self.last[name] = n
        self.taken.add(candidate)
        return candidate


# ---- format readers ------------------------------------------------------------------------------
def _gunzip_capped(raw: bytes) -> bytes:
    """`gzip.decompress` with the archive cap: a file of a megabyte that claims gigabytes is refused as it is unpacked, not after."""
    from .prep.receptor_analysis import TooBig, Unreadable, gunzip
    try:
        return gunzip(raw, MAX_ARCHIVE_BYTES)
    except TooBig:
        raise UnsafeArchive(f"a gzip file unpacks to more than {MAX_ARCHIVE_BYTES >> 30} GiB") from None
    except Unreadable as exc:
        raise LibraryError(f"a gzip file cannot be read: {exc.reason}") from None


def _text_of(path: Path) -> str:
    raw = Path(path).read_bytes()
    if raw[:2] == b"\x1f\x8b":
        raw = _gunzip_capped(raw)
    return raw.decode("utf-8-sig", errors="ignore")                      # a byte-order mark (Excel and Windows editors write one) is no part of the first line


def read_smiles_lines(path: Path) -> List[Tuple[int, str, Optional[str]]]:
    """(line number, smiles, name) from a .smi file: `SMILES name`, whitespace-, tab- or comma-separated, '#' comments,
    optional header row."""
    out: List[Tuple[int, str, Optional[str]]] = []
    for n, line in enumerate(_text_of(path).splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        # SMILES never contain commas, so a comma means CSV; otherwise the name is whatever follows the first blank
        parts = [c.strip() for c in next(csv.reader([line]))] if "," in line else line.split(None, 1)
        smiles, name = parts[0].strip(), (parts[1].strip() if len(parts) > 1 and parts[1].strip() else None)
        if not out and smiles.lower() in ("smiles", "smile", "canonical_smiles", "isomeric_smiles"):
            continue                                                          # header row
        out.append((n, smiles, name))
    return out


def read_smiles(path: Path) -> List[Tuple[str, Optional[str]]]:
    """(smiles, name) pairs from a .smi file (the line numbers are in `read_smiles_lines`)."""
    return [(s, nm) for _, s, nm in read_smiles_lines(path)]


def csv_columns(path: Path) -> Tuple[List[str], str]:
    """The header cells of a CSV/TSV and the delimiter it uses."""
    text = _text_of(path)
    head = next((l for l in text.splitlines() if l.strip() and not l.startswith("#")), "")
    try:
        dialect = csv.Sniffer().sniff(head, delimiters=",\t;")
        delimiter = dialect.delimiter
    except csv.Error:
        delimiter = "\t" if "\t" in head else ";" if ";" in head and "," not in head else ","
    return [c.strip() for c in next(csv.reader([head], delimiter=delimiter))], delimiter


def infer_csv_mapping(columns: Sequence[str]) -> Tuple[Optional[str], Optional[str]]:
    """(structure column, name column) inferred from the header, None when no column name matches."""
    lower = {c.lower(): c for c in columns}
    smiles = next((lower[c] for c in SMILES_COLUMNS if c in lower), None)
    name = next((lower[c] for c in NAME_COLUMNS if c in lower), None)
    return smiles, name


def read_csv(path: Path, smiles_column: Optional[str] = None, name_column: Optional[str] = None
             ) -> Tuple[List[Tuple[int, str, Optional[str], Dict[str, str]]], Dict[str, Optional[str]]]:
    """Rows `(line, smiles, name, other columns)` of a CSV/TSV. Raises `NeedsMapping` when no structure column is
    named and none can be inferred."""
    columns, delimiter = csv_columns(path)
    inferred_smiles, inferred_name = infer_csv_mapping(columns)
    smiles_column = smiles_column or inferred_smiles
    name_column = name_column if name_column is not None else inferred_name
    if not smiles_column:
        raise NeedsMapping(Path(path).name, columns, inferred_name)
    if smiles_column not in columns:
        raise LibraryError(f"{Path(path).name} has no column '{smiles_column}' (columns: {', '.join(columns)})")
    if name_column and name_column not in columns:
        raise LibraryError(f"{Path(path).name} has no column '{name_column}' (columns: {', '.join(columns)})")
    rows: List[Tuple[int, str, Optional[str], Dict[str, str]]] = []
    text = _text_of(path)
    reader = csv.reader(io.StringIO(text), delimiter=delimiter)
    header_seen = False
    for n, cells in enumerate(reader, 1):
        if not cells or not any(c.strip() for c in cells) or cells[0].lstrip().startswith("#"):
            continue
        if not header_seen:
            header_seen = True
            continue
        row = {c: (cells[i].strip() if i < len(cells) else "") for i, c in enumerate(columns)}
        rows.append((n, row.get(smiles_column, ""), (row.get(name_column) or None) if name_column else None,
                     {k: v for k, v in row.items() if k not in (smiles_column, name_column)}))
    return rows, {"smiles_column": smiles_column, "name_column": name_column}


def parse_fasta(text: str) -> List[Tuple[str, str]]:
    """(header, sequence) pairs from FASTA text. Sequences are upper-cased and stripped of gaps, stops and digits;
    a bare sequence without a header gets a generic one."""
    return [(h, s) for h, s, _ in parse_fasta_lines(text)]


def parse_fasta_lines(text: str) -> List[Tuple[str, str, int]]:
    """(header, sequence, line of the header) for every FASTA entry."""
    entries: List[Tuple[str, str, int]] = []
    header, chunks, start = "", [], 1
    for n, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        if line.startswith(">"):
            if header and chunks:
                entries.append((header, "".join(chunks), start))
            header, chunks, start = line[1:].strip(), [], n
        else:
            chunks.append(re.sub(r"[^A-Za-z]", "", line).upper())
    if header and chunks:
        entries.append((header, "".join(chunks), start))
    elif not header and chunks:
        entries.append(("peptide", "".join(chunks), 1))
    return entries


def read_fasta(path: Path) -> List[Tuple[str, str]]:
    return parse_fasta(_text_of(path))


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
    return [(name, text) for name, text, _ in split_sdf_lines(path)]


def split_sdf_lines(path: Path) -> List[Tuple[str, str, int]]:
    """(name, record text, first line of the record) for each compound of an SDF."""
    records = []
    text = _text_of(path)
    line = 1
    for chunk in re.split(r"^\$\$\$\$[ \t]*\r?\n?", text, flags=re.MULTILINE):
        if chunk.strip():
            records.append((_sdf_name(chunk), chunk.rstrip("\n") + "\n$$$$\n", line))
        line += chunk.count("\n") + 1
    return records


def split_mol2(path: Path) -> List[Tuple[str, str]]:
    records = []
    for block in re.split(r"(?m)^(?=@<TRIPOS>MOLECULE)", _text_of(path)):
        if block.strip().startswith("@<TRIPOS>MOLECULE"):
            lines = block.strip().splitlines()
            records.append((lines[1].strip() if len(lines) > 1 else "", block.rstrip("\n") + "\n"))
    return records


def smiles_syntax_problem(smiles: str) -> Optional[str]:
    """A plain-words reason when a SMILES cannot be right by its syntax alone (the worker decides the chemistry)."""
    if not smiles:
        return "the SMILES is empty"
    if not _SMILES_CHARS.match(smiles):
        bad = sorted({c for c in smiles if not _SMILES_CHARS.match(c)})
        return f"the SMILES has characters that cannot be part of one: {' '.join(bad)}"
    depth = {"(": 0, "[": 0}
    for ch in smiles:
        if ch in "([":
            depth[ch] += 1
        elif ch == ")":
            depth["("] -= 1
        elif ch == "]":
            depth["["] -= 1
        if depth["("] < 0 or depth["["] < 0:
            return "the brackets do not match"
    if depth["("] != 0 or depth["["] != 0:
        return "the brackets do not match"
    return None


def _free_path(directory: Path, stem: str, suffix: str) -> Path:
    """`directory/stem+suffix`, or `stem__2+suffix`, `stem__3+suffix`... when a file of that name is already there. A molecule that was
    renamed keeps its first file name, so a molecule added later under the old name must not be staged over it."""
    path = directory / f"{stem}{suffix}"
    n = 1
    while path.exists():
        n += 1
        path = directory / f"{stem}__{n}{suffix}"
    return path


def _pdbqt_models(path: Path) -> int:
    """How many MODEL records a PDBQT holds (a Vina output has `MODEL 1` even for one pose; a prepared ligand has none)."""
    return len(re.findall(r"(?m)^MODEL\b", _text_of(path)))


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


def _gunzip(file: Path, staging: Path) -> Path:
    """`x.smi.gz` -> `staging/gunzipped/x.smi` (size-guarded like an archive)."""
    dest = staging / "gunzipped" / file.name[:-3]
    dest.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    with gzip.open(file, "rb") as src, dest.open("wb") as out:
        while True:
            chunk = src.read(1 << 20)
            if not chunk:
                break
            written += len(chunk)
            if written > MAX_ARCHIVE_BYTES:
                raise UnsafeArchive(f"{file.name} unpacks to more than {MAX_ARCHIVE_BYTES >> 30} GiB")
            out.write(chunk)
    return dest


# ---- ingestion -----------------------------------------------------------------------------------
def ingest(files: Sequence[Path], staging: Path, _names: Optional[_Names] = None, _depth: int = 0,
           mapping: Optional[Dict[str, Dict[str, Optional[str]]]] = None, source_names: Optional[Dict[Path, str]] = None) -> Library:
    """Read one or more library files (and archives) into ligands. Structure files are staged under `staging`.

    `mapping` names the structure and name columns per CSV file (`{filename: {smiles_column, name_column}}`);
    a CSV without one and without an inferable column is recorded under `needs_mapping` and its rows are not read.
    `source_names` maps a staged path back to the name the user uploaded under (what problems and files report).
    """
    if _depth > 3:
        raise LibraryError("archives nested too deeply")
    staging.mkdir(parents=True, exist_ok=True)
    names = _names or _Names()
    mapping = {k: v for k, v in (mapping or {}).items()}
    lib = Library()

    def add(fmt: str, ligand: Ligand, is_3d: Optional[bool] = None, **prov) -> None:
        lib.ligands.append(ligand)
        lib.meta[ligand.name] = {"format": fmt, "is_3d": is_3d, **prov}
        if fmt not in lib.formats:
            lib.formats.append(fmt)

    for file in map(Path, files):
        shown = (source_names or {}).get(file, file.name)
        if not file.is_file():
            lib.problems.append({"file": shown, "line": None, "text": "", "reason": "not a file", "code": "NOT_A_FILE", "name": None})
            lib.errors.append(f"{file}: not a file")
            lib.files.append({"name": shown, "format": None, "read": 0, "problems": 1, "bytes": 0})
            continue
        before_ligands, before_problems = len(lib.ligands), len(lib.problems)
        with file.open("rb") as fh:
            raw = fh.read(65536)
        if raw[:2] == b"\x1f\x8b" and not file.name.lower().endswith((".tar.gz", ".tgz", ".tar")):
            try:
                sample = gzip.GzipFile(fileobj=io.BytesIO(raw)).read(8192).decode("utf-8-sig", errors="ignore")
            except (OSError, EOFError):
                sample = ""
        else:
            sample = raw[:8192].decode("utf-8-sig", errors="ignore")
        try:
            fmt = detect_format(sample, file.name)
        except LibraryError as exc:
            lib.problem(shown, None, "", str(exc), "UNKNOWN_FORMAT")                 # no byte of the file goes into a problem: it is shown, logged and downloaded
            lib.files.append({"name": shown, "format": None, "read": 0, "problems": 1, "bytes": file.stat().st_size})
            continue
        stem = _clean_name(file.stem if not file.name.lower().endswith(".gz") else Path(file.name[:-3]).stem, "compound")
        if fmt == "gzip":
            try:
                inner = _gunzip(file, staging)
            except (OSError, EOFError, UnsafeArchive) as exc:
                if isinstance(exc, UnsafeArchive):
                    raise
                lib.problem(shown, None, "", f"the gzip file could not be read: {exc}", "UNREADABLE")
                lib.files.append({"name": shown, "format": "gzip", "read": 0, "problems": 1, "bytes": file.stat().st_size})
                continue
            sub = ingest([inner], staging, names, _depth + 1, mapping={inner.name: mapping.get(shown) or mapping.get(file.name) or mapping.get(inner.name)} if mapping else None,
                         source_names={inner: shown})
            _merge(lib, sub)
            continue
        if fmt == "archive":
            try:
                unpacked = _safe_extract(file, staging / f"unpacked_{stem}")
            except UnsafeArchive:
                raise                                                         # never import part of a hostile archive
            except LibraryError as exc:
                lib.problem(shown, None, "", str(exc), "NOT_AN_ARCHIVE")
                lib.files.append({"name": shown, "format": "archive", "read": 0, "problems": 1, "bytes": file.stat().st_size})
                continue
            sub = ingest(unpacked, staging, names, _depth + 1, mapping=mapping,
                         source_names={p: f"{shown}/{p.relative_to(staging / f'unpacked_{stem}')}" for p in unpacked})
            _merge(lib, sub)
            lib.files.append({"name": shown, "format": "archive", "read": len(sub.ligands), "problems": len(sub.problems),
                              "bytes": file.stat().st_size})
            continue
        if fmt == "smi":
            for i, (n, smiles, name) in enumerate(read_smiles_lines(file), 1):
                reason = smiles_syntax_problem(smiles)
                nm = names.unique(_clean_name(name or "", f"{stem}_{i}"))
                if reason:
                    lib.problem(shown, n, smiles, reason, "INVALID", nm)
                    continue
                add("smi", Ligand(nm, smiles=smiles), source_file=shown, line=n, name_as_given=name, smiles_as_written=smiles)
        elif fmt == "csv":
            chosen = mapping.get(shown) or mapping.get(file.name) or {}
            try:
                rows, used = read_csv(file, chosen.get("smiles_column"), chosen.get("name_column"))
            except NeedsMapping as exc:
                lib.needs_mapping.append({"file": shown, "columns": exc.columns,
                                          "suggested": {"smiles": None, "name": exc.suggested_name}})
                lib.files.append({"name": shown, "format": "csv", "read": 0, "problems": 0, "bytes": file.stat().st_size,
                                  "needs_mapping": True})
                continue
            except LibraryError as exc:
                lib.problem(shown, 1, "", str(exc), "UNKNOWN_COLUMN")
                lib.files.append({"name": shown, "format": "csv", "read": 0, "problems": 1, "bytes": file.stat().st_size})
                continue
            for i, (n, smiles, name, extra) in enumerate(rows, 1):
                nm = names.unique(_clean_name(name or "", f"{stem}_{i}"))
                reason = smiles_syntax_problem(smiles)
                if reason:
                    lib.problem(shown, n, smiles, reason, "INVALID", nm)
                    continue
                add("csv", Ligand(nm, smiles=smiles), source_file=shown, line=n, name_as_given=name, smiles_as_written=smiles,
                    columns=extra, mapping=used)
        elif fmt == "fasta":
            for i, (header, seq, line) in enumerate(parse_fasta_lines(_text_of(file)), 1):
                nm = names.unique(_short_name(header, f"{stem}_{i}"))
                bad = sorted(set(seq) - AMINO_ACIDS)
                if not seq or bad:
                    lib.problem(shown, line, seq[:60], "empty sequence" if not seq else f"non-standard residues {', '.join(bad)}",
                                "EMPTY" if not seq else "NONSTANDARD_RESIDUE", nm)
                    lib.errors[-1] = f"{nm}: " + ("empty sequence" if not seq else f"non-standard residues {', '.join(bad)}")
                    continue
                add("fasta", Ligand(nm, sequence=seq), source_file=shown, line=line, name_as_given=header or None)
        elif fmt in ("sdf", "mol2"):
            records = split_sdf_lines(file) if fmt == "sdf" else [(t, x, None) for t, x in split_mol2(file)]
            for i, (title, text, line) in enumerate(records, 1):
                nm = names.unique(_clean_name(title, f"{stem}_{i}"))
                path = _free_path(staging, nm, f".{fmt}")
                path.write_text(text)
                is_3d = _sdf_is_3d(text) if fmt == "sdf" else None
                add(fmt, Ligand(nm, path=path), is_3d, source_file=shown, line=line, record=i, name_as_given=title or None)
        elif fmt in ("mol", "pdb", "pdbqt"):
            models = _pdbqt_models(file) if fmt == "pdbqt" else 1
            if models > 1:
                # a docking result, not a prepared ligand: its BRANCH and ATOM lines would be counted over all the models, and an
                # engine reads one of them. One prepared ligand per file; the best pose has its own.
                lib.problem(shown, None, "", f"the file holds {models} models (a docking result?): add one prepared ligand per file",
                            "MULTIPLE_MODELS")
            else:
                nm = names.unique(stem)
                suffix = Path(file.name[:-3] if file.name.lower().endswith(".gz") else file.name).suffix.lower()
                dest = _free_path(staging, nm, suffix)
                if file.read_bytes()[:2] == b"\x1f\x8b":
                    dest.write_bytes(_gunzip_capped(file.read_bytes()))
                else:
                    shutil.copy2(file, dest)
                add(fmt, Ligand(nm, path=dest), source_file=shown, line=None, record=1, name_as_given=None)
        lib.files.append({"name": shown, "format": fmt, "read": len(lib.ligands) - before_ligands,
                          "problems": len(lib.problems) - before_problems, "bytes": file.stat().st_size})
    return lib


def _merge(lib: Library, sub: Library) -> None:
    lib.ligands += sub.ligands
    lib.meta.update(sub.meta)
    lib.errors += sub.errors
    lib.problems += sub.problems
    lib.files += sub.files
    lib.needs_mapping += sub.needs_mapping
    lib.formats += [f for f in sub.formats if f not in lib.formats]
