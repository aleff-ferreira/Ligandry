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
import math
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
CREATE TABLE IF NOT EXISTS run_names (run_id TEXT PRIMARY KEY, names TEXT);
"""
_RUN_COLUMNS = {"plan_id": "TEXT", "plan_hash": "TEXT", "record": "TEXT", "notes": "TEXT", "tags": "TEXT",
                "paused": "INTEGER DEFAULT 0", "stage": "TEXT", "epoch": "INTEGER DEFAULT 0", "meta": "TEXT",
                "updated": "REAL", "interrupted": "INTEGER DEFAULT 0", "starred": "INTEGER DEFAULT 0",
                "draft_id": "TEXT", "record_hash": "TEXT", "is_example": "INTEGER DEFAULT 0",
                "is_trust_check": "INTEGER DEFAULT 0", "replicate_group": "TEXT", "started": "REAL"}
_RESULT_COLUMNS = {"meta": "TEXT", "key": "TEXT", "code": "TEXT", "batch": "INTEGER", "flex": "TEXT", "raw": "TEXT"}
_JSON_RUN = ("config", "record", "tags", "meta")
RECONCILE_REASON = "found running with no process when the server started"
RECONCILE_REASON_QUEUED = "found queued with no process: it was created but never started"


def result_key(run_id: str, engine: str, ligand: str) -> str:
    """Opaque, lowercase, stable id of a result row; pose ids are `<key>-<n>` (UX_SPEC 11.1 rule 4)."""
    return hashlib.sha1(f"{run_id}|{engine}|{ligand}".encode()).hexdigest()[:16]


def _loads(text: Optional[str], default: Any) -> Any:
    return json.loads(text) if text else default


def worked_seconds(run: Dict[str, Any]) -> Optional[float]:
    """How long a screen has worked, in seconds, across its sessions.

    What its campaigns measured with a monotonic clock (`meta.active_s`, pauses and the days between sessions left out).
    A screen from before that was measured left only two wall-clock stamps: when it ended (done, failed or stopped) the
    time from its first start to its finish is the one figure it has (it counts pauses and a clock step, and is stale for a
    screen that was continued); an interrupted one has no trustworthy finish. None when there is nothing to say."""
    measured = (run.get("meta") or {}).get("active_s")
    if isinstance(measured, (int, float)) and not isinstance(measured, bool):
        return round(float(measured), 1)
    started, finished = run.get("started") or (run.get("meta") or {}).get("started"), run.get("finished")
    if run.get("status") in TERMINAL and started and finished and finished >= started:
        return round(finished - started, 1)
    return None


class RunStore:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = Path(path)
        self._db = sqlite3.connect(path, check_same_thread=False, timeout=5.0)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        with self._lock:
            self._write_ahead_log()
            self._db.execute("PRAGMA synchronous=NORMAL")
            self._db.execute("PRAGMA busy_timeout=5000")
            self._db.executescript(SCHEMA)
            self._ensure_columns("runs", _RUN_COLUMNS)
            self._ensure_columns("results", _RESULT_COLUMNS)
            self._db.execute("CREATE INDEX IF NOT EXISTS results_run_status ON results(run_id, status)")
            self._db.execute("CREATE INDEX IF NOT EXISTS results_run_key ON results(run_id, key)")
            self._db.commit()
            newest = self._db.execute("SELECT MAX(created) AS t FROM runs").fetchone()
            self._last_created = float(newest["t"] or 0.0)

    def _write_ahead_log(self) -> None:
        """Switch the file to WAL, which stays in the file: the first opener does it, and several first openers racing to do so
        get 'database is locked' from this pragma without the busy timeout waiting for them. Retry briefly; once WAL is on,
        the pragma only reads it. Any other failure is raised at once."""
        for attempt in range(40):
            try:
                self._db.execute("PRAGMA journal_mode=WAL")
                return
            except sqlite3.OperationalError as exc:
                if "locked" not in str(exc).lower() or attempt == 39:
                    raise
                time.sleep(0.05)

    def close(self) -> None:
        with self._lock:
            self._db.close()

    def integrity_problems(self, limit: int = 3) -> List[str]:
        """`PRAGMA quick_check`: an empty list when the file is sound, else the first lines SQLite reports about it."""
        found = [str(r[0]) for r in self._rows("PRAGMA quick_check")]
        return [] if found == ["ok"] else found[:limit]

    def _ensure_columns(self, table: str, columns: Dict[str, str]) -> None:
        """Add the columns an older database lacks. SQLite has no ADD COLUMN IF NOT EXISTS, and two openers of the same older
        file (a request thread and a job, each with its own store) both see the column missing: the one that loses the race
        gets 'duplicate column name', which only means the column is there now. Any other failure is still an error."""
        present = {r["name"] for r in self._db.execute(f"PRAGMA table_info({table})")}
        for name, decl in columns.items():
            if name not in present:
                try:
                    self._db.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")
                except sqlite3.OperationalError as exc:
                    if "duplicate column name" not in str(exc).lower():
                        raise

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
                   meta: Optional[Dict[str, Any]] = None, tags: Optional[Sequence[str]] = None,
                   draft_id: Optional[str] = None, is_example: bool = False, is_trust_check: bool = False,
                   replicate_group: Optional[str] = None) -> str:
        run_id = uuid.uuid4().hex[:12]
        with self._lock:
            # The list of screens is newest first by `created`. A wall clock that steps back (a WSL2 host re-syncing its clock
            # does, by seconds) must not put a new screen below an older one: `created` never goes back past the last one.
            now = self._last_created = max(time.time(), self._last_created + 1e-6)
        self._exec("INSERT INTO runs (id, name, status, config, created, finished, plan_id, plan_hash, record, tags, "
                   "paused, stage, epoch, meta, updated, interrupted, draft_id, is_example, is_trust_check, replicate_group) "
                   "VALUES (?,?,?,?,?,NULL,?,?,?,?,0,'queued',?,?,?,0,?,?,?,?)",
                   (run_id, name, "queued", json.dumps(config, default=str), now, plan_id, plan_hash,
                    json.dumps(record, default=str) if record is not None else None, json.dumps(list(tags or [])),
                    int(now), json.dumps(meta or {}, default=str), now, draft_id, int(is_example), int(is_trust_check),
                    replicate_group))
        return run_id

    def set_config(self, run_id: str, config: Dict[str, Any]) -> None:
        """Replace a run's stored configuration (a screen that has copied the files it reads into its own folder points at the copies)."""
        self._exec("UPDATE runs SET config=?, updated=? WHERE id=?", (json.dumps(config, default=str), time.time(), run_id))

    def set_status(self, run_id: str, status: str, when: Optional[float] = None) -> None:
        """`finished` is the end of the session that just ended: set at a terminal status and cleared when the screen runs
        (or waits to run) again, so a continued screen never keeps the finish time of an earlier session. `started` is the
        first time it ran and stays."""
        now = when if when is not None else time.time()
        started = now if status == "running" else None
        if status in TERMINAL:
            finished_sql, finished = "finished=?", now
        elif status in ("running", "queued"):
            finished_sql, finished = "finished=?", None
        else:
            finished_sql, finished = "finished=COALESCE(?, finished)", None
        self._exec(f"UPDATE runs SET status=?, {finished_sql}, started=COALESCE(started, ?), updated=?, interrupted=0 WHERE id=?",
                   (status, finished, started, now, run_id))

    def set_stage(self, run_id: str, stage: str) -> None:
        self._exec("UPDATE runs SET stage=?, updated=? WHERE id=?", (stage, time.time(), run_id))

    def set_paused(self, run_id: str, paused: bool) -> None:
        self._exec("UPDATE runs SET paused=?, updated=? WHERE id=?", (int(paused), time.time(), run_id))

    def set_epoch(self, run_id: str, epoch: int) -> None:
        self._exec("UPDATE runs SET epoch=?, updated=? WHERE id=?", (epoch, time.time(), run_id))

    def set_record(self, run_id: str, record: Dict[str, Any], plan_id: Optional[str] = None,
                   plan_hash: Optional[str] = None, record_hash: Optional[str] = None) -> None:
        self._exec("UPDATE runs SET record=?, plan_id=COALESCE(?, plan_id), plan_hash=COALESCE(?, plan_hash), "
                   "record_hash=COALESCE(?, record_hash), updated=? WHERE id=?",
                   (json.dumps(record, default=str), plan_id, plan_hash, record_hash, time.time(), run_id))

    def finalize_record(self, run_id: str, observed: Dict[str, Any], status: Optional[str] = None,
                        finished: Optional[float] = None) -> Optional[str]:
        """Add the run's observations to its sealed record and (re)compute `record_hash` (canonical JSON, API_CONTRACT
        1.3). With B3's `ligandry.record` installed the contract fields (`effective_seeds`, `timeline`, `failures`,
        receipts summary, `finished_at`) are grown by its `finish` and the hash is its `hash_of`, so the record the
        runner seals is the one `GET /api/runs/{id}/record` answers with, byte for byte. The plan part never changes."""
        from .results import sha256_of
        run = self.get_run(run_id, with_names=False)
        if run is None:
            return None
        record = dict(run.get("record") or {"schema": 1, "run_id": run_id, "legacy": True})
        view = {**run, "status": status or run.get("status"), "finished": finished or run.get("finished") or time.time()}
        try:
            from . import record as record_module
        except ImportError:
            record_module = None
        if record_module is not None:
            try:
                record = record_module.finish(record, view, self.results(run_id))
            except Exception:                                        # noqa: BLE001  a record helper never blocks finishing a run
                pass
        record["observed"] = observed
        record.pop("record_hash", None)
        digest = record_module.hash_of(record) if record_module is not None and hasattr(record_module, "hash_of") else sha256_of(record)
        record["record_hash"] = digest
        self._exec("UPDATE runs SET record=?, record_hash=?, updated=? WHERE id=?",
                   (json.dumps(record, default=str), digest, time.time(), run_id))
        if record_module is not None and hasattr(record_module, "write_record_file"):
            try:
                local_dir = self.path.parent / "runs" / run_id
                rpath = local_dir / "record.json" if local_dir.is_dir() else record_module.record_path(run_id)
                if rpath.parent.is_dir():
                    record_module.write_record_file(rpath, record)
            except OSError:
                pass
        return digest

    def update_meta(self, run_id: str, **patch: Any) -> Dict[str, Any]:
        """Merge `patch` into the run's meta document two levels deep, so `engines={id: {...}}` updates one engine.

        `names` (the safe-name map of every molecule, written once per session and megabytes at 100,000 molecules) is not
        part of the document that every progress tick reads, merges and writes again: it has a row of its own (`run_names`),
        and `get_run` puts it back into `meta["names"]` for the readers that want it. A run from before keeps its inline
        copy until its map is written again."""
        names = patch.pop("names", None)
        with self._lock:
            if names is not None:
                self._db.execute("INSERT OR REPLACE INTO run_names (run_id, names) VALUES (?,?)",
                                 (run_id, json.dumps(names, default=str)))
            row = self._db.execute("SELECT meta FROM runs WHERE id=?", (run_id,)).fetchone()
            meta = _loads(row["meta"], {}) if row else {}
            if names is not None:
                meta.pop("names", None)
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
                  tags: Optional[Sequence[str]] = None, starred: Optional[bool] = None) -> None:
        self._exec("UPDATE runs SET name=COALESCE(?, name), notes=COALESCE(?, notes), tags=COALESCE(?, tags), "
                   "starred=COALESCE(?, starred), updated=? WHERE id=?",
                   (name, notes, json.dumps(list(tags)) if tags is not None else None,
                    None if starred is None else int(starred), time.time(), run_id))

    def delete_run(self, run_id: str) -> None:
        with self._lock:
            for table in ("results", "notices", "rankings", "exports", "run_names", "runs"):
                self._db.execute(f"DELETE FROM {table} WHERE {'id' if table == 'runs' else 'run_id'}=?", (run_id,))
            self._db.commit()

    def get_run(self, run_id: str, with_names: bool = True) -> Optional[Dict[str, Any]]:
        """The run row. `meta["names"]` (the safe-name map) is read back from its own row; callers that only need the rest of
        the document (the runner's own bookkeeping) pass `with_names=False` and do not pay for decoding it."""
        rows = self._rows("SELECT * FROM runs WHERE id=?", (run_id,))
        if not rows:
            return None
        run = self._run_dict(rows[0])
        if with_names:
            stored = self._rows("SELECT names FROM run_names WHERE run_id=?", (run_id,))
            if stored:
                run["meta"]["names"] = _loads(stored[0]["names"], {})
        return run

    def run_ids_for_plan(self, plan_id: str, statuses: Sequence[str] = ("queued", "running")) -> List[str]:
        """Ids of the screens started from this plan that are in one of `statuses`, newest first."""
        marks = ",".join("?" * len(statuses))
        return [r["id"] for r in self._rows(f"SELECT id FROM runs WHERE plan_id=? AND status IN ({marks}) ORDER BY created DESC",
                                            (plan_id, *statuses))]

    def list_runs(self, status: Optional[str] = None, q: Optional[str] = None, tag: Optional[str] = None,
                  limit: Optional[int] = None, offset: int = 0, starred: Optional[bool] = None) -> List[Dict[str, Any]]:
        rows = [self._run_dict(r) for r in self._rows("SELECT * FROM runs ORDER BY created DESC")]
        if status:
            wanted = set(status.split(","))
            rows = [r for r in rows if r["status"] in wanted or ("interrupted" in wanted and r["interrupted"])]
        if tag:
            rows = [r for r in rows if tag in r["tags"]]
        if starred is not None:
            rows = [r for r in rows if r["starred"] == starred]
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
        d["starred"] = bool(d.get("starred"))
        d["is_example"] = bool(d.get("is_example"))
        d["is_trust_check"] = bool(d.get("is_trust_check"))
        d["epoch"] = int(d.get("epoch") or 0)
        return d

    def reconcile_interrupted(self, active: Iterable[str], *, recover_exports: bool = True) -> List[str]:
        """Runs left `running` or `queued` by a process that no longer exists become `interrupted` (UX_SPEC 6.1 and
        Home rule 4: the status the page shows with Continue), with the `interrupted` flag set and `meta.reconciled`
        (API_CONTRACT 8.3: `{at, from, to, reason}`), so a snapshot never claims work that no process is doing."""
        live = set(active)
        changed = []
        for row in self._rows("SELECT id, status FROM runs WHERE status IN ('running', 'queued')"):
            if row["id"] not in live:
                now = time.time()
                # `finished` of a screen that was running is stale by definition (a continue clears it, and an older database
                # may still carry the one of an earlier session): it is stamped with the time the screen was found.
                self._exec("UPDATE runs SET status='interrupted', interrupted=1, paused=0, finished=?, "
                           "updated=? WHERE id=?", (now, now, row["id"]))
                self.update_meta(row["id"], reconciled={"at": now, "from": row["status"], "to": "interrupted",
                                                        "reason": RECONCILE_REASON_QUEUED if row["status"] == "queued" else RECONCILE_REASON},
                                 stopping=False)
                changed.append(row["id"])
        if recover_exports:
            for exp in self._rows("SELECT id FROM exports WHERE status='building'"):
                now = time.time()
                self._exec("UPDATE exports SET status='failed', result=?, finished=COALESCE(finished, ?) WHERE id=?",
                           (json.dumps({"error": RECONCILE_REASON}), now, exp["id"]))
        return changed

    # ---- results -------------------------------------------------------------------------------
    def save_result(self, run_id: str, res: Result, batch: Optional[int] = None,
                    flex: Optional[Dict[str, Any]] = None, status: Optional[str] = None) -> Dict[str, Any]:
        """Persist one (ligand, engine) result. Non-numeric extras (the engine's `_details`) go to `meta`."""
        extras = dict(res.extras or {})
        details = extras.pop("_details", None) or {}
        numeric = {k: float(v) for k, v in extras.items()
                   if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))}
        details.update({k: (str(v) if isinstance(v, float) and not math.isfinite(v) else v)
                        for k, v in extras.items() if k not in numeric})
        score = res.score
        error = res.error
        code = details.get("code")
        if score is not None and (not isinstance(score, (int, float)) or isinstance(score, bool) or not math.isfinite(float(score))):
            details["nonfinite_score"] = str(score)
            score = None
            error = error or "non-finite score reported by engine"
            if not code:
                code = "NONFINITE_SCORE"
        if status is None:
            status = "failed" if error or score is None else "done"
        raw = details.get("raw")
        if raw is None and status == "failed" and code in ("ADG-REFUSED", "ENGINE_EXIT"):
            raw = error                                                # the engine's own lines, verbatim
        row = {"run_id": run_id, "ligand": res.ligand, "engine": res.engine, "status": status, "score": score,
               "direction": res.score_direction, "extras": numeric, "pose_path": str(res.pose_path) if res.pose_path else None,
               "error": error, "updated": time.time(), "meta": details,
               "key": result_key(run_id, res.engine, res.ligand), "code": code, "batch": batch, "flex": flex or {}, "raw": raw}
        self._exec("INSERT OR REPLACE INTO results (run_id, ligand, engine, status, score, direction, extras, pose_path, "
                   "error, updated, meta, key, code, batch, flex, raw) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (run_id, res.ligand, res.engine, status, score, res.score_direction, json.dumps(numeric, allow_nan=False),
                    row["pose_path"], error, row["updated"], json.dumps(details, default=str), row["key"], code,
                    batch, json.dumps(flex or {}, default=str), raw))
        return row

    def mark_skipped(self, run_id: str, ligand: str, engine: str, reason: str, code: str = "SKIPPED") -> None:
        """A (ligand, engine) pair that was not attempted by choice or by rule: visible in the ledger, never a count only."""
        self.save_result(run_id, Result(ligand, engine, error=reason, extras={"_details": {"code": code}}), status="skipped")

    def counts(self, run_id: str) -> Dict[str, int]:
        """{'done': n, 'failed': m, 'skipped': k} for a run, computed in SQL (API_CONTRACT 8.3: `skipped` is always there)."""
        out = {"done": 0, "failed": 0, "skipped": 0}
        for r in self._rows("SELECT status, COUNT(*) AS n FROM results WHERE run_id=? GROUP BY status", (run_id,)):
            out[r["status"]] = r["n"]
        return out

    def counts_by_engine(self, run_id: str) -> Dict[str, Dict[str, int]]:
        out: Dict[str, Dict[str, int]] = {}
        for r in self._rows("SELECT engine, status, COUNT(*) AS n FROM results WHERE run_id=? GROUP BY engine, status",
                            (run_id,)):
            out.setdefault(r["engine"], {"done": 0, "failed": 0, "skipped": 0})[r["status"]] = r["n"]
        return out

    # ---- what the run document needs from the rows, without loading them ----------------------------------------------
    def invalid_count(self, run_id: str) -> int:
        """Rows whose score the engine contradicted (`flex.valid` is false), counted in SQL."""
        row = self._rows("SELECT COUNT(*) AS n FROM results WHERE run_id=? AND json_extract(flex, '$.valid') = 0", (run_id,))[0]
        return int(row["n"])

    def free_bonds(self, run_id: str) -> List[int]:
        """The written free-bond count of every row that has one, sorted."""
        return sorted(int(r["fb"]) for r in self._rows(
            "SELECT json_extract(flex, '$.free_bonds') AS fb FROM results WHERE run_id=? "
            "AND json_type(flex, '$.free_bonds') IN ('integer', 'real')", (run_id,)))

    def effective_seeds(self, run_id: str) -> Dict[str, List[int]]:
        """Engine -> the integer seeds its rows report, in the order the rows (by molecule, then engine) first show them."""
        out: Dict[str, List[int]] = {}
        for r in self._rows("SELECT engine, json_extract(meta, '$.seeds') AS seeds FROM results WHERE run_id=? "
                            "AND json_type(meta, '$.seeds') = 'array' ORDER BY ligand, engine", (run_id,)):
            for seed in _loads(r["seeds"], []):
                if isinstance(seed, int) and seed not in out.setdefault(r["engine"], []):
                    out[r["engine"]].append(seed)
        return out

    def ligands_with_results(self, run_id: str, engine: str) -> set:
        """The molecules that have a result row (of any status) for `engine`."""
        return {r["ligand"] for r in self._rows("SELECT ligand FROM results WHERE run_id=? AND engine=?", (run_id, engine))}

    def first_done(self, run_id: str, engine: str) -> Optional[Dict[str, Any]]:
        """The first finished row of an engine by molecule name (what labels the score), or None."""
        rows = self._rows("SELECT * FROM results WHERE run_id=? AND engine=? AND status='done' ORDER BY ligand LIMIT 1",
                          (run_id, engine))
        return self._result_dict(rows[0]) if rows else None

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

    def ligand_names(self, run_id: str) -> List[str]:
        return [r["ligand"] for r in self._rows("SELECT DISTINCT ligand FROM results WHERE run_id=? ORDER BY ligand", (run_id,))]

    def results_version(self, run_id: str) -> tuple:
        """(row count, newest update, sum of the updates) of a run's results: a cheap key for caching the shaped table. A result saved again
        gets a new stamp, which moves the sum even when a wall clock that stepped back keeps it from being the newest."""
        row = self._rows("SELECT COUNT(*) AS n, MAX(updated) AS t, SUM(updated) AS s FROM results WHERE run_id=?", (run_id,))[0]
        return int(row["n"]), row["t"], row["s"]

    def notices_version(self, run_id: str) -> tuple:
        """(count, newest sequence number) of a run's notices: the shaped table lists them, so its cache key has to move with them."""
        row = self._rows("SELECT COUNT(*) AS n, COALESCE(MAX(seq), 0) AS m FROM notices WHERE run_id=?", (run_id,))[0]
        return int(row["n"]), int(row["m"])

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

    def list_exports(self, run_id: str) -> List[Dict[str, Any]]:
        out = []
        for r in self._rows("SELECT * FROM exports WHERE run_id=? ORDER BY created DESC", (run_id,)):
            d = dict(r)
            d["request"], d["result"] = _loads(d["request"], {}), _loads(d["result"], {})
            out.append(d)
        return out

    def get_export(self, export_id: str) -> Optional[Dict[str, Any]]:
        rows = self._rows("SELECT * FROM exports WHERE id=?", (export_id,))
        if not rows:
            return None
        d = dict(rows[0])
        d["request"], d["result"] = _loads(d["request"], {}), _loads(d["result"], {})
        return d
