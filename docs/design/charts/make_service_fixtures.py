#!/usr/bin/env python3
"""Records what the real Python service sends for `GET /api/runs/{id}/results/aggregates`, as fixtures for the chart parser's tests.

    .venv/bin/python docs/design/charts/make_service_fixtures.py apps/web/src/shared/charts/fixtures

The table is the one tests/test_aggregates.py builds: six molecules, two engines, `c` the control. `service.json` is the
full document at `top_n=3`; `service-binned.json` the same with the row cap lowered to 3, so every scatter arrives as 2D bins.
Re-run it when the service's shape changes and commit the result; the parser's test reads these files, not a hand-written copy.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from ligandry.results import ResultsTable, aggregates  # noqa: E402

NAMES = ["a", "b", "c", "d", "e", "f"]
AD = [-9, -8, -7.5, -7, -6, -5]
GN = [6.5, 6.9, 5.0, 6.0, 5.5, 4.0]


def table() -> ResultsTable:
    run = {"status": "done", "config": {"engines": ["autodock-gpu", "gnina"], "controls": ["c"]}, "meta": {}}
    rows = []
    for i, name in enumerate(NAMES):
        for engine, scores in (("autodock-gpu", AD), ("gnina", GN)):
            rows.append({"ligand": name, "engine": engine, "status": "done", "score": scores[i], "extras": {}, "flex": {"free_bonds": i + 1, "valid": True, "flags": []}})
    return ResultsTable(run, rows)


if __name__ == "__main__":
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    (out / "service.json").write_text(json.dumps(aggregates(table(), top_n=3), indent=1) + "\n")
    # Compact: the 2D bins are 40 by 40 numbers.
    (out / "service-binned.json").write_text(json.dumps(aggregates(table(), top_n=3, point_limit=3), separators=(",", ":")) + "\n")
    print(f"wrote {out}/service.json and {out}/service-binned.json")
