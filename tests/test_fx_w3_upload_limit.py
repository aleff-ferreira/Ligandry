"""What an upload may weigh (wave 3, N122).

A multipart body is parsed, and spooled to a temporary file, before the route that owns the size limit runs, so a body that did not declare
its length (a chunked one) was stored whole, up to whatever the disk held, before the route could refuse it. `ligandry.api.uploadlimit` is the
guard in front of the four routes that take an upload. These tests give each of them a small limit so that nothing large is built.
"""

import asyncio
import json
import re

import pytest
from starlette.requests import Request
from starlette.responses import JSONResponse

from ligandry import targets
from ligandry.api import libraries, receptors, uploadlimit
from ligandry.api.app import app
from ligandry.api.session import make_client

LIMIT, SLACK = 1000, 200
ROUTES = [("/api/libraries", "E_UPLOAD_TOO_LARGE", "files"),
          ("/api/libraries/0123456789ab/files", "E_UPLOAD_TOO_LARGE", "files"),
          ("/api/receptors", "T-TOO-BIG", "file"),
          ("/api/receptors/abcdef012345/reference", "E_TOO_LARGE", "file")]


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(targets, "MAX_UPLOAD_BYTES", LIMIT)
    monkeypatch.setattr(libraries, "MAX_UPLOAD_BYTES", LIMIT)
    monkeypatch.setattr(receptors, "REFERENCE_MAX_BYTES", LIMIT)
    monkeypatch.setattr(uploadlimit, "SLACK", SLACK)
    return make_client(app)


@pytest.fixture
def parsed(monkeypatch):
    """How many times a request body was parsed as a form (what the guard must prevent for a body that is too large)."""
    calls = []
    original = Request.form

    async def counting(self, *args, **kwargs):
        calls.append(self.url.path)
        return await original(self, *args, **kwargs)

    monkeypatch.setattr(Request, "form", counting)
    return calls


@pytest.mark.parametrize("path,code,field", ROUTES)
def test_an_upload_that_declares_a_size_over_the_limit_is_refused_before_anything_is_read(client, parsed, path, code, field):
    refused = client.post(path, files=[(field, ("big.smi", b"C" * 5000))])
    assert refused.status_code == 413, refused.text
    error = refused.json()
    assert error["code"] == code == error["error"]["code"] and error["error"]["severity"] == "failure"      # what the routes' own 413 has always said
    assert "limit" in error["title"] or "at most" in error["title"]
    assert parsed == []                                                        # the multipart parser never ran: no part was spooled to disk
    assert client.get("/api/libraries").json() == []                          # and no set was made


@pytest.mark.parametrize("path,field", [("/api/libraries", "files"), ("/api/receptors", "file")])
def test_an_upload_within_the_limit_reaches_its_route_untouched(client, parsed, path, field):
    answered = client.post(path, files=[(field, ("small.smi", b"CCO ethanol\n"))])
    assert answered.status_code != 413 and parsed == [path]


def multipart(payload: bytes, boundary: str = "xx") -> bytes:
    return (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"big.pdb\"\r\nContent-Type: text/plain\r\n\r\n".encode()
            + payload + f"\r\n--{boundary}--\r\n".encode())


def run_guarded(path: str, body: bytes, chunk: int = 100, declare: bool = False):
    """Send `body` to the guard in chunks, as a streaming client does, in front of an app that parses the form like a route does."""
    sent, pulled = [], []

    async def inner(scope, receive, send):
        form = await Request(scope, receive).form()
        data = await form["file"].read()
        await JSONResponse({"stored": len(data)}, status_code=201)(scope, receive, send)

    pieces = [body[i:i + chunk] for i in range(0, len(body), chunk)]

    async def receive():
        if not pieces:
            return {"type": "http.disconnect"}
        piece = pieces.pop(0)
        pulled.append(len(piece))
        return {"type": "http.request", "body": piece, "more_body": bool(pieces)}

    async def send(message):
        sent.append(message)

    headers = [(b"content-type", b"multipart/form-data; boundary=xx"), (b"x-ligandry-upload", b"1")]
    if declare:
        headers.append((b"content-length", str(len(body)).encode()))
    scope = {"type": "http", "method": "POST", "path": path, "raw_path": path.encode(), "query_string": b"", "headers": headers}
    asyncio.run(uploadlimit.UploadLimit(inner)(scope, receive, send))
    status = next(m["status"] for m in sent if m["type"] == "http.response.start")
    return status, json.loads(b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")), sum(pulled)


def test_a_body_with_no_length_is_counted_as_it_comes_and_stopped_at_the_limit(monkeypatch):
    monkeypatch.setattr(targets, "MAX_UPLOAD_BYTES", LIMIT)
    monkeypatch.setattr(uploadlimit, "SLACK", SLACK)
    body = multipart(b"A" * 100_000)
    status, answer, read = run_guarded("/api/receptors", body)
    assert status == 413 and answer["code"] == "T-TOO-BIG" and answer["error"]["effect"] == "Nothing was uploaded."
    assert read <= LIMIT + SLACK + 100 < len(body) // 50                       # it stopped one chunk past the limit, not at the end of 100 kB
    status, answer, read = run_guarded("/api/receptors", multipart(b"A" * 500))
    assert (status, answer, read) == (201, {"stored": 500}, len(multipart(b"A" * 500)))      # a body within the limit is read whole and gets its route


def test_the_same_guard_counts_a_body_that_declares_its_length_wrongly_low(monkeypatch):
    monkeypatch.setattr(targets, "MAX_UPLOAD_BYTES", LIMIT)
    monkeypatch.setattr(uploadlimit, "SLACK", SLACK)
    body = multipart(b"A" * 50_000)
    messages = []

    async def inner(scope, receive, send):
        await Request(scope, receive).form()
        await JSONResponse({}, status_code=201)(scope, receive, send)

    chunks = [body[i:i + 100] for i in range(0, len(body), 100)]

    async def receive():
        piece = chunks.pop(0) if chunks else b""
        return {"type": "http.request", "body": piece, "more_body": bool(chunks)}

    async def send(message):
        messages.append(message)

    scope = {"type": "http", "method": "POST", "path": "/api/receptors", "raw_path": b"/api/receptors", "query_string": b"",
             "headers": [(b"content-type", b"multipart/form-data; boundary=xx"), (b"content-length", b"500")]}
    asyncio.run(uploadlimit.UploadLimit(inner)(scope, receive, send))
    assert next(m["status"] for m in messages if m["type"] == "http.response.start") == 413


def test_what_is_not_an_upload_is_not_the_guards(client):
    """A JSON body is the session guard's (its own limit), and a read has no body: neither is weighed against an upload's limit."""
    kmers = {"fasta": ">p\n" + "ACDEFGHIK" * 200, "min_len": 3, "max_len": 3}                  # 1.8 kB of JSON, over this test's limit of 1 kB
    assert client.post("/api/libraries/kmers", json=kmers).status_code == 201
    assert client.get("/api/libraries").status_code == 200


def test_every_route_that_takes_a_multipart_body_is_in_front_of_the_guard():
    """The guard names its routes: a new upload route that is not listed would be spooled to disk whole again. The OpenAPI document says which
    routes take a multipart body."""
    document = app.openapi()["paths"]
    taking = [(path, method) for path, methods in document.items() for method, op in methods.items()
              if "multipart/form-data" in ((op.get("requestBody") or {}).get("content") or {})]
    assert len(taking) >= 4, taking
    for path, method in taking:
        sample = re.sub(r"\{[^}]+\}", "0123456789ab", path)
        scope = {"type": "http", "method": method.upper(), "path": sample, "headers": [(b"content-type", b"multipart/form-data; boundary=x")]}
        assert uploadlimit.upload_of(scope) is not None, f"{method.upper()} {path} takes a file and is not in uploadlimit.UPLOADS"
