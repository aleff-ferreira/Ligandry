"""F264, F256: every route the interface calls exists in the server.

`HomePage` and `NoticesBell` called `POST /api/home/attention/{id}/snooze`; the hand-maintained openapi.json and
API_CONTRACT declared it, the server had no such route, and nothing compared the two (a 404 on every press, silent). This
reads every `api.GET('/api/...')`, `api.POST(...)` literal in the web sources and checks the live application serves it.
"""

import re
from pathlib import Path

from ligandry.api.app import app

ROOT = Path(__file__).resolve().parent.parent
CALL = re.compile(r"\bapi\.(GET|POST|PUT|PATCH|DELETE)\(\s*'(/api/[^']+)'")


def served():
    return {(method.upper(), re.sub(r"\{[^}]+\}", "{}", path)) for path, item in app.openapi()["paths"].items() for method in item}


def called():
    found = {}
    for path in (ROOT / "apps" / "web" / "src").rglob("*.ts*"):
        if ".test." in path.name or path.name.endswith(".d.ts"):
            continue
        for method, route in CALL.findall(path.read_text(encoding="utf-8")):
            found.setdefault((method, re.sub(r"\{[^}]+\}", "{}", route)), path.relative_to(ROOT).as_posix())
    return found


def test_the_snooze_route_the_strip_and_the_bell_call_is_served():
    assert ("POST", "/api/home/attention/{}/snooze") in served()
    where = called()
    assert ("POST", "/api/home/attention/{}/snooze") in where                   # the scan sees the call the UI makes
    assert ("GET", "/api/home") in where and ("GET", "/api/status") in where


def test_every_route_the_interface_calls_exists():
    calls, routes = called(), served()
    assert len(calls) > 50, "the scan found too few calls: the pattern no longer matches how the client is called"
    missing = sorted(f"{method} {route} (called in {where})" for (method, route), where in calls.items() if (method, route) not in routes)
    assert not missing, "the interface calls routes the server does not have:\n" + "\n".join(missing)
