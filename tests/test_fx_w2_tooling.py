"""The repository's own checks (wave 2, cluster TOOLING): tests that cannot fail, the switch for the tests that need the owner's
installation, the skip budget, and the shape of the CI workflows.

Everything here reads files or runs a script; nothing needs a server, an engine or the network.
"""

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTS = ROOT / "tests"


# ---- F306: an assertion that ends in `or True` can never fail ---------------------------------------------------------------------
def always_true(node: ast.expr) -> bool:
    """Whether an assertion's condition holds whatever the code does: a constant that is true, a non-empty tuple (the
    `assert (cond, "message")` slip), an `or` with such an operand, or an `and` of nothing else."""
    if isinstance(node, ast.Constant):
        return bool(node.value)
    if isinstance(node, ast.Tuple):
        return bool(node.elts)
    if isinstance(node, ast.BoolOp):
        parts = [always_true(value) for value in node.values]
        return any(parts) if isinstance(node.op, ast.Or) else all(parts)
    return False


def tautologies(source: str, name: str = "<test>") -> list:
    return [node.lineno for node in ast.walk(ast.parse(source, filename=name)) if isinstance(node, ast.Assert) and always_true(node.test)]


def test_the_detector_finds_what_it_is_there_for_and_nothing_else():
    assert tautologies("assert a and b or True") == [1]
    assert tautologies("assert any(x for x in y) or True\nassert 1") == [1, 2]
    assert tautologies("assert (a, 'message')") == [1]
    assert tautologies("assert True") == [1]
    assert tautologies("assert a or b") == []
    assert tautologies("assert a and True") == []                   # redundant, but it can fail
    assert tautologies("assert (a or True) and b") == []            # the `and` can still fail
    assert tautologies("assert a, 'it must hold'") == []
    assert tautologies("callback = lambda url: opened.append(url) or True") == []      # not an assertion


def test_no_test_in_the_suite_asserts_something_that_cannot_fail():
    """`assert A and B or True` was written three times; one of them hid that a resume skipping its finished steps was never exercised (F306)."""
    found = []
    for path in sorted(TESTS.rglob("*.py")):
        if "__pycache__" in path.parts:
            continue
        found += [f"{path.relative_to(ROOT)}:{line}" for line in tautologies(path.read_text(encoding="utf-8"), str(path))]
    assert found == [], "assertions that can never fail: " + ", ".join(found)
