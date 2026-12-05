"""Where a `navigate` or `link` fix goes (API_CONTRACT 1.2; audit findings F153 and F327; backlog N104, N105 and N106).

The server names the target of a fix in `to`. The interface (apps/web/src/shared/shell/fixes.tsx, `fixRoute` and `linkTarget`) follows these forms:

* a rooted route that starts with `/` and is not under `/api/` (`/engines`, `/setup/choose`, `/screens/<id>/record`): a `navigate` or a `link` fix;
* a bare name in the Plan's own notices and the message catalogue: a step of the new-screen wizard (`molecules`) or a section (`doctor`): the same;
* a `link` fix only: an absolute http(s) address, which opens in a new tab (E_ORIGIN: "Open Ligandry at its own address"), or a path under `/api/`,
  which is a download (`/api/libraries/<id>/problems?format=csv`).

Anything else is not followed, and a fix the interface cannot follow is a button that does nothing. The bare name `engines` is the Engines step of the
wizard; the engines manager is the route `/engines`, so a catalogue fix that means the manager must say so. This test reads every literal target in the
Python package and in the catalogue and checks that the interface knows it. The names and prefixes the interface follows are read from the web sources,
so the two sides cannot drift apart unseen.
"""

import json
import re
from pathlib import Path
from typing import Optional

ROOT = Path(__file__).resolve().parent.parent
FIXES_TSX = ROOT / "apps/web/src/shared/shell/fixes.tsx"

# A target written as a literal in Python, with the kind it belongs to (None: always a navigate fix): `Fix(..., kind="navigate", to="molecules")`, the same as a
# dict, the installer's `fix("id", "label", "navigate", to="/engines")`, the Home page's `_fix("id", "label", "/setup")`, and the `to=` of `outbound.require` and
# `serverpaths.require`, which build an "upload instead" fix. A target that starts with a placeholder (`f"{problems}?code=X"`) is built at run time from a
# route and is not checked; one that starts with a literal path (`f"/screens/{run_id}/record"`) is checked up to its first placeholder.
LITERAL_TARGETS = [
    (re.compile(r'kind="(navigate|link)",\s*to=f?"([^"]+)"'), 1, 2),
    (re.compile(r'"kind":\s*"(navigate|link)",\s*"to":\s*f?"([^"]+)"'), 1, 2),
    (re.compile(r'\bfix\(\s*"[^"]*",\s*"[^"]*",\s*"(navigate|link)",\s*to=f?"([^"]+)"'), 1, 2),
    (re.compile(r'\b_fix\(\s*"[^"]*",\s*"[^"]*",\s*f?"([^"]+)"\s*\)'), None, 1),
    (re.compile(r'\brequire\([^()]*?\bto="([^"]+)"'), None, 1),
]
PLACEHOLDER = re.compile(r"\{[^}]*\}")

# A catalogue `navigate` fix with no target: the server adds it where it raises the error (`outbound.require("pdb_fetch", to="target")`).
COMPLETED_AT_RUN_TIME = {("errors.E_OFFLINE.pdb_fetch.fixes", "upload")}

# Fix ids that mean "go and repair, rebuild or remove a program": the engines manager (`/engines`), never the wizard step of the same word.
MANAGER_VERBS = {"repair", "remote", "rebuild", "install"}


def resolved_names() -> set:
    """The bare names the interface resolves: the wizard steps of `entities/plan` and the sections of `shell/fixes.tsx`."""
    steps = (ROOT / "apps/web/src/entities/plan/index.ts").read_text(encoding="utf-8")
    block = steps[steps.index("NEW_WIZARD_STEPS"):]
    block = block[:block.index("];")]
    names = set(re.findall(r"id:\s*'(\w+)',\s*href:\s*'/", block))
    names |= set(re.findall(r"\['(\w+)',\s*'/[^']*'\]", FIXES_TSX.read_text(encoding="utf-8")))
    return names


def download_prefix() -> str:
    """The start of a `link` target that the interface downloads instead of navigating to (`export const DOWNLOAD_PREFIX = '/api/'`)."""
    found = re.search(r"export const DOWNLOAD_PREFIX = '([^']+)'", FIXES_TSX.read_text(encoding="utf-8"))
    assert found, "fixes.tsx must declare DOWNLOAD_PREFIX: the one place that says which `link` targets are downloads"
    return found.group(1)


def followed_as(kind: str, to: str, names: set) -> Optional[str]:
    """How the interface follows a fix of this kind to this target (the rules above), or None when it does not."""
    to = PLACEHOLDER.sub("X", to)
    if to.startswith("//"):
        return None
    if to.startswith(download_prefix()):
        return "download" if kind == "link" else None
    if to.startswith("/"):
        return "route"
    if re.match(r"https?://", to):
        return "external" if kind == "link" else None
    return "name" if to in names else None


def literal_targets():
    """(where, kind, target) of every fix target written as a literal in the Python package."""
    found = []
    for path in sorted(ROOT.glob("ligandry/**/*.py")):
        text = path.read_text(encoding="utf-8", errors="ignore")
        for pattern, kind_group, to_group in LITERAL_TARGETS:
            for m in pattern.finditer(text):
                to = m.group(to_group)
                if PLACEHOLDER.sub("X", to).startswith("X"):
                    continue
                found.append((f"{path.relative_to(ROOT).as_posix()}:{text.count(chr(10), 0, m.start()) + 1}", m.group(kind_group) if kind_group else "navigate", to))
    return found


def catalogue_fixes():
    """(message id, fix) of every fix of kind navigate or link in the catalogue."""
    found = []
    for path in sorted((ROOT / "ligandry/messages").glob("*.json")):
        for key, value in json.loads(path.read_text(encoding="utf-8")).items():
            if isinstance(value, list):
                found += [(key, fix) for fix in value if isinstance(fix, dict) and fix.get("kind") in ("navigate", "link")]
    return found


def test_the_interface_resolves_the_wizard_steps_and_the_sections():
    names = resolved_names()
    assert {"overview", "target", "pocket", "molecules", "engines", "flexibility", "review"} <= names
    assert {"doctor", "setup", "targets"} <= names


def test_the_interface_downloads_a_link_to_the_api_and_does_not_navigate_to_it():
    assert download_prefix() == "/api/"
    names = resolved_names()
    assert followed_as("link", "/api/libraries/abc/problems?format=csv", names) == "download"
    assert followed_as("navigate", "/api/libraries/abc/problems?format=csv", names) is None
    assert followed_as("link", "https://example.org/", names) == "external" and followed_as("navigate", "https://example.org/", names) is None
    assert followed_as("link", "http://127.0.0.1:8000/", names) == "external"
    assert followed_as("navigate", "/engines", names) == "route" and followed_as("link", "/engines", names) == "route"
    assert followed_as("navigate", "engines", names) == "name"
    assert [followed_as(k, to, names) for k in ("navigate", "link") for to in ("log", "problems.csv", "//example.org/x", "javascript:alert(1)", "")] == [None] * 10


def test_the_scan_finds_the_targets_it_is_meant_to_check():
    """A pattern that silently matched nothing would let every target pass."""
    found = literal_targets()
    targets = [to for _where, _kind, to in found]
    assert len(targets) >= 40
    assert {"molecules", "engines", "target", "pocket"} <= set(targets)
    assert "/setup/choose" in targets
    assert ("link" in {kind for _where, kind, _to in found}), "no `link` fix was found: the patterns for link fixes match nothing"
    assert any(to.startswith("http://") for to in targets), "the E_ORIGIN link to the server's own address was not found"
    assert len(catalogue_fixes()) >= 20


def test_every_literal_target_in_the_python_package_is_followed_by_the_interface():
    names = resolved_names()
    unknown = [(where, kind, to) for where, kind, to in literal_targets() if followed_as(kind, to, names) is None]
    assert unknown == [], f"a fix names a target the interface cannot follow (a button that does nothing): {unknown}"


def test_every_target_in_the_catalogue_is_followed_by_the_interface():
    names = resolved_names()
    unknown = sorted((key, fix["id"], fix["kind"], fix["to"]) for key, fix in catalogue_fixes() if fix.get("to") and followed_as(fix["kind"], fix["to"], names) is None)
    assert unknown == [], f"catalogue fixes the interface cannot follow: {unknown}"


def test_a_navigate_fix_of_the_catalogue_names_a_target_unless_the_server_adds_it():
    without = {(key, fix["id"]) for key, fix in catalogue_fixes() if not fix.get("to")}
    assert without == COMPLETED_AT_RUN_TIME, f"a navigate or link fix without a target is a button that does nothing: {sorted(without - COMPLETED_AT_RUN_TIME)}"
    receptors = (ROOT / "ligandry/api/receptors.py").read_text(encoding="utf-8")
    assert 'outbound.require("pdb_fetch", to="target")' in receptors


def test_the_engines_manager_is_the_route_engines_and_never_the_bare_name_of_the_wizard_step():
    """N105: `engines` alone is the Engines step of the wizard; repairing, rebuilding or removing an engine happens in the manager at `/engines`."""
    wrong = sorted((key, fix["id"], fix["to"]) for key, fix in catalogue_fixes()
                   if fix.get("to") and (fix["id"] in MANAGER_VERBS or re.search(r"\b(repair|install|remove|rebuild)\b", fix["label"], re.I)) and not fix["to"].startswith("/"))
    assert wrong == [], f"these fixes mean the engines manager but name a wizard step: {wrong}"
    by_id = {(key, fix["id"]): fix["to"] for key, fix in catalogue_fixes() if fix.get("to")}
    for manager in [("engines.E_SELFTEST_FAILED.fixes", "repair"), ("engines.ENGINE_UNHEALTHY.fixes", "repair"), ("install.E_GLIBC_TOO_OLD.fixes", "remote")]:
        assert by_id[manager] == "/engines", manager
    # The wizard's own fixes keep the bare name: the Plan's notices say it the same way.
    assert by_id[("plan.E_NO_ENGINES.fixes", "choose_engine")] == "engines"


def test_every_link_fix_in_the_python_package_says_what_it_opens():
    """N106: the two `link` fixes of the API are an address to open (E_ORIGIN) and a download (the list of skipped entries of a molecule set)."""
    found = {(where.split(":")[0], to) for where, kind, to in literal_targets() if kind == "link"}
    assert found == {("ligandry/api/session.py", "http://127.0.0.1:{port}/"), ("ligandry/api/libraries.py", "/api/libraries/{library_id}/problems?format=csv")}, found
