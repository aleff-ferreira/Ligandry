#!/usr/bin/env python3
"""Fail when a pytest run skipped more tests than the budget allows (F307).

A skipped test is a test that did not run, and a green run says nothing about it. CI installs only the pure-Python part of Ligandry
(`pip install -e ".[server,dev]"`), so the tests that need the chemistry environments (RDKit, Meeko, PDB2PQR, AutoGrid4, PoseBusters), an
engine or the owner's installation skip there by design. The budget is how many a clean environment skips today. A change that makes one
more test skip (a fixture that stopped finding its input, a new test that needs something CI lacks) fails the job, and whoever made it
decides in the same change whether the budget moves, with the reason in the commit.

    python -m pytest -q -rs --junitxml=junit.xml
    python scripts/check_skip_budget.py junit.xml                # the budget below
    python scripts/check_skip_budget.py junit.xml --budget 120   # another one

How the number was measured: the whole suite with an empty HOME and no LIGANDRY_* variable, on a machine without `uv` on the PATH (the three
tests that dock on the GPU skip as well without `LIGANDRY_TEST_REAL=1`; they were left out of the run anyway). That machine skips one test a
CI runner does not (`test_source_checkout_builds_placeholder_web_automatically` needs `uv`), so the number is an upper bound for CI. What
skips, by reason:

    needs the owner's installation (`LIGANDRY_TEST_REAL=1`, tests/real_env.py)   the RDKit/Meeko/PDB2PQR/AutoGrid4 workers and the real engines
    LIGANDRY_TEST_POSEBUSTERS_SITE                                               the PoseBusters checker (tests/test_validity.py)
    LIGANDRY_TEST_PROTONATION_PYTHON                                             the protonation component (tests/test_protonation_chemistry.py)
    LIGANDRY_BENCH_DATA                                                          the public benchmark (tests/bench)

The script reads only the junit file and the standard library, so it runs on every Python the project supports.
"""

import argparse
import collections
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import List, Tuple

BUDGET = 79                                 # measured 5 December 2026 (see above); keep it equal to what a clean environment skips


def skipped_tests(junit: Path) -> Tuple[int, List[Tuple[str, str]]]:
    """(the number of tests in the file, [(test id, reason)] of those that were skipped). An expected failure is not a skip."""
    root = ET.parse(junit).getroot()
    suites = [root] if root.tag == "testsuite" else list(root)
    total, skipped = 0, []
    for suite in suites:
        for case in suite.iter("testcase"):
            total += 1
            mark = case.find("skipped")
            if mark is not None and mark.get("type") != "pytest.xfail":
                skipped.append((f"{case.get('classname')}::{case.get('name')}", (mark.get("message") or "").strip()))
    return total, skipped


def report(skipped: List[Tuple[str, str]], budget: int, total: int) -> str:
    by_reason = collections.Counter(reason for _, reason in skipped)
    lines = [f"{len(skipped)} of {total} tests skipped; the budget is {budget}."]
    for reason, count in by_reason.most_common(12):
        lines.append(f"  {count:4d}  {reason[:150] or '(no reason given)'}")
    if len(by_reason) > 12:
        lines.append(f"  ...and {len(by_reason) - 12} more reasons")
    return "\n".join(lines)


def main(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(description="Fail when a pytest junit file records more skipped tests than the budget.")
    parser.add_argument("junit", type=Path, help="the file written by `pytest --junitxml=...`")
    parser.add_argument("--budget", type=int, default=BUDGET, help=f"the most skipped tests accepted (default {BUDGET})")
    args = parser.parse_args(argv)
    if not args.junit.is_file():
        print(f"no junit file at {args.junit}: run pytest with --junitxml first", file=sys.stderr)
        return 2
    try:
        total, skipped = skipped_tests(args.junit)
    except ET.ParseError as exc:
        print(f"{args.junit} is not a junit file: {exc}", file=sys.stderr)
        return 2
    if total == 0:
        print(f"{args.junit} lists no tests: a run that collected nothing is not a pass", file=sys.stderr)
        return 2
    print(report(skipped, args.budget, total))
    if len(skipped) > args.budget:
        print(f"\nFAIL: {len(skipped) - args.budget} more skipped than the budget. A test that used to run is skipped now, or a new test needs "
              "something CI does not have. Fix that, or raise BUDGET in scripts/check_skip_budget.py and say why in the commit.", file=sys.stderr)
        return 1
    if args.budget - len(skipped) > 5:
        print(f"\nnote: {args.budget - len(skipped)} fewer skips than the budget; lower BUDGET to {len(skipped)} so the next new skip is caught.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
