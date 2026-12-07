"""The paged store of one molecule set: SQLite, so a 100,000-row set pages in milliseconds (UX_SPEC 11.2, 4.3).

`library.json` used to hold every ligand and was re-read per request (9.4 MB at 100,000 rows [N api-map 3.3]).
Now `set.sqlite` holds the rows, the intake problems, the per-file results and the 2D drawings; `library.json` keeps
the summary plus an export of the selected rows for `load_ligands` (API_CONTRACT 6.1).

Cursor pagination is keyset-based (`sort column, seq`), so a page costs the same at row 1 and row 90,000; the cursor
is opaque to clients and valid only for the sort and filter it was made for (contract 1.4, `E_CURSOR`).
Filters are the DSL of UX_SPEC 2.4: `v=1;` prefix optional, clauses `field op value` joined by `;`, ops `=`, `!=`,
`<`, `<=`, `>`, `>=`, `in` (comma list), `has` (tags, flags, prechecks) and `a..b` ranges. The first store's
`key:value` spellings (`selected:true`, `flag:SALT`) still parse. `q` matches name, SMILES or sequence.
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, List, Optional, Sequence, Tuple

from .dbopen import add_missing_columns, enable_wal, open_lock

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS ligands (
  seq INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE, name_as_given TEXT, smiles TEXT, smiles_as_written TEXT, sequence TEXT, format TEXT,
  files TEXT, is_3d INTEGER, source_file TEXT, line INTEGER, record INTEGER,
  canonical TEXT, fragments INTEGER, largest TEXT, duplicate_of TEXT, selected INTEGER NOT NULL DEFAULT 1,
  role TEXT, tags TEXT NOT NULL DEFAULT '[]',
  mw REAL, heavy_atoms INTEGER, atoms INTEGER, rotatable_bonds INTEGER, hbd INTEGER, hba INTEGER, logp REAL, charge INTEGER,
  formula TEXT, longest_A REAL,
  flags TEXT NOT NULL DEFAULT '[]', descriptors_state TEXT NOT NULL DEFAULT 'pending', descriptors_note TEXT,
  provenance TEXT, pdbqt_audit TEXT, salt_choice TEXT, elements TEXT);
CREATE INDEX IF NOT EXISTS ligands_selected ON ligands(selected, seq);
CREATE INDEX IF NOT EXISTS ligands_mw ON ligands(mw, seq);
CREATE INDEX IF NOT EXISTS ligands_heavy ON ligands(heavy_atoms, seq);
CREATE INDEX IF NOT EXISTS ligands_rot ON ligands(rotatable_bonds, seq);
CREATE INDEX IF NOT EXISTS ligands_dup ON ligands(duplicate_of);
CREATE TABLE IF NOT EXISTS problems (
  seq INTEGER PRIMARY KEY, source_file TEXT, line INTEGER, name TEXT, text TEXT, reason TEXT, code TEXT, raw TEXT);
CREATE TABLE IF NOT EXISTS files (
  name TEXT PRIMARY KEY, format TEXT, bytes INTEGER, read INTEGER NOT NULL DEFAULT 0, valid INTEGER NOT NULL DEFAULT 0,
  problems INTEGER NOT NULL DEFAULT 0, note TEXT, needs_mapping TEXT);
CREATE TABLE IF NOT EXISTS depictions (name TEXT PRIMARY KEY, drawing TEXT);
"""
# The `ligands` columns a set written by the first store lacks; `LibStore._migrate` adds them.
LATER_COLUMNS = {"record": "INTEGER", "atoms": "INTEGER", "longest_A": "REAL", "salt_choice": "TEXT", "elements": "TEXT"}
COLUMNS = ("seq", "name", "name_as_given", "smiles", "smiles_as_written", "sequence", "format", "files", "is_3d",
           "source_file", "line", "record", "canonical", "fragments", "largest", "duplicate_of", "selected", "role", "tags",
           "mw", "heavy_atoms", "atoms", "rotatable_bonds", "hbd", "hba", "logp", "charge", "formula", "longest_A", "flags",
           "descriptors_state", "descriptors_note", "provenance", "pdbqt_audit", "salt_choice", "elements")
JSON_COLUMNS = ("files", "tags", "flags", "provenance", "pdbqt_audit", "elements")
SORTS = {"seq": "seq", "name": "name", "mw": "mw", "heavy_atoms": "heavy_atoms", "rotatable_bonds": "rotatable_bonds",
         "charge": "charge", "logp": "logp", "line": "line", "hbd": "hbd", "hba": "hba", "atoms": "atoms", "longest_A": "longest_A"}
NUMERIC = {"mw", "heavy_atoms", "atoms", "rotatable_bonds", "hbd", "hba", "logp", "charge", "line", "seq", "longest_A", "fragments"}
TEXT = {"name", "smiles", "canonical", "sequence", "format", "role", "source_file", "formula", "duplicate_of", "descriptors_state", "file"}
BOOLS = {"selected", "is_3d", "duplicate", "described"}
LISTS = {"tag": "tags", "tags": "tags", "flag": "flags", "flags": "flags", "precheck": "flags", "prechecks": "flags"}
NULL_LAST = 1e300
# What a selection may contain: a repeat never enters it, and neither does a salt the user rejected. One predicate, so no kind of
# selection and no copy of a set can bring a rejected mixture back to the planner.
SELECTABLE = "duplicate_of IS NULL AND (salt_choice IS NULL OR salt_choice != 'reject')"
# The rule that marked a set's repeats, kept in the set's `duplicates_rule`: 1 = every entry by its canonical structure (a set
# made before rule 2 carries no mark), 2 = a supplied PDBQT by its content.
DUPLICATES_RULE = 2
_CLAUSE = re.compile(r"^\s*([A-Za-z_][A-Za-z0-9_.]*)\s*(<=|>=|!=|=|<|>|\s+in\s+|\s+has\s+|:)\s*(.*?)\s*$")
_RANGE = re.compile(r"^(-?\d+(?:\.\d+)?)?\.\.(-?\d+(?:\.\d+)?)?$")
_TRUE = ("true", "1", "yes", "on")


class StoreError(ValueError):
    """A bad cursor, sort or filter; the message says which. `code` is the stable id (E_CURSOR, E_VALIDATION)."""

    def __init__(self, message: str, code: str = "E_VALIDATION"):
        super().__init__(message)
        self.code = code


def pdbqt_fingerprint(data: bytes) -> str:
    """SHA-256 of a prepared PDBQT file's content: the identity of a supplied molecule.

    A prepared file is docked as it is, so its atom types, charges, coordinates and torsion tree are the molecule; the
    structure it was made from is not (six typings of one structure are six molecules). Only what an editor or an
    operating system changes without changing the molecule is ignored: the style of the line endings, blanks at the end
    of a line and blank lines at the end of the file.
    """
    lines = [line.rstrip() for line in data.replace(b"\r\n", b"\n").replace(b"\r", b"\n").split(b"\n")]
    while lines and not lines[-1]:
        lines.pop()
    return hashlib.sha256(b"\n".join(lines)).hexdigest()


def structure_key(canonical: Optional[str], sequence: Optional[str], smiles: Optional[str]) -> Optional[str]:
    """What two entries share when they are one molecule to Ligandry's own preparation: the canonical structure, else the
    peptide sequence, else the SMILES as written. None when the entry carries none of them (it is never a repeat)."""
    return canonical or (("seq:" + sequence) if sequence else (("smi:" + smiles) if smiles else None))


def encode_cursor(parts: Sequence[Any]) -> str:
    return base64.urlsafe_b64encode(json.dumps(list(parts)).encode()).decode().rstrip("=")


def decode_cursor(cursor: str) -> List[Any]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        return json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
    except Exception:                                   # noqa: BLE001  any malformed cursor is one error
        raise StoreError("The page cursor is not one this set handed out.", "E_CURSOR") from None


def _bool(value: str) -> int:
    return 1 if value.strip().lower() in _TRUE else 0


def parse_filter(text: Optional[str]) -> List[Tuple[str, str, str]]:
    """`v=1;mw<=500;flag has SALT;role in control_binder,control_nonbinder;heavy_atoms 10..40` -> (field, op, value)."""
    out: List[Tuple[str, str, str]] = []
    for raw in (text or "").split(";"):
        clause = raw.strip()
        if not clause or re.fullmatch(r"v\s*=\s*\d+", clause):
            continue
        m = _CLAUSE.match(clause)
        if not m:
            parts = clause.split(None, 1)
            if len(parts) == 2 and _RANGE.match(parts[1]):
                out.append((parts[0], "..", parts[1]))
                continue
            raise StoreError(f"The filter clause '{clause}' is not `field op value`.")
        field, op, value = m.group(1), m.group(2).strip(), m.group(3)
        if op == ":":
            op = "has" if field.lower() in LISTS else "="
        if op == "=" and _RANGE.match(value) and ".." in value:
            op = ".."
        out.append((field, op, value))
    return out


def filter_sql(text: Optional[str], q: Optional[str] = None) -> Tuple[List[str], List[Any]]:
    """SQL clauses and parameters for a filter string plus free text."""
    clauses: List[str] = []
    params: List[Any] = []
    for field, op, value in parse_filter(text):
        key = field.lower()
        if key in LISTS:
            col = LISTS[key]
            values = [v.strip() for v in value.split(",") if v.strip()] if op in ("in", "has") else [value]
            if not values:
                raise StoreError(f"The filter {field} {op} needs a value.")
            sub = " OR ".join(f"{col} LIKE ?" for _ in values)
            clauses.append(f"({sub})" if op != "!=" else f"NOT ({sub})")
            params += [f'%"{v.upper() if col == "flags" else v}"%' for v in values]
        elif key in BOOLS:
            if key == "duplicate":
                clauses.append("duplicate_of IS NOT NULL" if _bool(value) ^ (op == "!=") else "duplicate_of IS NULL")
            elif key == "described":
                clauses.append("descriptors_state='done'" if _bool(value) ^ (op == "!=") else "descriptors_state!='done'")
            else:
                clauses.append(f"{key}{'!=' if op == '!=' else '='}?")
                params.append(_bool(value))
        elif key in NUMERIC:
            if op == "..":
                m = _RANGE.match(value)
                if not m:
                    raise StoreError(f"The range '{value}' for {field} is not `low..high`.")
                if m.group(1) is not None:
                    clauses.append(f"{key} >= ?")
                    params.append(float(m.group(1)))
                if m.group(2) is not None:
                    clauses.append(f"{key} <= ?")
                    params.append(float(m.group(2)))
            elif op == "in":
                values = [v.strip() for v in value.split(",") if v.strip()]
                try:
                    nums = [float(v) for v in values]
                except ValueError:
                    raise StoreError(f"The filter {field} in needs numbers.") from None
                clauses.append(f"{key} IN ({', '.join('?' * len(nums))})")
                params += nums
            elif op == "has":
                raise StoreError(f"`has` does not apply to the number {field}.")
            else:
                try:
                    num = float(value)
                except ValueError:
                    raise StoreError(f"The filter {field} {op} needs a number, not '{value}'.") from None
                clauses.append(f"{key} {op} ?")
                params.append(num)
        elif key in TEXT:
            col = "source_file" if key == "file" else key
            if op == "in":
                values = [v.strip() for v in value.split(",") if v.strip()]
                if value.strip().lower() in ("none", "null", "") or any(v.lower() in ("none", "null") for v in values):
                    values = [v for v in values if v.lower() not in ("none", "null")]
                    clauses.append(f"({col} IS NULL" + (f" OR {col} IN ({', '.join('?' * len(values))})" if values else "") + ")")
                else:
                    clauses.append(f"{col} IN ({', '.join('?' * len(values))})")
                params += values
            elif op == "has":
                clauses.append(f"{col} LIKE ?")
                params.append(f"%{value}%")
            elif value.strip().lower() in ("none", "null", ""):
                clauses.append(f"{col} IS {'NOT ' if op == '!=' else ''}NULL")
            elif op in ("=", "!="):
                clauses.append(f"{col} {op} ?")
                params.append(value)
            else:
                clauses.append(f"{col} {op} ?")
                params.append(value)
        else:
            known = sorted(NUMERIC | TEXT | BOOLS | set(LISTS))
            raise StoreError(f"Unknown filter field '{field}'. Fields: {', '.join(known)}.")
    if q:
        like = f"%{q}%"
        clauses.append("(name LIKE ? OR smiles LIKE ? OR sequence LIKE ? OR name_as_given LIKE ? OR canonical LIKE ?)")
        params += [like, like, like, like, like]
    return clauses, params


class LibStore:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.RLock()
        self._conn: Optional[sqlite3.Connection] = None
        self._tx = 0                                    # above 0 while a `transaction()` is open
        with self._lock:
            self._open(create=True)

    def _open(self, create: bool = False) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        if create:
            with open_lock(self.path):                          # the openers of one file in this process take turns (dbopen)
                enable_wal(conn)
                conn.execute("PRAGMA synchronous=NORMAL")
                conn.executescript(SCHEMA)
                self._conn = conn
                self._migrate()
        else:
            conn.execute("PRAGMA synchronous=NORMAL")           # the journal mode is kept in the file; this one is per connection
            self._conn = conn
        return conn

    @property
    def _db(self) -> sqlite3.Connection:
        """The connection. Every caller holds `_lock`; a store whose connection was released by `close()` opens it again here."""
        return self._conn or self._open()

    def _migrate(self) -> None:
        """A set written by the first store lacks the newer columns; add them so it still opens (two openers may do it at once)."""
        add_missing_columns(self._db, "ligands", LATER_COLUMNS)
        self._db.commit()

    def close(self) -> None:
        """Release the file handles (the database and its two WAL files). The store stays usable: the next call reopens it."""
        with self._lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    def close_if_idle(self) -> bool:
        """`close()` unless another thread is inside this store or a transaction is open; True when it closed."""
        if not self._lock.acquire(blocking=False):
            return False
        try:
            if self._tx:
                return False
            self.close()
            return True
        finally:
            self._lock.release()

    @contextmanager
    def _write(self) -> Iterator[sqlite3.Connection]:
        """One write: committed when it ends, rolled back when it fails, so that no later commit can keep half of it.
        Inside a `transaction()` the commit or the rollback is the transaction's."""
        with self._lock:
            try:
                yield self._db
            except BaseException:
                if not self._tx:
                    self._db.rollback()
                raise
            if not self._tx:
                self._db.commit()

    @contextmanager
    def transaction(self) -> Iterator["LibStore"]:
        """Everything written inside commits together or not at all (a nested use joins the outer one)."""
        with self._lock:
            self._tx += 1
            try:
                yield self
            except BaseException:
                self._tx -= 1
                if not self._tx:
                    self._db.rollback()
                raise
            self._tx -= 1
            if not self._tx:
                self._db.commit()

    # ---- meta ---------------------------------------------------------------------------------------
    def set_meta(self, key: str, value: Any) -> None:
        with self._write() as db:
            db.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", (key, json.dumps(value)))

    def set_meta_many(self, values: Dict[str, Any]) -> None:
        with self._write() as db:
            db.executemany("INSERT OR REPLACE INTO meta VALUES (?, ?)", [(k, json.dumps(v)) for k, v in values.items()])

    def get_meta(self, key: str, default: Any = None) -> Any:
        with self._lock:
            row = self._db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return json.loads(row[0]) if row else default

    # ---- rows ----------------------------------------------------------------------------------------
    _INSERT_COLUMNS = tuple(c for c in COLUMNS if c != "seq")
    _DEFAULTS = {"tags": "[]", "flags": "[]", "selected": 1, "descriptors_state": "pending"}

    @classmethod
    def _encode(cls, row: Dict[str, Any]) -> tuple:
        """One insert tuple; JSON columns are serialised, defaults filled. Kept lean: it runs 100,000 times per upload."""
        get, defaults = row.get, cls._DEFAULTS
        out = []
        for k in cls._INSERT_COLUMNS:
            v = get(k)
            if v is None:
                v = defaults.get(k)
            elif k in JSON_COLUMNS and not isinstance(v, str):
                v = json.dumps(v)
            out.append(v)
        return tuple(out)

    @staticmethod
    def _decode(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        for k in JSON_COLUMNS:
            if d.get(k) is not None:
                d[k] = json.loads(d[k])
        d["selected"] = bool(d["selected"])
        d["is_3d"] = None if d["is_3d"] is None else bool(d["is_3d"])
        return d

    def insert(self, rows: Iterable[Dict[str, Any]]) -> int:
        cols = self._INSERT_COLUMNS
        sql = f"INSERT INTO ligands ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})"
        encoded = [self._encode(r) for r in rows]
        with self._write() as db:
            db.executemany(sql, encoded)
        return len(encoded)

    def update(self, name: str, **fields: Any) -> None:
        self.update_many([(name, fields)])

    def update_many(self, updates: Iterable[Tuple[str, Dict[str, Any]]]) -> None:
        groups: Dict[Tuple[str, ...], List[tuple]] = {}
        for name, fields in updates:
            enc = {k: (json.dumps(v) if k in JSON_COLUMNS and not isinstance(v, str) else v) for k, v in fields.items()}
            keys = tuple(sorted(enc))
            groups.setdefault(keys, []).append(tuple(enc[k] for k in keys) + (name,))
        with self._write() as db:
            for keys, params in groups.items():
                db.executemany(f"UPDATE ligands SET {', '.join(f'{k}=?' for k in keys)} WHERE name=?", params)

    def update_where(self, where: str, params: Sequence[Any], **fields: Any) -> int:
        enc = {k: (json.dumps(v) if k in JSON_COLUMNS and not isinstance(v, str) else v) for k, v in fields.items()}
        with self._write() as db:
            cur = db.execute(f"UPDATE ligands SET {', '.join(f'{k}=?' for k in enc)} {('WHERE ' + where) if where else ''}",
                             tuple(enc.values()) + tuple(params))
            return cur.rowcount

    def delete(self, names: Iterable[str]) -> None:
        with self._write() as db:
            db.executemany("DELETE FROM ligands WHERE name=?", [(n,) for n in names])

    def rename(self, old: str, new: str) -> None:
        with self._write() as db:
            db.execute("UPDATE ligands SET name=? WHERE name=?", (new, old))
            db.execute("UPDATE ligands SET duplicate_of=? WHERE duplicate_of=?", (new, old))
            db.execute("UPDATE depictions SET name=? WHERE name=?", (new, old))

    def get(self, name: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._db.execute("SELECT * FROM ligands WHERE name=?", (name,)).fetchone()
        return self._decode(row) if row else None

    def rows(self, where: str = "", params: Sequence[Any] = (), limit: Optional[int] = None, offset: int = 0) -> List[Dict[str, Any]]:
        with self._lock:
            sql = (f"SELECT * FROM ligands {('WHERE ' + where) if where else ''} ORDER BY seq"
                   + (f" LIMIT {int(limit)}" if limit else (" LIMIT -1" if offset else "")) + (f" OFFSET {int(offset)}" if offset else ""))
            cur = self._db.execute(sql, tuple(params))
            return [self._decode(r) for r in cur.fetchall()]

    def iter_columns(self, columns: Sequence[str], where: str = "", params: Sequence[Any] = ()) -> Iterable[tuple]:
        """Raw tuples of a few columns in `seq` order, without JSON decoding: for hashes and exports of big sets."""
        with self._lock:
            cur = self._db.execute(f"SELECT {', '.join(columns)} FROM ligands {('WHERE ' + where) if where else ''} ORDER BY seq", tuple(params))
            return cur.fetchall()

    def count(self, where: str = "", params: Sequence[Any] = ()) -> int:
        with self._lock:
            return self._db.execute(f"SELECT COUNT(*) FROM ligands {('WHERE ' + where) if where else ''}", tuple(params)).fetchone()[0]

    def names(self, where: str = "", params: Sequence[Any] = ()) -> List[str]:
        with self._lock:
            return [r[0] for r in self._db.execute(f"SELECT name FROM ligands {('WHERE ' + where) if where else ''} ORDER BY seq",
                                                   tuple(params)).fetchall()]

    def exists(self, name: str) -> bool:
        with self._lock:
            return self._db.execute("SELECT 1 FROM ligands WHERE name=?", (name,)).fetchone() is not None

    def distinct(self, column: str) -> List[Any]:
        """The different values one column holds (a column of `COLUMNS`), without reading the rows."""
        if column not in COLUMNS:
            raise StoreError(f"Unknown column '{column}'.")
        with self._lock:
            return [r[0] for r in self._db.execute(f"SELECT DISTINCT {column} FROM ligands").fetchall()]

    # ---- paging ------------------------------------------------------------------------------------------
    @staticmethod
    def _where(filter_text: Optional[str], q: Optional[str], selection: Optional[str]) -> Tuple[List[str], List[Any]]:
        clauses, params = filter_sql(filter_text, q)
        if selection == "selected":
            clauses.append("selected=1")
        elif selection == "controls":
            clauses.append("role IS NOT NULL")
        elif selection == "problems":
            clauses.append("(flags != '[]' OR duplicate_of IS NOT NULL)")
        elif selection not in (None, "", "all"):
            raise StoreError(f"Unknown selection '{selection}'. Selections: all, selected, controls, problems.")
        return clauses, params

    @staticmethod
    def _view(sort: str, filter_text: Optional[str], q: Optional[str], selection: Optional[str]) -> str:
        """What a cursor is bound to: the sort, the filter, the search and the selection it was handed out for."""
        return json.dumps([sort, filter_text or "", q or "", selection or ""])

    @classmethod
    def cursor_after(cls, seq: int) -> str:
        """The `next_cursor` of the plain view (by `seq`, no filter, search or selection) that continues after the row with this `seq`:
        what `page()` hands out at the end of a page of that view, for a caller that paged it by `offset` and `limit`."""
        return encode_cursor([cls._view("seq", None, None, None), seq, seq])

    def page(self, cursor: Optional[str] = None, limit: int = 200, sort: str = "seq", filter_text: Optional[str] = None,
             q: Optional[str] = None, selection: Optional[str] = None, filters: Sequence[str] = ()) -> Dict[str, Any]:
        """One page: `rows`, `next_cursor` (None at the end), `total` of the filtered set, `total_is_estimate` False.
        `filters` (the first store's `key:value` list) is folded into the DSL for callers that still send it."""
        limit = max(1, min(int(limit), 1000))
        if filters:
            filter_text = ";".join([filter_text] * bool(filter_text) + list(filters))
        desc = sort.startswith("-")
        key = sort.lstrip("-")
        if key not in SORTS:
            raise StoreError(f"Unknown sort '{key}'. Sorts: {', '.join(SORTS)}.")
        col = SORTS[key]
        clauses, params = self._where(filter_text, q, selection)
        view = self._view(sort, filter_text, q, selection)
        sort_expr = "seq" if col == "seq" else f"COALESCE({col}, {NULL_LAST})" if col != "name" else "name"
        order = "DESC" if desc else "ASC"
        if cursor:
            parts = decode_cursor(cursor)
            if len(parts) != 3 or parts[0] != view:
                raise StoreError("The page cursor belongs to a different sort, filter or search.", "E_CURSOR")
            cmp = "<" if desc else ">"
            if col == "seq":
                clauses.append(f"seq {cmp} ?")
                params.append(parts[2])
            else:
                clauses.append(f"({sort_expr}, seq) {cmp} (?, ?)")
                params += [parts[1], parts[2]]
        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        sql = f"SELECT * FROM ligands {where} ORDER BY {sort_expr} {order}, seq {order} LIMIT ?"
        with self._lock:
            rows = [self._decode(r) for r in self._db.execute(sql, tuple(params) + (limit + 1,)).fetchall()]
            base_clauses, base_params = self._where(filter_text, q, selection)
            total = self._db.execute(f"SELECT COUNT(*) FROM ligands {('WHERE ' + ' AND '.join(base_clauses)) if base_clauses else ''}",
                                     tuple(base_params)).fetchone()[0]
        next_cursor = None
        if len(rows) > limit:
            rows = rows[:limit]
            last = rows[-1]
            value = last["seq"] if col == "seq" else (last["name"] if col == "name" else (last[col] if last[col] is not None else NULL_LAST))
            next_cursor = encode_cursor([view, value, last["seq"]])
        return {"rows": rows, "next_cursor": next_cursor, "total": total, "total_is_estimate": False, "limit": limit, "sort": sort,
                "applied": {"sort": sort, "filter": filter_text or "", "q": q or ""}}

    def count_filtered(self, filter_text: Optional[str], q: Optional[str] = None, selection: Optional[str] = None) -> int:
        clauses, params = self._where(filter_text, q, selection)
        return self.count(" AND ".join(clauses), params)

    def names_filtered(self, filter_text: Optional[str], q: Optional[str] = None, selection: Optional[str] = None,
                       limit: Optional[int] = None) -> List[str]:
        clauses, params = self._where(filter_text, q, selection)
        with self._lock:
            sql = f"SELECT name FROM ligands {('WHERE ' + ' AND '.join(clauses)) if clauses else ''} ORDER BY seq" + (f" LIMIT {int(limit)}" if limit else "")
            return [r[0] for r in self._db.execute(sql, tuple(params)).fetchall()]

    # ---- problems and files -------------------------------------------------------------------------------
    def add_problems(self, problems: Iterable[Dict[str, Any]]) -> None:
        with self._write() as db:
            db.executemany("INSERT INTO problems (source_file, line, name, text, reason, code, raw) VALUES (?,?,?,?,?,?,?)",
                           [(p.get("file"), p.get("line"), p.get("name"), (p.get("text") or "")[:500], p.get("reason"),
                             p.get("code"), (p.get("raw") or "")[:1000]) for p in problems])

    def problems(self, limit: Optional[int] = None, offset: int = 0) -> List[Dict[str, Any]]:
        with self._lock:
            sql = "SELECT * FROM problems ORDER BY seq" + (f" LIMIT {int(limit)} OFFSET {int(offset)}" if limit else "")
            return [dict(r) for r in self._db.execute(sql).fetchall()]

    def problems_page(self, cursor: Optional[str] = None, limit: int = 200, q: Optional[str] = None) -> Dict[str, Any]:
        """Keyset page over the problems (they can outnumber the rows)."""
        limit = max(1, min(int(limit), 1000))
        clauses, params = [], []
        if q:
            clauses.append("(text LIKE ? OR reason LIKE ? OR source_file LIKE ? OR name LIKE ?)")
            params += [f"%{q}%"] * 4
        view = json.dumps(["problems", q or ""])
        if cursor:
            parts = decode_cursor(cursor)
            if len(parts) != 2 or parts[0] != view:
                raise StoreError("The page cursor belongs to a different search.", "E_CURSOR")
            clauses.append("seq > ?")
            params.append(parts[1])
        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        with self._lock:
            rows = [dict(r) for r in self._db.execute(f"SELECT * FROM problems {where} ORDER BY seq LIMIT ?", tuple(params) + (limit + 1,)).fetchall()]
            total = self._db.execute(f"SELECT COUNT(*) FROM problems {('WHERE ' + clauses[0]) if q else ''}", tuple(params[:4] if q else ())).fetchone()[0]
        next_cursor = encode_cursor([view, rows[limit - 1]["seq"]]) if len(rows) > limit else None
        return {"rows": rows[:limit], "next_cursor": next_cursor, "total": total, "total_is_estimate": False,
                "applied": {"sort": "line", "filter": "", "q": q or ""}}

    def problem_count(self) -> int:
        with self._lock:
            return self._db.execute("SELECT COUNT(*) FROM problems").fetchone()[0]

    def problem_codes(self) -> Dict[str, int]:
        with self._lock:
            return {r[0] or "": r[1] for r in self._db.execute("SELECT code, COUNT(*) FROM problems GROUP BY code").fetchall()}

    def set_file(self, name: str, **fields: Any) -> None:
        with self._write() as db:
            row = db.execute("SELECT name FROM files WHERE name=?", (name,)).fetchone()
            if fields.get("needs_mapping") is not None and not isinstance(fields["needs_mapping"], str):
                fields["needs_mapping"] = json.dumps(fields["needs_mapping"])
            if row:
                db.execute(f"UPDATE files SET {', '.join(f'{k}=?' for k in fields)} WHERE name=?", tuple(fields.values()) + (name,))
            else:
                cols = ["name"] + list(fields)
                db.execute(f"INSERT INTO files ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", (name,) + tuple(fields.values()))

    def files(self) -> List[Dict[str, Any]]:
        with self._lock:
            out = []
            for r in self._db.execute("SELECT * FROM files ORDER BY rowid").fetchall():
                d = dict(r)
                d["needs_mapping"] = json.loads(d["needs_mapping"]) if d.get("needs_mapping") else None
                out.append(d)
            return out

    # ---- depictions ----------------------------------------------------------------------------------------
    def depictions(self, names: Sequence[str]) -> Dict[str, Any]:
        if not names:
            return {}
        with self._lock:
            rows = self._db.execute(f"SELECT name, drawing FROM depictions WHERE name IN ({', '.join('?' * len(names))})", tuple(names)).fetchall()
        return {r[0]: (json.loads(r[1]) if r[1] else None) for r in rows}

    def set_depictions(self, drawings: Dict[str, Any]) -> None:
        with self._write() as db:
            db.executemany("INSERT OR REPLACE INTO depictions VALUES (?, ?)",
                           [(n, json.dumps(d) if d is not None else None) for n, d in drawings.items()])

    # ---- the funnel --------------------------------------------------------------------------------------------
    def funnel(self) -> Dict[str, Any]:
        with self._lock:
            valid = self._db.execute("SELECT COUNT(*) FROM ligands").fetchone()[0]
            duplicates = self._db.execute("SELECT COUNT(*) FROM ligands WHERE duplicate_of IS NOT NULL").fetchone()[0]
            selected = self._db.execute("SELECT COUNT(*) FROM ligands WHERE selected=1").fetchone()[0]
            problems = self._db.execute("SELECT COUNT(*) FROM problems").fetchone()[0]
            salts = self._db.execute("SELECT COUNT(*) FROM ligands WHERE fragments > 1").fetchone()[0]
            described = self._db.execute("SELECT COUNT(*) FROM ligands WHERE descriptors_state='done'").fetchone()[0]
            pending = self._db.execute("SELECT COUNT(*) FROM ligands WHERE descriptors_state='pending'").fetchone()[0]
        return {"read": valid + problems, "valid": valid, "problems": problems, "unique": valid - duplicates,
                "duplicates": duplicates, "selected": selected, "salts": salts, "described": described, "pending": pending}

    _KEY_ROWS = "SELECT seq, name, canonical, smiles, sequence, format, files FROM ligands ORDER BY seq"

    def _file_fingerprint(self, row: Any) -> Optional[str]:
        """The fingerprint of a supplied PDBQT row's staged file; None when the row names no file or the file cannot be read."""
        try:
            files = json.loads(row["files"]) if row["files"] else {}
            return pdbqt_fingerprint((self.path.parent / files["pdbqt"]).read_bytes())
        except (KeyError, TypeError, ValueError, OSError):
            return None

    def mark_duplicates(self) -> int:
        """Rows that repeat an earlier row point at the first one and leave the selection (`duplicate_of`, `selected=0`).

        What a repeat is depends on what is docked. Ligandry prepares a SMILES, a sequence or a structure file itself, so
        entries with the same canonical structure (or sequence) are one molecule and the first is kept. A supplied PDBQT is
        docked as it is: the file is the molecule, so files that share a structure and differ in atom types or charges are
        separate molecules, and only files with the same content (`pdbqt_fingerprint`) repeat each other. A file and a
        structure never repeat each other, and a file that cannot be read is never a repeat: nothing shows that it is one.
        The marks are recomputed from scratch each time, and the rule that made them is kept (`DUPLICATES_RULE`), so a set made
        before files were compared by content can say that its marks were not.
        """
        with self._lock:
            rows = self._db.execute(self._KEY_ROWS).fetchall()
        fingerprints = {r["name"]: self._file_fingerprint(r) for r in rows if r["format"] == "pdbqt"}      # file reads: no lock held
        with self._write() as db:
            rows = db.execute(self._KEY_ROWS).fetchall()                          # read again: a row added meanwhile is not missed
            first: Dict[str, str] = {}
            dupes = []
            for r in rows:
                if r["format"] == "pdbqt":
                    fingerprint = fingerprints[r["name"]] if r["name"] in fingerprints else self._file_fingerprint(r)
                    key = ("pdbqt:" + fingerprint) if fingerprint else None
                else:
                    key = structure_key(r["canonical"], r["sequence"], r["smiles"])
                if not key:
                    continue
                if key in first:
                    dupes.append((first[key], r["name"]))
                else:
                    first[key] = r["name"]
            # a row that stops being a repeat is selected again, unless the user rejected its salt: that choice stays
            db.execute("UPDATE ligands SET duplicate_of=NULL, selected=CASE WHEN salt_choice='reject' THEN 0 ELSE 1 END "
                       "WHERE duplicate_of IS NOT NULL")
            db.executemany("UPDATE ligands SET duplicate_of=?, selected=0 WHERE name=?", dupes)
            db.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", ("duplicates_rule", json.dumps(DUPLICATES_RULE)))
        return len(dupes)
