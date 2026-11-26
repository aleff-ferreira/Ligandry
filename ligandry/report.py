"""The HTML report of a screen (UX_SPEC 6.10, API_CONTRACT 8.15): one page with a print stylesheet.

It carries the Sentence, the funnel, a score distribution per engine as inline SVG, the top molecules with their
2D drawing when the audit has one, the flexibility summary, the problems count, the Methods paragraph and the
provenance (versions, seeds, hashes, host). The plan hash is in a `<meta>` tag so the file never travels without
it. Nothing here computes a scientific number: every figure comes from the shaped results table.
"""

from __future__ import annotations

import html
import json
import time
from typing import Any, Dict, List, Optional, Sequence

from .results import ResultsTable, histogram, search_census, summary as results_summary

CSS = """
:root { color-scheme: light dark; --ink: #1b1f24; --muted: #5c6670; --line: #d9dee3; --accent: #2b6cb0; --bg: #ffffff; }
@media (prefers-color-scheme: dark) { :root { --ink: #e6e9ec; --muted: #9aa5b1; --line: #3a4350; --accent: #7fb3ff; --bg: #14181d; } }
html { background: var(--bg); color: var(--ink); font: 15px/1.5 -apple-system, "Segoe UI", Inter, Roboto, sans-serif; }
body { max-width: 960px; margin: 0 auto; padding: 32px 24px; }
h1 { font-size: 26px; margin: 0 0 4px; } h2 { font-size: 18px; margin: 32px 0 8px; border-bottom: 1px solid var(--line); padding-bottom: 4px; }
.sentence { font-size: 17px; margin: 8px 0 16px; } .muted { color: var(--muted); } .chips span { display: inline-block; border: 1px solid var(--line); border-radius: 12px; padding: 1px 10px; margin: 2px 4px 2px 0; font-size: 13px; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; } th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
td.num, th.num { text-align: right; } .flag { font-size: 12px; color: var(--muted); } svg text { fill: var(--ink); font-size: 11px; }
.state { font-size: 12px; color: var(--muted); } .warn { color: #b7791f; } .draw svg { width: 120px; height: 90px; }
.warn-box { border: 1px solid #c53030; border-left-width: 4px; border-radius: 6px; padding: 10px 14px; margin: 12px 0; background: rgba(197, 48, 48, 0.08); }
@media print { body { padding: 0; max-width: none; } h2 { break-after: avoid; } table { break-inside: auto; } tr { break-inside: avoid; } .noprint { display: none; } a { color: inherit; text-decoration: none; } }
"""


def _e(value: Any) -> str:
    return html.escape("" if value is None else str(value))


def _control_tag(kind: Optional[str]) -> str:
    """What the person said the molecule is, in words: a binder control and a non-binder control are not the same thing."""
    return {"binder": " <b>binder control</b>", "nonbinder": " <b>non-binder control</b>"}.get(kind or "", "")


def _convergence_note(census: Dict[str, Dict[str, int]]) -> str:
    """How each search ended, for every engine that explained its stops (nothing is claimed for the others).

    A screen whose searches stopped at a limit is never summarised as having no problems: its best poses can change with a
    larger search budget.
    """
    notes = []
    for engine, c in census.items():
        if c["not_converged"]:
            notes.append(f'<p class="warn">{_e(engine)}: {c["not_converged"]:,} of {c["searched"]:,} searches ended at the search limit, not at the '
                         "engine's convergence test. Their best pose and score can change with a larger search budget.</p>")
        else:
            notes.append(f'<p class="muted">{_e(engine)}: all {c["searched"]:,} searches ended at the engine\'s convergence test.</p>')
    return "".join(notes)


def _fig(fig: Optional[Dict[str, Any]]) -> str:
    """One Figure as text: the value with its unit, or its state in words (a blank cell is a bug, L6)."""
    if not fig:
        return '<span class="state">not available</span>'
    state = fig.get("state")
    if state in ("value", "zero", "estimated") and fig.get("value") is not None:
        value = fig["value"]
        text = f"{value:.2f}" if isinstance(value, float) else str(value)
        text = text.replace("-", "−")
        unit = f' <span class="muted">{_e(fig.get("unit"))}</span>' if fig.get("unit") else ""
        return f"{text}{unit}" + (' <span class="state">(estimate)</span>' if state == "estimated" else "")
    reason = fig.get("reason") or state
    return f'<span class="state">{_e(state)}: {_e(reason)}</span>'


def distribution_svg(table: ResultsTable, width: int = 420, height: int = 140) -> str:
    """Score distributions per engine as one inline SVG (bars from server-computed bins)."""
    panels = []
    engines = table.engines or []
    for i, engine in enumerate(engines):
        values = [row["engines"][engine]["score_value"] for row in table.rows
                  if engine in row["engines"] and row["engines"][engine].get("score_value") is not None]
        h = histogram(values, bins=20)
        x0 = i * (width + 24)
        parts = [f'<text x="{x0}" y="12">{_e(table.metrics.get(engine, {}).get("unit", ""))} {_e(engine)} (n={h["n"]})</text>']
        if h["counts"]:
            top = max(h["counts"]) or 1
            bw = width / max(1, len(h["counts"]))
            for j, c in enumerate(h["counts"]):
                bh = (height - 40) * c / top
                parts.append(f'<rect x="{x0 + j * bw:.1f}" y="{height - 20 - bh:.1f}" width="{max(bw - 1, 1):.1f}" height="{bh:.1f}" fill="currentColor" opacity="0.7"/>')
            parts.append(f'<text x="{x0}" y="{height - 4}">{h["edges"][0]:.2f}</text>')
            parts.append(f'<text x="{x0 + width - 40}" y="{height - 4}">{h["edges"][-1]:.2f}</text>')
        else:
            parts.append(f'<text x="{x0}" y="{height / 2}">no scores</text>')
        panels.append("".join(parts))
    total_w = max(1, len(engines)) * (width + 24)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {total_w} {height}" width="{total_w}" height="{height}" role="img" '
            f'aria-label="Score distribution per engine">{"".join(panels)}</svg>')


def _drawing_svg(drawing: Optional[Dict[str, Any]]) -> str:
    if not drawing or not drawing.get("atoms"):
        return ""
    atoms = {a["i"]: a for a in drawing["atoms"]}
    lines = []
    for b in drawing.get("bonds", []):
        a, c = atoms.get(b["a"]), atoms.get(b["b"])
        if a and c:
            colour = {"free": "#2b6cb0", "frozen": "#b7791f", "cut": "#c53030"}.get(b.get("state"), "currentColor")
            lines.append(f'<line x1="{a["x"]:.2f}" y1="{a["y"]:.2f}" x2="{c["x"]:.2f}" y2="{c["y"]:.2f}" stroke="{colour}" stroke-width="0.12"/>')
    labels = [f'<text x="{a["x"]:.2f}" y="{a["y"]:.2f}" font-size="0.5" text-anchor="middle">{_e(a["el"])}</text>'
              for a in drawing["atoms"] if a.get("el") not in ("C", "H")]
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{_e(drawing.get("viewBox", "0 0 10 10"))}">{"".join(lines + labels)}</svg>'


def _methods(doc: Dict[str, Any], table: ResultsTable, run: Dict[str, Any]) -> str:
    record = run.get("record") if isinstance(run.get("record"), dict) else {}
    plan = record.get("plan") if isinstance(record.get("plan"), dict) else {}
    if plan.get("methods"):
        return str(plan["methods"])
    versions = doc.get("versions") or {}
    engines = ", ".join(f"{e} {versions.get(e) or '(version not recorded)'}" for e in table.engines) or "no engine"
    tools = versions.get("tools") or {}
    prep = (f"Molecules were prepared with Meeko {tools.get('meeko', '?')} and RDKit {tools.get('rdkit', '?')} "
            "(3D coordinates from ETKDG, torsion trees from Meeko) and docked with every rotatable bond free unless the "
            "flexibility settings say otherwise." if tools else "Molecule preparation tool versions were not recorded.")
    seeds = doc.get("seeds") or {}
    seed_text = "; ".join(f"{e}: seed {s.get('value')} ({s.get('source')})" for e, s in seeds.items() if isinstance(s, dict)) or "no seeds recorded"
    box = (run.get("config") or {}).get("box")
    box_text = (f"The search box was centred at ({', '.join(f'{c:g}' for c in box['center'])}) Å with edges "
                f"{' × '.join(f'{s:g}' for s in box['size'])} Å." if box else "No search box was recorded.")
    flex_engines = [e for e in table.engines if e in ("boltz2", "dynamicbind")]
    rigid_engines = [e for e in table.engines if e not in ("boltz2", "dynamicbind")]
    if flex_engines and rigid_engines:
        receptor_note = ("The protein was held rigid for classical/CNN engines, while co-folded/induced-fit complexes "
                         f"({', '.join(flex_engines)}) were Kabsch-superposed onto the reference receptor Cα frame.")
    elif flex_engines:
        receptor_note = (f"Receptor flexibility was modelled by {', '.join(flex_engines)} and complexes were "
                         "Kabsch-superposed onto the reference receptor Cα frame.")
    else:
        receptor_note = "The protein was held rigid."
    return f"{doc.get('sentence_plain', '')} Engines: {engines}. {prep} {box_text} Random seeds: {seed_text}. {receptor_note}"


def render(run: Dict[str, Any], doc: Dict[str, Any], table: ResultsTable, top: int = 20, names: Optional[Sequence[str]] = None) -> str:
    """The report page. `doc` is the run document (`api.runs.run_document`); `names` restricts the molecule table."""
    plan_hash = doc.get("plan_hash") or ""
    funnel = doc.get("funnel") or {}
    rows = [r for r in table.sort(table.rows, None) if names is None or r["ligand"] in set(names)]
    engines = table.engines
    banner = doc.get("banner") or {}
    chips = [banner.get("protein"), banner.get("molecules"), banner.get("seed"), banner.get("skipped"),
             f"plan {banner.get('plan_short')}" if banner.get("plan_short") else None,
             "Rigid body (your choice)" if banner.get("stamp") == "rigid_body" else None]
    head_cells = "".join(f'<th class="num">{_e(e)}<br><span class="muted">{_e(table.metrics.get(e, {}).get("unit", ""))}, '
                         f'{"lower" if table.metrics.get(e, {}).get("direction", "lower_better") == "lower_better" else "higher"} is better</span></th>' for e in engines)
    body_rows = []
    for row in rows[:top]:
        flex = row.get("flex") or {}
        cells = "".join(f'<td class="num">{_fig(row["engines"].get(e, {}).get("score"))}</td>' for e in engines)
        free = flex.get("free_bonds")
        confirmed = (flex.get("engine_confirmed") or {})
        if isinstance(confirmed, dict) and "value" in confirmed:
            conf_text = f'{confirmed.get("value")} ({confirmed.get("basis")})'
        else:
            conf_text = ", ".join(f"{e}: {(c or {}).get('value', 'n/a')}" for e, c in confirmed.items()) if isinstance(confirmed, dict) else ""
        flags = " ".join(f'<span class="flag">{_e(f)}</span>' for f in row.get("flags", []))
        drawing = _drawing_svg(((row.get("audit") or {}).get("drawing")) if isinstance(row.get("audit"), dict) else None)
        body_rows.append(f'<tr><td class="num">{_e(row.get("rank") or "")}</td><td>{_e(row["ligand"])}{_control_tag(row.get("control"))} {flags}'
                         f'<div class="draw">{drawing}</div></td>{cells}<td class="num">{_e(free if free is not None else "n/a")}'
                         f'<br><span class="state">{_e(conf_text)}</span></td><td class="num">{_e(row.get("problems", 0))}</td></tr>')
    problems = sum(1 for r in table.rows if r.get("problems"))
    per_engine = []
    for e in engines:
        counts = {s: sum(1 for r in table.rows if r["engines"].get(e, {}).get("status") == s) for s in ("done", "failed", "skipped", "pending", "missing")}
        per_engine.append(f"<tr><td>{_e(e)}</td>" + "".join(f'<td class="num">{counts[s]}</td>' for s in ("done", "failed", "skipped", "pending", "missing")) + "</tr>")
    versions = doc.get("versions") or {}
    host = doc.get("host") or {}
    commands = doc.get("commands") or {}
    flex_doc = doc.get("flexibility") or {}
    generated = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime())
    sum_doc = results_summary(table)
    hit_gate = sum_doc.get("hit_gate") or {}
    enrichment = sum_doc.get("enrichment")
    gate_callout = ""
    if sum_doc.get("hit_gated"):
        auc_txt = f"{hit_gate['auc']:.2f}" if isinstance(hit_gate.get("auc"), (int, float)) else "n/a"
        failed_txt = f" Failed controls: {', '.join(hit_gate['failed_controls'])}." if hit_gate.get("failed_controls") else ""
        gate_callout = (
            f'<div class="warn-box" role="alert" data-hit-gated="true">'
            f'<strong>Hit calls withheld (0 validated hits):</strong> {_e(hit_gate.get("reason") or "Control validation failed.")} '
            f'Raw candidates above cutoff: {_e(hit_gate.get("raw_hits", 0))}. Control ROC-AUC: {_e(auc_txt)} '
            f'(threshold &gt; {_e(hit_gate.get("auc_threshold", 0.5))}).{_e(failed_txt)}</div>'
        )
    enr_note = ""
    if isinstance(enrichment, dict):
        enr_note = (
            f'<p class="muted">Control enrichment (n={_e(enrichment.get("n_actives"))} actives / '
            f'{_e(enrichment.get("n_total"))} total): ROC-AUC {_fig(enrichment.get("roc_auc"))}, '
            f'BEDROC(20) {_fig(enrichment.get("bedroc_20"))}, EF1% {_fig(enrichment.get("ef_1pct"))}.</p>'
        )
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="ligandry-plan-hash" content="{_e(plan_hash)}"><meta name="ligandry-record-hash" content="{_e(doc.get('record_hash') or '')}">
<title>Ligandry report: {_e(run.get('name'))}</title><style>{CSS}</style></head>
<body>
<header><h1>{_e(run.get('name'))}</h1><div class="muted">Ligandry report, generated {generated}. Status: {_e(doc.get('status'))}. {_e(doc.get('summary') or '')}</div>
<p class="sentence">{_e(doc.get('sentence_plain'))}</p>
<div class="chips">{"".join(f"<span>{_e(c)}</span>" for c in chips if c)}</div>{gate_callout}</header>
<h2>What happened</h2>
<table><thead><tr>{"".join(f"<th class=num>{_e(k.replace('_', ' '))}</th>" for k in ("input", "prepared", "prep_failed", "docked", "failed", "skipped", "not_attempted"))}</tr></thead>
<tbody><tr>{"".join(f"<td class=num>{_e(funnel.get(k, 0))}</td>" for k in ("input", "prepared", "prep_failed", "docked", "failed", "skipped", "not_attempted"))}</tr></tbody></table>
<p class="muted">{_e(problems)} molecule(s) have problems; every one is listed on the Problems page and in table.csv with the engine's own message.</p>
{_convergence_note(search_census(table))}
{enr_note}
<table><thead><tr><th>Engine</th><th class="num">docked</th><th class="num">failed</th><th class="num">skipped</th><th class="num">pending</th><th class="num">not run</th></tr></thead><tbody>{"".join(per_engine)}</tbody></table>
<h2>Scores</h2>
<figure>{distribution_svg(table)}<figcaption class="muted">Score distribution per engine (server-computed bins; the unit and direction are in each panel's title).</figcaption></figure>
<h2>Top {min(top, len(rows))} of {len(rows)} molecules</h2>
<table><thead><tr><th class="num">#</th><th>Molecule</th>{head_cells}<th class="num">Free bonds<br><span class="muted">written; engine-confirmed</span></th><th class="num">Problems</th></tr></thead>
<tbody>{"".join(body_rows) or '<tr><td colspan="99" class="muted">No molecules in this selection.</td></tr>'}</tbody></table>
<h2>Flexibility</h2>
<p>{_e(flex_doc.get('headline_plain') or banner.get('molecules') or 'No flexibility facts were recorded.')} Mode: {_e(flex_doc.get('mode') or 'flexible')}.
{"Acknowledged rigid-body docking: " + _e(json.dumps(flex_doc.get("ack"))) if flex_doc.get("ack") else ""}
<span class="muted">Options hash {_e((flex_doc.get('options_hash') or '')[:12])}.</span></p>
<h2>Methods</h2><p>{_e(_methods(doc, table, run))}</p>
<h2>Provenance</h2>
<table><tbody>
<tr><th>Plan hash</th><td>{_e(plan_hash or 'none (legacy run)')}</td></tr>
<tr><th>Record hash</th><td>{_e(doc.get('record_hash') or 'not sealed yet')}</td></tr>
<tr><th>Versions</th><td>{_e(json.dumps({k: v for k, v in versions.items() if k != 'autogrid'}, default=str))}</td></tr>
<tr><th>Seeds</th><td>{_e(json.dumps(doc.get('seeds') or {}, default=str))}</td></tr>
<tr><th>Host</th><td>{_e(json.dumps(host, default=str)) if host else 'not recorded'}</td></tr>
<tr><th>Device</th><td>{_e(json.dumps(doc.get('device'), default=str)) if doc.get('device') else 'not recorded'}</td></tr>
<tr><th>Commands</th><td>{"<br>".join(f"<code>{_e(e)}: {_e(' '.join(c))}</code>" for e, c in commands.items()) or 'not recorded'}</td></tr>
</tbody></table>
<p class="muted noprint">Print this page (Ctrl+P) to save it as a PDF; the layout is made for print.</p>
</body></html>
"""
