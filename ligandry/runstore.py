"""SQLite persistence for runs, per-(ligand, engine) results, notices, saved rankings and export jobs.

The run row is the snapshot the interface rebuilds from (UX_SPEC 6.1): status, stage, the paused flag, the
`meta` document (expected totals, per-engine state, seeds, versions, host and GPU, funnel, safe-name map,
`last_event_seq`, `epoch`) and the sealed record. Result rows keep numeric `extras` apart from the engine's
structured `meta` (seeds, stop reason, notices) so the consensus table stays numeric. Existing databases are
migrated in place by adding the missing columns.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence

from .engines.base import Result

TERMINAL = ("done", "failed", "stopped")
SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, name TEXT, status TEXT, config TEXT, created REAL, finished REAL);
CREATE TABLE IF NOT EXISTS results (
  run_id TEXT, ligand TEXT, engine TEXT, status TEXT, score REAL, direction TEXT,
  extras TEXT, pose_path TEXT, error TEXT, updated REAL,
  PRIMARY KEY (run_id, ligand, engine));
CREATE TABLE IF NOT EXISTS notices (
  run_id TEXT, seq INTEGER, id TEXT, severity TEXT, subject_kind TEXT, subject_id TEXT, engine TEXT,
  title TEXT, body TEXT, created REAL, PRIMARY KEY (run_id, seq));
CREATE TABLE IF NOT EXISTS rankings (run_id TEXT PRIMARY KEY, spec TEXT, updated REAL);
CREATE TABLE IF NOT EXISTS exports (
  id TEXT PRIMARY KEY, run_id TEXT, status TEXT, request TEXT, result TEXT, created REAL, finished REAL);
"""
_RUN_COLUMNS = {"plan_id": "TEXT", "plan_hash": "TEXT", "record": "TEXT", "notes": "TEXT", "tags": "TEXT",
                "paused": "INTEGER DEFAULT 0", "stage": "TEXT", "epoch": "INTEGER DEFAULT 0", "meta": "TEXT",
                "updated": "REAL", "interrupted": "INTEGER DEFAULT 0"}
_RESULT_COLUMNS = {"meta": "TEXT", "key": "TEXT", "code": "TEXT", "batch": "INTEGER", "flex": "TEXT"}
_JSON_RUN = ("config", "record", "tags", "meta")


def result_key(run_id: str, engine: str, ligand: str) -> str:
    """Opaque, lowercase, stable id of a result row; pose ids are `<key>-<n>` (UX_SPEC 11.1 rule 4)."""
    return hashlib.sha1(f"{run_id}|{engine}|{ligand}".encode()).hexdigest()[:16]


def _loads(text: Optional[str], default: Any) -> Any:
    return json.loads(text) if text else default


class RunStore:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = Path(path)
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        with self._lock:
            self._db.executescript(SCHEMA)
            self._ensure_columns("runs", _RUN_COLUMNS)
            self._ensure_columns("results", _RESULT_COLUMNS)
            self._db.execute("CREATE INDEX IF NOT EXISTS results_run_status ON results(run_id, status)")
            self._db.execute("CREATE INDEX IF NOT EXISTS results_run_key ON results(run_id, key)")
            self._db.commit()

    def _ensure_columns(self, table: str, columns: Dict[str, str]) -> None:
        present = {r["name"] for r in self._db.execute(f"PRAGMA table_info({table})")}
        for name, decl in columns.items():
            if name not in present:
                self._db.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")

    def _exec(self, sql: str, args: tuple = ()) -> sqlite3.Cursor:
        with self._lock:
            cur = self._db.execute(sql, args)
            self._db.commit()
            return cur

    def _rows(self, sql: str, args: tuple = ()) -> List[sqlite3.Row]:
        with self._lock:
            return self._db.execute(sql, args).fetchall()

    # ---- runs ----------------------------------------------------------------------------------
    def create_run(self, name: str, config: Dict[str, Any], plan_id: Optional[str] = None,
                   plan_hash: Optional[str] = None, record: Optional[Dict[str, Any]] = None,
                   meta: Optional[Dict[str, Any]] = None, tags: Optional[Sequence[str]] = None) -> str:
        run_id = uuid.uuid4().hex[:12]
        now = time.time()
        self._exec("INSERT INTO runs (id, name, status, config, created, finished, plan_id, plan_hash, record, tags, "
                   "paused, stage, epoch, meta, updated, interrupted) VALUES (?,?,?,?,?,NULL,?,?,?,?,0,'queued',?,?,?,0)",
                   (run_id, name, "queued", json.dumps(config, default=str), now, plan_id, plan_hash,
                    json.dumps(record, default=str) if record is not None else None, json.dumps(list(tags or [])),
                    int(now), json.dumps(meta or {}, default=str), now))
        return run_id

    def set_status(self, run_id: str, status: str) -> None:
        done = time.time() if status in TERMINAL else None
        self._exec("UPDATE runs SET status=?, finished=COALESCE(?, finished), updated=?, interrupted=0 WHERE id=?",
                   (status, done, time.time(), run_id))

    def set_stage(self, run_id: str, stage: str) -> None:
        self._exec("UPDATE runs SET stage=?, updated=? WHERE id=?", (stage, time.time(), run_id))

    def set_paused(self, run_id: str, paused: bool) -> None:
        self._exec("UPDATE runs SET paused=?, updated=? WHERE id=?", (int(paused), time.time(), run_id))

    def set_epoch(self, run_id: str, epoch: int) -> None:
        self._exec("UPDATE runs SET epoch=?, updated=? WHERE id=?", (epoch, time.time(), run_id))

    def set_record(self, run_id: str, record: Dict[str, Any], plan_id: Optional[str] = None,
                   plan_hash: Optional[str] = None) -> None:
        self._exec("UPDATE runs SET record=?, plan_id=COALESCE(?, plan_id), plan_hash=COALESCE(?, plan_hash), updated=? "
                   "WHERE id=?", (json.dumps(record, default=str), plan_id, plan_hash, time.time(), run_id))

    def update_meta(self, run_id: str, **patch: Any) -> Dict[str, Any]:
        """Merge `patch` into the run's meta document two levels deep, so `engines={id: {...}}` updates one engine."""
        with self._lock:
            row = self._db.execute("SELECT meta FROM runs WHERE id=?", (run_id,)).fetchone()
            meta = _loads(row["meta"], {}) if row else {}
            for key, value in patch.items():
                if isinstance(value, dict) and isinstance(meta.get(key), dict):
                    merged = dict(meta[key])
                    for sub, subvalue in value.items():
                        if isinstance(subvalue, dict) and isinstance(merged.get(sub), dict):
                            merged[sub] = {**merged[sub], **subvalue}
                        else:
                            merged[sub] = subvalue
                    meta[key] = merged
                else:
                    meta[key] = value
            self._db.execute("UPDATE runs SET meta=?, updated=? WHERE id=?", (json.dumps(meta, default=str), time.time(), run_id))
            self._db.commit()
            return meta

    def patch_run(self, run_id: str, name: Optional[str] = None, notes: Optional[str] = None,
                  tags: Optional[Sequence[str]] = None) -> None:
        self._exec("UPDATE runs SET name=COALESCE(?, name), notes=COALESCE(?, notes), tags=COALESCE(?, tags), updated=? WHERE id=?",
                   (name, notes, json.dumps(list(tags)) if tags is not None else None, time.time(), run_id))

    def delete_run(self, run_id: str) -> None:
        with self._lock:
            for table in ("results", "notices", "rankings", "exports", "runs"):
                self._db.execute(f"DELETE FROM {table} WHERE {'id' if table == 'runs' else 'run_id'}=?", (run_id,))
            self._db.commit()

    def get_run(self, run_id: str) -> Optional[Dict[str, Any]]:
        rows = self._rows("SELECT * FROM runs WHERE id=?", (run_id,))
        return self._run_dict(rows[0]) if rows else None

    def list_runs(self, status: Optional[str] = None, q: Optional[str] = None, tag: Optional[str] = None,
                  limit: Optional[int] = None, offset: int = 0) -> List[Dict[str, Any]]:
        rows = [self._run_dict(r) for r in self._rows("SELECT * FROM runs ORDER BY created DESC")]
        if status:
            rows = [r for r in rows if r["status"] == status]
        if tag:
            rows = [r for r in rows if tag in r["tags"]]
        if q:
            needle = q.lower()
            rows = [r for r in rows if needle in (r["name"] or "").lower() or needle in (r["notes"] or "").lower()
                    or needle in r["id"]]
        return rows[offset: offset + limit] if limit else rows[offset:]

    def count_runs(self, status: Optional[str] = None) -> int:
        rows = self._rows("SELECT COUNT(*) AS n FROM runs" + (" WHERE status=?" if status else ""),
                          (status,) if status else ())
        return int(rows[0]["n"])

    @staticmethod
    def _run_dict(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        d["config"] = _loads(d.get("config"), {})
        d["record"] = _loads(d.get("record"), None)
        d["tags"] = _loads(d.get("tags"), [])
        d["meta"] = _loads(d.get("meta"), {})
        d["paused"] = bool(d.get("paused"))
        d["interrupted"] = bool(d.get("interrupted"))
        d["epoch"] = int(d.get("epoch") or 0)
        return d

    def reconcile_interrupted(self, active: Iterable[str]) -> List[str]:
        """Runs left `running` or `pausing` by a process that no longer exists become `interrupted` (resumable)."""
        live = set(active)
        changed = []
        for row in self._rows("SELECT id, status FROM runs WHERE status IN ('running', 'queued')"):
            if row["id"] not in live:
                self._exec("UPDATE runs SET status='interrupted', interrupted=1, paused=0, updated=? WHERE id=?",
                           (time.time(), row["id"]))
                changed.append(row["id"])
        return changed

    # ---- results -------------------------------------------------------------------------------
    def save_result(self, run_id: str, res: Result, batch: Optional[int] = None,
                    flex: Optional[Dict[str, Any]] = None, status: Optional[str] = None) -> Dict[str, Any]:
        """Persist one (ligand, engine) result. Non-numeric extras (the engine's `_details`) go to `meta`."""
        extras = dict(res.extras or {})
        details = extras.pop("_details", None) or {}
        numeric = {k: v for k, v in extras.items() if isinstance(v, (int, float)) and not isinstance(v, bool)}
        details.update({k: v for k, v in extras.items() if k not in numeric})
        if status is None:
            status = "failed" if res.error or res.score is None else "done"
        code = details.get("code")
        row = {"run_id": run_id, "ligand": res.ligand, "engine": res.engine, "status": status, "score": res.score,
               "direction": res.score_direction, "extras": numeric, "pose_path": str(res.pose_path) if res.pose_path else None,
               "error": res.error, "updated": time.time(), "meta": details,
               "key": result_key(run_id, res.engine, res.ligand), "code": code, "batch": batch, "flex": flex or {}}
        self._exec("INSERT OR REPLACE INTO results (run_id, ligand, engine, status, score, direction, extras, pose_path, "
                   "error, updated, meta, key, code, batch, flex) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (run_id, res.ligand, res.engine, status, res.score, res.score_direction, json.dumps(numeric),
                    row["pose_path"], res.error, row["updated"], json.dumps(details, default=str), row["key"], code,
                    batch, json.dumps(flex or {}, default=str)))
        return row

    def mark_skipped(self, run_id: str, ligand: str, engine: str, reason: str, code: str = "SKIPPED") -> None:
        """A (ligand, engine) pair that was not attempted by choice or by rule: visible in the ledger, never a count only."""
        self.save_result(run_id, Result(ligand, engine, error=reason, extras={"_details": {"code": code}}), status="skipped")

    def counts(self, run_id: str) -> Dict[str, int]:
        """{'done': n, 'failed': m, ...} for a run, computed in SQL."""
        out = {"done": 0, "failed": 0}
        for r in self._rows("SELECT status, COUNT(*) AS n FROM results WHERE run_id=? GROUP BY status", (run_id,)):
            out[r["status"]] = r["n"]
        return out

    def counts_by_engine(self, run_id: str) -> Dict[str, Dict[str, int]]:
        out: Dict[str, Dict[str, int]] = {}
        for r in self._rows("SELECT engine, status, COUNT(*) AS n FROM results WHERE run_id=? GROUP BY engine, status",
                            (run_id,)):
            out.setdefault(r["engine"], {"done": 0, "failed": 0, "skipped": 0})[r["status"]] = r["n"]
        return out

    def done_pairs(self, run_id: str) -> set:
        return {(r["ligand"], r["engine"]) for r in
                self._rows("SELECT ligand, engine FROM results WHERE run_id=? AND status='done'", (run_id,))}

    def settled_pairs(self, run_id: str) -> set:
        """Pairs that need no work on a restart: done, or skipped by choice (a failure is retried)."""
        return {(r["ligand"], r["engine"]) for r in
                self._rows("SELECT ligand, engine FROM results WHERE run_id=? AND status IN ('done', 'skipped')", (run_id,))}

    @staticmethod
    def _result_dict(r: sqlite3.Row) -> Dict[str, Any]:
        d = dict(r)
        d["extras"] = _loads(d.get("extras"), {})
        d["meta"] = _loads(d.get("meta"), {})
        d["flex"] = _loads(d.get("flex"), {})
        return d

    def results(self, run_id: str, engine: Optional[str] = None, ligand: Optional[str] = None,
                statuses: Optional[Sequence[str]] = None) -> List[Dict[str, Any]]:
        sql, args = "SELECT * FROM results WHERE run_id=?", [run_id]
        if engine:
            sql, args = sql + " AND engine=?", args + [engine]
        if ligand is not None:
            sql, args = sql + " AND ligand=?", args + [ligand]
        if statuses:
            sql += " AND status IN (%s)" % ",".join("?" * len(statuses))
            args += list(statuses)
        return [self._result_dict(r) for r in self._rows(sql + " ORDER BY ligand, engine", tuple(args))]

    def results_version(self, run_id: str) -> tuple:
        """(row count, newest update) of a run's results: a cheap key for caching the shaped table."""
        row = self._rows("SELECT COUNT(*) AS n, MAX(updated) AS t FROM results WHERE run_id=?", (run_id,))[0]
        return int(row["n"]), row["t"]

    def result_by_key(self, run_id: str, key: str) -> Optional[Dict[str, Any]]:
        rows = self._rows("SELECT * FROM results WHERE run_id=? AND key=?", (run_id, key))
        return self._result_dict(rows[0]) if rows else None

    def delete_results(self, run_id: str, pairs: Iterable[tuple]) -> int:
        n = 0
        with self._lock:
            for ligand, engine in pairs:
                n += self._db.execute("DELETE FROM results WHERE run_id=? AND ligand=? AND engine=?",
                                      (run_id, ligand, engine)).rowcount
            self._db.commit()
        return n

    def score_table(self, run_id: str) -> Dict[str, Dict[str, Optional[float]]]:
        """ligand -> {'<engine>.score': v, '<engine>.<extra>': v} for the consensus layer (invalid rows count as missing)."""
        table: Dict[str, Dict[str, Optional[float]]] = {}
        for r in self.results(run_id):
            row = table.setdefault(r["ligand"], {})
            if r["status"] != "done" or r["flex"].get("valid") is False:
                row.setdefault(f"{r['engine']}.score", None)
                continue
            row[f"{r['engine']}.score"] = r["score"]
            for k, v in r["extras"].items():
                row[f"{r['engine']}.{k}"] = v
        return table

    # ---- notices, rankings, exports ------------------------------------------------------------
    def add_notice(self, run_id: str, notice: Dict[str, Any], engine: Optional[str] = None) -> int:
        with self._lock:
            row = self._db.execute("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM notices WHERE run_id=?", (run_id,)).fetchone()
            seq = int(row["n"])
            subject = notice.get("subject") or {}
            self._db.execute("INSERT INTO notices VALUES (?,?,?,?,?,?,?,?,?,?)",
                             (run_id, seq, notice.get("id"), notice.get("severity"), subject.get("kind"), subject.get("id"),
                              engine, notice.get("title"), json.dumps(notice, default=str), time.time()))
            self._db.commit()
            return seq

    def notices(self, run_id: str, subject_id: Optional[str] = None) -> List[Dict[str, Any]]:
        sql, args = "SELECT * FROM notices WHERE run_id=?", [run_id]
        if subject_id is not None:
            sql, args = sql + " AND subject_id=?", args + [subject_id]
        out = []
        for r in self._rows(sql + " ORDER BY seq", tuple(args)):
            body = _loads(r["body"], {})
            body.update({"seq": r["seq"], "engine": r["engine"], "created": r["created"]})
            out.append(body)
        return out

    def get_ranking(self, run_id: str) -> Optional[Dict[str, Any]]:
        rows = self._rows("SELECT spec, updated FROM rankings WHERE run_id=?", (run_id,))
        if not rows:
            return None
        return {**_loads(rows[0]["spec"], {}), "updated": rows[0]["updated"]}

    def set_ranking(self, run_id: str, spec: Dict[str, Any]) -> None:
        self._exec("INSERT OR REPLACE INTO rankings VALUES (?,?,?)", (run_id, json.dumps(spec, default=str), time.time()))

    def create_export(self, run_id: str, request: Dict[str, Any]) -> str:
        export_id = uuid.uuid4().hex[:12]
        self._exec("INSERT INTO exports VALUES (?,?,?,?,?,?,NULL)",
                   (export_id, run_id, "building", json.dumps(request, default=str), json.dumps({}), time.time()))
        return export_id

    def update_export(self, export_id: str, status: str, result: Dict[str, Any]) -> None:
        done = time.time() if status in ("ready", "failed") else None
        self._exec("UPDATE exports SET status=?, result=?, finished=COALESCE(?, finished) WHERE id=?",
                   (status, json.dumps(result, default=str), done, export_id))

    def get_export(self, export_id: str) -> Optional[Dict[str, Any]]:
        rows = self._rows("SELECT * FROM exports WHERE id=?", (export_id,))
        if not rows:
            return None
        d = dict(rows[0])
        d["request"], d["result"] = _loads(d["request"], {}), _loads(d["result"], {})
        return d
