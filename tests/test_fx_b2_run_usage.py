"""B2 regression tests: which screens use a target or a molecule set (F287, F324, F152) and what a delete leaves behind (F182).

Every test runs in temporary data and prefix folders; the owner's real run database is never opened."""

from __future__ import annotations

import hashlib
import sqlite3
from pathlib import Path
from typing import Dict, List

import pytest

from fx_b2_data import FRAGMENT, client, home, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry import targets
from ligandry.runstore import RunStore


def _make_sets(client, n: int) -> List[str]:
    ids = []
    for i in range(n):
        r = client.post("/api/libraries", files=[("files", (f"set{i}.smi", f"CCO ethanol{i}\n".encode(), "text/plain"))])
        assert r.status_code in (200, 201), r.text
        ids.append(r.json()["id"])
    return ids


def _make_targets(client, n: int) -> List[str]:
    return [upload_text(client, FRAGMENT.read_text(), f"frag{i}.pdb", name=f"T{i}").json()["id"] for i in range(n)]


def _fill_store(data: Path, target_ids: List[str], library_ids: List[str], n_runs: int = 200):
    """`n_runs` stored runs round-robin over the targets and sets (a few through the receptor path or `receptor_id` only, and some
    hidden trust checks), and the used_by each target and set must report: newest run first."""
    store = RunStore(data / "ligandry.db")
    want_t: Dict[str, List[str]] = {t: [] for t in target_ids}
    want_l: Dict[str, List[str]] = {l: [] for l in library_ids}
    for i in range(n_runs):
        t, l = target_ids[i % len(target_ids)], library_ids[i % len(library_ids)]
        kind = i % 5
        cfg = {"library_id": l}
        if kind == 0:
            cfg["target_id"] = t
        elif kind == 1:
            cfg["receptor_id"] = t
        elif kind == 2:
            cfg["receptor"] = str(targets.root() / t / "cleaned.pdb")
        elif kind == 3:
            cfg["receptor"] = str(targets.root() / t / "variants" / "0123456789abcdef" / "cleaned.pdb")
            cfg["target_id"] = t                                                                      # two ways of naming the same target
        else:
            cfg.update(target_id=t, is_trust_check=True)
        rid = store.create_run(f"run {i}", cfg, is_trust_check=(kind == 4))
        if kind != 4:
            want_t[t].append(rid)
        want_l[l].append(rid)
    store.close()
    return {k: v[::-1] for k, v in want_t.items()}, {k: v[::-1] for k, v in want_l.items()}


# ---- F287 ----------------------------------------------------------------------------------------------------------------
def test_listing_sets_and_targets_reads_the_run_store_once_and_never_constructs_it(client, monkeypatch):
    lib_ids, tgt_ids = _make_sets(client, 12), _make_targets(client, 10)
    want_t, want_l = _fill_store(Path(targets.get_data()), tgt_ids, lib_ids)
    built: List[Path] = []
    real = RunStore.__init__

    def counting(self, path):
        built.append(Path(path))
        real(self, path)

    monkeypatch.setattr(RunStore, "__init__", counting)
    sets = client.get("/api/libraries").json()
    limited = client.get("/api/libraries", params={"limit": 5}).json()
    tgts = client.get("/api/receptors").json()
    assert built == [], "a listing opened the run database through RunStore: every set and target paid a schema write and a full read"
    assert {s["id"]: [u["run_id"] for u in s["used_by"]] for s in sets} == want_l
    assert [u["run_id"] for s in limited["rows"] for u in s["used_by"]] == [r for s in limited["rows"] for r in want_l[s["id"]]]
    assert {t["id"]: [u["run_id"] for u in t["used_by"]] for t in tgts["rows"]} == want_t          # trust checks are not uses of a target
    one = client.get(f"/api/receptors/{tgt_ids[0]}").json()
    assert [u["run_id"] for u in one["used_by"]] == want_t[tgt_ids[0]] and built == []
    assert all(u["status"] == "queued" for u in one["used_by"])


def test_the_usage_is_the_same_where_this_sqlite_has_no_json_functions(client, monkeypatch):
    """The four configuration keys are taken by SQLite (`json_extract`); a SQLite built without its JSON functions answers "no such
    function", and the same rows are then made by parsing the configuration here."""
    lib_ids, tgt_ids = _make_sets(client, 3), _make_targets(client, 3)
    want_t, want_l = _fill_store(Path(targets.get_data()), tgt_ids, lib_ids, n_runs=30)
    real_connect, refused = sqlite3.connect, []

    class WithoutJson:
        def __init__(self, con):
            self._con = con

        def execute(self, sql, *args):
            if "json_" in sql:
                refused.append(sql)
                raise sqlite3.OperationalError("no such function: json_valid")
            return self._con.execute(sql, *args)

        def close(self):
            self._con.close()

    monkeypatch.setattr(targets.sqlite3, "connect", lambda *a, **k: WithoutJson(real_connect(*a, **k)))
    usage = targets.run_usage()
    assert refused, "the JSON functions were never asked for: the fallback was not the path taken"
    assert {t: [u["id"] for u in usage.of_target(t)] for t in tgt_ids} == want_t
    assert {l: [u["id"] for u in usage.of_library(l)] for l in lib_ids} == want_l


def test_a_target_or_set_that_a_screen_uses_cannot_be_deleted_and_the_screens_are_named(client):
    lib_ids, tgt_ids = _make_sets(client, 2), _make_targets(client, 2)
    want_t, want_l = _fill_store(Path(targets.get_data()), tgt_ids, lib_ids, n_runs=10)
    r = client.delete(f"/api/receptors/{tgt_ids[0]}")
    assert r.status_code == 409 and r.json()["code"] == "REFERENCED"
    assert [u["run_id"] for u in r.json()["current"]["used_by"]] == want_t[tgt_ids[0]]
    r = client.delete(f"/api/libraries/{lib_ids[0]}")
    assert r.status_code == 409 and r.json()["code"] == "REFERENCED"
    assert [u["run_id"] for u in r.json()["current"]["used_by"]] == want_l[lib_ids[0]]
    unused = _make_targets(client, 1)[0]
    assert client.delete(f"/api/receptors/{unused}").status_code == 200


# ---- F324 ----------------------------------------------------------------------------------------------------------------
def _foreign_db(prefix: Path) -> Path:
    """A run database in the prefix that holds a run of its own, in the rollback-journal mode: nothing may change it."""
    prefix.mkdir(parents=True, exist_ok=True)
    store = RunStore(prefix / "ligandry.db")
    store.create_run("foreign", {"target_id": "0123456789ab", "library_id": "ba9876543210"})
    store.close()
    con = sqlite3.connect(prefix / "ligandry.db")
    con.execute("PRAGMA journal_mode=DELETE")
    con.close()
    return prefix / "ligandry.db"


def test_the_prefix_database_is_not_read_or_written_when_the_data_folder_is_elsewhere(client, home, monkeypatch):
    foreign = _foreign_db(home)
    before = hashlib.sha256(foreign.read_bytes()).hexdigest()
    assert targets.get_data() != home
    assert targets.run_configs() == []                                    # the run APIs only see the data folder's store
    assert targets.referenced_by("0123456789ab") == []
    usage = targets.run_usage()
    assert usage.of_target("0123456789ab") == [] and usage.of_library("ba9876543210") == []
    lib = _make_sets(client, 1)[0]
    assert client.delete(f"/api/libraries/{lib}").status_code == 200       # and a foreign run does not block a delete
    assert hashlib.sha256(foreign.read_bytes()).hexdigest() == before       # not one byte changed (its journal mode was reset to WAL)
    assert sorted(p.name for p in home.iterdir() if p.name.startswith("ligandry.db")) == ["ligandry.db"]


def test_the_legacy_layout_keeps_its_runs_in_the_prefix(tmp_path, monkeypatch):
    """No LIGANDRY_DATA and a prefix that already holds ligandry.db: the data folder is the prefix (contract 1.9)."""
    prefix = tmp_path / "old-install"
    _foreign_db(prefix)
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.delenv("LIGANDRY_DATA", raising=False)
    assert targets.get_data() == prefix
    assert [r["name"] for r in targets.run_configs()] == ["foreign"]
    assert [u["name"] for u in targets.referenced_by("0123456789ab")] == ["foreign"]


def test_a_missing_run_database_is_no_runs_and_is_not_created(client):
    assert not (Path(targets.get_data()) / "ligandry.db").exists()
    assert targets.run_configs() == [] and targets.referenced_by("0123456789ab") == []
    assert client.get("/api/receptors").json()["total"] == 0 and client.get("/api/libraries").json() == []
    assert not (Path(targets.get_data()) / "ligandry.db").exists()


def test_a_run_database_that_has_no_runs_table_yet_is_no_runs(client):
    """Something else made `ligandry.db` (a table of names, say) before the run store created `runs`: the listing reads no runs. The
    reader took the failure of the missing table for "this SQLite has no JSON functions", retried the same query and raised."""
    db = Path(targets.get_data()) / "ligandry.db"
    db.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE unrelated (x TEXT)")
    con.commit()
    con.close()
    assert targets.run_configs() == [] and targets.referenced_by("0123456789ab") == []
    assert targets.run_usage().of_library("anything") == []
    assert client.get("/api/libraries").status_code == 200 and client.get("/api/receptors").status_code == 200


# ---- F152 ----------------------------------------------------------------------------------------------------------------
def test_an_id_with_a_nul_byte_is_a_404_not_a_500(client):
    for bad in ("a%00b", "%00", "0123456789a%00"):
        r = client.delete(f"/api/receptors/{bad}")
        assert r.status_code == 404 and r.json()["code"] == "E_NOT_FOUND", (bad, r.text)
    assert targets.referenced_by("a\x00b") == []


# ---- F182: what a delete leaves behind, by design ------------------------------------------------------------------------
def test_a_draft_of_a_deleted_target_and_set_gets_a_plan_that_says_so(client):
    """Deleting a target or a set is refused only while a *screen* uses it (contract 5.10, AC-LISTS-01); a draft is a working copy and
    keeps its ids. The plan of such a draft answers with a named blocker and the way out, never an error."""
    tid, lid = _make_targets(client, 1)[0], _make_sets(client, 1)[0]
    draft = {"name": "d", "target": {"receptor_id": tid}, "molecules": {"library_id": lid}, "engines": [{"id": "autodock-gpu"}]}
    created = client.post("/api/drafts", json=draft)
    assert created.status_code in (200, 201), created.text
    assert client.delete(f"/api/receptors/{tid}").status_code == 200 and client.delete(f"/api/libraries/{lid}").status_code == 200
    assert client.get(f"/api/drafts/{created.json()['id']}").status_code == 200                    # the draft keeps both ids
    plan = client.post("/api/plan", json={"draft": draft, "wait": True})
    assert plan.status_code == 200, plan.text
    body = plan.json()
    assert body["can_start"] is False
    blockers = {(n["code"], n["subject"]["kind"], n["subject"]["id"]) for n in body["blockers"] if n.get("subject")}
    assert ("E_NOT_FOUND", "target", tid) in blockers and ("E_NOT_FOUND", "library", lid) in blockers
    fixes = {f["to"] for n in body["blockers"] if n["code"] == "E_NOT_FOUND" for f in n["fixes"]}
    assert {"target", "molecules"} <= fixes                                                         # each names the step that fixes it
