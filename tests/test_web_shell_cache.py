"""The browser must discover a new hashed application bundle after an in-place upgrade."""
import os

from fastapi import FastAPI
from fastapi.testclient import TestClient

from ligandry.api.app import SPAFiles


def test_cached_shell_checks_content_even_when_size_and_mtime_match(tmp_path):
    index = tmp_path / "index.html"
    index.write_text('<script src="/assets/aaa.js"></script>')
    original = index.stat()
    app = FastAPI()
    app.mount("/", SPAFiles(directory=tmp_path, html=True))
    with TestClient(app) as client:
        first = client.get("/protonation")
        assert first.status_code == 200
        headers = {"If-None-Match": first.headers["etag"]}
        assert client.get("/protonation", headers=headers).status_code == 304
        index.write_text('<script src="/assets/bbb.js"></script>')
        os.utime(index, ns=(original.st_atime_ns, original.st_mtime_ns))
        updated = client.get("/protonation", headers=headers)
        assert updated.status_code == 200 and "bbb.js" in updated.text
        assert updated.headers["etag"] != first.headers["etag"]
