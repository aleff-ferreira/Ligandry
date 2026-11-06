"""A response is the one the API documents (UX_SPEC 11.1 rule 1; API_CONTRACT 1.2).

`documented(response, method, template)` finds the operation the application serves for `method template`, takes the
model it documents for the response's status (the route's `response_model` at the route's own status code, else the
`model` of `responses[status]`), validates the real body against it, and checks that nothing the handler sent is lost by
the model: every field of the body must come back out of the model unchanged, so a model that is narrower than its
handler fails here instead of silently dropping a field. `file_answer` does the same for a file or a stream, whose
documentation is a media type and headers instead of a model.
"""

from __future__ import annotations

import threading
from types import SimpleNamespace
from typing import Any, List

from pydantic import TypeAdapter

from ligandry.api.app import api_routes, app


def operation(method: str, template: str):
    """The `APIRoute` the application serves for `method template` (the first one wins, as routing does)."""
    found = [s.route for s in api_routes(app) if s.path == template and method.upper() in s.methods]
    assert found, f"no route serves {method.upper()} {template}"
    return found[0]


def model_for(route, status: int):
    """The model the route documents for `status`, or None."""
    if (route.status_code or 200) == status and route.response_model is not None:
        return route.response_model
    entry = (route.responses or {}).get(status)
    return entry.get("model") if entry else None


def lost(body: Any, dumped: Any, path: str = "") -> List[str]:
    """What `body` carries that `dumped` (the model's output) does not: a missing key, a changed value, a shorter list."""
    out: List[str] = []
    if isinstance(body, dict):
        if not isinstance(dumped, dict):
            return [f"{path or '/'}: a document became {type(dumped).__name__}"]
        for key, value in body.items():
            if key not in dumped:
                out.append(f"{path}/{key}")
            else:
                out += lost(value, dumped[key], f"{path}/{key}")
    elif isinstance(body, list):
        if not isinstance(dumped, list) or len(dumped) != len(body):
            return [f"{path or '/'}: the list changed length"]
        for index, (a, b) in enumerate(zip(body, dumped)):
            out += lost(a, b, f"{path}[{index}]")
    elif body != dumped:
        out.append(f"{path or '/'}: {body!r} became {dumped!r}")
    return out


def documented(response, method: str, template: str, status: int = 0) -> Any:
    """Validate `response` against the model its route documents for its status; returns the parsed model."""
    status = status or response.status_code
    route = operation(method, template)
    model = model_for(route, status)
    assert model is not None, f"{method.upper()} {template} documents no model for {status}: {sorted(route.responses or {})}"
    body = response.json()
    adapter = TypeAdapter(model)
    parsed = adapter.validate_python(body)
    gone = lost(body, adapter.dump_python(parsed, mode="json", by_alias=True))
    assert not gone, f"{method.upper()} {template} {status}: the documented model loses {gone}"
    return parsed


def file_answer(response, method: str, template: str, status: int = 0) -> dict:
    """The documentation of a file or stream answer: its media type is listed for the status, and so is every
    `X-Ligandry-*` header the response carries. Returns the documented entry."""
    status = status or response.status_code
    route = operation(method, template)
    entry = (route.responses or {}).get(status)
    assert entry and entry.get("content"), f"{method.upper()} {template} documents no content for {status}: {sorted(route.responses or {})}"
    media = response.headers["content-type"].split(";")[0].strip()
    assert media in entry["content"], f"{method.upper()} {template} {status}: {media} is not among {sorted(entry['content'])}"
    headers = {name.lower() for name in entry.get("headers", {})}
    undocumented = sorted(h for h in response.headers if h.lower().startswith("x-ligandry-") and h.lower() not in headers
                          and h.lower() != "x-ligandry-request-id")
    assert not undocumented, f"{method.upper()} {template} {status}: undocumented headers {undocumented}"
    return entry


def read_stream(client, url: str, timeout: float = 30.0, **headers) -> SimpleNamespace:
    """Read a server-sent stream to its end (`status_code`, `headers`, `lines`). A stream that does not end within `timeout`
    seconds fails the test at once instead of stalling the whole run (the reading thread is a daemon: it dies with the process)."""
    out = SimpleNamespace(status_code=None, headers={}, lines=[])
    failure: List[BaseException] = []

    def run() -> None:
        try:
            with client.stream("GET", url, headers=headers) as response:
                out.status_code, out.headers = response.status_code, response.headers
                out.lines.extend(response.iter_lines())
        except BaseException as exc:                                  # noqa: BLE001  re-raised in the test's own thread
            failure.append(exc)

    reader = threading.Thread(target=run, daemon=True, name="read-stream")
    reader.start()
    reader.join(timeout)
    assert not reader.is_alive(), f"{url} did not end within {timeout:g} s (read {len(out.lines)} lines)"
    if failure:
        raise failure[0]
    return out
