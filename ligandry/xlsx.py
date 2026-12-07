"""Zero-dependency OOXML (.xlsx) workbook writer for Ligandry publication tables (O10a).

Generates a valid two-sheet Excel 2007+ workbook using only Python's standard library (`zipfile`, `xml.sax.saxutils`, `io`):
  1. `Results` — score/extra columns with explicit units in headers, numeric cells stored as native OOXML numbers, frozen row 1.
  2. `Units & Metadata` — explicit column unit/direction/description table plus screen provenance (`run_id`, `plan_hash`,
     `record_hash`, `receptor_mode`, `waters_excluded`, `seeds`, `search_census`, `hit_gate`).
"""

from __future__ import annotations

import io
import json
import math
import re
import time
import zipfile
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple
from xml.sax.saxutils import escape

from . import consensus
from .results import (
    ADDED_CSV_COLUMNS,
    EXTRA_META,
    ResultsTable,
    added_columns,
    csv_cell,
    recipe_signature,
    score_metadata,
    search_census,
    summary as results_summary,
)

_XML_ILLEGAL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")

_ADDED_META: Dict[str, Tuple[str, str, str]] = {
    "status": ("", "", "Overall docking status across engines (done, partial, failed, skipped, pending)."),
    "error": ("", "", "Engine or preparation error message when failed."),
    "code": ("", "", "Machine-readable error/skip code."),
    "state": ("", "", "Figure state of the primary score (value, missing, not_applicable, nonfinite, failed, skipped)."),
    "flex_mode": ("", "", "Ligand flexibility mode applied (flexible, custom, rigid)."),
    "flex_free_bonds": ("free bonds", "", "Number of rotatable bonds treated as free by Ligandry."),
    "flex_rdkit": ("free bonds", "", "RDKit rotatable-bond count on the input ligand."),
    "flex_frozen_by_user": ("free bonds", "", "Number of bonds explicitly frozen by the user."),
    "flex_flags": ("", "", "Flexibility audit flags (pipe-delimited)."),
    "flex_options_hash": ("", "", "SHA-256 hash prefix of flexibility options."),
    "flex_engine_confirmed": ("free bonds", "", "Free bonds confirmed in the docking engine output."),
    "flex_basis": ("", "", "Provenance basis for flex_engine_confirmed (engine or estimated)."),
    "torsional_term_kcal": ("kcal/mol", "", "AutoDock torsional entropy penalty (+0.2983 kcal/mol per free bond)."),
    "seed": ("", "", "Random seed(s) used for stochastic search."),
    "stop_reason": ("", "", "Search termination reason reported by the engine (e.g. autostop, evaluation_cap)."),
    "control_role": ("", "", "Designated role if molecule is a control (binder, nonbinder)."),
    "formal_charge": ("e", "", "Net formal charge of the docked protomer."),
    "protonation_label": ("", "", "Selected protonation state / tautomer label."),
    "protonation_ph": ("pH", "", "Target pH used for protomer enumeration."),
    "protonation_probability": ("probability", "higher_better", "Estimated protomer population fraction at target pH."),
    "receptor_mode": ("", "", "Receptor preparation mode used by the primary engine (holo, sequence_only, protein_only, not_used)."),
    "waters_excluded": ("", "", "Whether crystallographic waters were excluded from the primary engine input."),
    "validity_outcome": ("", "", "Cached PoseBusters physical validity outcome (passes, fails, incomplete)."),
    "non_donor_metal_clash": ("", "", "Cached non-donor metal contact clash status (< 2.8 A, e.g. C-Zn)."),
    "record_hash": ("", "", "Cryptographic SHA-256 hash of the sealed scientific run record."),
}


def _clean_xml(value: str) -> str:
    return escape(_XML_ILLEGAL_RE.sub("", value), {'"': "&quot;", "'": "&apos;"})


def _col_letter(index_0: int) -> str:
    n = index_0 + 1
    chars: List[str] = []
    while n > 0:
        n, rem = divmod(n - 1, 26)
        chars.append(chr(65 + rem))
    return "".join(reversed(chars))


def _cell_xml(col_idx: int, row_idx_1: int, value: Any, style: int = 0) -> str:
    ref = f"{_col_letter(col_idx)}{row_idx_1}"
    s_attr = f' s="{style}"' if style else ""
    if value is None or value == "":
        return f'<c r="{ref}"{s_attr}/>'
    if isinstance(value, bool):
        text = "true" if value else "false"
        return f'<c r="{ref}"{s_attr} t="inlineStr"><is><t xml:space="preserve">{text}</t></is></c>'
    if isinstance(value, (int, float)):
        if math.isfinite(float(value)):
            return f'<c r="{ref}"{s_attr}><v>{repr(value)}</v></c>'
        text = "NaN" if math.isnan(float(value)) else ("inf" if value > 0 else "-inf")
        return f'<c r="{ref}"{s_attr} t="inlineStr"><is><t xml:space="preserve">{text}</t></is></c>'
    text = _clean_xml(str(value))
    return f'<c r="{ref}"{s_attr} t="inlineStr"><is><t xml:space="preserve">{text}</t></is></c>'


def _sheet_xml(rows: Sequence[Sequence[Any]], freeze_header: bool = True) -> bytes:
    max_cols = max((len(r) for r in rows), default=1)
    widths: List[float] = [12.0] * max_cols
    for r in rows[:200]:
        for c_idx, val in enumerate(r):
            if val is None:
                continue
            w = min(56.0, max(10.0, len(str(val)) + 3.0))
            if w > widths[c_idx]:
                widths[c_idx] = w
    cols_xml = "".join(
        f'<col min="{i + 1}" max="{i + 1}" width="{widths[i]:.1f}" customWidth="1"/>'
        for i in range(max_cols)
    )
    sheet_views = (
        '<sheetViews><sheetView workbookViewId="0">'
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
        "</sheetView></sheetViews>"
        if freeze_header
        else '<sheetViews><sheetView workbookViewId="0"/></sheetViews>'
    )
    row_xml: List[str] = []
    for r_idx, row in enumerate(rows, start=1):
        style = 1 if (freeze_header and r_idx == 1) else 0
        cells = "".join(_cell_xml(c_idx, r_idx, val, style=style) for c_idx, val in enumerate(row))
        row_xml.append(f'<row r="{r_idx}">{cells}</row>')
    xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f"{sheet_views}"
        f"<cols>{cols_xml}</cols>"
        f'<sheetData>{"".join(row_xml)}</sheetData>'
        "</worksheet>"
    )
    return xml.encode("utf-8")


def _typed_added(row: Dict[str, Any], run: Dict[str, Any], main_engine: Optional[str]) -> List[Any]:
    """Typed values aligned 1-to-1 with ADDED_CSV_COLUMNS (preserving ints/floats/booleans cleanly)."""
    raw_strs = added_columns(row, run, main_engine, guard=False)             # a workbook's text cells are never read as formulas
    flex = row.get("flex") or {}
    main = row["engines"].get(main_engine or "") or {}
    torsional = ((main.get("extras") or {}).get("torsional_term_kcal") or {}).get("value")
    prot = row.get("protonation") if isinstance(row.get("protonation"), dict) else {}
    typed: List[Any] = list(raw_strs)
    idx_map = {name: i for i, name in enumerate(ADDED_CSV_COLUMNS)}
    for col_name, val in (
        ("flex_free_bonds", flex.get("free_bonds")),
        ("flex_rdkit", flex.get("rdkit")),
        ("flex_frozen_by_user", flex.get("frozen_by_user")),
        ("torsional_term_kcal", torsional),
        ("formal_charge", row.get("formal_charge")),
        ("protonation_ph", prot.get("ph")),
        ("protonation_probability", prot.get("probability")),
    ):
        if col_name in idx_map and isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val)):
            typed[idx_map[col_name]] = val
    return typed


def _column_meta(col: str, table: ResultsTable) -> Tuple[str, str, str]:
    if col == "ligand":
        return "", "", "Molecule identifier."
    if col == "combined_score":
        return "normalized", "higher_better", "Combined multi-engine consensus score."
    if col == "complete":
        return "", "", "Whether all consensus recipe terms were present."
    if col in _ADDED_META:
        return _ADDED_META[col]
    engine, _, field = col.partition(".")
    if field == "score":
        meta = table.metrics.get(engine) or score_metadata(engine, table.run)
        return str(meta.get("unit") or ""), str(meta.get("direction") or ""), str(meta.get("what") or f"{engine} primary score.")
    if field in EXTRA_META:
        em = EXTRA_META[field]
        return str(em.get("unit") or ""), str(em.get("direction") or ""), f"{engine} {field} output."
    if field == "ligand_efficiency":                    # derived by Ligandry (a ranking recipe can name it): -score / heavy atoms
        return "kcal/(mol·atom)", "higher_better", f"{engine} ligand efficiency: binding free energy per heavy atom."
    if field == "lle":
        return "pKd − logP", "higher_better", f"{engine} lipophilic ligand efficiency: potency minus lipophilicity."
    return "", "", ""


def results_xlsx_bytes(
    run: Dict[str, Any],
    table: ResultsTable,
    score_table: Optional[Dict[str, Dict[str, Optional[float]]]] = None,
    terms: Optional[Sequence[Any]] = None,
    method: str = "minmax",
    names: Optional[Sequence[str]] = None,
) -> bytes:
    """Build a multi-sheet OOXML `.xlsx` workbook for `Results` and `Units & Metadata`."""
    if score_table is None:
        score_table = {}
        for row in table.rows:
            cells = score_table.setdefault(row["ligand"], {})
            for engine, cell in row["engines"].items():
                if cell.get("status") == "pending" or (cell.get("status") == "missing" and not cell.get("extras")):
                    continue
                cells[f"{engine}.score"] = cell.get("score_value")
                if cell.get("status") == "done" and cell.get("score_value") is not None:
                    for key, fig in (cell.get("extras") or {}).items():
                        cells[f"{engine}.{key}"] = fig.get("value") if isinstance(fig, dict) else None

    wanted = None if names is None else set(names)
    rows_by_name = {r["ligand"]: r for r in table.rows}
    main = table.main_engine

    if terms:
        sources = [t.source for t in terms]
        base_cols = ["ligand", "combined_score", "complete"] + sources
        all_cols = base_cols + list(ADDED_CSV_COLUMNS)
        header_labels = [
            f"{c} ({u})" if (u := _column_meta(c, table)[0]) else c
            for c in all_cols
        ]
        sheet1_rows: List[List[Any]] = [header_labels]
        same_recipe = table.recipe is not None and table.recipe["signature"] == recipe_signature(terms, method)[1]
        for r in (table.ranking if same_recipe else consensus.combine(score_table, terms, method)):       # a recipe view has combined it already
            if wanted is not None and r["ligand"] not in wanted:
                continue
            row = rows_by_name.get(r["ligand"])
            vals: List[Any] = [r["ligand"], r["combined_score"], csv_cell(r["complete"])]
            vals.extend(r.get(s) for s in sources)
            vals.extend(_typed_added(row, run, main) if row else [""] * len(ADDED_CSV_COLUMNS))
            sheet1_rows.append(vals)
    else:
        columns = sorted({k for row in score_table.values() for k in row})
        base_cols = ["ligand"] + columns
        all_cols = base_cols + list(ADDED_CSV_COLUMNS)
        header_labels = [
            f"{c} ({u})" if (u := _column_meta(c, table)[0]) else c
            for c in all_cols
        ]
        sheet1_rows = [header_labels]
        ordered = [r["ligand"] for r in table.sort(table.rows, None)] if names is None else list(names)
        ordered_set = set(ordered)                                       # once: a set built for every row made this quadratic
        seen = set()
        for ligand in ordered + [l for l in score_table if l not in ordered_set]:
            if ligand in seen or (wanted is not None and ligand not in wanted):
                continue
            seen.add(ligand)
            values = score_table.get(ligand, {})
            row = rows_by_name.get(ligand)
            vals = [ligand] + [values.get(c) for c in columns]
            vals.extend(_typed_added(row, run, main) if row else [""] * len(ADDED_CSV_COLUMNS))
            sheet1_rows.append(vals)

    # Sheet 2: Units & Metadata
    meta = run.get("meta") or {}
    record = run.get("record") if isinstance(run.get("record"), dict) else {}
    sum_doc = results_summary(table)
    census = search_census(table)
    hit_gate = sum_doc.get("hit_gate") or {}
    main_cell = next((r["engines"].get(main or "") for r in table.rows if r["engines"].get(main or "")), None) or {}
    seeds = {e: (s or {}).get("value") for e, s in (meta.get("seeds") or {}).items()}
    sheet2_rows: List[List[Any]] = [
        ["Field / Column", "Unit / Value", "Direction / Provenance", "Description"],
        ["run_id", run.get("id") or "", "provenance", "Unique Ligandry screen identifier."],
        ["screen_name", run.get("name") or "", "provenance", "Screen name."],
        ["plan_hash", run.get("plan_hash") or record.get("plan_hash") or "", "provenance", "Sealed pre-run plan SHA-256 hash."],
        ["record_hash", run.get("record_hash") or "", "provenance", "Sealed post-run record SHA-256 hash."],
        ["receptor_mode", main_cell.get("receptor_mode") or "holo", "provenance", "Receptor state for the primary engine."],
        ["waters_excluded", csv_cell(main_cell.get("waters_excluded")), "provenance", "Whether crystallographic waters were excluded."],
        ["seeds", json.dumps(seeds), "provenance", "Seeds used per engine."],
        ["search_census", json.dumps(census), "provenance", "Search convergence census across engines."],
        ["hit_gate", json.dumps(hit_gate), "provenance", "Control-AUC / positive-control hit-gating status."],
        ["exported_at", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "provenance", "UTC export timestamp."],
        ["", "", "", ""],
        ["Column", "Unit", "Direction", "Description"],
    ]
    for col in all_cols:
        unit, direction, desc = _column_meta(col, table)
        sheet2_rows.append([col, unit, direction, desc])

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        "</Types>"
    ).encode("utf-8")

    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    ).encode("utf-8")

    workbook = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        "<sheets>"
        '<sheet name="Results" sheetId="1" r:id="rId1"/>'
        '<sheet name="Units &amp; Metadata" sheetId="2" r:id="rId2"/>'
        "</sheets>"
        "</workbook>"
    ).encode("utf-8")

    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>'
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        "</Relationships>"
    ).encode("utf-8")

    styles = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="2">'
        '<font><sz val="11"/><name val="Calibri"/></font>'
        '<font><b/><sz val="11"/><name val="Calibri"/></font>'
        "</fonts>"
        '<fills count="3">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FFEEF2F7"/></patternFill></fill>'
        "</fills>"
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="2">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        "</cellXfs>"
        "</styleSheet>"
    ).encode("utf-8")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("xl/workbook.xml", workbook)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        zf.writestr("xl/styles.xml", styles)
        zf.writestr("xl/worksheets/sheet1.xml", _sheet_xml(sheet1_rows, freeze_header=True))
        zf.writestr("xl/worksheets/sheet2.xml", _sheet_xml(sheet2_rows, freeze_header=True))
    return buf.getvalue()
