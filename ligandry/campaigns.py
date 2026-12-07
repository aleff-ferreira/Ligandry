"""Campaign Matrix orchestration and Engine Applicability Matrix (O9e).

Groups multi-treatment x multi-engine x multi-seed screens under a persistent Campaign entity in SQLite
alongside `RunStore`, deduplicating redundant water-only treatments for sequence-only / protein-only
deep-learning engines (`boltz2`, `dynamicbind`) while executing every distinct water treatment for
coordinate-based engines (`autodock-gpu`, `gnina`, `vina-gpu`).
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from . import replicates as rep_mod
from . import targets
from .results import score_metadata

ENGINE_WATER_SENSITIVITY: Dict[str, Dict[str, str]] = {
    "autodock-gpu": {
        "mode": "water_sensitive",
        "rationale": "Uses prepared receptor coordinates and grid maps; retained waters directly alter pocket sterics and electrostatics.",
    },
    "gnina": {
        "mode": "water_sensitive",
        "rationale": "Scores explicit receptor coordinates; retained waters directly participate in steric, H-bond, and CNN grid terms.",
    },
    "vina-gpu": {
        "mode": "water_sensitive",
        "rationale": "Uses prepared receptor PDBQT coordinates; retained waters directly shape the search pocket.",
    },
    "boltz2": {
        "mode": "sequence_only",
        "rationale": "Boltz-2 reads only the polymer amino-acid sequence and ignores crystallographic waters; duplicate water cells collapse to one run.",
    },
    "dynamicbind": {
        "mode": "protein_only",
        "rationale": "DynamicBind builds inputs from polymer heavy atoms only and strips solvent/cofactors; duplicate water cells collapse to one run.",
    },
    "cellgemma": {
        "mode": "not_used",
        "rationale": "CellGemma predicts a cell's response from the molecule's SMILES and never reads the protein or its waters; duplicate water cells collapse to one run.",
    },
}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_receptor_id TEXT NOT NULL,
  library_id TEXT NOT NULL,
  replicates INTEGER NOT NULL,
  seed_base INTEGER NOT NULL,
  config TEXT NOT NULL,
  created REAL NOT NULL,
  updated REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS campaign_cells (
  campaign_id TEXT NOT NULL,
  cell_id TEXT NOT NULL,
  treatment_id TEXT NOT NULL,
  treatment_label TEXT NOT NULL,
  waters TEXT NOT NULL,
  selected_waters TEXT NOT NULL,
  engine_id TEXT NOT NULL,
  replicate_group TEXT NOT NULL,
  active INTEGER NOT NULL,
  deduplicated_to TEXT,
  rationale TEXT NOT NULL,
  run_ids TEXT NOT NULL,
  variant_info TEXT NOT NULL,
  PRIMARY KEY (campaign_id, cell_id)
);
"""


class CampaignStore:
    def __init__(self, db_path: Path):
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self.path = Path(db_path)
        self._db = sqlite3.connect(self.path, check_same_thread=False, timeout=5.0)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        with self._lock:
            self._db.execute("PRAGMA journal_mode=WAL")
            self._db.execute("PRAGMA busy_timeout=5000")
            self._db.executescript(_SCHEMA)
            self._db.commit()

    def close(self) -> None:
        with self._lock:
            self._db.close()

    def create(self, doc: Dict[str, Any], cells: Sequence[Dict[str, Any]]) -> None:
        now = time.time()
        with self._lock:
            self._db.execute(
                "INSERT INTO campaigns (id, name, base_receptor_id, library_id, replicates, seed_base, config, created, updated) "
                "VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    doc["id"],
                    doc["name"],
                    doc["base_receptor_id"],
                    doc["library_id"],
                    int(doc["replicates"]),
                    int(doc["seed_base"]),
                    json.dumps(doc.get("config") or {}, default=str),
                    now,
                    now,
                ),
            )
            for c in cells:
                self._db.execute(
                    "INSERT INTO campaign_cells (campaign_id, cell_id, treatment_id, treatment_label, waters, selected_waters, "
                    "engine_id, replicate_group, active, deduplicated_to, rationale, run_ids, variant_info) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        doc["id"],
                        c["cell_id"],
                        c["treatment_id"],
                        c["treatment_label"],
                        c["waters"],
                        json.dumps(c.get("selected_waters") or []),
                        c["engine_id"],
                        c["replicate_group"],
                        1 if c["active"] else 0,
                        c.get("deduplicated_to"),
                        c["rationale"],
                        json.dumps(c.get("run_ids") or []),
                        json.dumps(c.get("variant_info") or {}),
                    ),
                )
            self._db.commit()

    def list_campaigns(self) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self._db.execute("SELECT * FROM campaigns ORDER BY created DESC").fetchall()
            return [self._row_to_campaign(r) for r in rows]

    def get_campaign(self, campaign_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._db.execute("SELECT * FROM campaigns WHERE id=?", (campaign_id,)).fetchone()
            if not row:
                return None
            cells = self._db.execute(
                "SELECT * FROM campaign_cells WHERE campaign_id=? ORDER BY rowid ASC", (campaign_id,)
            ).fetchall()
            out = self._row_to_campaign(row)
            out["cells"] = [self._row_to_cell(c) for c in cells]
            return out

    def delete_campaign(self, campaign_id: str) -> bool:
        with self._lock:
            cur = self._db.execute("DELETE FROM campaigns WHERE id=?", (campaign_id,))
            self._db.execute("DELETE FROM campaign_cells WHERE campaign_id=?", (campaign_id,))
            self._db.commit()
            return cur.rowcount > 0

    @staticmethod
    def _row_to_campaign(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        d["config"] = json.loads(d.get("config") or "{}")
        return d

    @staticmethod
    def _row_to_cell(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        d["selected_waters"] = json.loads(d.get("selected_waters") or "[]")
        d["active"] = bool(d.get("active"))
        d["run_ids"] = json.loads(d.get("run_ids") or "[]")
        d["variant_info"] = json.loads(d.get("variant_info") or "{}")
        return d


def applicability_matrix(
    treatments: Sequence[Dict[str, Any]],
    engines: Sequence[str],
    campaign_id: str = "preview",
) -> List[Dict[str, Any]]:
    """Compute which (treatment, engine) cells run independently vs collapse for solvent-insensitive engines."""
    first_cell_for_engine: Dict[str, str] = {}
    cells: List[Dict[str, Any]] = []
    for t in treatments:
        tid = str(t["id"])
        tlabel = str(t.get("label") or tid)
        waters = str(t.get("waters") or "remove")
        sel = [str(w).strip() for w in (t.get("selected_waters") or []) if str(w).strip()]
        for eid in engines:
            cell_id = f"{tid}__{eid}"
            sens = ENGINE_WATER_SENSITIVITY.get(
                eid,
                {
                    "mode": "water_sensitive",
                    "rationale": "Coordinate-based docking engine; distinct water treatment runs separately.",
                },
            )
            insensitive = sens["mode"] in ("sequence_only", "protein_only", "not_used")
            if insensitive and eid in first_cell_for_engine:
                cells.append({
                    "cell_id": cell_id,
                    "treatment_id": tid,
                    "treatment_label": tlabel,
                    "waters": waters,
                    "selected_waters": sel,
                    "engine_id": eid,
                    "replicate_group": f"{campaign_id}:{first_cell_for_engine[eid]}",
                    "active": False,
                    "deduplicated_to": first_cell_for_engine[eid],
                    "sensitivity_mode": sens["mode"],
                    "rationale": sens["rationale"],
                })
            else:
                first_cell_for_engine.setdefault(eid, cell_id)
                cells.append({
                    "cell_id": cell_id,
                    "treatment_id": tid,
                    "treatment_label": tlabel,
                    "waters": waters,
                    "selected_waters": sel,
                    "engine_id": eid,
                    "replicate_group": f"{campaign_id}:{cell_id}",
                    "active": True,
                    "deduplicated_to": None,
                    "sensitivity_mode": sens["mode"],
                    "rationale": sens["rationale"],
                })
    return cells


def preflight_summary(
    treatments: Sequence[Dict[str, Any]],
    engines: Sequence[str],
    replicates: int,
    n_ligands: int,
) -> Dict[str, Any]:
    matrix = applicability_matrix(treatments, engines)
    active = sum(1 for c in matrix if c["active"])
    collapsed = len(matrix) - active
    return {
        "n_treatments": len(treatments),
        "n_engines": len(engines),
        "n_total_cells": len(matrix),
        "n_active_cells": active,
        "n_deduplicated_cells": collapsed,
        "replicates": replicates,
        "n_runs_to_launch": active * replicates,
        "n_ligands": n_ligands,
        "applicability": matrix,
    }


def _overall_status(statuses: Sequence[Optional[str]]) -> str:
    """One word for a set of screens (a cell's runs) or of cells (the campaign): `done` or `failed` when they all are,
    `running` while any is running (or waiting to, next to others), the shared word when they all share one (`stopped`,
    `interrupted`, `queued`), else `partial`. It does not depend on the order a set happens to iterate in."""
    found = {s or "queued" for s in statuses}
    if not found:
        return "queued"
    if len(found) == 1:
        return next(iter(found))
    if "running" in found or "queued" in found:
        return "running"
    return "partial"


def _aggregate_cell_status(runs: Sequence[Dict[str, Any]]) -> str:
    return _overall_status([r.get("status") for r in runs])


def campaign_detail(
    cstore: CampaignStore,
    rstore: Any,
    campaign_id: str,
    prefix: Optional[Path] = None,
) -> Optional[Dict[str, Any]]:
    camp = cstore.get_campaign(campaign_id)
    if camp is None:
        return None
    cells = camp["cells"]
    cell_by_id = {c["cell_id"]: c for c in cells}

    # First evaluate all active cells via replicates.aggregate_runs
    active_aggs: Dict[str, Dict[str, Any]] = {}
    enriched_cells: List[Dict[str, Any]] = []
    all_ligands: set[str] = set()
    engine_meta: Dict[str, Dict[str, Any]] = {}

    for c in cells:
        eid = c["engine_id"]
        if eid not in engine_meta:
            sm = score_metadata(eid)
            engine_meta[eid] = {
                "engine": eid,
                "label": sm.get("label", eid),
                "unit": sm.get("unit") or "",
                "direction": sm.get("direction", "lower_better"),
            }
        if c["active"]:
            run_docs = [r for rid in c["run_ids"] if (r := rstore.get_run(rid)) is not None]
            agg = rep_mod.aggregate_runs(rstore, c["run_ids"], engine=eid, prefix=prefix)
            active_aggs[c["cell_id"]] = agg
            for row in agg["per_ligand"]:
                all_ligands.add(row["ligand"])
            enriched_cells.append({
                **c,
                "status": _aggregate_cell_status(run_docs),
                "n_runs": len(c["run_ids"]),
                "summary": agg["summary"],
                "seed_runs": agg["seed_runs"],
                "per_ligand": agg["per_ligand"],
            })

    # Attach deduplicated cells pointing to canonical active cell
    final_cells: List[Dict[str, Any]] = []
    active_map = {c["cell_id"]: c for c in enriched_cells}
    for c in cells:
        if c["active"]:
            final_cells.append(active_map[c["cell_id"]])
        else:
            canon = active_map.get(c.get("deduplicated_to") or "")
            final_cells.append({
                **c,
                "status": f"deduplicated ({canon['status']})" if canon else "deduplicated",
                "n_runs": 0,
                "summary": canon["summary"] if canon else {},
                "seed_runs": canon["seed_runs"] if canon else [],
                "per_ligand": canon["per_ligand"] if canon else [],
            })

    # Matrix table indexed by (treatment_id, ligand) -> engine -> aggregated stats (never mixing engine scales)
    cfg = camp.get("config") or {}
    treatments = cfg.get("treatments") or []
    lig_order = sorted(all_ligands) or [l.get("name") for l in (cfg.get("ligands") or []) if l.get("name")]
    matrix_rows: List[Dict[str, Any]] = []
    cell_lookup = {(c["treatment_id"], c["engine_id"]): c for c in final_cells}
    for t in treatments:
        tid = t["id"]
        for lig in lig_order:
            engines_row: Dict[str, Any] = {}
            for eid in cfg.get("engines") or []:
                c = cell_lookup.get((tid, eid))
                if not c:
                    continue
                lig_stats = next((p for p in c["per_ligand"] if p["ligand"] == lig), None)
                engines_row[eid] = {
                    "cell_id": c["cell_id"],
                    "active": c["active"],
                    "deduplicated_to": c.get("deduplicated_to"),
                    "status": c["status"],
                    "unit": engine_meta[eid]["unit"],
                    "direction": engine_meta[eid]["direction"],
                    "stats": lig_stats,
                }
            matrix_rows.append({
                "treatment_id": tid,
                "treatment_label": t.get("label") or tid,
                "waters": t.get("waters"),
                "ligand": lig,
                "engines": engines_row,
            })

    overall_status = _overall_status([c["status"] for c in enriched_cells])
    return {
        "id": camp["id"],
        "name": camp["name"],
        "status": overall_status,
        "base_receptor_id": camp["base_receptor_id"],
        "library_id": camp["library_id"],
        "replicates": camp["replicates"],
        "seed_base": camp["seed_base"],
        "created": camp["created"],
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(camp["created"])),
        "treatments": treatments,
        "engines": [engine_meta[eid] for eid in (cfg.get("engines") or []) if eid in engine_meta],
        "cells": final_cells,
        "matrix_rows": matrix_rows,
        "notes": cfg.get("notes"),
        "control_group": cfg.get("control_group") or [],
    }


def make_campaign_id() -> str:
    return "cmp-" + uuid.uuid4().hex[:10]
