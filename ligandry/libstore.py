"""The paged store of one molecule set: SQLite, so a 100,000-row set pages in milliseconds (UX_SPEC 11.2, 4.3).

`library.json` used to hold every ligand and was re-read per request (9.4 MB at 100,000 rows [N api-map 3.3]).
Now `set.sqlite` holds the rows, the intake problems and the per-file results; `library.json` keeps only the summary.

Cursor pagination is keyset-based (`sort column, seq`), so a page costs the same at row 1 and row 90,000; the cursor
is opaque to clients. Filters are a small fixed vocabulary (`selected:true`, `role:control_binder`, `flag:SALT`,
`format:smi`, `is_3d:true`, `duplicate:false`, `described:true`), `q` matches name or SMILES.
"""

from __future__ import annotations

import base64
import json
import sqlite3
import threading
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS ligands (
  seq INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE, name_as_given TEXT, smiles TEXT, smiles_as_written TEXT, sequence TEXT, format TEXT,
  files TEXT, is_3d INTEGER, source_file TEXT, line INTEGER,
  canonical TEXT, fragments INTEGER, largest TEXT, duplicate_of TEXT, selected INTEGER NOT NULL DEFAULT 1,
  role TEXT, tags TEXT NOT NULL DEFAULT '[]',
  mw REAL, heavy_atoms INTEGER, rotatable_bonds INTEGER, hbd INTEGER, hba INTEGER, logp REAL, charge INTEGER, formula TEXT,
  flags TEXT NOT NULL DEFAULT '[]', descriptors_state TEXT NOT NULL DEFAULT 'pending', descriptors_note TEXT,
  provenance TEXT, pdbqt_audit TEXT);
CREATE INDEX IF NOT EXISTS ligands_selected ON ligands(selected, seq);
CREATE TABLE IF NOT EXISTS problems (
  seq INTEGER PRIMARY KEY, source_file TEXT, line INTEGER, name TEXT, text TEXT, reason TEXT, code TEXT, raw TEXT);
CREATE TABLE IF NOT EXISTS files (
  name TEXT PRIMARY KEY, format TEXT, bytes INTEGER, read INTEGER NOT NULL DEFAULT 0, valid INTEGER NOT NULL DEFAULT 0,
  problems INTEGER NOT NULL DEFAULT 0, note TEXT, needs_mapping TEXT);
"""
COLUMNS = ("seq", "name", "name_as_given", "smiles", "smiles_as_written", "sequence", "format", "files", "is_3d",
           "source_file", "line", "canonical", "fragments", "largest", "duplicate_of", "selected", "role", "tags", "mw",
           "heavy_atoms", "rotatable_bonds", "hbd", "hba", "logp", "charge", "formula", "flags", "descriptors_state",
           "descriptors_note", "provenance", "pdbqt_audit")
JSON_COLUMNS = ("files", "tags", "flags", "provenance", "pdbqt_audit")
SORTS = {"seq": "seq", "name": "name", "mw": "mw", "heavy_atoms": "heavy_atoms", "rotatable_bonds": "rotatable_bonds",
         "charge": "charge", "logp": "logp", "line": "line", "hbd": "hbd", "hba": "hba"}
NULL_LAST = 1e300


class StoreError(ValueError):
    """A bad cursor, sort or filter; the message says which."""


def encode_cursor(parts: Sequence[Any]) -> str:
    return base64.urlsafe_b64encode(json.dumps(list(parts)).encode()).decode().rstrip("=")


def decode_cursor(cursor: str) -> List[Any]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        return json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
    except Exception:                                   # noqa: BLE001  any malformed cursor is one error
        raise StoreError("The page cursor is not one this set handed out.") from None


class LibStore:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._db = sqlite3.connect(self.path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        with self._lock:
            self._db.executescript("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;" + SCHEMA)

    def close(self) -> None:
        with self._lock:
            self._db.close()

    # ---- meta ---------------------------------------------------------------------------------------
    def set_meta(self, key: str, value: Any) -> None:
        with self._lock:
            self._db.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", (key, json.dumps(value)))
            self._db.commit()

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
        with self._lock:
            self._db.executemany(sql, encoded)
            self._db.commit()
        return len(encoded)

    def update(self, name: str, **fields: Any) -> None:
        self.update_many([(name, fields)])

    def update_many(self, updates: Iterable[Tuple[str, Dict[str, Any]]]) -> None:
        groups: Dict[Tuple[str, ...], List[tuple]] = {}
        for name, fields in updates:
            enc = {k: (json.dumps(v) if k in JSON_COLUMNS and not isinstance(v, str) else v) for k, v in fields.items()}
            keys = tuple(sorted(enc))
            groups.setdefault(keys, []).append(tuple(enc[k] for k in keys) + (name,))
        with self._lock:
            for keys, params in groups.items():
                self._db.executemany(f"UPDATE ligands SET {', '.join(f'{k}=?' for k in keys)} WHERE name=?", params)
            self._db.commit()

    def delete(self, names: Iterable[str]) -> None:
        with self._lock:
            self._db.executemany("DELETE FROM ligands WHERE name=?", [(n,) for n in names])
            self._db.commit()

    def rename(self, old: str, new: str) -> None:
        with self._lock:
            self._db.execute("UPDATE ligands SET name=? WHERE name=?", (new, old))
            self._db.execute("UPDATE ligands SET duplicate_of=? WHERE duplicate_of=?", (new, old))
            self._db.commit()

    def get(self, name: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._db.execute("SELECT * FROM ligands WHERE name=?", (name,)).fetchone()
        return self._decode(row) if row else None

    def rows(self, where: str = "", params: Sequence[Any] = ()) -> List[Dict[str, Any]]:
        with self._lock:
            cur = self._db.execute(f"SELECT * FROM ligands {('WHERE ' + where) if where else ''} ORDER BY seq", tuple(params))
            return [self._decode(r) for r in cur.fetchall()]

    def count(self, where: str = "", params: Sequence[Any] = ()) -> int:
        with self._lock:
            return self._db.execute(f"SELECT COUNT(*) FROM ligands {('WHERE ' + where) if where else ''}", tuple(params)).fetchone()[0]

    def names(self) -> List[str]:
        with self._lock:
            return [r[0] for r in self._db.execute("SELECT name FROM ligands ORDER BY seq").fetchall()]

    # ---- paging ------------------------------------------------------------------------------------------
    @staticmethod
    def _filter_sql(filters: Sequence[str], q: Optional[str]) -> Tuple[List[str], List[Any]]:
        clauses, params = [], []
        for f in filters:
            key, _, value = f.partition(":")
            value = value.strip().lower()
            if key == "selected":
                clauses.append("selected=?")
                params.append(1 if value in ("true", "1", "yes") else 0)
            elif key == "role":
                if value in ("none", "", "null"):
                    clauses.append("role IS NULL")
                else:
                    clauses.append("role=?")
                    params.append(value)
            elif key == "flag":
                clauses.append("flags LIKE ?")
                params.append(f'%"{value.upper()}"%')
            elif key == "format":
                clauses.append("format=?")
                params.append(value)
            elif key == "is_3d":
                clauses.append("is_3d=?")
                params.append(1 if value in ("true", "1", "yes") else 0)
            elif key == "duplicate":
                clauses.append("duplicate_of IS NOT NULL" if value in ("true", "1", "yes") else "duplicate_of IS NULL")
            elif key == "described":
                clauses.append("descriptors_state='done'" if value in ("true", "1", "yes") else "descriptors_state!='done'")
            elif key == "tag":
                clauses.append("tags LIKE ?")
                params.append(f'%"{value}"%')
            elif key in ("mw_max", "heavy_atoms_max", "rotatable_bonds_max", "mw_min", "heavy_atoms_min", "rotatable_bonds_min"):
                col, _, bound = key.rpartition("_")
                try:
                    num = float(value)
                except ValueError:
                    raise StoreError(f"The filter {f} needs a number.")
                clauses.append(f"{col} {'<=' if bound == 'max' else '>='} ?")
                params.append(num)
            else:
                raise StoreError(f"Unknown filter '{key}'. Filters: selected, role, flag, format, is_3d, duplicate, described, tag, "
                                 "mw_min/max, heavy_atoms_min/max, rotatable_bonds_min/max.")
        if q:
            like = f"%{q}%"
            clauses.append("(name LIKE ? OR smiles LIKE ? OR sequence LIKE ? OR name_as_given LIKE ?)")
            params += [like, like, like, like]
        return clauses, params

    def page(self, cursor: Optional[str] = None, limit: int = 100, sort: str = "seq", filters: Sequence[str] = (),
             q: Optional[str] = None) -> Dict[str, Any]:
        """One page: `rows`, `next_cursor` (None at the end), `total` of the filtered set, `total_is_estimate` False."""
        limit = max(1, min(int(limit), 1000))
        desc = sort.startswith("-")
        key = sort.lstrip("-")
        if key not in SORTS:
            raise StoreError(f"Unknown sort '{key}'. Sorts: {', '.join(SORTS)}.")
        col = SORTS[key]
        clauses, params = self._filter_sql(filters, q)
        sort_expr = "seq" if col == "seq" else f"COALESCE({col}, {NULL_LAST})" if col != "name" else "name"
        order = "DESC" if desc else "ASC"
        if cursor:
            parts = decode_cursor(cursor)
            if len(parts) != 3 or parts[0] != sort:
                raise StoreError("The page cursor belongs to a different sort order.")
            cmp = "<" if desc else ">"
            if col == "seq":
                clauses.append(f"seq {cmp} ?")
                params.append(parts[2])
            else:
                clauses.append(f"({sort_expr}, seq) {cmp} (?, ?)")
                params += [parts[1], parts[2]]
        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        sql = (f"SELECT * FROM ligands {where} ORDER BY {sort_expr} {order}, seq {order} LIMIT ?")
        with self._lock:
            rows = [self._decode(r) for r in self._db.execute(sql, tuple(params) + (limit + 1,)).fetchall()]
            base_clauses, base_params = self._filter_sql(filters, q)
            total = self._db.execute(f"SELECT COUNT(*) FROM ligands {('WHERE ' + ' AND '.join(base_clauses)) if base_clauses else ''}",
                                     tuple(base_params)).fetchone()[0]
        next_cursor = None
        if len(rows) > limit:
            rows = rows[:limit]
            last = rows[-1]
            value = last["seq"] if col == "seq" else (last["name"] if col == "name" else (last[col] if last[col] is not None else NULL_LAST))
            next_cursor = encode_cursor([sort, value, last["seq"]])
        return {"rows": rows, "next_cursor": next_cursor, "total": total, "total_is_estimate": False, "limit": limit, "sort": sort}

    # ---- problems and files -------------------------------------------------------------------------------
    def add_problems(self, problems: Iterable[Dict[str, Any]]) -> None:
        with self._lock:
            self._db.executemany("INSERT INTO problems (source_file, line, name, text, reason, code, raw) VALUES (?,?,?,?,?,?,?)",
                                 [(p.get("file"), p.get("line"), p.get("name"), (p.get("text") or "")[:500], p.get("reason"),
                                   p.get("code"), (p.get("raw") or "")[:1000]) for p in problems])
            self._db.commit()

    def problems(self, limit: Optional[int] = None, offset: int = 0) -> List[Dict[str, Any]]:
        with self._lock:
            sql = "SELECT * FROM problems ORDER BY seq" + (f" LIMIT {int(limit)} OFFSET {int(offset)}" if limit else "")
            return [dict(r) for r in self._db.execute(sql).fetchall()]

    def problem_count(self) -> int:
        with self._lock:
            return self._db.execute("SELECT COUNT(*) FROM problems").fetchone()[0]

    def problem_codes(self) -> Dict[str, int]:
        with self._lock:
            return {r[0] or "": r[1] for r in self._db.execute("SELECT code, COUNT(*) FROM problems GROUP BY code").fetchall()}

    def set_file(self, name: str, **fields: Any) -> None:
        with self._lock:
            row = self._db.execute("SELECT name FROM files WHERE name=?", (name,)).fetchone()
            if fields.get("needs_mapping") is not None and not isinstance(fields["needs_mapping"], str):
                fields["needs_mapping"] = json.dumps(fields["needs_mapping"])
            if row:
                self._db.execute(f"UPDATE files SET {', '.join(f'{k}=?' for k in fields)} WHERE name=?", tuple(fields.values()) + (name,))
            else:
                cols = ["name"] + list(fields)
                self._db.execute(f"INSERT INTO files ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", (name,) + tuple(fields.values()))
            self._db.commit()

    def files(self) -> List[Dict[str, Any]]:
        with self._lock:
            out = []
            for r in self._db.execute("SELECT * FROM files ORDER BY rowid").fetchall():
                d = dict(r)
                d["needs_mapping"] = json.loads(d["needs_mapping"]) if d.get("needs_mapping") else None
                out.append(d)
            return out

    # ---- the funnel --------------------------------------------------------------------------------------------
    def funnel(self) -> Dict[str, int]:
        with self._lock:
            valid = self._db.execute("SELECT COUNT(*) FROM ligands").fetchone()[0]
            duplicates = self._db.execute("SELECT COUNT(*) FROM ligands WHERE duplicate_of IS NOT NULL").fetchone()[0]
            selected = self._db.execute("SELECT COUNT(*) FROM ligands WHERE selected=1").fetchone()[0]
            problems = self._db.execute("SELECT COUNT(*) FROM problems").fetchone()[0]
        return {"read": valid + problems, "valid": valid, "problems": problems, "unique": valid - duplicates,
                "duplicates": duplicates, "selected": selected}

    def mark_duplicates(self) -> int:
        """Rows whose canonical structure (or sequence) was seen earlier point at the first one and leave the selection."""
        with self._lock:
            rows = self._db.execute("SELECT seq, name, canonical, sequence FROM ligands ORDER BY seq").fetchall()
            first: Dict[str, str] = {}
            dupes = []
            for r in rows:
                key = r["canonical"] or (("seq:" + r["sequence"]) if r["sequence"] else None)
                if not key:
                    continue
                if key in first:
                    dupes.append((first[key], r["name"]))
                else:
                    first[key] = r["name"]
            self._db.executemany("UPDATE ligands SET duplicate_of=?, selected=0 WHERE name=?", dupes)
            self._db.commit()
        return len(dupes)
