"""Tests for F15 O10a-c: pure-Python XLSX, CSV BOM & metadata, multi-figure exports, and report honesty."""

from __future__ import annotations

import io
import json
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

from ligandry import report as report_mod
from ligandry import validity as validity_mod
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import Ligand, Result
from ligandry.results import ADDED_CSV_COLUMNS, ResultsTable, csv_text, search_census
from ligandry.runner import Campaign, EngineRun
from ligandry.runstore import RunStore
from ligandry.xlsx import results_xlsx_bytes


def _make_sample_table(tmp_path: Path):
    run = {
        "id": "runhonesty01",
        "name": "MMP1-Quercetin",
        "status": "done",
        "plan_hash": "a" * 64,
        "record_hash": "b" * 64,
        "meta": {
            "seeds": {"autodock-gpu": {"value": 42, "source": "plan"}, "gnina": {"value": 42, "source": "plan"}},
            "versions": {"autodock-gpu": "4.2.6", "gnina": "v1.3.3"},
        },
        "config": {"engines": [{"engine_id": "autodock-gpu"}, {"engine_id": "gnina"}], "controls": ["ctrl_pos", "ctrl_neg"]},
    }
    raw_results = [
        {
            "ligand": "quercetin",
            "engine": "autodock-gpu",
            "status": "done",
            "score": -8.45,
            "direction": "lower_better",
            "extras": {"evals_performed": 254000, "evals_set": 244898, "torsional_term_kcal": 1.79},
            "flex": {"mode": "flexible", "free_bonds": 6, "valid": True, "flags": []},
            "meta": {"stop": {"reason": "evaluation_cap", "text": "evaluation limit reached"}, "seeds": [42]},
            "key": "k_quer_adg",
        },
        {
            "ligand": "quercetin",
            "engine": "gnina",
            "status": "done",
            "score": -7.90,
            "direction": "lower_better",
            "extras": {"cnn_score": 0.81, "cnn_affinity": 6.4},
            "flex": {"mode": "flexible", "free_bonds": 6, "valid": True, "flags": []},
            "meta": {"seeds": [42]},
            "key": "k_quer_gn",
        },
        {
            "ligand": "ctrl_pos",
            "engine": "autodock-gpu",
            "status": "done",
            "score": -6.20,
            "direction": "lower_better",
            "extras": {},
            "flex": {"mode": "flexible", "free_bonds": 3, "valid": True, "flags": []},
            "meta": {"stop": {"reason": "autostop", "text": "AutoStop"}, "seeds": [42]},
            "key": "k_pos_adg",
        },
        {
            "ligand": "ctrl_neg",
            "engine": "autodock-gpu",
            "status": "done",
            "score": -7.80,
            "direction": "lower_better",
            "extras": {},
            "flex": {"mode": "flexible", "free_bonds": 3, "valid": True, "flags": []},
            "meta": {"stop": {"reason": "autostop", "text": "AutoStop"}, "seeds": [42]},
            "key": "k_neg_adg",
        },
    ]
    lig_info = {
        "quercetin": {
            "smiles": "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12",
            "formal_charge": -1,
            "protonation": {"parent": "quercetin", "label": "O3 (-H)", "ph": 7.4, "probability": 0.68},
        },
        "ctrl_pos": {"smiles": "CCO", "role": "control_binder"},
        "ctrl_neg": {"smiles": "CCC", "role": "control_nonbinder"},
    }
    table = ResultsTable(run, raw_results, (), lig_info)
    return run, table


def test_xlsx_writer_produces_valid_two_sheet_workbook_with_units_and_metadata(tmp_path):
    run, table = _make_sample_table(tmp_path)
    raw = results_xlsx_bytes(run, table)
    assert raw[:2] == b"PK"
    zf = zipfile.ZipFile(io.BytesIO(raw))
    names = set(zf.namelist())
    assert {"[Content_Types].xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"} <= names

    wb = ET.fromstring(zf.read("xl/workbook.xml"))
    sheet_names = [el.attrib.get("name") for el in wb.iter() if el.tag.endswith("}sheet")]
    assert sheet_names == ["Results", "Units & Metadata"]

    ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    s1 = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
    rows1 = s1.findall(".//s:sheetData/s:row", ns)
    assert len(rows1) == 4  # header + 3 molecules
    header_texts = [c.findtext("s:is/s:t", default="", namespaces=ns) for c in rows1[0].findall("s:c", ns)]
    assert any("autodock-gpu.score (kcal/mol)" == h for h in header_texts)
    assert any("gnina.cnn_score (0 to 1)" == h for h in header_texts)
    assert header_texts[-1] == "record_hash"

    # Numeric cells must carry <v> without inlineStr
    data_cells = rows1[1].findall("s:c", ns)
    assert any(c.find("s:v", ns) is not None for c in data_cells)

    s2 = ET.fromstring(zf.read("xl/worksheets/sheet2.xml"))
    s2_text = zf.read("xl/worksheets/sheet2.xml").decode("utf-8")
    assert "runhonesty01" in s2_text and "kcal/mol" in s2_text and "hit_gate" in s2_text


def test_csv_enrichment_headers_and_bom(tmp_path):
    run, table = _make_sample_table(tmp_path)
    assert ADDED_CSV_COLUMNS[-1] == "record_hash"
    for col in ("stop_reason", "control_role", "formal_charge", "protonation_label", "protonation_ph", "protonation_probability", "receptor_mode", "waters_excluded"):
        assert col in ADDED_CSV_COLUMNS

    txt = csv_text(run, table, header_comments=True, bom=True)
    assert txt.startswith("\ufeff# Ligandry results")
    assert "\n# units " in txt and "\n# search_census " in txt and "\n# hit_gate " in txt
    data_lines = [l for l in txt.lstrip("\ufeff").splitlines() if not l.startswith("#")]
    cols = data_lines[0].split(",")
    assert cols[-1] == "record_hash"
    q_row = dict(zip(cols, next(l for l in data_lines[1:] if l.startswith("quercetin,")).split(",")))
    assert q_row["stop_reason"] == "evaluation_cap"
    assert q_row["formal_charge"] == "-1"
    assert q_row["protonation_label"] == "O3 (-H)"
    assert q_row["protonation_ph"] == "7.4"
    assert q_row["protonation_probability"] == "0.68"
    assert q_row["receptor_mode"] == "holo"


def test_legacy_evals_fallback_in_search_census_and_report_honesty(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path))
    run = {
        "id": "runlegacy001",
        "name": "LegacyRun",
        "status": "done",
        "plan_hash": "p" * 64,
        "record_hash": "r" * 64,
        "meta": {},
        "config": {"engines": [{"engine_id": "autodock-gpu"}]},
    }
    # Legacy row has no meta.stop, only extras.evals_performed >= evals_set
    results = [
        {
            "ligand": "quercetin",
            "engine": "autodock-gpu",
            "status": "done",
            "score": -7.5,
            "extras": {"evals_performed": 254_000, "evals_set": 244_898},
            "meta": {},
            "key": "legkey1",
        }
    ]
    table = ResultsTable(run, results, (), {})
    assert search_census(table) == {"autodock-gpu": {"searched": 1, "not_converged": 1}}

    # Write a cached non_donor_metal_contact failure for legkey1, as the validity worker writes it (F321: this test used to hand-write the
    # detail with key names the worker never produces, so the report's wrong reader looked tested): a carbon 2.42 A from a zinc ion
    from ligandry import validity_worker
    nd_check = validity_worker.non_donor_metal_contact_check([("C", (2.42, 0.0, 0.0))], [("Zn", 0.0, 0.0, 0.0)], {"C": 0.76, "Zn": 1.22}.get)
    vcache = tmp_path / "runs" / "runlegacy001" / "validity" / "legkey1.json"
    vcache.parent.mkdir(parents=True, exist_ok=True)
    vcache.write_text(json.dumps({
        "schema": validity_mod.SCHEMA,
        "poses": {
            "1": {
                "checks": {},
                "added": {"non_donor_metal_contact": nd_check},
                "versions": {"posebusters": "0.3.1"},
            }
        },
    }))

    # Simulate legacy DB run document whose meta.summary erroneously claimed "No problems."
    doc = {
        "status": "done",
        "summary": "Finished: 1 of 1 molecules docked by AutoDock-GPU. No problems.",
        "sentence_plain": "Docked 1 molecule.",
        "plan_hash": "p" * 64,
        "record_hash": "r" * 64,
        "funnel": {"input": 1, "prepared": 1, "docked": 1},
        "banner": {},
        "versions": {},
        "seeds": {},
        "notices": [],
    }
    html = report_mod.render(run, doc, table)
    assert "No problems." not in html
    assert "0 molecule(s) have problems" not in html
    assert "data-metal-clash-warning=\"true\"" in html
    assert "C to Zn 2.42 Å" in html
    assert "ended at the search limit" in html


def test_clean_autostop_run_still_reports_cleanly(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path))
    run = {
        "id": "runclean0001",
        "name": "CleanRun",
        "status": "done",
        "plan_hash": "p" * 64,
        "record_hash": "r" * 64,
        "meta": {},
        "config": {"engines": [{"engine_id": "autodock-gpu"}]},
    }
    results = [
        {
            "ligand": "lig1",
            "engine": "autodock-gpu",
            "status": "done",
            "score": -8.1,
            "extras": {"evals_performed": 180_000, "evals_set": 2_500_000},
            "meta": {"stop": {"reason": "autostop", "text": "stopped by AutoStop"}},
            "key": "cleankey1",
        }
    ]
    table = ResultsTable(run, results, (), {})
    doc = {
        "status": "done",
        "summary": "Finished: 1 of 1 molecules docked by AutoDock-GPU. No problems.",
        "sentence_plain": "Docked 1 molecule.",
        "plan_hash": "p" * 64,
        "record_hash": "r" * 64,
        "funnel": {"input": 1, "prepared": 1, "docked": 1},
        "banner": {},
        "versions": {},
        "seeds": {},
        "notices": [],
    }
    html = report_mod.render(run, doc, table)
    assert "No problems." in html
    assert "0 molecule(s) have problems" in html


def test_multi_figure_export_svgs_and_results_xlsx_endpoint(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    from ligandry.api import runstate
    from ligandry.engines import REGISTRY, register
    from test_api_runs import Fake
    runstate.reset_caches() if hasattr(runstate, "reset_caches") else None

    register(Fake())
    try:
        rec = tmp_path / "rec.pdb"
        rec.write_text("ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N\nEND\n")
        client = make_client(app)
        r = client.post("/api/runs", json={
            "name": "figtest",
            "receptor": str(rec),
            "ligands": [{"name": "aa", "smiles": "CC"}, {"name": "bbbb", "smiles": "CCCCCC"}],
            "engines": [{"engine_id": "apifake"}],
            "controls": ["aa"],
        })
        assert r.status_code == 201, r.text
        rid = r.json()["id"]
        import time
        for _ in range(100):
            st = client.get(f"/api/runs/{rid}").json()["status"]
            if st in ("done", "failed"):
                break
            time.sleep(0.05)

        # Check XLSX endpoint
        rx = client.get(f"/api/runs/{rid}/results.xlsx")
        assert rx.status_code == 200
        assert rx.headers["content-type"].startswith("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        assert zipfile.ZipFile(io.BytesIO(rx.content)).namelist()

        # Check BOM CSV endpoint
        rb = client.get(f"/api/runs/{rid}/results.csv?bom=1")
        assert rb.status_code == 200 and rb.content.startswith(b"\xef\xbb\xbf")

        # Check figures in export bundle
        ex = client.post(f"/api/runs/{rid}/exports", json={"include": {"figures": True, "table_xlsx": True}})
        assert ex.status_code == 202
        eid = ex.json()["export_id"]
        for _ in range(100):
            ed = client.get(f"/api/exports/{eid}").json()
            if ed["status"] in ("ready", "failed"):
                break
            time.sleep(0.05)
        assert ed["status"] == "ready"
        dl = client.get(ed["download_url"])
        zf = zipfile.ZipFile(io.BytesIO(dl.content))
        znames = set(zf.namelist())
        assert any(n.endswith("/table.xlsx") for n in znames)
        assert any(n.endswith("/figures/scores.svg") for n in znames)
        assert any(n.endswith("/figures/size_vs_score.svg") for n in znames)
    finally:
        REGISTRY.pop("apifake", None)
