"""Where a `navigate` fix goes (API_CONTRACT 1.2; audit findings F153 and F327).

The server names the target of a `navigate` fix in `to`: an interface route that starts with `/` (`/engines`, `/setup/choose`), or, in the Plan's own
notices and the message catalogue, a bare name: a step of the new-screen wizard (`molecules`) or a section (`doctor`). The browser resolves the bare
names in `useFixRunner` (apps/web/src/shared/shell/fixes.tsx, `fixRoute`); a path it does not know is not followed, so a name the interface cannot
resolve is a button that does nothing. This test reads every literal `navigate` target in the Python package and in the catalogue and checks that
the interface knows it. The names the interface resolves are read from the web sources, so the two sides cannot drift apart unseen.
(`link` fixes are not read here: they carry downloads and addresses, not routes.)
"""

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# A target written as a literal in Python: `Fix(..., kind="navigate", to="molecules")`, the same as a dict, the installer's `fix("id", "label", "navigate", to="/engines")`
# and the Home page's `_fix("id", "label", "/setup")` (which is always a navigate fix). Targets built at run time (`f"/screens/{run_id}/record"`) are routes by
# construction and are not matched.
LITERAL_TARGETS = [
    re.compile(r'kind="navigate",\s*to="([^"]+)"'),
    re.compile(r'"kind":\s*"navigate",\s*"to":\s*"([^"]+)"'),
    re.compile(r'\bfix\(\s*"[^"]*",\s*"[^"]*",\s*"navigate",\s*to="([^"]+)"'),
    re.compile(r'\b_fix\(\s*"[^"]*",\s*"[^"]*",\s*"([^"]+)"\s*\)'),
]

# Named in the catalogue and not resolved by the interface yet: the Run page opens its log drawer itself and no route answers to `log`.
# A new entry here is a new dead button: resolve it in `fixRoute` instead.
KNOWN_UNRESOLVED = {("engines.ENGINE_EXIT.fixes", "log")}


def resolved_names() -> set:
    """The bare names `fixRoute` resolves: the wizard steps of `entities/plan` and the sections of `shell/fixes.tsx`."""
    steps = (ROOT / "apps/web/src/entities/plan/index.ts").read_text(encoding="utf-8")
    block = steps[steps.index("NEW_WIZARD_STEPS"):]
    block = block[:block.index("];")]
    names = set(re.findall(r"id:\s*'(\w+)',\s*href:\s*'/", block))
    fixes = (ROOT / "apps/web/src/shared/shell/fixes.tsx").read_text(encoding="utf-8")
    names |= set(re.findall(r"\['(\w+)',\s*'/[^']*'\]", fixes))
    return names


def interface_knows(to: str, names: set) -> bool:
    return (to.startswith("/") and not to.startswith("//")) or to in names


def literal_targets():
    found = []
    for path in sorted(ROOT.glob("ligandry/**/*.py")):
        text = path.read_text(encoding="utf-8", errors="ignore")
        for pattern in LITERAL_TARGETS:
            for m in pattern.finditer(text):
                found.append((f"{path.relative_to(ROOT).as_posix()}:{text.count(chr(10), 0, m.start()) + 1}", m.group(1)))
    return found


def catalogue_targets():
    found = []
    for path in sorted((ROOT / "ligandry/messages").glob("*.json")):
        for key, value in json.loads(path.read_text(encoding="utf-8")).items():
            if not isinstance(value, list):
                continue
            for fix in value:
                if isinstance(fix, dict) and fix.get("kind") == "navigate" and fix.get("to"):
                    found.append((key, fix["to"]))
    return found


def test_the_interface_resolves_the_wizard_steps_and_the_sections():
    names = resolved_names()
    assert {"overview", "target", "pocket", "molecules", "engines", "flexibility", "review"} <= names
    assert {"doctor", "setup", "targets"} <= names


def test_the_scan_finds_the_targets_it_is_meant_to_check():
    """A pattern that silently matched nothing would let every target pass."""
    targets = [to for _where, to in literal_targets()]
    assert len(targets) >= 40
    assert {"molecules", "engines", "target", "pocket"} <= set(targets)
    assert "/setup/choose" in targets
    assert len(catalogue_targets()) >= 20


def test_every_literal_target_in_the_python_package_is_a_route_or_a_name_the_interface_resolves():
    names = resolved_names()
    unknown = [(where, to) for where, to in literal_targets() if not interface_knows(to, names)]
    assert unknown == [], f"a navigate fix names a target the interface cannot follow: {unknown}"


def test_every_target_in_the_catalogue_is_a_route_or_a_name_the_interface_resolves():
    names = resolved_names()
    unknown = {(key, to) for key, to in catalogue_targets() if not interface_knows(to, names)}
    assert unknown == KNOWN_UNRESOLVED, f"catalogue fixes the interface cannot follow: {sorted(unknown)}"
