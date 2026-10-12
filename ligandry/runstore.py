"""SQLite persistence for runs and per-(ligand, engine) results. Enables resume after a crash."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from .engines.base import Result

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, name TEXT, status TEXT, config TEXT, created REAL, finished REAL);
CREATE TABLE IF NOT EXISTS results (
  run_id TEXT, ligand TEXT, engine TEXT, status TEXT, score REAL, direction TEXT,
  extras TEXT, pose_path TEXT, error TEXT, updated REAL,
  PRIMARY KEY (run_id, ligand, engine));
"""


class RunStore:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        with self._lock:
            self._db.executescript(SCHEMA)

    def _exec(self, sql: str, args: tuple = ()) -> sqlite3.Cursor:
        with self._lock:
            cur = self._db.execute(sql, args)
            self._db.commit()
            return cur

    def create_run(self, name: str, config: Dict[str, Any]) -> str:
        run_id = uuid.uuid4().hex[:12]
        self._exec("INSERT INTO runs VALUES (?,?,?,?,?,NULL)",
                   (run_id, name, "queued", json.dumps(config, default=str), time.time()))
        return run_id

    def set_status(self, run_id: str, status: str) -> None:
        done = time.time() if status in ("done", "failed", "stopped") else None
        self._exec("UPDATE runs SET status=?, finished=COALESCE(?, finished) WHERE id=?", (status, done, run_id))

    def get_run(self, run_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
        return self._run_dict(row) if row else None

    def list_runs(self) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self._db.execute("SELECT * FROM runs ORDER BY created DESC").fetchall()
        return [self._run_dict(r) for r in rows]

    @staticmethod
    def _run_dict(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        d["config"] = json.loads(d["config"])
        return d

    def save_result(self, run_id: str, res: Result) -> None:
        status = "failed" if res.error or res.score is None else "done"
        self._exec("INSERT OR REPLACE INTO results VALUES (?,?,?,?,?,?,?,?,?,?)",
                   (run_id, res.ligand, res.engine, status, res.score, res.score_direction,
                    json.dumps(res.extras), str(res.pose_path) if res.pose_path else None, res.error, time.time()))

    def done_pairs(self, run_id: str) -> set:
        with self._lock:
            rows = self._db.execute("SELECT ligand, engine FROM results WHERE run_id=? AND status='done'",
                                    (run_id,)).fetchall()
        return {(r["ligand"], r["engine"]) for r in rows}

    def results(self, run_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self._db.execute("SELECT * FROM results WHERE run_id=?", (run_id,)).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["extras"] = json.loads(d["extras"] or "{}")
            out.append(d)
        return out

    def score_table(self, run_id: str) -> Dict[str, Dict[str, Optional[float]]]:
        """ligand -> {'<engine>.score': v, '<engine>.<extra>': v} for the consensus layer."""
        table: Dict[str, Dict[str, Optional[float]]] = {}
        for r in self.results(run_id):
            row = table.setdefault(r["ligand"], {})
            if r["status"] != "done":
                row.setdefault(f"{r['engine']}.score", None)
                continue
            row[f"{r['engine']}.score"] = r["score"]
            for k, v in r["extras"].items():
                row[f"{r['engine']}.{k}"] = v
        return table
