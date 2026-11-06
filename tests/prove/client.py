"""A small HTTP client for the proof scripts (stdlib only): one cookie, the headers a browser would send, hard timeouts.

Not a test module: `tests/prove/*.py` are scripts run by hand against a live `ligandry serve` (see docs/BACKEND_STATUS.md).
"""

from __future__ import annotations

import http.client
import json
import time
import uuid
from typing import Any, Dict, Iterator, Optional, Tuple


class Client:
    def __init__(self, port: int, host: str = "127.0.0.1", timeout: float = 60.0):
        self.port, self.host, self.timeout = port, host, timeout
        self.origin = f"http://{host}:{port}"
        self.cookie: Optional[str] = None

    # ---- plain calls -------------------------------------------------------------------------------------------------
    def _headers(self, method: str, extra: Optional[Dict[str, str]], body: Optional[bytes], content_type: Optional[str]) -> Dict[str, str]:
        h = {"Host": f"{self.host}:{self.port}", "Accept": "*/*"}
        if self.cookie:
            h["Cookie"] = self.cookie
        if method in ("POST", "PUT", "PATCH", "DELETE"):
            h["Origin"] = self.origin
        if body is not None:
            h["Content-Type"] = content_type or "application/json"
            h["Content-Length"] = str(len(body))
        if extra:
            h.update(extra)
        return h

    def call(self, method: str, path: str, body: Any = None, *, headers: Optional[Dict[str, str]] = None, raw: Optional[bytes] = None,
             content_type: Optional[str] = None, timeout: Optional[float] = None) -> Tuple[int, Dict[str, str], bytes]:
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
        if data is None and method in ("POST", "PUT", "PATCH"):
            data, content_type = b"{}", content_type or "application/json"      # a JSON route wants a JSON content type even with no body
        conn = http.client.HTTPConnection(self.host, self.port, timeout=timeout or self.timeout)
        try:
            conn.request(method, path, body=data, headers=self._headers(method, headers, data, content_type))
            resp = conn.getresponse()
            payload = resp.read()
            hdrs = {k.lower(): v for k, v in resp.getheaders()}
            set_cookie = resp.getheader("set-cookie")
            if set_cookie and "ligandry_sid=" in set_cookie:
                self.cookie = set_cookie.split(";", 1)[0]
            return resp.status, hdrs, payload
        finally:
            conn.close()

    def json(self, method: str, path: str, body: Any = None, **kw) -> Tuple[int, Any]:
        status, hdrs, payload = self.call(method, path, body, **kw)
        try:
            return status, json.loads(payload) if payload else None
        except ValueError:
            return status, payload.decode("utf-8", "replace")

    def get(self, path: str, **kw) -> Tuple[int, Any]:
        return self.json("GET", path, **kw)

    def post(self, path: str, body: Any = None, **kw) -> Tuple[int, Any]:
        return self.json("POST", path, body, **kw)

    def patch(self, path: str, body: Any = None, **kw) -> Tuple[int, Any]:
        return self.json("PATCH", path, body, **kw)

    def sign_in(self, token: str = "dev") -> Tuple[int, Any]:
        return self.post("/api/session", {"token": token})

    def upload(self, path: str, fields: Dict[str, str], files: Dict[str, Tuple[str, bytes, str]]) -> Tuple[int, Any]:
        """multipart/form-data with the upload header (contract 1.1)."""
        boundary = "----ligandry" + uuid.uuid4().hex
        parts = []
        for name, value in fields.items():
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        for name, (filename, content, ctype) in files.items():
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{filename}"\r\nContent-Type: {ctype}\r\n\r\n'.encode()
                         + content + b"\r\n")
        parts.append(f"--{boundary}--\r\n".encode())
        body = b"".join(parts)
        return self.json("POST", path, raw=body, content_type=f"multipart/form-data; boundary={boundary}", headers={"X-Ligandry-Upload": "1"})

    # ---- server-sent events, with a hard deadline ----------------------------------------------------------------
    def events(self, path: str, *, deadline_s: float = 300.0, headers: Optional[Dict[str, str]] = None) -> Iterator[Tuple[str, str, dict]]:
        """Yield (id, event, data) until the server closes the stream or `deadline_s` passes (then a `TimeoutError`)."""
        conn = http.client.HTTPConnection(self.host, self.port, timeout=15)
        start = time.monotonic()
        try:
            conn.request("GET", path, headers=self._headers("GET", {"Accept": "text/event-stream", **(headers or {})}, None, None))
            resp = conn.getresponse()
            if resp.status != 200:
                raise RuntimeError(f"{path}: HTTP {resp.status} {resp.read()[:300]!r}")
            eid, etype, data = "", "message", []
            while True:
                if time.monotonic() - start > deadline_s:
                    raise TimeoutError(f"{path}: no end of stream after {deadline_s:.0f} s")
                try:
                    line = resp.fp.readline()
                except (TimeoutError, OSError):
                    continue                                     # the socket timeout is the poll interval; the deadline above is the limit
                if not line:
                    return
                line = line.decode("utf-8", "replace").rstrip("\r\n")
                if line == "":
                    if data:
                        text = "\n".join(data)
                        try:
                            parsed = json.loads(text)
                        except ValueError:
                            parsed = {"_raw": text}
                        yield eid, etype, parsed
                    eid, etype, data = "", "message", []
                elif line.startswith(":"):
                    continue
                elif line.startswith("id:"):
                    eid = line[3:].strip()
                elif line.startswith("event:"):
                    etype = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].lstrip())
        finally:
            conn.close()


def short(value: Any, n: int = 240) -> str:
    text = json.dumps(value, default=str, ensure_ascii=False) if not isinstance(value, str) else value
    return text if len(text) <= n else text[: n - 3] + "..."
