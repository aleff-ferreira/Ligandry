#!/usr/bin/env python3
"""Re-anchors `docs/PIPELINE_RULE_INDEX.md` to the current `docs/UX_SPEC.md` and `docs/API_CONTRACT.md`.

The index links every named requirement to the line of the specification that defines it (`[line 73](UX_SPEC.md#L73)`) and every
section of the contract to its heading. Those line numbers move whenever either document gains or loses a line above them, so they
go stale on the first edit. This script finds each one again from what the line *is*, not from where it used to be:

* a requirement (`MD1`, `AC-HOME-01`, `S03`, `HF01`, `I11`, ...) is defined on the one line that opens with its ID, in one of the
  three forms the specification uses: a table row (`| MD1 | ...`, ``| `HF01` | ...``), a list item (`- **AC-HOME-01** ...`) or a
  bold lead (`**S03 No way to download.** ...`). The script stops with a message if an ID has no such line or more than one, so a
  renamed or duplicated requirement is never silently pointed at the wrong line;
* a contract section is the heading whose text equals the entry's title.

    python scripts/reanchor_rule_index.py            # rewrite the anchors in place
    python scripts/reanchor_rule_index.py --check    # change nothing; exit 1 (and say which) when an anchor is stale

The excerpts and the counts in the index are not touched: they say what the requirement was when the index was written, and the
specification stays authoritative.
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from typing import Dict, List, Tuple

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"

ROW = re.compile(r"^\| ([^|]+?) \| \[line (\d+)\]\(UX_SPEC\.md#L(\d+)\) \| (.*) \|$")
SECTION = re.compile(r"^- \[(.*)\]\(API_CONTRACT\.md#L(\d+)\)$")
HEADING = re.compile(r"^#+\s+(.*?)\s*$")


def definition(requirement: str) -> "re.Pattern[str]":
    """The line that defines a requirement: a table row, a list item or a bold lead that opens with its ID."""
    r = re.escape(requirement)
    return re.compile(rf"^(\| ?`?{r}`? ?\||- \*\*{r}\*\*|\*\*{r}[ .])")


def reanchor(index: List[str], spec: List[str], contract: List[str]) -> Tuple[List[str], List[str], int]:
    """(the index with current anchors, the problems found, how many anchors changed)."""
    headings: Dict[str, List[int]] = {}
    for number, line in enumerate(contract, 1):
        found = HEADING.match(line)
        if found:
            headings.setdefault(found.group(1), []).append(number)
    out: List[str] = []
    problems: List[str] = []
    changed = 0
    for line in index:
        row = ROW.match(line)
        if row:
            requirement = row.group(1).strip()
            hits = [i for i, text in enumerate(spec, 1) if definition(requirement).search(text)]
            if len(hits) != 1:
                problems.append(f"{requirement}: {len(hits)} defining lines in UX_SPEC.md ({', '.join(map(str, hits)) or 'none'}), expected exactly one")
                out.append(line)
                continue
            new = f"| {row.group(1)} | [line {hits[0]}](UX_SPEC.md#L{hits[0]}) | {row.group(4)} |"
            changed += new != line
            out.append(new)
            continue
        section = SECTION.match(line)
        if section:
            hits = headings.get(section.group(1), [])
            if len(hits) != 1:
                problems.append(f"{section.group(1)!r}: {len(hits)} headings in API_CONTRACT.md, expected exactly one")
                out.append(line)
                continue
            new = f"- [{section.group(1)}](API_CONTRACT.md#L{hits[0]})"
            changed += new != line
            out.append(new)
            continue
        out.append(line)
    return out, problems, changed


def main(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--check", action="store_true", help="change nothing; exit 1 when an anchor is stale")
    args = parser.parse_args(argv)
    path = DOCS / "PIPELINE_RULE_INDEX.md"
    text = path.read_text()
    index = text.splitlines()
    spec = (DOCS / "UX_SPEC.md").read_text().splitlines()
    contract = (DOCS / "API_CONTRACT.md").read_text().splitlines()
    out, problems, changed = reanchor(index, spec, contract)
    for problem in problems:
        print(f"reanchor_rule_index: {problem}", file=sys.stderr)
    if problems:
        return 2
    if args.check:
        print(f"reanchor_rule_index: {changed} stale anchor(s)" if changed else "reanchor_rule_index: every anchor is current")
        return 1 if changed else 0
    path.write_text("\n".join(out) + ("\n" if text.endswith("\n") else ""))
    print(f"reanchor_rule_index: {changed} anchor(s) rewritten" if changed else "reanchor_rule_index: every anchor was already current")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
